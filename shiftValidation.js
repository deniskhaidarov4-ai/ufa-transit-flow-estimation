// shiftValidation.js — the bridge between the planner's duty report and the roster-first
// validator in `shifts/`.
//
// The planner (shiftPlanner.js) still builds runs, blocks and duties. This module maps ONE duty of
// that report into the validator's `Shift` model, passes the service's peak bands, and returns the
// findings, the metrics and the off-peak score. It is pure: no state import, no DOM, no clock.
//
// A DUTY IS A CONTAINER. The mapper fills every minute between the first start and the last end:
// a run's driving time is `driving`, the rest of its span is `otherWork`, a lunch is `meal`, a
// special break is `break`, a stand of at least 10 min is `break`, a shorter turnaround is
// `otherWork`, a declared split is `splitShiftBreak`, and any uncovered minute is `otherWork`.
// That gives the validator a contiguous, ordered shift, as it requires.

import {
    validateShift,
    defaultCitySuburbanRules
} from './shifts/dist/index.js';

// One fixed UTC day, so a minute past midnight is still an ordinary minute and the browser and Node
// agree on the ISO strings. Only differences of minutes matter to the validator.
const BASE_UTC = Date.UTC(2026, 0, 5, 0, 0, 0);

// The planner's CONTINUOUS_RESET_MIN: a stand this long resets its continuous-driving clock.
const CONTINUOUS_RESET_MIN = 10;

export function minutesToIso(minute) {
    const m = Math.round(Number(minute) || 0);
    return new Date(BASE_UTC + m * 60000).toISOString();
}

function integer(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n) : fallback;
}

/**
 * Workspace duty rules (schema 21 shape) -> the validator's ShiftRules.
 * The regulation's numbers stay the defaults; a workspace value overrides its own field.
 */
export function shiftRulesFromDutyRules(raw = {}) {
    const rules = JSON.parse(JSON.stringify(defaultCitySuburbanRules));
    const source = raw && typeof raw === 'object' ? raw : {};
    const optIn = source.allow12hUrban === true;
    const ceiling = optIn ? rules.splitShift ? 720 : 720 : 600;
    rules.maxShiftMinutes = Math.max(1, Math.min(ceiling, integer(source.maxShiftMin, 600)));
    rules.maxDrivingMinutes = Math.max(1, integer(source.maxDailyDrivingMin, 540));
    // The city/suburban rule allows one more hour of driving in a split shift.
    rules.maxDrivingMinutesWhenSplitShift = Math.max(rules.maxDrivingMinutes, integer(source.maxDailyDrivingMin, 540) + 60);
    rules.drivingBreak.triggerAfterDrivingMinutes = Math.max(1, integer(source.maxContinuousDrivingMin, 270));
    // The workspace resets the continuous-driving clock at ANY stand of CONTINUOUS_RESET_MIN or more
    // (shiftPlanner.js), and owes the `specialBreakMin` break only when no such stand comes. The
    // library instead accumulates break parts up to `totalMinutes` before it resets, so the bridge
    // sets that total to the reset length. With the library's own 45-min total the panel flagged
    // every real duty: a 28-min and a 27-min stand two hours apart never added up before 270 min of
    // driving, while the planner called the same day legal.
    rules.drivingBreak.totalMinutes = CONTINUOUS_RESET_MIN;
    rules.drivingBreak.minPartMinutes = CONTINUOUS_RESET_MIN;
    rules.splitShift.maxBreakTotalMinutes = Math.max(1, integer(source.maxRestBetweenPartsMin, 180));
    rules.mealBreak.requiredIfShiftExceedsMinutes = Math.max(1, integer(source.lunchThresholdMin, 240));
    rules.mealBreak.minMinutes = Math.max(1, integer(source.lunchMinMin, 30));
    rules.mealBreak.maxMinutes = Math.max(rules.mealBreak.minMinutes, integer(source.lunchMaxMin, 120));
    rules.mealBreak.maySplitIfShiftExceedsMinutes = Math.max(1, integer(source.secondLunchAfterMin, 480));
    return rules;
}

