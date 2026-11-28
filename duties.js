// duties.js вЂ” which bus works which run, and whether a driver can legally drive it.
//
// 2.5.0 asks two questions nothing else in the model answers: which VEHICLE works which run of a
// route, and whether that work can be given to a DRIVER without breaking a limit. Nothing here
// touches demand. A run's times come from the route's own travel profile (routeProfile.js), its own
// standing time (stopDwell.js) and its own departures (serviceSchedule.js); the limits that make work
// legal come from the caller, never from a constant buried in this file.
//
// THREE LAYERS, ONE DIRECTION:
//
//   buildRuns()      every departure -> a run: start stop, end stop, start minute, end minute.
//   assignBlocks()   runs -> blocks, by interval chaining: a run joins a block only when it starts
//                    where that block's bus is standing and the gap covers the turnaround.
//   buildDuties()    blocks -> duties (driver shifts): consecutive blocks are welded into one shift
//                    while the shift rules allow it (rest, max shift, max daily driving, a relief
//                    stop only when the bus changes), and the shift is judged on its own timeline.
//
// A BLOCK IS A VEHICLE STINT; A DUTY IS A DRIVER SHIFT. One bus may work several blocks in a day and
// one driver may stay with it across them; `vehicles` in the report counts distinct physical buses,
// `blocks` the stints and `drivers` the duties. The block limit therefore bounds a stint, not a
// shift: a shift is bounded by maxShiftMin and its own driving/lunch clocks.
//
// THE ONE-WAY RULE (owner). A run that ends somewhere other than where it started cannot hand the bus
// to anything else вЂ” the bus disappears when the run ends. So every one-directional run is a
// STANDALONE block, and a route whose stop list closes back on its start is the only case in which runs
// chain into one vehicle's day of work. This is deliberately NOT "minimum fleet": busKinematics.routeFleet()
// already answers the peak-overlap question, and a second fleet count is the duplicate this project
// keeps having to delete.
//
// THE THREE TIMES, because they are easy to confuse:
//   startMinute        departure from the run's first stop.
//   endMinute          arrival at the run's last stop, including any standing the run pays for at end
//                      stops strictly INSIDE it (an AвЂ“BвЂ“A run stands at B before it returns).
//   turnaroundMinutes  standing at the stop the run ENDS at вЂ” the pause before this bus could leave
//                      again. It is NOT inside endMinute; assignBlocks() requires it as part of the gap.
// All three come from stopDwell.routeDwell(), so a route with no marked end stops stands nowhere and
// has a turnaround of zero. No minutes are invented to fill a gap.
//
// BREAKS AND RELIEF, and where the model forces or refuses instead of assuming:
//   * CONTINUOUS DRIVING is the clock a SHORT stand does not stop: only a stand of at least
//     `specialBreakMin` resets it. After `maxContinuousDrivingMin` the driver needs that special
//     break before more driving; the engine uses the stand the timetable already gives and names the
//     minutes still owed when there is none. A lunch is never relabelled as this break.
//   * A LUNCH is required once the shift passes `lunchThresholdMin`, and a SECOND once it passes
//     `secondLunchAfterMin`. The scheduler CHOOSES a stand the timetable gives and clamps its length
//     into `lunchMinMin`..`lunchMaxMin`; when no stand can be the lunch, the owed minutes are said.
//   * R12 вЂ” a driver change needs a relief stand: the incoming driver is on duty at the stop for at
//     least `reliefStandMin`, which is 10 minutes when nobody has typed one (a DEFAULT, and the report
//     says so). The bus is never retimed, so the stand lands in the DRIVER's day, not in the timetable.
//   * A driver change is needed only when the next block is a DIFFERENT BUS, and may only be placed at
//     a stop listed in `reliefStops` (any stop of the route can be nominated). An empty list means no
//     relief point has been declared, so a shift that needs one is REFUSED with that reason, in minutes,
//     rather than inventing a handover at a stop nobody nominated.
//
// THE RULES AS THE OWNER RESTATED THEM (2026-02-20 вЂ” these REPLACE the driving/spread pair and the
// block/duty/gap split, which described limits the department never had):
//
//   * MAX SHIFT bounds one shift, first on-duty minute to last arrival: 600 min. A 720-min (12-hour
//     urban) shift exists ONLY where the workspace has opted in with `allow12hUrban`; a workspace
//     that has not opted in can never be given one, and the report says which ceiling is in force.
//   * MAX CONTINUOUS DRIVING is 270 min. It resets at a REAL break вЂ” a stand of at least
//     `specialBreakMin` (45) minutes вЂ” and a shorter stand does NOT stop it. After 270 min the driver
//     needs the 45-min special break before more driving.
//   * MAX DAILY DRIVING is 540 min: the total driving inside one shift, whatever the breaks and
//     however the shift is split. Breaks do not reduce it.
//   * MAX REST BETWEEN PARTS is 180 min: a shift may be split, but a longer gap between its parts is
//     TWO duties, not one shift. The engine reports two duties rather than silently joining them.
//   * LUNCH: a shift longer than `lunchThresholdMin` (240) needs a lunch of `lunchMinMin`-`lunchMaxMin`
//     (30-120) minutes, and a shift longer than `secondLunchAfterMin` (480) needs a SECOND lunch. The
//     duration is CHOSEN inside the range from a stand the timetable already gives, and the lunch is
//     reported as a lunch вЂ” never relabelled as the special break.
//   * MAX BLOCK (180) is a separate VEHICLE boundary rule and has not moved: it cuts a bus's stint,
//     not a driver's shift. A driver who stays with the same bus carries on into the next block, and
//     the shift rules above decide how long that day may run.
//   * TWO SELECTORS, and they are not the same thing (owner): RELIEF STOPS are where a DRIVER may
//     change buses, while BLOCK BOUNDARY stops are where a stint may start or finish. A driver who
//     stays with the same bus needs no relief stop at all.
//
// Every number is a SETTING: it is applied by normalizeRules(), printed with its verdict by
// dutyRuleTable(), and -- from schema 20 -- SAVED in the workspace's dutyRules block, so the planner
// can change it and find it again after a reload. The panel prints the value the engine resolved.
//
//     { maxShiftMin: 600, allow12hUrban: false, maxContinuousDrivingMin: 270, specialBreakMin: 45,
//       maxDailyDrivingMin: 540, maxRestBetweenPartsMin: 180, lunchThresholdMin: 240,
//       lunchMinMin: 30, lunchMaxMin: 120, secondLunchAfterMin: 480,
//       maxBlockMin: 180, reliefStops: [], blockStops: [], reliefStandMin: null }
//
// `maxDutyMin`, `breakMin`, `breakAfterMin` and `maxGapMin` are RETIRED and, from schema 20, NOT
// STORED. They were carried through v17-v19 to keep an old payload's byte shape, but nothing has
// applied them since the owner restated the rule set, and a persisted key that no surface prints and
// no engine reads is a key that lies about being a rule. workspaceMigrations.normalizeDutyRules()
// writes the ten settings above and DROPS these four, so a v19 payload loses them on load (said out
// loud in the migration comment, not hidden). normalizeRules() still tolerates them in a raw object
// and echoes them, so an old in-memory block or a harness fixture cannot throw; nothing applies them.
//
// `turnaroundMin` is the one OPTIONAL key: when it is absent, the turnaround is the route's own
// end-stop standing time, which is what the department already enters in Route service. Setting it
// overrides that figure for every run, and the report says which source was used.
//
// API
//   DEFAULT_DUTY_RULES
//        The uncalibrated defaults. Frozen; normalizeRules() copies.
//   normalizeRules(raw) -> the applied rules, defaults filled in, junk dropped. Never throws.
//        Fields: maxShiftMin, allow12hUrban, maxContinuousDrivingMin, specialBreakMin,
//        maxDailyDrivingMin, maxRestBetweenPartsMin, lunchThresholdMin, lunchMinMin, lunchMaxMin,
//        secondLunchAfterMin, maxBlockMin, reliefStops, blockStops, reliefStandMin, turnaroundMin.
//        TOLERATED but NOT applied and NOT stored since schema 20: maxDutyMin, breakMin,
//        breakAfterMin, maxGapMin. `allow12hUrban` also accepts the owner's `allow_12h_urban`
//        spelling, and a shift limit above the ceiling is clamped to it (600, or 720 when the
//        opt-in is on). The lunch window is clamped into LUNCH_RANGE (30-120) with min <= max.
//   dutyRuleTable(raw) -> { rules, rows: [{ key, label, unit, value, default, what, verdict }] }
//        The ONE reader of the settings: the values are normalizeRules()' output, and each row's
//        `verdict` says what the engine does with that number in the workspace at hand (so the
//        12-hour opt-in and a clamped shift limit are stated, never implied).
//   reliefStand(rules) -> { minutes, defaulted, typed }
//        The relief stand in force. 10 minutes when nothing is typed вЂ” a DEFAULT, and `defaulted`
//        is what every surface prints beside the figure so it can never read as a measurement.
//   buildRuns(route, service, { window, dayTypeId })
//        -> { runs, travelMinutes, standingMinutes, turnaroundMinutes, cycleMinutes, window,
//             serviceSource, departuresPerDay, reason }
//        Each run also carries `stopTimes` (when the bus reaches every stop of the list, with the
//        standing it pays for there) and `legMinutes`, so a duty can be handed over BETWEEN two
//        stops of a run instead of only at its ends (R12).
//        One run per departure. `service` may be a bare service spec or the route's stored
//        { base, byDayType } wrapper (omitted entirely it is read from route.service). `window` is
//        { startMin, lengthMin } (or { startMin, endMin }); a run must START inside it. `reason` is
//        non-null only when no runs could be built, and then `runs` is empty.
//   assignBlocks(runs, rules) -> blocks
//        [{ id, busId, runs, startStopId, endStopId, startMinute, endMinute, driveMinutes,
//           standingMinutes, turnaroundMinutes, spreadMinutes }]
//        Every run belongs to exactly one block. Stable order by start minute. The block limit is a
//        VEHICLE blueprint: one bus may work several blocks, and a driver may stay with it across
//        them, which is what buildDuties() now does.
//   buildDuties(blocks, rules, options) -> { duties, violations, verdict: { ok, reasons, notes } }
//        duties: [{ id, block, blockIds, busIds, runIds, parts, rests, timeline, startStopId,
//                   endStopId, startMinute, endMinute, drivingMin, longestStintMin,
//                   longestContinuousMin, spanMin, spreadMin, paidMin, lunches, lunchRequired,
//                   lunchMinutes, lunchOwed, breaks, breakMinutes, breakOwed, handoverMin,
//                   handover, gapMin, restMin, split, forcedWaitMin }]
//        A duty is a list of PARTS, not of runs: one run appears once, unless a driver change was
//        placed inside it, and then its two halves belong to two duties. `lunches` are the chosen
//        lunch stands; `breaks` entries carry `kind: 'lunch' | 'special'`, so a lunch is never
//        relabelled as the special break. `verdict.notes` carries what the engine did that a planner
//        has to know even when nothing is illegal (a lunch chosen, a gap that is two duties), and
//        `verdict.reasons` what is illegal, in minutes.
//        violations: [{ reason, block, duty }]
//   dutyReport(route, service, rules, { window, dayTypeId })
//        -> { ok, runs, blocks, duties, vehicles, drivers, paidHours, drivenHours, violations,
//             rules, ruleTable, reliefStand, longestContinuousMin, longestStintMin, longestShiftMin,
//             lunchCount, lunchMinutes, forcedWaitMin, turnaroundMinutes, window, verdict, provenance }
//
//
// PURE: reads the workspace only through the modules that already own it (routeProfile.js reads the
// stop database and the link times), writes nothing, and calls no clock or random source. The same
// input always produces the same report, and the same report always lists the same runs in the same
// order.

