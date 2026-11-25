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
//   buildDuties()    a block -> duties (driver shifts): split when driving or spread would breach a
//                    limit, with breaks taken in the stands between runs.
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
// BREAKS AND RELIEF, and where the model refuses instead of assuming:
//   * A break is taken ON THE BUS, during a stand between two runs, so it needs a real stand of at
//     least `breakMin`. No break time is added to the day: the break uses waiting time that the
//     timetable already contains.
//   * A DUTY BOUNDARY (a driver change) may only be placed at a stop listed in `reliefStops`. An empty
//     list means no relief point has been declared, so a block that cannot be worked inside the limits
//     is REFUSED with that reason rather than handing the bus over at a stop nobody nominated.
//
// THE RULES ARE UNCALIBRATED. The department has not supplied its numbers yet, so the defaults below
// are 2.5.0 placeholders. Every rule that was applied — including the ones left at their default — is
// echoed in the report, so nothing about a verdict is hidden.
//
//     { maxDrivingMin: 270, maxSpreadMin: 600, breakMin: 30, breakAfterMin: 240, reliefStops: [] }
//
// `turnaroundMin` is the one OPTIONAL key: when it is absent, the turnaround is the route's own
// end-stop standing time, which is what the department already enters in Route service. Setting it
// overrides that figure for every run, and the report says which source was used.
//
// API
//   DEFAULT_DUTY_RULES
//        The uncalibrated defaults. Frozen; normalizeRules() copies.
//   normalizeRules(raw) -> { maxDrivingMin, maxSpreadMin, breakMin, breakAfterMin, reliefStops,
//                            turnaroundMin }
//        Fills defaults, drops junk, dedupes relief stops. Never throws.
//   buildRuns(route, service, { window, dayTypeId })
//        -> { runs, travelMinutes, standingMinutes, turnaroundMinutes, cycleMinutes, window,
//             serviceSource, departuresPerDay, reason }
//        One run per departure. `service` may be a bare service spec or the route's stored
//        { base, byDayType } wrapper (omitted entirely it is read from route.service). `window` is
//        { startMin, lengthMin } (or { startMin, endMin }); a run must START inside it. `reason` is
//        non-null only when no runs could be built, and then `runs` is empty.
//   assignBlocks(runs, rules) -> blocks
//        [{ id, runs, startStopId, endStopId, startMinute, endMinute, driveMinutes,
//           standingMinutes, turnaroundMinutes, spreadMinutes }]
//        Every run belongs to exactly one block. Stable order by start minute.
//   buildDuties(blocks, rules) -> { duties, violations, verdict: { ok, reasons } }
//        duties: [{ id, block, runIds, runs, startStopId, endStopId, startMinute, endMinute,
//                   drivingMin, spreadMin, paidMin, breakMinutes, breaks, breakOwed, reliefRefused }]
//        violations: [{ reason, block, duty }]
//   dutyReport(route, service, rules, { window, dayTypeId })
//        -> { ok, runs, blocks, duties, vehicles, drivers, paidHours, drivenHours, violations,
//             rules, turnaroundMinutes, window, verdict, provenance }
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
    reliefStops: Object.freeze([])
});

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
        // v18 (schema 18) pre-allocates these two slots; the engine does not read either yet, so
        // they are inert. `null` is the only value that means "the planner has not typed a figure":
        // inventing a default here would let a workspace claim a rule nobody entered, which is the
        // same mistake `turnaroundMin` avoids below. The 10-minute figure the Shifts view intends as
        // its relief-stand placeholder is a LABEL, not a rule: it is printed only when the field is
        // exposed (Wave 5), and nothing in this release writes 10 into a payload.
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
        turnaroundMinutes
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

function reliefNote(limits) {
    if (!limits.reliefStops.length) {
        return 'no relief point has been declared (rules.reliefStops is empty)';
    }
    return `the relief points are ${limits.reliefStops.join(', ')}`;
}

function isReliefStop(stopId, limits) {
    return Boolean(stopId) && limits.reliefStops.includes(stopId);
}

/**
 * A block -> one or more duties, plus the reasons any of them is illegal.
 *
 * Walk the block's runs in order and accumulate one duty. At each stand:
 *   1. If adding the next run would breach maxDrivingMin or maxSpreadMin, the handover is at this
 *      stand: close the duty and open the next one. That is legal only at a relief point — otherwise
 *      the violation is recorded and the work stays in one duty (so every run still has an owner).
 *   2. Otherwise, if the driving since the last break would pass breakAfterMin during the next run
 *      and the stand is at least breakMin long, the break is taken in that stand.
 * A duty that ends with more unbroken driving than breakAfterMin, or over either limit, is reported
 * as a violation rather than quietly corrected.
 */