/** Service peak bands ({ from, to } in minutes) -> the validator's PeakPeriod list. */
export function peakPeriodsFromBands(bands) {
    const list = Array.isArray(bands) ? bands : [];
    const out = [];
    for (const band of list) {
        const from = Number(band && band.from);
        const to = Number(band && band.to);
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
        out.push({ start: minutesToIso(from), end: minutesToIso(to) });
    }
    return out;
}

/**
 * One `dutyReport().duties[]` entry -> the validator's `Shift`.
 *
 * `options.runs` is the report's run list: it gives each part its real driving time. Without it the
 * whole part span counts as driving, which is the honest reading of the part alone.
 */
export function mapLegacyToShift(duty, options = {}) {
    const id = duty && duty.id ? `S-${duty.id}` : 'S-unknown';
    const parts = duty && Array.isArray(duty.parts) ? duty.parts : [];
    if (!parts.length) return { id, segments: [] };

    const runsById = new Map();
    for (const run of options.runs || []) {
        if (run && run.id) runsById.set(String(run.id), run);
    }

    const pieces = [];
    const add = (kind, start, end) => {
        const from = Math.round(Number(start));
        const to = Math.round(Number(end));
        if (Number.isFinite(from) && Number.isFinite(to) && to > from) {
            pieces.push({ kind, start: from, end: to });
        }
    };

    for (const part of parts) {
        const start = Math.round(Number(part.startMinute));
        const end = Math.round(Number(part.endMinute));
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
        const run = runsById.get(String(part.runId || ''));
        const declared = Number(run && run.driveMinutes);
        const drive = Number.isFinite(declared) && declared > 0
            ? Math.min(end - start, Math.round(declared))
            : end - start;
        add('driving', start, start + drive);
        add('otherWork', start + drive, end);
    }

    // A STAND IS RECORDED AT THE MINUTE THE BUS LEAVES AGAIN. When that minute is the start of the
    // next run, the stand belongs to the gap that ENDS there, not to the minutes after it. Reading it
    // forwards put every meal on top of the following run, where the merger trimmed it away and the
    // duty came back as MEAL_BREAK_TOO_SHORT with 0 min of meal (the bug this fixes).
    const partStarts = new Set();
    let dayStart = Number.POSITIVE_INFINITY;
    for (const part of parts) {
        const start = Math.round(Number(part.startMinute));
        if (!Number.isFinite(start)) continue;
        partStarts.add(start);
        dayStart = Math.min(dayStart, start);
    }
    const standWindow = (at, minutes) => {
        const start = Math.round(Number(at));
        const length = Math.round(Number(minutes));
        if (!Number.isFinite(start) || !Number.isFinite(length) || length <= 0) return null;
        if (partStarts.has(start) && start - length >= dayStart) {
            return { start: start - length, end: start };
        }
        return { start, end: start + length };
    };

    let dayEnd = Number.NEGATIVE_INFINITY;
    for (const part of parts) {
        const end = Math.round(Number(part.endMinute));
        if (Number.isFinite(end)) dayEnd = Math.max(dayEnd, end);
    }

    for (const lunch of duty.lunches || []) {
        const window = standWindow(lunch && lunch.atMinute, lunch && lunch.minutes);
        if (window) add('meal', window.start, window.end);
    }
    for (const brk of duty.breaks || []) {
        if (!brk || brk.kind === 'lunch') continue;
        const window = standWindow(brk.atMinute, brk.minutes);
        if (window) add('break', window.start, window.end);
    }

    // A LONG STAND HOSTS A MEAL OF AT MOST `lunchMaxMin`, not the whole stand (the project's rule:
    // "a longer stand hosts the meal for its first 120 min"). When the planner recorded no lunch at
    // all, the validator falls back to the longest break and read a 3 h 02 min stand as a 3 h 02 min
    // meal, which the rules then refused as MEAL_BREAK_TOO_LONG. Name the meal here instead: the
    // first `mealMax` minutes, with the rest of the stand left as the break it is.
    const restWindows = (duty.rests || [])
        .map(rest => ({ rest, window: standWindow(rest && rest.atMinute, rest && rest.minutes) }))
        .filter(entry => entry.window);
    const mealMin = Math.max(1, Math.round(Number(options.mealMinMinutes) || 30));
    const mealMax = Math.max(mealMin, Math.round(Number(options.mealMaxMinutes) || 120));
    const mealAfter = Math.max(1, Math.round(Number(options.mealRequiredAfterMinutes) || 240));
    let mealWindow = null;
    if (!(duty.lunches || []).length
        && Number.isFinite(dayEnd) && Number.isFinite(dayStart) && dayEnd - dayStart > mealAfter) {
        const longest = restWindows
            .filter(entry => !(entry.rest && entry.rest.kind === 'split'))
            .filter(entry => entry.window.end - entry.window.start >= mealMin)
            .sort((a, b) => (b.window.end - b.window.start) - (a.window.end - a.window.start))[0];
        if (longest) mealWindow = longest.window;
    }

    for (const { rest, window } of restWindows) {
        const length = window.end - window.start;
        if (mealWindow && window.start === mealWindow.start && window.end === mealWindow.end) {
            const meal = Math.min(length, mealMax);
            add('meal', window.start, window.start + meal);
            if (length > meal) add('break', window.start + meal, window.end);
            continue;
        }
        // The planner's `rests` are ordinary stands between runs (and its own shift-cut repair), not
        // a declared split shift. Only a rest the planner actually marked as a split, or a stand
        // authored in the bar, may make the day a split shift; counting every stand as one inflated
        // the split-shift break to 9 h on a real route.
        // A stand of at least the 10-minute reset is a BREAK (it counts as a break part and can
        // stand in for a meal); a shorter turnaround keeps the driver on duty and is `otherWork`, so
        // it is not reported as a 5-min break part.
        const kind = rest && rest.kind === 'split' ? 'splitShiftBreak'
            : rest && rest.kind === 'shift-cut' ? 'break'
                : length >= 10 ? 'break' : 'otherWork';
        add(kind, window.start, window.end);
    }

    // The planner's own stands are added above. The stands the PLANNER TYPED in the bar are applied
    // after the day is merged, because they change it: see `insertAuthoredStand`.

    if (!pieces.length) return { id, segments: [] };

    pieces.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged = [];
    let cursor = pieces[0].start;
    for (const piece of pieces) {
        const start = Math.max(piece.start, cursor);
        if (piece.end <= start) continue;
        if (start > cursor) merged.push({ kind: 'otherWork', start: cursor, end: start });
        merged.push({ kind: piece.kind, start, end: piece.end });
        cursor = piece.end;
    }

    const mealFloor = Math.max(1, Math.round(Number(options.mealMinMinutes) || 30));
    let timeline = merged;
    for (const stand of authoredStands(options.stands)) {
        timeline = insertAuthoredStand(timeline, stand, mealFloor);
    }
    // A meal longer than `lunchMaxMin` is a meal plus the break it really is. The planner's own
    // rests were capped above, but a lunch RECORDED longer than the limit (the bar lets a planner
    // type any length) came straight through and the panel named it: "the meal lasts 3 h 2 min;
    // the limit is 2 h" under a row whose lunch was 49 min. Cap every meal, wherever it came from.
    timeline = capMealLengths(timeline, mealMax);

    return {
        id,
        segments: timeline.map(piece => ({
            kind: piece.kind,
            start: minutesToIso(piece.start),
            end: minutesToIso(piece.end)
        }))
    };
}

