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
//   buildDuties()    a block -> duties (driver shifts): split when a stretch between stands or the spread would
//                    breach a limit, forcing the break the driver needs and handing over at a relief
//                    point when one is allowed; otherwise the overrun is reported in minutes.
//
// A BLOCK IS A VEHICLE; A DUTY IS A DRIVER. That is why the driving and spread limits apply to duties
// and not to blocks: a bus can work an eighteen-hour day, a driver cannot. `vehicles` in the report is
// therefore the block count and `drivers` the duty count.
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
//   * R11 is TWO clocks, and the difference between them is the whole point (owner's ruling):
//       - MAX DRIVING bounds the longest stretch of driving BETWEEN STANDS. Every stand resets it,
//         however short: at an end stop the bus stops and the driver is off the seat. The limit is
//         therefore per run (or per stretch between end stops inside one run), and no stand can ever
//         answer it вЂ” only a driver change at a declared relief point, or the overrun in minutes.
//       - BREAK AFTER is the clock that does NOT reset at stands: the driving done since the last
//         REAL break. A stand shorter than `breakMin` cannot count as one. When the next run would
//         pass `breakAfterMin` the engine uses the break the timetable already gives, FORCES the
//         stand up to `breakMin` (and says so in the verdict, even when the result is legal), hands
//         the bus over at a declared relief point, or reports the minutes the rule is broken by.
//         There is no fifth answer, and no silent split.
//   * R12 вЂ” a driver change needs a relief stand: the incoming driver is on duty at the stop for at
//     least `reliefStandMin`, which is 10 minutes when nobody has typed one (a DEFAULT, and the report
//     says so). The bus is never retimed, so the stand lands in the DRIVER's day, not in the timetable.
//   * A DUTY BOUNDARY (a driver change) may only be placed at a stop listed in `reliefStops`, and ANY
//     stop of the route can be nominated вЂ” not only the terminals. An empty list means no relief point
//     has been declared, so a block that cannot be worked inside the limits is REFUSED with that
//     reason, in minutes, rather than handing the bus over at a stop nobody nominated.
//
// THE RULES AS THE OWNER RESTATED THEM (pit stop 5, 2026-02-20 вЂ” these REPLACE the old driving/spread
// pair, which described a limit the department never had):
//
//   * MAX BLOCK bounds one block: the longest stint of work one driver takes at a stretch. 180 min is
//     the owner's figure, and it is the rule that now does the work the old "continuous driving" limit
//     was pretending to do.
//   * MAX DUTY bounds the SUM OF BLOCKS in one duty, so a split shift is legal and an eighteen-hour
//     day is not.
//   * MAX GAP is the split: a duty may hold a SECOND block when the idle gap between them is no more
//     than this, and only then. Blank means no split has been declared, so every duty is one block.
//   * TWO SELECTORS, and they are not the same thing (owner): RELIEF STOPS can only be a route's
//     designated END stops вЂ” a driver change needs a place a driver can actually be вЂ” while
//     BLOCK BOUNDARY stops may be ANY stop of the route, because a block can start or finish
//     wherever the planner says it does.
//   * breakMin / breakAfterMin stay. They are dormant while the block limit is the shorter clock, and
//     the report says when they are not.
//
//     { maxBlockMin: 180, maxDutyMin: 600, breakMin: 30, breakAfterMin: 240,
//       reliefStops: [], blockStops: [], maxGapMin: null, reliefStandMin: null }
//
// `turnaroundMin` is the one OPTIONAL key: when it is absent, the turnaround is the route's own
// end-stop standing time, which is what the department already enters in Route service. Setting it
// overrides that figure for every run, and the report says which source was used.
//
// API
//   DEFAULT_DUTY_RULES
//        The uncalibrated defaults. Frozen; normalizeRules() copies.
//   normalizeRules(raw) -> { maxDrivingMin, maxSpreadMin, breakMin, breakAfterMin, reliefStops,
//                            maxGapMin, reliefStandMin, turnaroundMin }
//        Fills defaults, drops junk, dedupes relief stops. Never throws. 'unset' is a legal value
//        for maxGapMin and reliefStandMin and stays `null`: no rule typed is not a rule of zero.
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
//        [{ id, runs, startStopId, endStopId, startMinute, endMinute, driveMinutes,
//           standingMinutes, turnaroundMinutes, spreadMinutes }]
//        Every run belongs to exactly one block. Stable order by start minute.
//   buildDuties(blocks, rules, options) -> { duties, violations, verdict: { ok, reasons, notes } }
//        duties: [{ id, block, runIds, parts, startStopId, endStopId, startMinute, endMinute,
//                   drivingMin, longestContinuousMin, spreadMin, paidMin, breakMinutes, breaks,
//                   breakOwed, reliefRefused, forcedWaitMin, handoverMin, handover, gapMin }]
//        A duty is a list of PARTS, not of runs: one run appears once, unless a driver change was
//        placed inside it, and then its two halves belong to two duties. `verdict.notes` carries
//        what the engine DID that a planner has to know even when nothing is illegal (a forced
//        break, a relief stand raised), and `verdict.reasons` what is illegal, in minutes.
//        violations: [{ reason, block, duty }]
//   dutyReport(route, service, rules, { window, dayTypeId })
//        -> { ok, runs, blocks, duties, vehicles, drivers, paidHours, drivenHours, violations,
//             rules, reliefStand, longestContinuousMin, forcedWaitMin, turnaroundMinutes, window,
//             verdict, provenance }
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
    // 180 is the owner's figure (pit stop 5), not a placeholder: "maximal block duration (default
    // 180 min)". The duty figure is the old spread placeholder kept as the duty ceiling, and the
    // report labels it a 2.5.0 default until the department supplies its own.
    maxBlockMin: 180,
    maxDutyMin: 600,
    breakMin: 30,
    breakAfterMin: 240,
    // Relief stops are END stops; block boundary stops may be any stop. Two lists, two meanings.
    reliefStops: Object.freeze([]),
    blockStops: Object.freeze([]),
    // v18 slots. `null` is the default because both rules are legal when nobody has typed one:
    // no split is declared, and the relief stand has a stated default below. Nothing here writes a
    // figure into a payload.
    maxGapMin: null,
    reliefStandMin: null
});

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
    const rules = {
        // The block limit and the duty ceiling. A stored `maxDrivingMin` / `maxSpreadMin` is NOT
        // read: those two rules described a limit the department never had (owner, pit stop 5), and
        // silently reinterpreting one as the other would apply a number to a question nobody asked.
        maxBlockMin: asMinutes(src.maxBlockMin, DEFAULT_DUTY_RULES.maxBlockMin, 1),
        maxDutyMin: asMinutes(src.maxDutyMin, DEFAULT_DUTY_RULES.maxDutyMin, 1),
        breakMin: asMinutes(src.breakMin, DEFAULT_DUTY_RULES.breakMin, 0),
        breakAfterMin: asMinutes(src.breakAfterMin, DEFAULT_DUTY_RULES.breakAfterMin, 0),
        reliefStops: [],
        blockStops: [],
        // v18 (schema 18) pre-allocates these two slots and 2.5.0 reads both. `null` is the only
        // value that means "the planner has not typed a figure": inventing a default here would let
        // a workspace claim a rule nobody entered, which is the same mistake `turnaroundMin` avoids
        // below. The 10-minute relief stand is therefore used where it is APPLIED (reliefStand())
        // and never written back into the rules, so a payload cannot claim it.
        maxGapMin: optionalMinutes(src.maxGapMin, 0),
        reliefStandMin: optionalMinutes(src.reliefStandMin, 0),
        // `null` = "the route's own end-stop standing time", the only rule whose default is a
        // reference rather than a number, because inventing a turnaround figure here would put a
        // second opinion next to the dwell the planner already entered.
        turnaroundMin: null
    };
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
 * Every stop with a non-zero dwell is a stand: the bus is on the stand, so the max-driving clock is
 * back to zero there. That is why a run is NOT one stretch of driving just because it is one part вЂ”
 * an AвЂ“BвЂ“CвЂ“BвЂ“A run that waits at C stands at C, and R11's max-driving limit is about the 20 minutes
 * on either side of it, not the 40 in total.
 *
 * `breakMin` splits the same piece a second way: only a stand at least that long is a real BREAK,
 * so the break-after clock (which does not reset at stands) survives the short ones. Returned:
 *   longestDrive  the longest stretch between stands (the max-driving figure);
 *   headDrive     driving before the first real break (what a break before this piece would cover);
 *   tailDrive     driving after the last real break (the clock the piece hands on);
 *   brokeInside   whether a real break happened inside the piece at all.
 */