import { state } from './state.js';
import { resolveService } from './operatingModel.js';
import { expandDepartures } from './serviceSchedule.js';
import { buildRouteProfile } from './routeProfile.js';
import { routeDwell } from './stopDwell.js';

export const DEFAULT_DUTY_RULES = Object.freeze({
    // THE OWNER'S SHIFT RULE SET (2026-02-20). Every number is a SETTING: it is applied by
    // normalizeRules() and printed, with its verdict, by dutyRuleTable(). 180 is the owner's block
    // figure; the others are the figures the owner restated, labelled uncalibrated until the
    // department supplies its own.
    maxShiftMin: 600,
    allow12hUrban: false,
    maxContinuousDrivingMin: 270,
    specialBreakMin: 45,
    maxDailyDrivingMin: 540,
    maxRestBetweenPartsMin: 180,
    lunchThresholdMin: 240,
    lunchMinMin: 30,
    lunchMaxMin: 120,
    secondLunchAfterMin: 480,
    // The block boundary rule is SEPARATE and still the owner's: it cuts a vehicle's stint, not a
    // driver's shift.
    maxBlockMin: 180,
    // Relief stops are where a DRIVER may change buses; block boundary stops may be any stop. Two
    // lists, two meanings.
    reliefStops: Object.freeze([]),
    blockStops: Object.freeze([]),
    reliefStandMin: null,
    // RETIRED, and NO LONGER PERSISTED (schema 19 carried them; schema 20 drops them). normalizeRules()
    // still fills them so the returned shape stays total for a caller that hands in an old in-memory
    // block, but nothing applies them and normalizeDutyRules() does not write them out.
    maxDutyMin: 600,
    breakMin: 30,
    breakAfterMin: 240,
    maxGapMin: null
});

// The two shift ceilings. 600 is the default and the ONLY ceiling until a workspace opts in to the
// 12-hour urban shift; 720 is reachable only through `allow12hUrban`.
export const MAX_SHIFT_MIN = DEFAULT_DUTY_RULES.maxShiftMin;
export const MAX_SHIFT_12H_MIN = 720;

// The lunch window's legal range: a lunch is 30-120 minutes. normalizeRules() clamps into it and the
// editor refuses a figure outside it, so the range is enforced ONCE, in the engine's normaliser,
// instead of being trusted to whichever surface last wrote the block. Clamped rather than refused
// here for the same reason the shift ceiling is: a payload that cannot be read must still load, and
// the verdict text says a figure was moved.
export const LUNCH_RANGE = Object.freeze({ min: 30, max: 120 });

// R12's placeholder for the relief stand. It is a LABEL as much as a number: the department has
// entered no relief stand, so the engine uses 10 minutes and every surface says it is a default.
export const DEFAULT_RELIEF_STAND_MIN = 10;

// How much of a duty's spread is paid. The engine has no pay rules from the department, so it reports
// the one figure it can derive: first departure to last arrival, breaks included. Stated in the
// report's provenance rather than left for a reader to guess.
export const PAID_TIME_BASIS = 'duty spread (first departure to last arrival), breaks included';

function asMinutes(value, fallback, min) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < min) return fallback;
    return n;
}

// Keep a number inside a legal range. Used for the lunch window, whose ends are both bounded.
function clampBetween(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/**
 * A rule whose legal value includes "unset". Absent, null, an empty string and junk all come back
 * as `null`; a real number (>= min) comes back as itself. Used by maxGapMin and reliefStandMin,
 * the two v18 slots, so neither can acquire a number nobody typed.
 */
function optionalMinutes(value, min) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min) return null;
    return n;
}

/**
 * The applied rules: defaults filled in, junk dropped, relief stops deduped.
 * Every field returned here appears in dutyReport().rules, so a verdict can always be read against
 * the numbers that produced it.
 */