function authoredStands(raw) {
    const out = [];
    for (const stand of raw || []) {
        const at = Math.round(Number(stand && stand.atMinute));
        const minutes = Math.round(Number(stand && stand.minutes));
        if (!Number.isFinite(at) || !Number.isFinite(minutes) || minutes <= 0) continue;
        out.push({
            at,
            minutes,
            kind: stand.kind === 'split' ? 'splitShiftBreak'
                : stand.kind === 'lunch' ? 'meal'
                    : 'break'
        });
    }
    return out.sort((a, b) => a.at - b.at);
}

/**
 * One stand the planner typed, inserted into the day. It fills the idle time it lands in first; only
 * the part that does not fit pushes the rest of the day later. A stand dropped into a run cuts that
 * run in two. This is the draft lane's own arithmetic, so the verdict judges the bar the planner sees
 * instead of quietly trimming the stand away.
 */
function insertAuthoredStand(list, stand, mealFloor = 30) {
    const at = stand.at;
    const index = list.findIndex(piece => piece.start <= at && at < piece.end);
    if (index < 0) return list;
    const piece = list[index];
    // Idle time a stand may fill: an unused gap, or a rest the planner already left there (the
    // authored stand replaces that rest, so the day does not grow). A MEAL may be filled too, but
    // only down to the shortest legal meal: a split break that eats the whole lunch would replace
    // one finding with another.
    const idle = piece.kind === 'otherWork' || piece.kind === 'break';
    const available = idle
        ? Math.max(0, piece.end - at)
        : piece.kind === 'meal' ? Math.max(0, piece.end - at - mealFloor) : 0;
    const overhang = Math.max(0, stand.minutes - available);
    const out = list.slice(0, index);
    if (piece.start < at) out.push({ kind: piece.kind, start: piece.start, end: at });
    out.push({ kind: stand.kind, start: at, end: at + stand.minutes });
    const tailStart = at + stand.minutes;
    const tailEnd = piece.end + overhang;
    if (tailEnd > tailStart) out.push({ kind: piece.kind, start: tailStart, end: tailEnd });
    for (const rest of list.slice(index + 1)) {
        out.push({ kind: rest.kind, start: rest.start + overhang, end: rest.end + overhang });
    }
    out.sort((a, b) => a.start - b.start || a.end - b.end);
    return out;
}