export function buildDuties(blocks, rules = {}) {
    const limits = normalizeRules(rules);
    const list = (Array.isArray(blocks) ? blocks : [])
        .filter(block => block && Array.isArray(block.runs) && block.runs.length)
        .slice()
        .sort((a, b) => (Number(a.startMinute) - Number(b.startMinute)) || compareIds(a.id, b.id));

    const duties = [];
    const violations = [];
    let sequence = 0;

    for (const block of list) {
        const runs = block.runs.slice().sort(runOrder);
        let duty = null;
        let drivingSinceBreak = 0;
        let reliefRefused = false;

        const openDuty = (run) => {
            sequence += 1;
            drivingSinceBreak = 0;
            const created = {
                id: `D${sequence}`,
                block: block.id,
                runIds: [],
                runs: [],
                startStopId: run.startStopId,
                endStopId: run.endStopId,
                startMinute: run.startMinute,
                endMinute: run.endMinute,
                drivingMin: 0,
                spreadMin: 0,
                paidMin: 0,
                breakMinutes: 0,
                breaks: [],
                breakOwed: false,
                reliefRefused: false
            };
            duties.push(created);
            return created;
        };

        const addRun = (run) => {
            duty.runIds.push(run.id);
            duty.runs.push(run);
            duty.endStopId = run.endStopId;
            duty.endMinute = run.endMinute;
            duty.drivingMin += run.driveMinutes;
            duty.spreadMin = duty.endMinute - duty.startMinute;
            drivingSinceBreak += run.driveMinutes;
            if (limits.breakMin > 0 && drivingSinceBreak > limits.breakAfterMin) duty.breakOwed = true;
        };

        duty = openDuty(runs[0]);
        addRun(runs[0]);

        for (let i = 1; i < runs.length; i++) {
            const previous = runs[i - 1];
            const run = runs[i];
            const stand = run.startMinute - previous.endMinute;
            const wouldDrive = duty.drivingMin + run.driveMinutes;
            const wouldSpread = run.endMinute - duty.startMinute;
            const breaches = wouldDrive > limits.maxDrivingMin || wouldSpread > limits.maxSpreadMin;

            if (breaches && !reliefRefused) {
                if (isReliefStop(previous.endStopId, limits)) {
                    duty = openDuty(run);
                    addRun(run);
                    continue;
                }
                reliefRefused = true;
                duty.reliefRefused = true;
                violations.push({
                    reason: `block ${block.id}: the next run would make duty ${duty.id} ${wouldDrive} min of driving / ${wouldSpread} min of spread, over the ${limits.maxDrivingMin} / ${limits.maxSpreadMin} limits, and a driver change at ${previous.endStopId} is not allowed — ${reliefNote(limits)}`,
                    block: block.id,
                    duty: duty.id
                });
            }

            if (limits.breakMin > 0
                && drivingSinceBreak + run.driveMinutes > limits.breakAfterMin
                && stand >= limits.breakMin) {
                duty.breaks.push({ afterStopId: previous.endStopId, atMinute: previous.endMinute, minutes: limits.breakMin });
                duty.breakMinutes += limits.breakMin;
                drivingSinceBreak = 0;
                duty.breakOwed = false;
            }

            addRun(run);
        }
    }

    for (const duty of duties) {
        duty.paidMin = duty.spreadMin;
        if (duty.drivingMin > limits.maxDrivingMin) {
            violations.push({
                reason: `duty ${duty.id} drives ${duty.drivingMin} min, over the ${limits.maxDrivingMin}-min driving limit`,
                block: duty.block,
                duty: duty.id
            });
        }
        if (duty.spreadMin > limits.maxSpreadMin) {
            violations.push({
                reason: `duty ${duty.id} spans ${duty.spreadMin} min, over the ${limits.maxSpreadMin}-min spread limit`,
                block: duty.block,
                duty: duty.id
            });
        }
        if (duty.breakOwed) {
            violations.push({
                reason: `duty ${duty.id} drives more than ${limits.breakAfterMin} min without the ${limits.breakMin}-min break: no stand of ${limits.breakMin} min sits between its runs`,
                block: duty.block,
                duty: duty.id
            });
        }
    }

    const verdict = { ok: violations.length === 0, reasons: violations.map(v => v.reason) };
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
            turnaroundMinutes: null,
            window: built.window,
            verdict: { ok: false, reasons: [built.reason] },
            provenance: reportProvenance(built, limits)
        };
    }

    const blocks = assignBlocks(built.runs, limits);
    const { duties, violations, verdict } = buildDuties(blocks, limits);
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
            detail: 'driving and spread limits apply to a duty (a driver), not to a block (a vehicle)'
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
