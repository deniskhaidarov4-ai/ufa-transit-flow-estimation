// duties.js — which bus works which run, and whether a driver can legally drive it.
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
// to anything else — the bus disappears when the run ends. So every one-directional run is a
// STANDALONE block, and a route whose stop list closes back on its start is the only case in which runs
// chain into one vehicle's day of work. This is deliberately NOT "minimum fleet": busKinematics.routeFleet()
// already answers the peak-overlap question, and a second fleet count is the duplicate this project
// keeps having to delete.
//
// THE THREE TIMES, because they are easy to confuse:
//   startMinute        departure from the run's first stop.
//   endMinute          arrival at the run's last stop, including any standing the run pays for at end
//                      stops strictly INSIDE it (an A–B–A run stands at B before it returns).
//   turnaroundMinutes  standing at the stop the run ENDS at — the pause before this bus could leave
//                      again. It is NOT inside endMinute; assignBlocks() requires it as part of the gap.
// All three come from stopDwell.routeDwell(), so a route with no marked end stops stands nowhere and
// has a turnaround of zero. No minutes are invented to fill a gap.
//
// BREAKS AND RELIEF, and where the model forces or refuses instead of assuming:
//   * R11 is TWO clocks, and the difference between them is the whole point (owner's ruling):
//       - MAX DRIVING bounds the longest stretch of driving BETWEEN STANDS. Every stand resets it,
//         however short: at an end stop the bus stops and the driver is off the seat. The limit is
//         therefore per run (or per stretch between end stops inside one run), and no stand can ever
//         answer it — only a driver change at a declared relief point, or the overrun in minutes.
//       - BREAK AFTER is the clock that does NOT reset at stands: the driving done since the last
//         REAL break. A stand shorter than `breakMin` cannot count as one. When the next run would
//         pass `breakAfterMin` the engine uses the break the timetable already gives, FORCES the
//         stand up to `breakMin` (and says so in the verdict, even when the result is legal), hands
//         the bus over at a declared relief point, or reports the minutes the rule is broken by.
//         There is no fifth answer, and no silent split.
//   * R12 — a driver change needs a relief stand: the incoming driver is on duty at the stop for at
//     least `reliefStandMin`, which is 10 minutes when nobody has typed one (a DEFAULT, and the report
//     says so). The bus is never retimed, so the stand lands in the DRIVER's day, not in the timetable.
//   * A DUTY BOUNDARY (a driver change) may only be placed at a stop listed in `reliefStops`, and ANY
//     stop of the route can be nominated — not only the terminals. An empty list means no relief point
//     has been declared, so a block that cannot be worked inside the limits is REFUSED with that
//     reason, in minutes, rather than handing the bus over at a stop nobody nominated.
//
// THE RULES ARE UNCALIBRATED. The department has not supplied its numbers yet, so the defaults below
// are 2.5.0 placeholders. Every rule that was applied — including the ones left at their default — is
// echoed in the report, so nothing about a verdict is hidden.
//
//     { maxDrivingMin: 270, maxSpreadMin: 600, breakMin: 30, breakAfterMin: 240,
//       reliefStops: [], maxGapMin: null, reliefStandMin: null }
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
//        The relief stand in force. 10 minutes when nothing is typed — a DEFAULT, and `defaulted`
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
    maxDrivingMin: 270,
    maxSpreadMin: 600,
    breakMin: 30,
    breakAfterMin: 240,
    reliefStops: Object.freeze([]),
    // v18 slots. `null` is the default because both rules are legal when nobody has typed one:
    // no gap rule, and the relief stand below. Nothing here writes a figure into a payload.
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
        maxDrivingMin: asMinutes(src.maxDrivingMin, DEFAULT_DUTY_RULES.maxDrivingMin, 1),
        maxSpreadMin: asMinutes(src.maxSpreadMin, DEFAULT_DUTY_RULES.maxSpreadMin, 1),
        breakMin: asMinutes(src.breakMin, DEFAULT_DUTY_RULES.breakMin, 0),
        breakAfterMin: asMinutes(src.breakAfterMin, DEFAULT_DUTY_RULES.breakAfterMin, 0),
        reliefStops: [],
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
    if (Array.isArray(src.reliefStops)) {
        for (const raw of src.reliefStops) {
            const id = typeof raw === 'string' ? raw.trim() : '';
            if (id && !rules.reliefStops.includes(id)) rules.reliefStops.push(id);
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
 * the engine falls back to 10 minutes and marks the figure as a DEFAULT — a placeholder is still a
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

// ── Runs ─────────────────────────────────────────────────────────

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
 * stood at AFTER the arrival, so neither moves a time inside the run. A stop visited twice (A–B–A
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
 * nowhere — the model does not invent a turnaround the planner did not describe.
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
 * service that resolves to no departures, returns `runs: []` and a `reason` a planner can act on —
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
    // were a headway spec — which would invent departures the route never described.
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
    // stop of the list), so the last entry's minute is exactly the endMinute below — and a driver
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

// ── Blocks ───────────────────────────────────────────────────────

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
 * Interval chaining: runs -> blocks (one block per vehicle).
 *
 * A run joins the block whose bus is standing at exactly the stop the run starts from, provided the
 * bus has finished its turnaround by then. Among the blocks waiting there, the one that became free
 * LAST is used (tightest fit), which keeps a block compact instead of letting an early bus idle all
 * day. Nothing else joins runs: two departures from the same stop are not one bus's work unless the
 * first one came back — and a one-directional run never comes back, so it is a standalone block.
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
        for (const block of candidates) {
            if (block.endMinute + block.turnaroundMinutes > run.startMinute) continue;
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
    blocks.forEach((block, index) => { block.id = `B${index + 1}`; });
    return blocks;
}

// ── Duties ───────────────────────────────────────────────────────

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
 * back to zero there. That is why a run is NOT one stretch of driving just because it is one part —
 * an A–B–C–B–A run that waits at C stands at C, and R11's max-driving limit is about the 20 minutes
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
 * arrives there ends, the one who takes over starts, and the run is not cut out of the timetable —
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
 * The first relief point inside a run that keeps the driver inside the MAX-DRIVING limit.
 *
 * This is the only legal answer to an overlong stretch: a stand cannot shorten the piece ahead, so a
 * driver change at a nominated stop is the remedy. The walk resets at every stand (the clock the
 * limit bounds is driving between stands), and skips a relief point that is already past the limit —
 * cutting there would leave the arriving driver over it. Returns the stop's index, or -1.
 */
function reliefCutIndex(run, fromIndex, drivenSoFar, limits) {
    const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
    const legs = Array.isArray(run && run.legMinutes) ? run.legMinutes : [];
    let drive = Number(drivenSoFar) || 0;
    for (let k = fromIndex + 1; k < times.length - 1; k++) {
        drive += Number(legs[k - 1]) || 0;
        if (isReliefStop(times[k].stopId, limits) && drive <= limits.maxDrivingMin) return k;
        if ((Number(times[k].dwellMin) || 0) > 0) drive = 0;
    }
    return -1;
}

/**
 * The first DECLARED relief point strictly inside the piece of run being added, whatever the limit
 * that sent the engine looking.
 *
 * R12 allows a driver change at any stop of the route, so the spread limit has the same remedy as
 * the driving limit: when adding this run would take the duty past `maxSpreadMin`, the engine
 * looks AHEAD along the run for a nominated stop and cuts there. It must not force a stand (or
 * report an overrun) at a stop where a driver change is forbidden while a legal relief point sits
 * inside the very run it is refusing to cut. Returns the stop's index, or -1.
 */
function reliefStopInsideRun(run, fromIndex, toIndex, limits) {
    const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
    if (!times.length) return -1;
    const last = Math.min(Number.isFinite(toIndex) ? toIndex : times.length - 1, times.length - 1);
    for (let k = fromIndex + 1; k < last; k++) {
        if (isReliefStop(times[k].stopId, limits)) return k;
    }
    return -1;
}

/**
 * A block -> one or more duties, plus the reasons any of them is illegal and the NOTES about what
 * the engine had to do to keep them legal.
 *
 * Walk the block's runs in order and accumulate one duty. At each stand — between two runs, or at
 * a stop inside a run where the bus really stands — the engine decides in this order:
 *
 *   1. `maxGapMin` — a duty whose runs are separated by more than that is a gapped shift. The gap
 *      is named in minutes. Unset means no rule was typed, so nothing is said at all.
 *   2. `maxSpreadMin` — the handover limit. A driver change goes at the stand when that stand is a
 *      relief point; otherwise the refusal is recorded once, with the numbers.
 *   3. R11a / `maxDrivingMin` — the longest stretch of driving BETWEEN STANDS. Every stand resets
 *      it; a stand cannot shorten the piece ahead, so the only answers are a driver change at a
 *      declared relief point inside the piece, or the overrun in minutes. Never a forced stand.
 *   4. R11b / `breakAfterMin` — the clock that does NOT reset at stands: driving since the last
 *      real break (`breakMin` or longer). The answers are the stand the timetable already gives,
 *      a FORCED break up to `breakMin` (named in `verdict.notes`, even when the result is legal),
 *      a handover at a declared relief point, or the overrun in minutes.
 *   5. R12 — a handover raises the stand to the relief stand: the incoming driver is on duty at the
 *      stop for at least that long. The bus is never retimed (the timetable is the timetable), so
 *      the raise lands in the DRIVER's day and is reported, with `defaulted` when it is the 10-min
 *      placeholder rather than a figure somebody typed.
 *
 * A duty is a list of PARTS: one run appears once unless a change was placed inside it, and then
 * its two halves belong to two duties — which is how a block can start or finish between two stops
 * of a route (R12) without moving a single departure.
 */
export function buildDuties(blocks, rules = {}, options = {}) {
    const limits = normalizeRules(rules);
    const relief = reliefStand(limits);
    // A message goes in front of a planner, so it names the stop the way the workspace does. The
    // engine itself does not own stop names (it is pure, and called from Node too), so the caller
    // supplies the label; without one the id is what is printed, which is honest but terse.
    const stopLabel = typeof options.stopLabel === 'function' ? options.stopLabel : (id) => id;
    const list = (Array.isArray(blocks) ? blocks : [])
        .filter(block => block && Array.isArray(block.runs) && block.runs.length)
        .slice()
        .sort((a, b) => (Number(a.startMinute) - Number(b.startMinute)) || compareIds(a.id, b.id));

    const duties = [];
    const violations = [];
    const notes = [];
    let sequence = 0;

    for (const block of list) {
        const runs = block.runs.slice().sort(runOrder);
        // Runs still to place. A change inside a run places BOTH halves in the same step, so a
        // piece is never queued twice.
        const queue = runs.map(run => ({ run, fromIndex: 0 }));
        let duty = null;
        // The one clock that does NOT reset at stands: driving since the last real break.
        let sinceBreakMin = 0;
        let reliefRefused = false;
        // One forced stand per duty is reported in full; the rest are counted, because a route with
        // no relief point forces one before EVERY run and a wall of identical lines is not a verdict.
        let forcedNoted = false;

        const lastIndexOf = (run) => (Array.isArray(run.stopTimes) && run.stopTimes.length ? run.stopTimes.length - 1 : 0);

        const newDuty = (part, handover) => {
            sequence += 1;
            sinceBreakMin = 0;
            forcedNoted = false;
            const created = {
                id: 'D' + sequence,
                block: block.id,
                runIds: [],
                runs: [],
                startStopId: part.fromStopId,
                endStopId: part.toStopId,
                startMinute: part.startMinute,
                endMinute: part.endMinute,
                drivingMin: 0,
                longestContinuousMin: 0,
                longestWithoutBreakMin: 0,
                spreadMin: 0,
                paidMin: 0,
                breakMinutes: 0,
                breaks: [],
                breakOwed: false,
                reliefRefused: false,
                forcedWaitMin: 0,
                forcedStands: 0,
                handoverMin: 0,
                handover: null,
                gapMin: 0,
                forcedOverrun: false,
                continuousReported: false
            };
            if (handover) {
                const raisedByMin = Math.max(0, relief.minutes - handover.stoodMin);
                created.handoverMin = raisedByMin;
                created.handover = {
                    stopId: handover.stopId,
                    stoodMin: handover.stoodMin,
                    requiredMin: relief.minutes,
                    raisedByMin,
                    defaulted: relief.defaulted
                };
                created.startMinute = part.startMinute - raisedByMin;
                if (raisedByMin > 0) {
                    notes.push('block ' + block.id + ': duty ' + created.id + ' starts ' + raisedByMin
                        + ' min before its first departure at ' + stopLabel(handover.stopId)
                        + ', so the driver change has the ' + relief.minutes + '-min relief stand'
                        + (relief.defaulted ? ' (the default: no relief stand is typed)' : '')
                        + ', and the timetable gives that stop ' + handover.stoodMin + ' min');
                }
            }
            duties.push(created);
            return created;
        };

        const addPart = (part) => {
            if (!duty.runIds.includes(part.runId)) duty.runIds.push(part.runId);
            duty.runs.push(part);
            duty.endStopId = part.toStopId;
            duty.endMinute = part.endMinute;
            duty.drivingMin += part.driveMinutes;
            // Max driving is a stretch, not a duty: the piece carries its own longest stretch between
            // stands, and a real break inside it restarts the break-after clock at the tail.
            duty.longestContinuousMin = Math.max(duty.longestContinuousMin, part.longestDriveMin);
            sinceBreakMin = part.brokeInside ? part.tailDriveMin : sinceBreakMin + part.driveMinutes;
            duty.longestWithoutBreakMin = Math.max(duty.longestWithoutBreakMin, sinceBreakMin);
            // startMinute already moved back by the relief stand, so spread spans it exactly once.
            // handoverMin stays a separate figure for the report — adding it here double-counts it.
            duty.spreadMin = duty.endMinute - duty.startMinute + duty.forcedWaitMin;
            if (limits.breakMin > 0 && limits.breakAfterMin > 0 && sinceBreakMin > limits.breakAfterMin) {
                duty.breakOwed = true;
            }
        };

        // A driver change INSIDE a run: the current driver finishes at the relief stop, the next
        // one starts there with the relief stand, and the bus keeps its own clock. Both halves are
        // placed in this one step, so neither is queued twice.
        const cutInsideRun = (run, fromIndex, cut, toIndex) => {
            addPart(partOf(run, fromIndex, cut, limits.breakMin));
            const tail = partOf(run, cut, toIndex, limits.breakMin);
            duty = newDuty(tail, { stopId: tail.fromStopId, stoodMin: tail.standBeforeMin });
            addPart(tail);
        };

        while (queue.length) {
            const item = queue.shift();
            const run = item.run;
            const fromIndex = item.fromIndex;
            const toIndex = lastIndexOf(run);
            const part = partOf(run, fromIndex, toIndex, limits.breakMin);

            // A duty's FIRST run goes through the same tests as every later one. It used to be added
            // unchecked, which let an overlong first stretch through with only the after-the-fact
            // refusal at the end — and no chance to cut it at a declared relief point.
            const firstPart = !duty;
            if (firstPart) duty = newDuty(part, null);

            const standMin = firstPart ? 0 : Math.max(0, part.startMinute - duty.endMinute) + part.standBeforeMin;

            // 1. maxGapMin — the gapped shift. Reported where it is, never quietly split away: the
            //    planner asked for a limit on the idle gap, so the gap is what they are shown.
            if (!firstPart && limits.maxGapMin != null && standMin > limits.maxGapMin) {
                duty.gapMin = Math.max(duty.gapMin, standMin);
                violations.push({
                    reason: 'block ' + block.id + ': duty ' + duty.id + ' sits idle at ' + stopLabel(part.fromStopId)
                        + ' for ' + standMin + ' min between ' + duty.runIds[duty.runIds.length - 1]
                        + ' and ' + run.id + ', over the ' + limits.maxGapMin + '-min max gap',
                    block: block.id,
                    duty: duty.id
                });
            }

            // A stand the bus really makes is a BREAK when it is long enough; that is the only thing
            // the break-after clock resets on. The max-driving clock has already been reset by the
            // stand itself — that happened inside the piece's own stretch measurement.
            let breakAtStand = false;
            if (!firstPart && limits.breakMin > 0 && standMin >= limits.breakMin) {
                duty.breaks.push({
                    afterStopId: part.fromStopId,
                    atMinute: part.startMinute,
                    minutes: limits.breakMin,
                    stoodMin: standMin,
                    forced: false,
                    extendedByMin: 0
                });
                duty.breakMinutes += limits.breakMin;
                sinceBreakMin = 0;
                duty.breakOwed = false;
                breakAtStand = true;
            }

            const wouldSpread = part.endMinute - duty.startMinute + duty.forcedWaitMin;

            // 2. The spread limit is the driver-change limit: hand over where a change is allowed.
            //    The relief point may be the stop the run starts from OR one inside the run ahead —
            //    R12 lets a block start or finish at any stop, so the engine cuts at the declared
            //    stop instead of refusing at a boundary where a change is forbidden. Only when no
            //    relief point lies on the piece is the refusal recorded once, with the numbers.
            if (wouldSpread > limits.maxSpreadMin) {
                if (isReliefStop(part.fromStopId, limits)) {
                    duty = newDuty(part, { stopId: part.fromStopId, stoodMin: standMin });
                    addPart(part);
                    continue;
                }
                const cut = reliefStopInsideRun(run, fromIndex, toIndex, limits);
                if (cut > 0) {
                    cutInsideRun(run, fromIndex, cut, toIndex);
                    continue;
                }
                if (!reliefRefused) {
                    reliefRefused = true;
                    duty.reliefRefused = true;
                    violations.push({
                        reason: 'block ' + block.id + ': the next run would take duty ' + duty.id + ' to '
                            + wouldSpread + ' min of spread, over the ' + limits.maxSpreadMin
                            + '-min limit, and a driver change at ' + stopLabel(part.fromStopId)
                            + ' is not allowed — ' + reliefNote(limits, stopLabel),
                        block: block.id,
                        duty: duty.id
                    });
                }
            }

            // 3. R11a — MAX DRIVING bounds one stretch of driving BETWEEN STANDS. Every stand resets
            //    it (the piece measures that itself), so waiting is never the answer here: either a
            //    declared relief point inside the piece takes the rest of it, or the overrun is named
            //    in minutes. A forced stand here would be a break-after remedy applied to the wrong
            //    clock — that was the defect this branch replaces.
            if (limits.maxDrivingMin > 0 && part.longestDriveMin > limits.maxDrivingMin) {
                const overrunMin = part.longestDriveMin - limits.maxDrivingMin;
                const cut = reliefCutIndex(run, fromIndex, 0, limits);
                if (cut > 0) {
                    cutInsideRun(run, fromIndex, cut, toIndex);
                    continue;
                }
                if (!duty.continuousReported) {
                    duty.continuousReported = true;
                    violations.push({
                        reason: 'block ' + block.id + ': run ' + run.id + ' drives ' + part.longestDriveMin
                            + ' min between stands, over the ' + limits.maxDrivingMin
                            + '-min max driving limit by ' + overrunMin + ' min'
                            + ' — no relief point inside it can take the rest, so a stand cannot shorten it',
                        block: block.id,
                        duty: duty.id
                    });
                }
            }

            // 4. R11b — BREAK AFTER is the clock that does NOT reset at stands: driving since the last
            //    real break. When the next piece would pass it, the stand has to become a break of at
            //    least `breakMin` — used if the timetable gives it, FORCED up to it otherwise — or the
            //    bus changes hands at a declared relief point, or the minutes are reported. A stand
            //    shorter than `breakMin` cannot count, which is exactly why it gets raised.
            const wouldSinceBreak = sinceBreakMin + part.headDriveMin;
            // A duty's first run cannot be helped by a stand before it: the driving is still ahead, so
            // the break-after overrun there is reported by the finalisation, not "fixed" by waiting.
            if (!firstPart && limits.breakMin > 0 && limits.breakAfterMin > 0 && !breakAtStand
                && wouldSinceBreak > limits.breakAfterMin) {
                const forcedWaitMin = Math.max(0, limits.breakMin - standMin);
                const spreadAfter = wouldSpread + forcedWaitMin;
                if (spreadAfter > limits.maxSpreadMin) {
                    if (isReliefStop(part.fromStopId, limits)) {
                        // A driver change is legal here and costs no forced stand at all.
                        duty = newDuty(part, { stopId: part.fromStopId, stoodMin: standMin });
                        addPart(part);
                        continue;
                    }
                    const cut = reliefStopInsideRun(run, fromIndex, toIndex, limits);
                    if (cut > 0) {
                        cutInsideRun(run, fromIndex, cut, toIndex);
                        continue;
                    }
                }
                duty.forcedWaitMin += forcedWaitMin;
                duty.forcedStands += 1;
                duty.breaks.push({
                    afterStopId: part.fromStopId,
                    atMinute: part.startMinute,
                    minutes: limits.breakMin,
                    stoodMin: forcedWaitMin + standMin,
                    forced: true,
                    extendedByMin: forcedWaitMin
                });
                duty.breakMinutes += limits.breakMin;
                sinceBreakMin = 0;
                duty.breakOwed = false;
                const forcedNote = 'block ' + block.id + ': duty ' + duty.id
                    + ' would pass the ' + limits.breakAfterMin + '-min break-after limit at '
                    + stopLabel(part.fromStopId) + ' (' + wouldSinceBreak + ' min since the last real break), so the engine FORCED a '
                    + limits.breakMin + '-min break there — the timetable gives that stop ' + standMin
                    + ' min, so ' + forcedWaitMin + ' min is added to the driver day';
                if (!forcedNoted) {
                    forcedNoted = true;
                    notes.push(forcedNote);
                }
                // The refusal is raised once, after the duty has ended, with the spread it finally
                // reached — a per-stand version of the same minute reads as noise.
                if (spreadAfter > limits.maxSpreadMin) duty.forcedOverrun = true;
            }

            addPart(part);
        }
    }

    for (const duty of duties) {
        duty.paidMin = duty.spreadMin;
        if (duty.forcedOverrun) {
            // R11 asks for the overrun in minutes and for the forced stand to be named. One line
            // per duty, at the duty's final spread, which is the size of the breach that matters.
            const first = duty.breaks.find(b => b.forced);
            const forcedText = duty.forcedStands === 1
                ? 'the engine FORCED a ' + limits.breakMin + '-min break at ' + stopLabel(first.afterStopId)
                : 'the engine FORCED a ' + limits.breakMin + '-min break ' + duty.forcedStands + ' times ('
                    + duty.forcedWaitMin + ' min in all) at ' + stopLabel(first.afterStopId);
            violations.push({
                reason: 'block ' + duty.block + ': ' + forcedText + ', and that put duty ' + duty.id
                    + ' at ' + duty.spreadMin + ' min of spread — over the ' + limits.maxSpreadMin
                    + '-min limit by ' + (duty.spreadMin - limits.maxSpreadMin) + ' min',
                block: duty.block,
                duty: duty.id
            });
        } else if (duty.spreadMin > limits.maxSpreadMin) {
            violations.push({
                reason: 'duty ' + duty.id + ' spans ' + duty.spreadMin + ' min, over the '
                    + limits.maxSpreadMin + '-min spread limit',
                block: duty.block,
                duty: duty.id
            });
        }
        if (duty.forcedStands > 1) {
            notes.push('block ' + duty.block + ': duty ' + duty.id + ' needed ' + duty.forcedStands
                + ' forced stands in all — ' + duty.forcedWaitMin + ' min added to the driver day;'
                + ' each stand is named in the table');
        }
        if (!duty.continuousReported && duty.longestContinuousMin > limits.maxDrivingMin) {
            violations.push({
                reason: 'duty ' + duty.id + ' drives ' + duty.longestContinuousMin
                    + ' min between stands, over the ' + limits.maxDrivingMin
                    + '-min max driving limit by '
                    + (duty.longestContinuousMin - limits.maxDrivingMin) + ' min',
                block: duty.block,
                duty: duty.id
            });
        }
        if (duty.breakOwed) {
            violations.push({
                reason: 'duty ' + duty.id + ' drives ' + duty.longestWithoutBreakMin
                    + ' min since its last real break, over the ' + limits.breakAfterMin
                    + '-min break-after limit, and no stand of ' + limits.breakMin
                    + ' min could be placed in time',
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

// ── The report ───────────────────────────────────────────────────

/**
 * Everything 2.5.0 has to say about one route's day: the runs, which bus works them, which driver
 * works each duty, the hours that costs, and why any of it is illegal.
 *
 * `rules` is echoed as applied (defaults included) so a reader never has to guess a limit, and
 * `provenance` labels those numbers uncalibrated — they are this version's placeholders, not the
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
        vehicles: blocks.length,
        drivers: duties.length,
        paidHours: paidMinutes / 60,
        drivenHours: drivenMinutes / 60,
        violations,
        rules: appliedRules,
        // R12's figure travels with its own provenance: a number a planner reads must never depend
        // on remembering whether anybody typed it. R11's two audit figures are here for the same
        // reason — the longest continuous stretch and the minutes the engine had to add to a day.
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
                ? `${DEFAULT_RELIEF_STAND_MIN} min, the placeholder the engine uses because no relief stand has been typed — a default, not a measurement`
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