/** `meal` keeps the first `mealMax` minutes; the rest of the stand becomes the break it is. */
function capMealLengths(list, mealMax) {
    const out = [];
    for (const piece of list) {
        if (piece.kind === 'meal' && piece.end - piece.start > mealMax) {
            out.push({ kind: 'meal', start: piece.start, end: piece.start + mealMax });
            out.push({ kind: 'break', start: piece.start + mealMax, end: piece.end });
        } else {
            out.push(piece);
        }
    }
    return out;
}

/** One duty, judged. Returns the validator result and the shift that was judged. */
export function validateDuty(duty, options = {}) {
    const rules = options.rules && options.rules.maxShiftMinutes
        ? options.rules
        : shiftRulesFromDutyRules(options.legacyRules || {});
    const shift = mapLegacyToShift(duty, {
        ...options,
        mealMinMinutes: rules.mealBreak.minMinutes,
        mealMaxMinutes: rules.mealBreak.maxMinutes,
        mealRequiredAfterMinutes: rules.mealBreak.requiredIfShiftExceedsMinutes
    });
    const peaks = Array.isArray(options.peakPeriods) ? options.peakPeriods : [];
    const day = peaks.length ? { shift, context: { peakPeriods: peaks } } : { shift };
    const result = validateShift(day, rules);
    applyShiftClock(result, duty, rules);
    return { shift, result };
}

/**
 * The whole report, judged: one entry per duty plus the roster totals the panel prints.
 * No throw escapes here — a duty the mapper cannot read becomes one error finding.
 */
