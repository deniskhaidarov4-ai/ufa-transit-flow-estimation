// shiftValidation.js — the bridge between the planner's duty report and the roster-first
// validator in `shifts/`.
//
// The planner (shiftPlanner.js) still builds runs, blocks and duties. This module maps ONE duty of
// that report into the validator's `Shift` model, passes the service's peak bands, and returns the
// findings, the metrics and the off-peak score. It is pure: no state import, no DOM, no clock.
//
// A DUTY IS A CONTAINER. The mapper fills every minute between the first start and the last end:
// a run's driving time is `driving`, the rest of its span is `otherWork`, a lunch is `meal`, a
// special break is `break`, a rest between parts is `splitShiftBreak`, and any uncovered minute is
// `otherWork`. That gives the validator a contiguous, ordered shift, as it requires.

import {
    validateShift,
    defaultCitySuburbanRules
} from './shifts/dist/index.js';

// One fixed UTC day, so a minute past midnight is still an ordinary minute and the browser and Node
// agree on the ISO strings. Only differences of minutes matter to the validator.
const BASE_UTC = Date.UTC(2026, 0, 5, 0, 0, 0);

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
    rules.drivingBreak.totalMinutes = Math.max(1, integer(source.specialBreakMin, 45));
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

    for (const lunch of duty.lunches || []) {
        const at = Number(lunch && lunch.atMinute);
        const minutes = Number(lunch && lunch.minutes);
        if (Number.isFinite(at) && Number.isFinite(minutes)) add('meal', at, at + minutes);
    }
    for (const brk of duty.breaks || []) {
        if (!brk || brk.kind === 'lunch') continue;
        const at = Number(brk.atMinute);
        const minutes = Number(brk.minutes);
        if (Number.isFinite(at) && Number.isFinite(minutes)) add('break', at, at + minutes);
    }
    for (const rest of duty.rests || []) {
        const at = Number(rest && rest.atMinute);
        const minutes = Number(rest && rest.minutes);
        if (!Number.isFinite(at) || !Number.isFinite(minutes) || minutes <= 0) continue;
        // A shift-cut is the planner's own repair inside one shift, not a declared split shift.
        add(rest && rest.kind === 'shift-cut' ? 'break' : 'splitShiftBreak', at, at + minutes);
    }

    // The planner's own stands, plus the ones the planner typed in the bar. A stand the planner
    // stored as `split` is the split-shift break the validator judges; `lunch` is a meal, and any
    // other kind is a break. This is what makes the panel's verdict follow a hand edit.
    for (const stand of options.stands || []) {
        const at = Number(stand && stand.atMinute);
        const minutes = Number(stand && stand.minutes);
        if (!Number.isFinite(at) || !Number.isFinite(minutes) || minutes <= 0) continue;
        const kind = stand.kind === 'split' ? 'splitShiftBreak'
            : stand.kind === 'lunch' ? 'meal'
                : 'break';
        add(kind, at, at + minutes);
    }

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

    return {
        id,
        segments: merged.map(piece => ({
            kind: piece.kind,
            start: minutesToIso(piece.start),
            end: minutesToIso(piece.end)
        }))
    };
}

/** One duty, judged. Returns the validator result and the shift that was judged. */
export function validateDuty(duty, options = {}) {
    const rules = options.rules && options.rules.maxShiftMinutes
        ? options.rules
        : shiftRulesFromDutyRules(options.legacyRules || {});
    const shift = mapLegacyToShift(duty, options);
    const peaks = Array.isArray(options.peakPeriods) ? options.peakPeriods : [];
    const day = peaks.length ? { shift, context: { peakPeriods: peaks } } : { shift };
    return { shift, result: validateShift(day, rules) };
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