export function normalizeRules(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const allow12hUrban = src.allow12hUrban === true || src.allow_12h_urban === true;
    const shiftCeiling = allow12hUrban ? MAX_SHIFT_12H_MIN : MAX_SHIFT_MIN;
    const rules = {
        // The owner's shift limits. The shift ceiling is the only number that depends on another
        // setting: 720 is reachable only with the opt-in, and a larger ask is clamped rather than
        // silently applied.
        maxShiftMin: Math.min(asMinutes(src.maxShiftMin, shiftCeiling, 1), shiftCeiling),
        allow12hUrban,
        maxContinuousDrivingMin: asMinutes(src.maxContinuousDrivingMin, DEFAULT_DUTY_RULES.maxContinuousDrivingMin, 1),
        specialBreakMin: asMinutes(src.specialBreakMin, DEFAULT_DUTY_RULES.specialBreakMin, 1),
        maxDailyDrivingMin: asMinutes(src.maxDailyDrivingMin, DEFAULT_DUTY_RULES.maxDailyDrivingMin, 1),
        maxRestBetweenPartsMin: asMinutes(src.maxRestBetweenPartsMin, DEFAULT_DUTY_RULES.maxRestBetweenPartsMin, 0),
        lunchThresholdMin: asMinutes(src.lunchThresholdMin, DEFAULT_DUTY_RULES.lunchThresholdMin, 0),
        // The lunch window is the ONE setting with BOTH ends bounded: 30-120 minutes (LUNCH_RANGE).
        // Clamped here, like the shift ceiling, so no loader can carry a lunch the department's rule
        // set does not contain.
        lunchMinMin: clampBetween(asMinutes(src.lunchMinMin, DEFAULT_DUTY_RULES.lunchMinMin, 1), LUNCH_RANGE.min, LUNCH_RANGE.max),
        // Filled below, because the max may never be below the min: a range that cannot contain a
        // lunch is not a range, and swapping one of the two silently would apply a figure nobody
        // typed.
        lunchMaxMin: DEFAULT_DUTY_RULES.lunchMaxMin,
        secondLunchAfterMin: asMinutes(src.secondLunchAfterMin, DEFAULT_DUTY_RULES.secondLunchAfterMin, 0),
        // The block boundary rule is unchanged and independent of the shift rules.
        maxBlockMin: asMinutes(src.maxBlockMin, DEFAULT_DUTY_RULES.maxBlockMin, 1),
        reliefStops: [],
        blockStops: [],
        // `null` = "the route's own end-stop standing time", the only rule whose default is a
        // reference rather than a number.
        reliefStandMin: optionalMinutes(src.reliefStandMin, 0),
        turnaroundMin: null,
        // RETIRED, TOLERATED, NOT APPLIED (schema 20 does not store them): a raw object that still
        // carries them does not crash and keeps its own figures, because an old in-memory block or a
        // harness fixture may. Nothing reads them and normalizeDutyRules() drops them.
        maxDutyMin: asMinutes(src.maxDutyMin, DEFAULT_DUTY_RULES.maxDutyMin, 1),
        breakMin: asMinutes(src.breakMin, DEFAULT_DUTY_RULES.breakMin, 0),
        breakAfterMin: asMinutes(src.breakAfterMin, DEFAULT_DUTY_RULES.breakAfterMin, 0),
        maxGapMin: optionalMinutes(src.maxGapMin, 0)
    };
    rules.lunchMaxMin = clampBetween(
        Math.max(rules.lunchMinMin,
            asMinutes(src.lunchMaxMin, DEFAULT_DUTY_RULES.lunchMaxMin, rules.lunchMinMin)),
        rules.lunchMinMin, LUNCH_RANGE.max);
    // Two lists, deduped the same way and never merged: a relief stop is where a DRIVER changes, a
    // block boundary is where one driver's stint can start or finish. A stop may be both, and the
    // editor shows the two selectors separately so that stays visible.
    for (const [key, target] of [['reliefStops', rules.reliefStops], ['blockStops', rules.blockStops]]) {
        if (!Array.isArray(src[key])) continue;
        for (const raw of src[key]) {
            const id = typeof raw === 'string' ? raw.trim() : '';
            if (id && !target.includes(id)) target.push(id);
        }
    }
    if (src.turnaroundMin !== null && src.turnaroundMin !== undefined && src.turnaroundMin !== '') {
        const turnaround = Number(src.turnaroundMin);
        if (Number.isFinite(turnaround) && turnaround >= 0) rules.turnaroundMin = turnaround;
    }
    return rules;
}

/**
 * The owner's rule table, in reading order. This is the ONE list of settings; dutyRuleTable()
 * resolves each row's value from normalizeRules() and asks the row's own verdict() what the engine
 * does with it. Nothing may print a limit from anywhere else: a table built here cannot show a
 * number the engine does not apply, and the engine cannot apply a number that is not here.
 */
export const DUTY_RULE_SETTINGS = Object.freeze([
    {
        key: 'maxShiftMin', label: 'Max shift', unit: 'min', floor: 1,
        what: 'the longest a duty (one driver shift) may run, first on-duty minute to last arrival',
        verdict: (rules, raw) => {
            if (rules.allow12hUrban) {
                return rules.maxShiftMin + ' min - 12-hour urban shifts are opted in (allow_12h_urban is on), so a shift may run up to ' + MAX_SHIFT_12H_MIN + '.';
            }
            const asked = Number(raw && raw.maxShiftMin);
            const clamped = Number.isFinite(asked) && asked > MAX_SHIFT_MIN
                ? ' A ' + asked + '-min ask was reduced to ' + rules.maxShiftMin + ': allow_12h_urban is off.'
                : '';
            return rules.maxShiftMin + ' min - 12-hour (' + MAX_SHIFT_12H_MIN + '-min) urban shifts are NOT opted in, so no duty in this workspace can exceed ' + MAX_SHIFT_MIN + ' min.' + clamped;
        }
    },
    {
        key: 'allow12hUrban', label: '12-hour urban shift', unit: 'opt-in', floor: 0,
        what: 'the opt-in for the 720-min urban shift; off unless a workspace turns it on',
        verdict: (rules) => rules.allow12hUrban
            ? 'on - a shift may run up to ' + MAX_SHIFT_12H_MIN + ' min.'
            : 'off - the ceiling is ' + MAX_SHIFT_MIN + ' min and the engine never produces a ' + MAX_SHIFT_12H_MIN + '-min shift.'
    },
    {
        key: 'maxContinuousDrivingMin', label: 'Max continuous driving', unit: 'min', floor: 1,
        what: 'driving since the last real break; a stand shorter than the special break keeps the clock running',
        verdict: (rules) => rules.maxContinuousDrivingMin + ' min, then the ' + rules.specialBreakMin + '-min special break is owed before more driving.'
    },
    {
        key: 'specialBreakMin', label: 'Special break', unit: 'min', floor: 1,
        what: 'the real break that resets the continuous-driving clock',
        verdict: (rules) => rules.specialBreakMin + ' min - a stand of at least this long resets the continuous-driving clock; a shorter stand does not.'
    },
    {
        key: 'maxDailyDrivingMin', label: 'Max daily driving', unit: 'min', floor: 1,
        what: 'total driving inside one shift, whatever the breaks',
        verdict: (rules) => rules.maxDailyDrivingMin + ' min of driving inside one shift, whatever the breaks; splitting the day does not reduce the total.'
    },
    {
        key: 'maxRestBetweenPartsMin', label: 'Max rest between parts', unit: 'min', floor: 0,
        what: 'the longest rest that may sit between two parts of one shift; longer is two duties',
        verdict: (rules) => rules.maxRestBetweenPartsMin + ' min - a longer gap between parts is not one shift, so the engine reports two duties instead of joining them.'
    },
    {
        key: 'lunchThresholdMin', label: 'Lunch threshold', unit: 'min', floor: 0,
        what: 'a shift longer than this needs a lunch',
        verdict: (rules) => 'a shift longer than ' + rules.lunchThresholdMin + ' min needs a lunch.'
    },
    {
        key: 'lunchMinMin', label: 'Lunch minimum', unit: 'min', floor: 1,
        what: 'the shortest lunch the scheduler may choose (a lunch is 30-120 min)',
        verdict: (rules, raw) => {
            const asked = Number(raw && raw.lunchMinMin);
            const raised = Number.isFinite(asked) && asked < LUNCH_RANGE.min
                ? ' A ' + asked + '-min ask was raised to ' + LUNCH_RANGE.min + ': a lunch is ' + LUNCH_RANGE.min + '-' + LUNCH_RANGE.max + ' min.'
                : '';
            return rules.lunchMinMin + ' min is the shortest lunch; the scheduler chooses inside ' + rules.lunchMinMin + '-' + rules.lunchMaxMin + ' min from a stand the timetable gives.' + raised;
        }
    },
    {
        key: 'lunchMaxMin', label: 'Lunch maximum', unit: 'min', floor: 1,
        what: 'the longest lunch the scheduler may choose (a lunch is 30-120 min)',
        verdict: (rules, raw) => {
            const asked = Number(raw && raw.lunchMaxMin);
            const reduced = Number.isFinite(asked) && asked > LUNCH_RANGE.max
                ? ' A ' + asked + '-min ask was reduced to ' + LUNCH_RANGE.max + ': a lunch is ' + LUNCH_RANGE.min + '-' + LUNCH_RANGE.max + ' min.'
                : '';
            return rules.lunchMaxMin + ' min is the longest lunch, and a stand longer than that is still a ' + rules.lunchMaxMin + '-min lunch.' + reduced;
        }
    },
    {
        key: 'secondLunchAfterMin', label: 'Second lunch after', unit: 'min', floor: 0,
        what: 'a shift longer than this needs a second lunch',
        verdict: (rules) => 'a shift longer than ' + rules.secondLunchAfterMin + ' min needs a second lunch, from a different stand.'
    },
    {
        key: 'maxBlockMin', label: 'Max block', unit: 'min', floor: 1,
        what: 'the block boundary rule: the longest stint of work a bus is planned as',
        verdict: (rules) => rules.maxBlockMin + ' min - the block boundary rule, unchanged: it cuts a VEHICLE stint; a driver who stays with the bus carries on into the next block.'
    }
]);

/**
 * Resolve the settings into the table every reader prints: the applied values, their defaults, and
 * each setting's verdict in this workspace. `rows` is derived from DUTY_RULE_SETTINGS, so the panel
 * cannot drift from the engine.
 */
export function dutyRuleTable(raw = DEFAULT_DUTY_RULES) {
    const source = (raw && typeof raw === 'object') ? raw : {};
    const rules = normalizeRules(source);
    return {
        rules,
        rows: DUTY_RULE_SETTINGS.map(setting => ({
            key: setting.key,
            label: setting.label,
            unit: setting.unit,
            value: rules[setting.key],
            default: DEFAULT_DUTY_RULES[setting.key],
            what: setting.what,
            verdict: setting.verdict(rules, source)
        }))
    };
}