function driveStretches(run, fromIndex, toIndex, breakMin) {
    const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
    const legs = Array.isArray(run && run.legMinutes) ? run.legMinutes : [];
    const last = Math.min(Number.isFinite(toIndex) ? toIndex : times.length - 1, times.length - 1);
    let stretch = 0;
    let longestDrive = 0;
    let headDrive = 0;
    let tailDrive = 0;
    let brokeInside = false;
    for (let i = Math.max(0, fromIndex); i < last; i++) {
        const leg = Number(legs[i]) || 0;
        stretch += leg;
        longestDrive = Math.max(longestDrive, stretch);
        tailDrive += leg;
        if (!brokeInside) headDrive += leg;
        const next = times[i + 1];
        const dwell = Number(next && next.dwellMin) || 0;
        // A stand ends the max-driving stretch, however short it is.
        if (dwell > 0) stretch = 0;
        // Only a real break ends the break-after clock.
        if (breakMin > 0 && dwell >= breakMin) {
            brokeInside = true;
            tailDrive = 0;
        }
    }
    return { longestDrive, headDrive, tailDrive, brokeInside };
}

/**
 * One contiguous piece of a run, timed from the run's own stop list.
 *
 * A whole run is the normal case. A piece exists because R12 lets a block START or FINISH at any
 * stop of the route, so a driver change can be placed between two stops of a run: the driver who
 * arrives there ends, the one who takes over starts, and the run is not cut out of the timetable вЂ”
 * the bus keeps its own clock.
 */