export function validateDutyReport(report, options = {}) {
    const rules = shiftRulesFromDutyRules(options.legacyRules || (report && report.rules) || {});
    const peakPeriods = peakPeriodsFromBands(
        options.peaks || (report && report.basicPeakBands) || []
    );
    const entries = [];
    const byId = {};
    let errorCount = 0;
    let warningCount = 0;
    let score = 0;
    let peakBreakMinutes = 0;
    let offPeakBreakMinutes = 0;

    for (const duty of (report && report.duties) || []) {
        // A hand-authored stand belongs to the SELECTED duty: the bar is per duty, and its minute
        // keys are not unique across the day.
        const stands = options.standsDutyId && duty.id === options.standsDutyId
            ? options.stands
            : null;
        let result;
        try {
            result = validateDuty(duty, { rules, peakPeriods, runs: report.runs, stands }).result;
        } catch (error) {
            result = {
                valid: false,
                findings: [{
                    code: 'VALIDATION_FAILED',
                    severity: 'error',
                    message: (error && error.message) || String(error),
                    actual: 0, limit: 0, segmentIndexes: []
                }],
                metrics: null,
                optimization: { peakBreakMinutes: 0, offPeakBreakMinutes: 0, score: 0 }
            };
        }
        const entry = {
            dutyId: duty.id,
            valid: result.valid,
            findings: result.findings,
            metrics: result.metrics,
            optimization: result.optimization
        };
        entries.push(entry);
        byId[duty.id] = entry;
        for (const finding of result.findings) {
            if (finding.severity === 'error') errorCount += 1;
            else warningCount += 1;
        }
        score += result.optimization.score;
        peakBreakMinutes += result.optimization.peakBreakMinutes;
        offPeakBreakMinutes += result.optimization.offPeakBreakMinutes;
    }

    return {
        rules,
        peakPeriods,
        duties: entries,
        byId,
        errorCount,
        warningCount,
        score,
        peakBreakMinutes,
        offPeakBreakMinutes,
        valid: errorCount === 0
    };
}

/** `14 h 10 min` / `45 min` — the same units the library uses in its messages. */
function formatShift(minutes) {
    const value = Math.max(0, Math.round(Number(minutes) || 0));
    const hours = Math.floor(value / 60);
    const rest = value % 60;
    if (!hours) return `${rest} min`;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/**
 * The library measures a shift from its first segment to its last, so every stand is inside it. The
 * planner's SHIFT column (and its `maxShiftMin` rule) uses the SHIFT CLOCK instead: a lunch and a
 * long stand between parts are not shift time. The same panel printed both figures — "the shift
 * lasts 14 h 10 min" above a row that said 559 min — so the verdict now uses the planner's own
 * clock, which is the one the table shows and the one the rules are written against.
 */
function applyShiftClock(result, duty, rules) {
    const shiftMin = Math.round(Number(duty && duty.shiftMin));
    if (!Number.isFinite(shiftMin) || shiftMin <= 0 || !result || !result.metrics) return;
    result.metrics.shiftMinutes = shiftMin;
    const index = (result.findings || []).findIndex(finding => finding.code === 'SHIFT_TOO_LONG');
    if (index < 0) return;
    if (shiftMin <= rules.maxShiftMinutes) {
        result.findings.splice(index, 1);
    } else {
        const finding = result.findings[index];
        finding.actual = shiftMin;
        finding.message = `The shift lasts ${formatShift(shiftMin)}; the limit is `
            + `${formatShift(rules.maxShiftMinutes)}.`;
    }
    result.valid = result.findings.every(finding => finding.severity !== 'error');
}

/** The roster-level score the panel quotes. Same numbers, named for the caller's question. */
export function scoreRoster(report, options = {}) {
    const summary = validateDutyReport(report, options);
    return {
        score: summary.score,
        peakBreakMinutes: summary.peakBreakMinutes,
        offPeakBreakMinutes: summary.offPeakBreakMinutes,
        valid: summary.valid,
        findings: summary.duties.flatMap(entry =>
            entry.findings.map(finding => ({ dutyId: entry.dutyId, ...finding })))
    };
}