/**
 * The relief stand in force (R12). A driver change takes time: the incoming driver has to be at the
 * stop before the bus is. Nothing in the workspace says how long that is until somebody types it, so
 * the engine falls back to 10 minutes and marks the figure as a DEFAULT вЂ” a placeholder is still a
 * number, and a number that starts being quoted as a measurement is how 270/600/30/240 became
 * "the department's limits" in the first place.
 */
export function reliefStand(rules = DEFAULT_DUTY_RULES) {
    const limits = normalizeRules(rules);
    const typed = limits.reliefStandMin;
    return {
        minutes: typed == null ? DEFAULT_RELIEF_STAND_MIN : typed,
        defaulted: typed == null,
        typed: typed == null ? null : typed
    };
}

// в”Ђв”Ђ Runs в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

function normalizeWindow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const startMin = Number(raw.startMin);
    if (!Number.isFinite(startMin)) return null;
    const lengthMin = Number(raw.lengthMin);
    if (Number.isFinite(lengthMin) && lengthMin > 0) {
        return { startMin, endMin: startMin + lengthMin, lengthMin };
    }
    const endMin = Number(raw.endMin);
    if (Number.isFinite(endMin) && endMin > startMin) {
        return { startMin, endMin, lengthMin: endMin - startMin };
    }
    return null;
}

/**
 * Standing paid INSIDE one run: the pauses at end stops strictly between the first and the last stop.
 *
 * The same rule as routeCapacity.stopClockOffsets(), which aligns the run's clock with the solver's
 * legs: the stop a run departs from is stood at BEFORE the departure and the stop it arrives at is
 * stood at AFTER the arrival, so neither moves a time inside the run. A stop visited twice (AвЂ“BвЂ“A
 * closes on A) contributes one pause, because routeDwell() gives every end stop exactly one pause per
 * run by the owner's rule.
 */
function standingInsideRun(route, refs) {
    const rows = routeDwell(route).rows;
    const pause = new Map();
    for (const row of rows) {
        if (row.appliedCount > 0 && Number.isFinite(row.minutes) && row.minutes > 0) pause.set(row.stopId, row.minutes);
    }
    if (!pause.size) return 0;
    const last = refs.length - 1;
    const used = new Set();
    let total = 0;
    refs.forEach((ref, index) => {
        const id = ref && ref.id;
        if (!id || index === 0 || index === last) return;
        if (!ref.isEndStop || used.has(id) || !pause.has(id)) return;
        used.add(id);
        total += pause.get(id);
    });
    return total;
}

/**
 * The pause at the stop a run ends at: how long the bus stands there before it could leave again.
 * Zero when that stop is not marked as an end stop, because routeDwell() then says the route stands
 * nowhere вЂ” the model does not invent a turnaround the planner did not describe.
 */
function turnaroundFor(route, refs) {
    const lastId = refs.length ? (refs[refs.length - 1] || {}).id : null;
    if (!lastId) return 0;
    const row = routeDwell(route).rows.find(r => r.stopId === lastId);
    if (!row || !(row.appliedCount > 0) || !(row.minutes > 0)) return 0;
    return row.minutes;
}

function emptyRuns(reason, window) {
    return {
        runs: [],
        travelMinutes: null,
        standingMinutes: null,
        turnaroundMinutes: null,
        cycleMinutes: null,
        window,
        serviceSource: null,
        departuresPerDay: 0,
        reason
    };
}

/**
 * One run per departure, timed from the route's own profile and standing time.
 *
 * Pure: `route` and `service` are read, `state` is never written. A route that cannot be timed, or a
 * service that resolves to no departures, returns `runs: []` and a `reason` a planner can act on вЂ”
 * never a run with invented times.
 */
export function buildRuns(route, service, options = {}) {
    const window = normalizeWindow(options.window);
    if (!route || typeof route !== 'object') return emptyRuns('no route given, so there are no runs', window);

    const refs = Array.isArray(route.stopRefs) ? route.stopRefs.filter(ref => ref && ref.id) : [];
    if (refs.length < 2) return emptyRuns('this route has fewer than two stops, so a run has nowhere to go', window);

    const profile = buildRouteProfile(route);
    const travelMinutes = Number(profile.path && profile.path.totalMinutes);
    if (!Number.isFinite(travelMinutes) || !(travelMinutes > 0)) {
        return emptyRuns('this route has no drivable path, so its runs have no travel time', window);
    }

    const dwell = routeDwell(route);
    const cycleMinutes = travelMinutes + dwell.totalMinutes;

    // The service may be the bare spec or the route's stored { base, byDayType } wrapper. Resolving
    // through the one resolver the rest of the app uses stops a wrapper from being normalised as if it
    // were a headway spec вЂ” which would invent departures the route never described.
    const rawService = (service && typeof service === 'object') ? service : route.service;
    const dayTypeId = options.dayTypeId || state.activeDayTypeId;
    const resolved = resolveService({ service: rawService }, dayTypeId);
    if (!resolved.spec) {
        const on = dayTypeId ? ` on day type "${dayTypeId}"` : '';
        return emptyRuns(`no service is described for this route${on}, so it has no runs`, window);
    }

    const expanded = expandDepartures(resolved.spec, { cycleMinutes });
    if (expanded.needsCycle) return emptyRuns('fleet-derived service needs a cycle, and this route has none yet', window);

    const departures = expanded.out.filter(minute => !window || (minute >= window.startMin && minute < window.endMin));
    if (!departures.length) {
        return emptyRuns(window ? 'this route has no departure inside the window' : 'this service expands to no departures', window);
    }

    const standingMinutes = standingInsideRun(route, refs);
    const turnaroundMinutes = turnaroundFor(route, refs);
    const startStopId = refs[0].id;
    const endStopId = refs[refs.length - 1].id;

    // WHERE the bus is at every stop of the list. The standing that a run pays for inside itself is
    // the same one standingInsideRun() counts (one pause per end stop, never at the first or last
    // stop of the list), so the last entry's minute is exactly the endMinute below вЂ” and a driver
    // change can be placed at any stop in between with the times the plan already implies.
    const pauseByIndex = new Map();
    const seenPause = new Set();
    const lastIndex = refs.length - 1;
    for (let i = 1; i < lastIndex; i++) {
        const ref = refs[i];
        if (!ref || !ref.isEndStop || seenPause.has(ref.id)) continue;
        const row = dwell.rows.find(r => r.stopId === ref.id);
        if (!row || !(row.appliedCount > 0) || !(row.minutes > 0)) continue;
        seenPause.add(ref.id);
        pauseByIndex.set(i, row.minutes);
    }
    const legMinutes = profile.links.map(link => Number(link.minutes) || 0);

    const timelineFor = (departureMinute) => {
        let minute = departureMinute;
        const times = [{ index: 0, stopId: refs[0].id, arriveMinute: minute, dwellMin: 0, departMinute: minute }];
        for (let i = 1; i < refs.length; i++) {
            minute += legMinutes[i - 1] || 0;
            const dwellMin = pauseByIndex.get(i) || 0;
            times.push({
                index: i,
                stopId: refs[i].id,
                arriveMinute: minute,
                dwellMin,
                departMinute: minute + dwellMin
            });
            minute += dwellMin;
        }
        return times;
    };

    const runs = departures.map((departureMinute, index) => ({
        id: `R${index + 1}`,
        startStopId,
        endStopId,
        startMinute: departureMinute,
        // The bus reaches the last stop after the whole path and after standing at any end stop
        // inside it. It does not include the stand at the last stop: that is turnaroundMinutes.
        endMinute: departureMinute + travelMinutes + standingMinutes,
        driveMinutes: travelMinutes,
        standingMinutes,
        turnaroundMinutes,
        stopTimes: timelineFor(departureMinute),
        legMinutes
    }));

    return {
        runs,
        travelMinutes,
        standingMinutes,
        turnaroundMinutes,
        cycleMinutes,
        window,
        serviceSource: resolved.source,
        departuresPerDay: expanded.out.length,
        reason: null
    };
}

// в”Ђв”Ђ Blocks в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