function partOf(run, fromIndex, toIndex, breakMin = 0) {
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
            headDriveMin: driveMinutes,
            tailDriveMin: driveMinutes,
            brokeInside: false,
            standBeforeMin: 0
        };
    }
    const from = times[fromIndex] || times[0];
    const to = times[toIndex] || times[times.length - 1];
    const legs = Array.isArray(run.legMinutes) ? run.legMinutes : [];
    let driveMinutes = 0;
    for (let i = fromIndex; i < toIndex; i++) driveMinutes += Number(legs[i]) || 0;
    const stretches = driveStretches(run, fromIndex, toIndex, breakMin);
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
        // R11's two clocks, measured on the piece itself: the longest stretch between stands (the
        // max-driving figure) and the head/tail split around any real break inside it (break-after).
        longestDriveMin: stretches.longestDrive,
        headDriveMin: stretches.headDrive,
        tailDriveMin: stretches.tailDrive,
        brokeInside: stretches.brokeInside,
        // The bus's own stand at the stop this piece starts from, when the piece starts INSIDE a
        // run. A handover there happens during that stand, not after a run boundary.
        standBeforeMin: fromIndex > 0 ? (Number(from.dwellMin) || 0) : 0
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
 * A block -> one or more duties (driver shifts), and two blocks -> one duty when the split allows.
 *
 * The model is the owner's (pit stop 5), not the old driving/spread pair:
 *   1. A BLOCK is one driver's stint at the wheel. It is cut when it would pass `maxBlockMin` (180).
 *   2. A DUTY is one driver's day. It may hold a SECOND block when `maxGapMin` has been typed and
 *      the idle gap between the two blocks is no longer than it вЂ” a split shift. The second block
 *      must start at a designated RELIEF stop, because that is where a driver can be.
 *   3. `maxDutyMin` bounds the sum of blocks in one duty, so two short blocks can make a long day
 *      and eighteen hours cannot.
 *   4. Nothing is forced and no minute is invented: when a rule cannot be met the report names the
 *      minutes and the stop, and the verdict is not ok.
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

    function newDuty(block) {
        const duty = {
            id: `D${++sequence}`,
            block: block.id,
            blockIds: [block.id],
            spans: [],
            split: false,
            gapMin: 0,
            parts: [],
            runIds: [],
            breaks: [],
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
            longestContinuousMin: 0,
            longestWithoutBreakMin: 0,
            startMinute: 0,
            endMinute: 0,
            startStopId: '',
            endStopId: ''
        };
        duties.push(duty);
        return duty;
    }

    function absorb(duty, block, piece, standMin) {
        if (!duty.parts.length) {
            duty.startMinute = piece.startMinute;
            duty.startStopId = piece.fromStopId;
        } else if (limits.breakMin > 0 && standMin >= limits.breakMin) {
            duty.breaks.push({
                afterStopId: duty.endStopId,
                atMinute: piece.startMinute,
                minutes: limits.breakMin,
                stoodMin: standMin,
                forced: false,
                extendedByMin: 0
            });
            duty.breakMinutes += limits.breakMin;
        }
        duty.parts.push(piece);
        if (!duty.runIds.includes(piece.runId)) duty.runIds.push(piece.runId);
        if (!duty.blockIds.includes(block.id)) duty.blockIds.push(block.id);
        let span = duty.spans.find(entry => entry.blockId === block.id);
        if (!span) {
            span = { blockId: block.id, start: piece.startMinute, end: piece.endMinute };
            duty.spans.push(span);
        } else {
            span.end = piece.endMinute;
        }
        duty.drivingMin += piece.driveMinutes;
        duty.standingMinutes += standMin;
        duty.endMinute = piece.endMinute;
        duty.endStopId = piece.toStopId;
        return duty;
    }

    // 1. One duty per block, cut only at a legal boundary when the block limit demands it.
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
            const standMin = previousEnd == null ? 0 : Math.max(0, piece.startMinute - previousEnd);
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
                absorb(duty, block, piece, standMin);
            }
            previousEnd = piece.endMinute;
        }
    }

    // 2. The split shift: a duty may take a second block when the gap rule allows and the driver
    //    can join the second bus at a designated relief stop.
    for (let i = 0; i < duties.length - 1; i++) {
        const current = duties[i];
        const next = duties[i + 1];
        const gap = next.startMinute - current.endMinute;
        const sameBlock = next.blockIds.some(id => current.blockIds.includes(id));
        const twoBuses = !sameBlock && current.blockIds.length === 1 && next.blockIds.length === 1;
        const declaredSplit = limits.maxGapMin != null;
        if (!twoBuses || !declaredSplit) continue;
        if (gap < 0 || gap > limits.maxGapMin) {
            if (gap > limits.maxGapMin) {
                notes.push('blocks ' + current.blockIds[0] + ' and ' + next.blockIds[0] + ' are ' + gap
                    + ' min apart, over the ' + limits.maxGapMin + '-min split limit, so they are two duties');
            }
            continue;
        }
        if (next.endMinute - current.startMinute > limits.maxDutyMin) {
            notes.push('blocks ' + current.blockIds[0] + ' and ' + next.blockIds[0]
                + ' would total a ' + (next.endMinute - current.startMinute) + '-min duty, over the '
                + limits.maxDutyMin + '-min duty limit, so they are two duties');
            continue;
        }
        if (!isReliefStop(next.startStopId, limits)) {
            notes.push('blocks ' + current.blockIds[0] + ' and ' + next.blockIds[0] + ' are ' + gap
                + ' min apart, but a driver cannot join the second block at ' + stopLabel(next.startStopId)
                + ' because it is not a designated relief stop');
            continue;
        }
        current.blockIds.push(...next.blockIds);
        current.spans.push(...next.spans);
        current.parts.push(...next.parts);
        for (const id of next.runIds) if (!current.runIds.includes(id)) current.runIds.push(id);
        current.drivingMin += next.drivingMin;
        current.standingMinutes += next.standingMinutes + gap;
        current.split = true;
        current.gapMin = gap;
        current.handover = {
            stopId: next.startStopId,
            atMinute: next.startMinute,
            minutes: relief.minutes,
            defaulted: relief.defaulted
        };
        current.handoverMin = relief.minutes;
        current.endMinute = next.endMinute;
        current.endStopId = next.endStopId;
        if (limits.breakMin > 0 && gap >= limits.breakMin) {
            current.breaks.push({
                afterStopId: next.startStopId,
                atMinute: next.startMinute,
                minutes: limits.breakMin,
                stoodMin: gap,
                forced: false,
                extendedByMin: 0
            });
            current.breakMinutes += limits.breakMin;
        }
        duties.splice(i + 1, 1);
    }

    // 3. The figures and the refusals, once per duty.
    for (const duty of duties) {
        duty.blockMinutes = duty.spans.reduce((sum, span) => sum + Math.max(0, span.end - span.start), 0);
        duty.longestContinuousMin = duty.spans.reduce((max, span) => Math.max(max, span.end - span.start), 0);
        duty.spanMin = duty.endMinute - duty.startMinute;
        duty.dutyMinutes = duty.blockMinutes;
        duty.spreadMin = duty.spanMin;
        duty.paidMin = duty.spanMin;
        duty.longestWithoutBreakMin = duty.drivingMin;
        if (duty.longestContinuousMin > limits.maxBlockMin) {
            const overrun = duty.longestContinuousMin - limits.maxBlockMin;
            violations.push({
                reason: 'block ' + duty.block + ': one stint runs ' + duty.longestContinuousMin
                    + ' min with no legal place to hand over, over the ' + limits.maxBlockMin
                    + '-min block limit by ' + overrun + ' min',
                block: duty.block,
                duty: duty.id
            });
        }
        if (duty.dutyMinutes > limits.maxDutyMin) {
            violations.push({
                reason: 'duty ' + duty.id + ' totals ' + duty.dutyMinutes + ' min of blocks, over the '
                    + limits.maxDutyMin + '-min duty limit by ' + (duty.dutyMinutes - limits.maxDutyMin) + ' min',
                block: duty.block,
                duty: duty.id
            });
        }
        if (limits.breakAfterMin > 0 && !duty.breaks.length && duty.drivingMin > limits.breakAfterMin) {
            violations.push({
                reason: 'duty ' + duty.id + ' drives ' + duty.drivingMin + ' min with no real break of '
                    + limits.breakMin + ' min, over the ' + limits.breakAfterMin + '-min break-after limit',
                block: duty.block,
                duty: duty.id
            });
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
            longestContinuousMin: 0,
            longestWithoutBreakMin: 0,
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
        // R12's figure travels with its own provenance: a number a planner reads must never depend
        // on remembering whether anybody typed it. R11's two audit figures are here for the same
        // reason вЂ” the longest continuous stretch and the minutes the engine had to add to a day.
        reliefStand: reliefStand(limits),
        longestContinuousMin: duties.reduce((max, d) => Math.max(max, d.longestContinuousMin || 0), 0),
        // The break-after clock's own audit figure, beside the max-driving one: the longest driving
        // since a real break anywhere in the day.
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
            detail: 'driving and spread limits apply to a duty (a driver), not to a block (a vehicle); the driving limit bounds the longest stretch BETWEEN STANDS, and the break-after limit is the clock a stand does not reset'
        },
        reliefStand: {
            badge: limits.reliefStandMin == null ? 'default' : 'typed',
            detail: limits.reliefStandMin == null
                ? `${DEFAULT_RELIEF_STAND_MIN} min, the placeholder the engine uses because no relief stand has been typed вЂ” a default, not a measurement`
                : `${limits.reliefStandMin} min, typed in this workspace`
        },
        rules: {
            badge: 'uncalibrated',
            detail: '2.5.0 default duty limits; the department has not supplied its own numbers yet'
        },
        paid: {
            badge: 'assumption',
            detail: PAID_TIME_BASIS
        }
    };
}