function compareIds(a, b) {
    const left = String(a == null ? '' : a);
    const right = String(b == null ? '' : b);
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

function runOrder(a, b) {
    return (a.startMinute - b.startMinute)
        || (a.endMinute - b.endMinute)
        || compareIds(a.id, b.id);
}

/**
 * Interval chaining: runs -> blocks (one block per STINT of a vehicle's work).
 *
 * A run joins the block whose bus is standing at exactly the stop the run starts from, provided the
 * bus has finished its turnaround by then AND the block would still be within `maxBlockMin`. Among
 * the blocks waiting there, the one that became free LAST is used (tightest fit), which keeps a
 * block compact instead of letting an early bus idle all day. Nothing else joins runs: two
 * departures from the same stop are not one bus's work unless the first one came back вЂ” and a
 * one-directional run never comes back, so it is a standalone block.
 *
 * The block limit is why one bus can be several blocks: at 180 minutes the chain stops and a new
 * block begins with the same vehicle standing there. A block is a DRIVER's stint, not the bus's
 * whole day; `vehicles` in the report still counts distinct buses, while `blocks` counts stints.
 *
 * Sorting inside the function makes the result independent of the order the caller supplied.
 */
export function assignBlocks(runs, rules = {}) {
    const limits = normalizeRules(rules);
    const sorted = (Array.isArray(runs) ? runs : [])
        .filter(run => run && Number.isFinite(run.startMinute) && Number.isFinite(run.endMinute))
        .slice()
        .sort(runOrder);

    const blocks = [];
    // The physical bus is a separate identity from the block: at the block limit the same bus starts
    // a new block, so `vehicles` (distinct buses) and `blocks` (driver stints) are different counts.
    let vehicleSequence = 0;
    const nextBusId = () => `V${++vehicleSequence}`;
    const waiting = new Map();   // stopId -> blocks whose bus is standing there
    const park = (block) => {
        if (!block.endStopId) return;
        if (!waiting.has(block.endStopId)) waiting.set(block.endStopId, []);
        waiting.get(block.endStopId).push(block);
    };
    const unpark = (block, stopId) => {
        const list = waiting.get(stopId);
        if (!list) return;
        const at = list.indexOf(block);
        if (at >= 0) list.splice(at, 1);
    };

    for (const run of sorted) {
        const turnaround = limits.turnaroundMin == null
            ? Math.max(0, Number(run.turnaroundMinutes) || 0)
            : limits.turnaroundMin;
        const candidates = run.startStopId ? (waiting.get(run.startStopId) || []) : [];

        let chosen = null;
        let limitBlock = null;
        for (const block of candidates) {
            if (block.endMinute + block.turnaroundMinutes > run.startMinute) continue;
            // The owner's block limit: a stint of work one driver takes at a stretch must not grow
            // past it. When it would, the same bus starts a NEW block instead of extending this one.
            if (run.endMinute - block.startMinute > limits.maxBlockMin) {
                if (!limitBlock || block.endMinute > limitBlock.endMinute) limitBlock = block;
                continue;
            }
            if (!chosen || block.endMinute > chosen.endMinute) chosen = block;
        }

        if (chosen) {
            unpark(chosen, chosen.endStopId);
            chosen.runs.push(run);
            chosen.endStopId = run.endStopId;
            chosen.endMinute = run.endMinute;
            chosen.turnaroundMinutes = turnaround;
            chosen.driveMinutes += run.driveMinutes;
            chosen.standingMinutes += run.standingMinutes + turnaround;
            chosen.spreadMinutes = chosen.endMinute - chosen.startMinute;
            park(chosen);
        } else {
            const block = {
                id: '',
                busId: limitBlock ? limitBlock.busId : nextBusId(),
                // A block that had to start here because the previous one hit the limit must start at
                // a boundary the planner listed. Recorded now, reported by buildDuties with an id.
                boundaryRefused: Boolean(limitBlock)
                    && limits.blockStops.length > 0
                    && !limits.blockStops.includes(run.startStopId),
                runs: [run],
                startStopId: run.startStopId,
                endStopId: run.endStopId,
                startMinute: run.startMinute,
                endMinute: run.endMinute,
                driveMinutes: run.driveMinutes,
                standingMinutes: run.standingMinutes + turnaround,
                turnaroundMinutes: turnaround,
                spreadMinutes: run.endMinute - run.startMinute
            };
            blocks.push(block);
            park(block);
        }
    }

    blocks.sort((a, b) => runOrder(a.runs[0], b.runs[0]));
    blocks.forEach((block, index) => {
        block.id = `B${index + 1}`;
        block.blockMinutes = Math.max(0, block.endMinute - block.startMinute);
    });
    return blocks;
}

// в”Ђв”Ђ Duties в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

function reliefNote(limits, label = (id) => id) {
    if (!limits.reliefStops.length) {
        return 'no relief point has been declared (rules.reliefStops is empty)';
    }
    return `the relief points are ${limits.reliefStops.map(id => label(id)).join(', ')}`;
}

function isReliefStop(stopId, limits) {
    return Boolean(stopId) && limits.reliefStops.includes(stopId);
}

/**
 * The driving inside one piece, split at the stands the bus actually makes.
 *
 * Every stop with a non-zero dwell is a stand: the bus is on the stand, so the max-driving stretch is
 * back to zero there. That is why a run is NOT one stretch of driving just because it is one part вЂ”
 * an AвЂ“BвЂ“CвЂ“BвЂ“A run that waits at C stands at C, and the longest stretch is the 20 minutes on
 * either side of it, not the 40 in total. The SHIFT judgement does not use this figure: it walks
 * `timeline`, where a stand shorter than the special break leaves the continuous clock running.
 */
function driveStretches(run, fromIndex, toIndex) {
    const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
    const legs = Array.isArray(run && run.legMinutes) ? run.legMinutes : [];
    const last = Math.min(Number.isFinite(toIndex) ? toIndex : times.length - 1, times.length - 1);
    let stretch = 0;
    let longestDrive = 0;
    for (let i = Math.max(0, fromIndex); i < last; i++) {
        const leg = Number(legs[i]) || 0;
        stretch += leg;
        longestDrive = Math.max(longestDrive, stretch);
        const next = times[i + 1];
        const dwell = Number(next && next.dwellMin) || 0;
        // A stand ends the max-driving stretch, however short it is.
        if (dwell > 0) stretch = 0;
    }
    return { longestDrive };
}

/**
 * One contiguous piece of a run, timed from the run's own stop list.
 *
 * A whole run is the normal case. A piece exists because R12 lets a block START or FINISH at any
 * stop of the route, so a driver change can be placed between two stops of a run: the driver who
 * arrives there ends, the one who takes over starts, and the run is not cut out of the timetable вЂ”
 * the bus keeps its own clock.
 */
function partOf(run, fromIndex, toIndex) {
    const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
    if (!times.length) {
        // A caller-supplied run with no timeline (a check, or an older caller): one stretch.
        const driveMinutes = Number(run.driveMinutes) || 0;
        return {
            id: run.id,
            runId: run.id,
            fromIndex: 0,
            toIndex: 0,
            fromStopId: run.startStopId,
            toStopId: run.endStopId,
            startMinute: run.startMinute,
            endMinute: run.endMinute,
            driveMinutes,
            longestDriveMin: driveMinutes,
            standBeforeMin: 0,
            timeline: [{ type: 'drive', minutes: driveMinutes, atMinute: run.startMinute, stopId: run.startStopId, toStopId: run.endStopId }]
        };
    }
    const from = times[fromIndex] || times[0];
    const to = times[toIndex] || times[times.length - 1];
    const legs = Array.isArray(run.legMinutes) ? run.legMinutes : [];
    let driveMinutes = 0;
    for (let i = fromIndex; i < toIndex; i++) driveMinutes += Number(legs[i]) || 0;
    const stretches = driveStretches(run, fromIndex, toIndex);
    // The piece as a sequence of drive/stand events, which is what the shift clock is judged on.
    // A stand at the piece's LAST stop is the turnaround that follows it, not part of it (endMinute
    // excludes it, exactly as the run model does), so it is not added here: the next part, or the
    // next block of the same bus, owns it.
    const timeline = [];
    for (let i = fromIndex; i < toIndex; i++) {
        const stop = times[i];
        const nextStop = times[i + 1];
        if (!stop || !nextStop) break;
        const leg = Number(legs[i]) || 0;
        timeline.push({ type: 'drive', minutes: leg, atMinute: stop.arriveMinute, stopId: stop.stopId, toStopId: nextStop.stopId });
        const dwell = Number(nextStop.dwellMin) || 0;
        if (i + 1 < toIndex && dwell > 0) {
            timeline.push({ type: 'stand', minutes: dwell, atMinute: nextStop.arriveMinute, stopId: nextStop.stopId });
        }
    }
    return {
        id: run.id,
        runId: run.id,
        fromIndex,
        toIndex,
        fromStopId: from.stopId,
        toStopId: to.stopId,
        startMinute: from.arriveMinute,
        endMinute: to.arriveMinute,
        driveMinutes,
        // The old per-piece audit figures stay (other callers and the old checks read them); the
        // shift judgement below uses `timeline`, not these, because it needs the stands themselves.
        longestDriveMin: stretches.longestDrive,
        // The bus's own stand at the stop this piece starts from, when the piece starts INSIDE a
        // run. A handover there happens during that stand, not after a run boundary.
        standBeforeMin: fromIndex > 0 ? (Number(from.dwellMin) || 0) : 0,
        timeline
    };
}

/**
 * The last stop inside a run at which the part before it can be cut and still stay inside the
 * block limit. A block may begin or finish at ANY stop the planner has listed in `blockStops` (an
 * empty list means "any stop", the v18 default); a relief stop is a different question and is not
 * consulted here. Returns the stop's index, or -1 when no legal boundary fits.
 */
function cutWithinBlock(run, fromIndex, lastIndex, limits) {
    const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
    const from = times[fromIndex];
    if (!from) return -1;
    let best = -1;
    for (let k = fromIndex + 1; k < lastIndex; k++) {
        const stop = times[k];
        if (!stop) continue;
        const elapsed = (Number(stop.arriveMinute) || 0) - (Number(from.arriveMinute) || 0);
        if (elapsed > limits.maxBlockMin) break;
        if (allowedBlockStop(stop.stopId, limits)) best = k;
    }
    return best;
}

// An empty `blockStops` list means every stop is a legal block boundary вЂ” the pre-v19 behaviour,
// kept so a workspace that has never opened the selector still plans. A relief stop is NOT implied:
// a driver change needs its own list, which is the whole point of the two selectors.
function allowedBlockStop(stopId, limits) {
    if (!stopId) return false;
    return limits.blockStops.length === 0 || limits.blockStops.includes(stopId);
}

/**
 * A block's runs as timed pieces, cut inside a run only when that run alone would pass the block
 * limit. Between runs no cut is needed: the run boundary already is a boundary.
 */
function blockPieces(block, limits) {
    const pieces = [];
    for (const run of block.runs) {
        const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
        const last = times.length ? times.length - 1 : 0;
        if (last <= 0) { pieces.push(partOf(run, 0, 0)); continue; }
        let from = 0;
        while (from < last) {
            const cut = cutWithinBlock(run, from, last, limits);
            const to = cut > from ? cut : last;
            pieces.push(partOf(run, from, to));
            from = to;
        }
    }
    return pieces;
}

/**
 * Blocks -> duties (driver shifts). A BLOCK is one vehicle's stint; a DUTY is one driver's shift, and
 * the two are no longer the same object: when the block limit cuts a bus's day, the driver who stays
 * with that bus carries on into the next block and the SHIFT rules decide how long the day may run.
 *
 * Consecutive duties are welded into one shift while:
 *   * the rest between the parts is no longer than `maxRestBetweenPartsMin` (180) - a longer gap is
 *     TWO duties, and the report says so instead of silently joining them;
 *   * the whole shift stays inside `maxShiftMin` (600, or 720 only with `allow12hUrban`);
 *   * the whole shift stays inside `maxDailyDrivingMin` (540);
 *   * a change of bus happens at a designated RELIEF stop. Staying with the same bus needs no relief
 *     stop and no handover.
 *
 * Then the legality judgement, per duty, on a drive/stand timeline: continuous driving (270) resets
 * only at a stand of at least `specialBreakMin` (45); a shift over `lunchThresholdMin` (240) needs a
 * lunch of `lunchMinMin`-`lunchMaxMin` (30-120) chosen from a stand the timetable gives, and a shift
 * over `secondLunchAfterMin` (480) needs a second lunch.
 *
 * Nothing is forced and no minute is invented: when a rule cannot be met the report names the
 * minutes and the stop, and the verdict is not ok.
 *
 * Comparisons are made to the SECOND (Math.round(minutes * 60)), never to a rounded minute: 270.4
 * minutes of continuous driving is over a 270-minute limit even though it prints as 270.
 */
export function buildDuties(blocks, rules = {}, options = {}) {
    const limits = normalizeRules(rules);
    const relief = reliefStand(limits);
    const stopLabel = typeof options.stopLabel === 'function' ? options.stopLabel : (id) => id;
    const list = (Array.isArray(blocks) ? blocks : [])
        .filter(block => block && Array.isArray(block.runs) && block.runs.length)
        .slice()
        .sort((a, b) => (Number(a.startMinute) - Number(b.startMinute)) || compareIds(a.id, b.id));

    const duties = [];
    const violations = [];
    const notes = [];
    let sequence = 0;

    const seconds = (minutes) => Math.round((Number(minutes) || 0) * 60);
    const exceeds = (value, limit) => seconds(value) > seconds(limit);
    const mins = (value) => {
        const n = Math.round((Number(value) || 0) * 10) / 10;
        return Number.isInteger(n) ? String(n) : n.toFixed(1);
    };

    function newDuty(block) {
        const duty = {
            id: 'D' + (++sequence),
            block: block.id,
            blockIds: [block.id],
            busIds: block.busId ? [block.busId] : [],
            spans: [],
            split: false,
            gapMin: 0,
            restMin: 0,
            rests: [],
            parts: [],
            timeline: [],
            runIds: [],
            breaks: [],
            lunches: [],
            lunchRequired: 0,
            lunchMinutes: 0,
            lunchOwed: false,
            breakMinutes: 0,
            breakOwed: false,
            forcedWaitMin: 0,
            forcedStands: 0,
            handover: null,
            handoverMin: 0,
            drivingMin: 0,
            standingMinutes: 0,
            blockMinutes: 0,
            dutyMinutes: 0,
            spanMin: 0,
            spreadMin: 0,
            paidMin: 0,
            continuousMin: 0,
            longestContinuousMin: 0,
            longestWithoutBreakMin: 0,
            longestStintMin: 0,
            startMinute: 0,
            endMinute: 0,
            startStopId: '',
            endStopId: ''
        };
        duties.push(duty);
        return duty;
    }

    function absorb(duty, block, piece, restMinutes) {
        if (!duty.parts.length) {
            duty.startMinute = piece.startMinute;
            duty.startStopId = piece.fromStopId;
        } else {
            const rest = Math.max(0, Number(restMinutes) || 0);
            duty.rests.push({ atMinute: piece.startMinute, afterStopId: duty.endStopId, minutes: rest });
            duty.timeline.push({ type: 'stand', minutes: rest, atMinute: piece.startMinute, stopId: piece.fromStopId, betweenParts: true });
            duty.standingMinutes += rest;
        }
        duty.parts.push(piece);
        for (const event of piece.timeline || []) duty.timeline.push(event);
        if (!duty.runIds.includes(piece.runId)) duty.runIds.push(piece.runId);
        if (!duty.blockIds.includes(block.id)) duty.blockIds.push(block.id);
        if (block.busId && !duty.busIds.includes(block.busId)) duty.busIds.push(block.busId);
        let span = duty.spans.find(entry => entry.blockId === block.id);
        if (!span) {
            span = { blockId: block.id, start: piece.startMinute, end: piece.endMinute };
            duty.spans.push(span);
        } else {
            span.end = piece.endMinute;
        }
        duty.drivingMin += piece.driveMinutes;
        duty.endMinute = piece.endMinute;
        duty.endStopId = piece.toStopId;
        return duty;
    }

    // 1. One block's pieces as duties, cut only at a legal boundary when the block limit demands it.
    for (const block of list) {
        if (block.boundaryRefused) {
            violations.push({
                reason: 'block ' + block.id + ': the ' + limits.maxBlockMin
                    + '-min block limit forced a change at ' + stopLabel(block.startStopId)
                    + ', which is not a designated block boundary',
                block: block.id,
                duty: null
            });
        }
        let duty = null;
        let previousEnd = null;
        for (const piece of blockPieces(block, limits)) {
            const rest = previousEnd == null ? 0
                : Math.max(0, piece.startMinute - previousEnd) + (Number(piece.standBeforeMin) || 0);
            if (duty && piece.endMinute - duty.startMinute > limits.maxBlockMin) {
                if (!allowedBlockStop(piece.fromStopId, limits)) {
                    violations.push({
                        reason: 'block ' + block.id + ': the ' + limits.maxBlockMin
                            + '-min block limit forced a change at ' + stopLabel(piece.fromStopId)
                            + ', which is not a designated block boundary',
                        block: block.id,
                        duty: duty.id
                    });
                }
                duty = null;
            }
            if (!duty) {
                duty = newDuty(block);
                absorb(duty, block, piece, 0);
            } else {
                absorb(duty, block, piece, rest);
            }
            previousEnd = piece.endMinute;
        }
    }

    // 2. The shift: weld consecutive duties into one so long as every shift rule allows it. A driver
    //    who stays with the SAME bus needs no relief stop (it is the same seat); a change of bus needs
    //    a designated relief stop, and the handover costs the relief stand.
    for (let i = 0; i < duties.length - 1;) {
        const current = duties[i];
        const next = duties[i + 1];
        const rawGap = next.startMinute - current.endMinute;
        const sameBus = next.busIds.some(id => current.busIds.includes(id));
        const sameBlock = current.blockIds.length === 1 && next.blockIds.length === 1
            && current.blockIds[0] === next.blockIds[0];
        if (sameBlock) {
            // Two pieces of ONE block, cut because the block rule demanded it. Joining them back
            // would recreate the stint the block limit just refused.
            i++;
            continue;
        }
        const rest = rawGap + (Number(next.parts[0] && next.parts[0].standBeforeMin) || 0);
        const combinedSpan = next.endMinute - current.startMinute;
        const combinedDrive = current.drivingMin + next.drivingMin;
        const blockers = [];
        if (rawGap < 0) blockers.push('overlap');
        else if (exceeds(rest, limits.maxRestBetweenPartsMin)) blockers.push('rest');
        if (exceeds(combinedSpan, limits.maxShiftMin)) blockers.push('shift');
        if (exceeds(combinedDrive, limits.maxDailyDrivingMin)) blockers.push('driving');
        if (!sameBus && !isReliefStop(next.startStopId, limits)) blockers.push('relief');

        if (!blockers.length) {
            // One shift: append the rest and the next duty's own timeline, and close the day.
            const gapStand = Math.max(0, rest);
            current.rests.push({ atMinute: next.startMinute, afterStopId: current.endStopId, minutes: gapStand });
            current.timeline.push({ type: 'stand', minutes: gapStand, atMinute: next.startMinute, stopId: next.startStopId, betweenParts: true });
            current.parts.push(...next.parts);
            for (const event of next.timeline) current.timeline.push(event);
            current.blockIds.push(...next.blockIds);
            for (const id of next.busIds) if (!current.busIds.includes(id)) current.busIds.push(id);
            current.spans.push(...next.spans);
            for (const id of next.runIds) if (!current.runIds.includes(id)) current.runIds.push(id);
            current.drivingMin += next.drivingMin;
            current.standingMinutes += next.standingMinutes + gapStand;
            current.split = true;
            current.gapMin = Math.max(current.gapMin, gapStand);
            if (!sameBus) {
                current.handover = {
                    stopId: next.startStopId,
                    atMinute: next.startMinute,
                    minutes: relief.minutes,
                    defaulted: relief.defaulted
                };
                current.handoverMin += relief.minutes;
            }
            current.endMinute = next.endMinute;
            current.endStopId = next.endStopId;
            duties.splice(i + 1, 1);
            continue;
        }

        const at = 'blocks ' + current.blockIds[0] + ' and ' + next.blockIds[0];
        if (blockers[0] === 'rest') {
            notes.push(at + ' are ' + mins(rest) + ' min apart, over the ' + limits.maxRestBetweenPartsMin
                + '-min rest between parts, so they are two duties - a longer gap is not one shift');
        } else if (blockers[0] === 'shift') {
            let note = at + ' would total a ' + mins(combinedSpan) + '-min shift, over the '
                + limits.maxShiftMin + '-min shift limit, so they are two duties';
            if (!limits.allow12hUrban && !exceeds(combinedSpan, MAX_SHIFT_12H_MIN)) {
                note += '; a 12-hour urban shift (720 min) would cover it, but allow_12h_urban is not opted in here';
            }
            notes.push(note);
        } else if (blockers[0] === 'driving') {
            notes.push(at + ' would drive ' + mins(combinedDrive) + ' min in one shift, over the '
                + limits.maxDailyDrivingMin + '-min daily driving limit, so they are two duties');
        } else if (blockers[0] === 'relief') {
            notes.push(at + ' are ' + mins(rest) + ' min apart, but a driver cannot join the second block at '
                + stopLabel(next.startStopId) + ' because it is not a designated relief stop');
        }
        i++;
    }

    // 3. The figures and the refusals, once per duty, read off the shift's own timeline.
    for (const duty of duties) {
        duty.blockMinutes = duty.spans.reduce((sum, span) => sum + Math.max(0, span.end - span.start), 0);
        duty.longestStintMin = duty.spans.reduce((max, span) => Math.max(max, span.end - span.start), 0);
        duty.spanMin = duty.endMinute - duty.startMinute;
        duty.dutyMinutes = duty.blockMinutes;
        duty.spreadMin = duty.spanMin;
        duty.paidMin = duty.spanMin;
        // A SPLIT duty is one that covers more than one block: a single block, however many runs
        // it chains, is one continuous stint at the wheel.
        duty.split = duty.blockIds.length > 1;
        duty.restMin = duty.rests.reduce((max, rest) => Math.max(max, rest.minutes), 0);

        let continuous = 0;
        let longest = 0;
        const stands = [];
        for (const event of duty.timeline) {
            if (event.type === 'drive') {
                continuous += Number(event.minutes) || 0;
                longest = Math.max(longest, continuous);
            } else if (event.type === 'stand') {
                stands.push(event);
                // A REAL break resets the clock; a shorter stand does not, however many of them
                // there are. This is the difference the old model did not have.
                if (seconds(event.minutes) >= seconds(limits.specialBreakMin)) continuous = 0;
            }
        }
        duty.continuousMin = longest;
        duty.longestContinuousMin = longest;
        duty.longestWithoutBreakMin = longest;

        // LUNCH: required by the length of the shift, chosen from the stands the timetable gives.
        const spanSeconds = seconds(duty.spanMin);
        let lunchRequired = 0;
        if (spanSeconds > seconds(limits.lunchThresholdMin)) lunchRequired = 1;
        if (spanSeconds > seconds(limits.secondLunchAfterMin)) lunchRequired = 2;
        const eligible = stands.filter(stand => seconds(stand.minutes) >= seconds(limits.lunchMinMin));
        const lunches = [];
        const used = new Set();
        for (let k = 0; k < lunchRequired; k++) {
            const target = duty.startMinute + (duty.spanMin * (k + 1)) / (lunchRequired + 1);
            let best = null;
            let bestDistance = Infinity;
            for (const stand of eligible) {
                if (used.has(stand)) continue;
                const middle = stand.atMinute + (Number(stand.minutes) || 0) / 2;
                const distance = Math.abs(middle - target);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = stand;
                }
            }
            if (!best) break;
            used.add(best);
            const minutes = Math.min(limits.lunchMaxMin, Math.max(limits.lunchMinMin, Number(best.minutes) || 0));
            lunches.push({
                index: k + 1,
                atMinute: best.atMinute,
                afterStopId: best.stopId,
                minutes,
                stoodMin: Number(best.minutes) || 0,
                resetsContinuousDriving: seconds(best.minutes) >= seconds(limits.specialBreakMin)
            });
        }
        duty.lunchRequired = lunchRequired;
        duty.lunches = lunches;
        duty.lunchMinutes = lunches.reduce((sum, lunch) => sum + lunch.minutes, 0);
        duty.lunchOwed = lunches.length < lunchRequired;

        // A lunch is reported AS a lunch; every other stand of at least specialBreakMin is the
        // special break itself. Nothing here relabels one as the other.
        const breaks = [];
        for (const stand of stands) {
            const lunch = lunches.find(entry => entry.atMinute === stand.atMinute && entry.afterStopId === stand.stopId);
            if (lunch) {
                breaks.push({
                    kind: 'lunch',
                    afterStopId: stand.stopId,
                    atMinute: stand.atMinute,
                    minutes: lunch.minutes,
                    stoodMin: lunch.stoodMin,
                    forced: false,
                    extendedByMin: 0,
                    resetsContinuousDriving: lunch.resetsContinuousDriving
                });
            } else if (seconds(stand.minutes) >= seconds(limits.specialBreakMin)) {
                breaks.push({
                    kind: 'special',
                    afterStopId: stand.stopId,
                    atMinute: stand.atMinute,
                    minutes: limits.specialBreakMin,
                    stoodMin: Number(stand.minutes) || 0,
                    forced: false,
                    extendedByMin: 0,
                    resetsContinuousDriving: true
                });
            }
        }
        duty.breaks = breaks;
        duty.breakMinutes = breaks.reduce((sum, entry) => sum + entry.minutes, 0);
        duty.breakOwed = duty.lunchOwed || exceeds(longest, limits.maxContinuousDrivingMin);

        if (lunchRequired > 0 && lunches.length) {
            notes.push('duty ' + duty.id + ': ' + (lunchRequired === 2 ? 'two lunches are required' : 'a lunch is required')
                + ' on a ' + mins(duty.spanMin) + '-min shift; the timetable places '
                + lunches.map(lunch => mins(lunch.minutes) + ' min at ' + stopLabel(lunch.afterStopId)).join(' and ')
                + ', reported as a lunch, not as the special break');
        }

        // 1. The block boundary rule, unchanged: one stint may not run past maxBlockMin.
        if (exceeds(duty.longestStintMin, limits.maxBlockMin)) {
            violations.push({
                reason: 'block ' + duty.block + ': one stint runs ' + mins(duty.longestStintMin)
                    + ' min with no legal place to hand over, over the ' + limits.maxBlockMin
                    + '-min block limit by ' + mins(duty.longestStintMin - limits.maxBlockMin) + ' min',
                block: duty.block,
                duty: duty.id
            });
        }
        // 2. The shift limit, with the 12-hour opt-in stated rather than implied.
        if (exceeds(duty.spanMin, limits.maxShiftMin)) {
            let reason = 'duty ' + duty.id + ' spans ' + mins(duty.spanMin) + ' min, over the '
                + limits.maxShiftMin + '-min shift limit by ' + mins(duty.spanMin - limits.maxShiftMin) + ' min';
            if (!limits.allow12hUrban && !exceeds(duty.spanMin, MAX_SHIFT_12H_MIN)) {
                reason += '; a 12-hour urban shift would cover it, but allow_12h_urban is not opted in here';
            }
            violations.push({ reason, block: duty.block, duty: duty.id });
        }
        // 3. Total driving inside the shift.
        if (exceeds(duty.drivingMin, limits.maxDailyDrivingMin)) {
            violations.push({
                reason: 'duty ' + duty.id + ' drives ' + mins(duty.drivingMin) + ' min inside the shift, over the '
                    + limits.maxDailyDrivingMin + '-min daily driving limit by '
                    + mins(duty.drivingMin - limits.maxDailyDrivingMin) + ' min (breaks do not reduce this total)',
                block: duty.block,
                duty: duty.id
            });
        }
        // 4. Continuous driving since the last real break.
        if (exceeds(duty.longestContinuousMin, limits.maxContinuousDrivingMin)) {
            violations.push({
                reason: 'duty ' + duty.id + ' drives ' + mins(duty.longestContinuousMin) + ' min with no '
                    + limits.specialBreakMin + '-min stand, over the ' + limits.maxContinuousDrivingMin
                    + '-min continuous driving limit by '
                    + mins(duty.longestContinuousMin - limits.maxContinuousDrivingMin) + ' min',
                block: duty.block,
                duty: duty.id
            });
        }
        // 5. Lunch, and the second lunch.
        if (duty.lunchOwed) {
            const longestStand = stands.reduce((max, stand) => Math.max(max, Number(stand.minutes) || 0), 0);
            const range = limits.lunchMinMin + '-' + limits.lunchMaxMin;
            let reason;
            if (!lunches.length) {
                reason = 'duty ' + duty.id + ' runs ' + mins(duty.spanMin) + ' min, over the '
                    + limits.lunchThresholdMin + '-min lunch threshold, and the timetable gives no '
                    + range + '-min stand for a lunch (the longest stand inside the duty is '
                    + mins(longestStand) + ' min)';
            } else {
                reason = 'duty ' + duty.id + ' runs ' + mins(duty.spanMin) + ' min, over the '
                    + limits.secondLunchAfterMin + '-min second-lunch threshold, and the only '
                    + range + '-min stand (at ' + stopLabel(lunches[0].afterStopId) + ') is already the first lunch; a second lunch needs another stand';
            }
            violations.push({ reason, block: duty.block, duty: duty.id });
        }
    }

    const verdict = {
        ok: violations.length === 0,
        reasons: violations.map(v => v.reason),
        notes
    };
    return { duties, violations, verdict };
}

// в”Ђв”Ђ The report в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

/**
 * Everything 2.5.0 has to say about one route's day: the runs, which bus works them, which driver
 * works each duty, the hours that costs, and why any of it is illegal.
 *
 * `rules` is echoed as applied (defaults included) so a reader never has to guess a limit, and
 * `provenance` labels those numbers uncalibrated вЂ” they are this version's placeholders, not the
 * department's agreement.
 */
export function dutyReport(route, service, rules = DEFAULT_DUTY_RULES, options = {}) {
    const limits = normalizeRules(rules);
    const appliedRules = { ...limits, reliefStops: limits.reliefStops.slice() };
    const table = dutyRuleTable(limits).rows;
    const built = buildRuns(route, service, options);

    if (built.reason) {
        return {
            ok: false,
            runs: [],
            blocks: [],
            duties: [],
            vehicles: 0,
            drivers: 0,
            paidHours: 0,
            drivenHours: 0,
            violations: [{ reason: built.reason, block: null, duty: null }],
            rules: appliedRules,
            ruleTable: table,
            longestContinuousMin: 0,
            longestStintMin: 0,
            longestShiftMin: 0,
            lunchCount: 0,
            lunchMinutes: 0,
            forcedWaitMin: 0,
            turnaroundMinutes: null,
            window: built.window,
            verdict: { ok: false, reasons: [built.reason] },
            provenance: reportProvenance(built, limits)
        };
    }

    const blocks = assignBlocks(built.runs, limits);
    const { duties, violations, verdict } = buildDuties(blocks, limits, options);
    const paidMinutes = duties.reduce((sum, duty) => sum + duty.paidMin, 0);
    const drivenMinutes = duties.reduce((sum, duty) => sum + duty.drivingMin, 0);

    return {
        ok: verdict.ok,
        runs: built.runs,
        blocks,
        duties,
        // Distinct physical buses, not stints: one bus can work several blocks in a day.
        vehicles: new Set(blocks.map(block => block.busId)).size,
        drivers: duties.length,
        paidHours: paidMinutes / 60,
        drivenHours: drivenMinutes / 60,
        violations,
        rules: appliedRules,
        // The settings table, resolved from the SAME normalizeRules() output as `rules`: every
        // number the panel prints is applied, and every applied number is printed.
        ruleTable: table,
        // R12's figure travels with its own provenance: a number a planner reads must never depend
        // on remembering whether anybody typed it.
        reliefStand: reliefStand(limits),
        // Continuous driving since the last real break, across the whole day.
        longestContinuousMin: duties.reduce((max, d) => Math.max(max, d.longestContinuousMin || 0), 0),
        // The block boundary rule's own audit figure (the longest stint, not the driving clock).
        longestStintMin: duties.reduce((max, d) => Math.max(max, d.longestStintMin || 0), 0),
        longestShiftMin: duties.reduce((max, d) => Math.max(max, d.spanMin || 0), 0),
        lunchCount: duties.reduce((sum, d) => sum + (d.lunches ? d.lunches.length : 0), 0),
        lunchMinutes: duties.reduce((sum, d) => sum + (d.lunchMinutes || 0), 0),
        // Kept beside the continuous figure for existing readers: both are the same clock now.
        longestWithoutBreakMin: duties.reduce((max, d) => Math.max(max, d.longestWithoutBreakMin || 0), 0),
        forcedWaitMin: duties.reduce((sum, d) => sum + (d.forcedWaitMin || 0), 0),
        turnaroundMinutes: limits.turnaroundMin == null ? built.turnaroundMinutes : limits.turnaroundMin,
        window: built.window,
        verdict,
        provenance: reportProvenance(built, limits)
    };
}

function reportProvenance(built, limits) {
    return {
        runs: {
            badge: 'route profile',
            detail: built.reason
                ? built.reason
                : `${built.travelMinutes} min travel + ${built.standingMinutes} min standing inside the run per departure`
        },
        turnaround: {
            badge: limits.turnaroundMin == null ? 'route end-stop dwell' : 'rules.turnaroundMin',
            detail: limits.turnaroundMin == null
                ? `${built.turnaroundMinutes == null ? 0 : built.turnaroundMinutes} min at the stop the run ends at, from stopDwell.js (0 when that stop is not an end stop)`
                : `${limits.turnaroundMin} min, overriding the route's own end-stop dwell`
        },
        limits: {
            badge: 'engine',
            detail: 'every limit here applies to a DUTY (a driver shift), not to a block (a vehicle stint): max shift bounds the day, max daily driving bounds the wheels turning inside it, and max continuous driving is the clock a short stand does not reset. A lunch is a lunch, never the special break.'
        },
        reliefStand: {
            badge: limits.reliefStandMin == null ? 'default' : 'typed',
            detail: limits.reliefStandMin == null
                ? `${DEFAULT_RELIEF_STAND_MIN} min, the placeholder the engine uses because no relief stand has been typed - a default, not a measurement`
                : `${limits.reliefStandMin} min, typed in this workspace`
        },
        rules: {
            badge: 'uncalibrated',
            detail: '2.5.0 default shift rules (max shift 600, 12-hour opt-in off, continuous driving 270, special break 45, daily driving 540, rest 180, lunch 240/30-120, second lunch 480); the department has not supplied its own numbers yet, and the new settings are in-memory until a schema bump lets a workspace save them'
        },
        paid: {
            badge: 'assumption',
            detail: PAID_TIME_BASIS
        }
    };
}
