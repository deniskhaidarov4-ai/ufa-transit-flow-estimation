// routeCapacity.js — one route, one window: capacity, head counts, levels, unmet demand, fleet.
//
// This is the assembly layer for the route-insights panel. It gathers what the route already says
// about itself — its own service, its own vehicle, its own departures, its own stop dwell — and
// hands it to capacityLoads.perDepartureLoads(). The arithmetic lives in that pure module; nothing
// here invents a number.
//
// WHY THE FLEET IS HERE TOO. "Vehicles needed" is not a second way of counting: it is
// busKinematics.routeFleet(), the same minimum-fleet-over-both-directions interval result the route
// service editor and the movement preview already use (AGENTS.md E2/E5). A second fleet count is
// exactly the kind of duplicate this project has been burned by, so there is not one.
//
// THE WINDOW IS THE ONE THE SOLVER USED. The allocation was solved for the selected reporting
// period, or for the route's own service span when the whole day is shown; the per-route
// `capacityWindow` recorded by the solver is therefore the only correct window to share riders
// across. Reading the selector again here would let the two disagree.
//
// NO ALLOCATION IMPORT, DELIBERATELY. `od` arrives as a parameter, so this module never pulls the
// solver into a page that only wants to describe a route — which is what lets the harness load it
// without Leaflet (allocation → places → firebase → map → leaflet).

import { state } from './state.js';
import { findVehicle, resolveService } from './operatingModel.js';
import { expandDepartures } from './serviceSchedule.js';
import { routeDwell } from './stopDwell.js';
import { buildRouteProfile } from './routeProfile.js';
import { routeFleet, stopArrivalMinutes } from './busKinematics.js';
import { vehicleCapacities } from './demandLevels.js';
import { DEFAULT_PERIODS } from './periods.js';
import { perDepartureLoads, windowCapacity, ARRIVAL_ASSUMPTION, LOWER_BOUND_NOTE } from './capacityLoads.js';

function clockLabel(minutes) {
    const total = ((Math.round(Number(minutes) || 0) % 1440) + 1440) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// `periodLabel` is supplied by the caller that knows which window the app is showing (the panel),
// so this module needs no opinion about periods and no import from the solver.
// WHICH SLICE IS BEING SHOWN is `state.period`, not a property of the numbers: a route whose own
// service span happens to equal the morning peak is still "Whole day" when the whole day is shown.
// Derived HERE rather than passed by each caller, because the one caller that mattered (the panel)
// forgot the argument and printed "Whole day 07:00–10:00" over a peak window. Read from periods.js,
// not from allocation.js, so this module stays loadable without the solver (see the header).
function currentPeriodLabel() {
    const id = state.period || 'daily';
    if (id === 'daily') return null;
    const list = Array.isArray(state.periods) && state.periods.length ? state.periods : DEFAULT_PERIODS;
    const period = list.find(p => p && p.id === id);
    return period ? period.label : null;
}

/**
 * When the bus is AT each stop of one run, as minute offsets from its departure.
 *
 * A run leaves its first stop at the departure minute and reaches each later stop after the links
 * before it — routeProfile's own per-link times, the same figures the service editor and the
 * movement preview use, so the three cannot disagree about when the fifth stop is reached. Where the
 * bus STANDS between legs its dwell is added once, to the stops after it: the bus is at the end stop
 * at T and leaves at T + dwell. WHICH stops stand is not decided here: it is routeDwell()'s rule
 * (AGENTS.md E2/E5 — one pause per end stop, the same figure the cycle and the fleet are built from),
 * so the clock and the cycle cannot hold two opinions about where the time is spent. A leg boundary
 * that the route does not mark as an end stop therefore adds nothing, and the run's own first stop
 * (the bus has already stood before it departs) and last stop (it stands after arriving) move no
 * clock inside the run. The building block is busKinematics.stopArrivalMinutes, which is the one place
 * that turns links into times; this function only aligns its result with the solver's legs (the end
 * stop that closes one leg and opens the next is one place, so one time).
 *
 * Returns one array per leg, aligned to that leg's `stops`, or null when the route has no timed path:
 * an untimed route gets an empty column, never a made-up clock.
 */
export function stopClockOffsets(route, path, speedKmH, legs) {
    const arrivals = stopArrivalMinutes(0, path, speedKmH);
    if (!arrivals.length) return null;
    const list = Array.isArray(legs) ? legs : [];

    // The run's stops in order, with the shared end stop counted once.
    const sequence = [];
    list.forEach((leg) => {
        const stops = Array.isArray(leg && leg.stops) ? leg.stops : [];
        for (const stopId of stops) {
            if (!stopId) continue;
            if (sequence[sequence.length - 1] !== stopId) sequence.push(stopId);
        }
    });

    // WHERE it stands, from the same rule the cycle uses. `routeDwell()` has already decided which
    // stops are end stops and how many pauses each one contributes (E5: one per end stop). The clock
    // only decides whether that pause falls INSIDE this run — between its first and last stop.
    const standing = new Map();
    for (const row of routeDwell(route).rows) {
        if (row.appliedCount > 0 && Number.isFinite(row.minutes) && row.minutes > 0) {
            standing.set(row.stopId, { minutes: row.minutes, used: false });
        }
    }

    // Match the run's stops against the timed path in order (a waypoint the leg list skips is
    // stepped over rather than shifting every later time).
    const base = [];
    let cursor = 0;
    for (const stopId of sequence) {
        let at = -1;
        for (let k = cursor; k < arrivals.length; k++) {
            if (arrivals[k].stopId === stopId) { at = k; break; }
        }
        base.push(at >= 0 ? arrivals[at].minute : null);
        if (at >= 0) cursor = at + 1;
    }

    let added = 0;
    const runMinutes = base.map((minutes, index) => {
        const offset = minutes == null ? null : minutes + added;
        const pause = standing.get(sequence[index]);
        // A pause belongs to the stops AFTER it, and only one that happens during the run: the first
        // stop is reached at t=0 (the stand before departure is already in the cycle, not the clock)
        // and the last stop is where the run ends (its stand is before the next departure).
        if (pause && !pause.used && index > 0 && index < sequence.length - 1) {
            pause.used = true;
            added += pause.minutes;
        }
        return offset;
    });

    const perLeg = [];
    let position = 0;
    for (const leg of list) {
        const offsets = [];
        for (const stopId of (leg && leg.stops) || []) {
            if (!stopId) { offsets.push(null); continue; }
            if (position < sequence.length && sequence[position] === stopId) {
                offsets.push(runMinutes[position]);
                position++;
            } else if (position > 0 && sequence[position - 1] === stopId) {
                offsets.push(runMinutes[position - 1]);
            } else {
                offsets.push(null);
            }
        }
        perLeg.push(offsets);
    }
    return perLeg;
}

function describeWindow(window, periodLabel) {
    const end = Number(window.startMin) + Number(window.lengthMin);
    if (periodLabel) {
        return {
            id: 'period',
            label: periodLabel,
            clock: `${clockLabel(window.startMin)}–${clockLabel(end)}`,
            startMin: window.startMin,
            lengthMin: window.lengthMin
        };
    }
    return {
        id: 'daily',
        label: 'Whole day',
        clock: `${clockLabel(window.startMin)}–${clockLabel(end)}`,
        startMin: window.startMin,
        lengthMin: window.lengthMin
    };
}

/**
 * The report for one route in the window the app is showing.
 * Always returns an object; `available: false` carries a reason a planner can act on, because a
 * missing vehicle or an undescribed service must never read as "no passengers" (a zero).
 */
export function buildRouteCapacity(opKey, routeKey, od) {
    const route = state.operators?.[opKey]?.routes?.[routeKey] || null;
    if (!route) return { available: false, routeKey, reason: 'route not found' };
    if (!od || !Array.isArray(od.legs) || !od.legs.length) {
        return { available: false, routeKey, reason: 'this route has no allocated segments in this window' };
    }

    // Name the day type in the refusal. "No service described" beside an editor that is plainly
    // filled in is otherwise impossible to diagnose: a service can exist for another day type (an
    // override with no `base`), and the model only runs the active one.
    const dayType = state.activeDayTypeId || 'default';
    const { spec, source } = resolveService(route, state.activeDayTypeId);
    if (!spec) {
        return {
            available: false, routeKey,
            reason: `no service described for this route on the active day type (${dayType}), so it has no capacity`,
            fix: `Describe a frequency or timetable in 🕐 Route service, or give day type "${dayType}" a service.`
        };
    }

    const profile = buildRouteProfile(route);
    const path = profile.path;
    if (!path || !Number.isFinite(path.totalMinutes) || !(path.totalMinutes > 0)) {
        return { available: false, routeKey, reason: 'this route has no drivable path, so it has no cycle' };
    }

    const dwell = routeDwell(route);
    const cycleMinutes = path.totalMinutes + dwell.totalMinutes;
    const expanded = expandDepartures(spec, { cycleMinutes });
    if (expanded.needsCycle) {
        return {
            available: false, routeKey,
            reason: 'fleet-derived service needs a cycle, and this route has none yet'
        };
    }
    if (!expanded.out.length) {
        return { available: false, routeKey, reason: 'this service expands to no departures' };
    }

    const vehicle = findVehicle(state.vehicleLibrary, spec.vehicleId);
    // The departures the SOLVER assumed for this window, not a second expansion: if the allocation
    // was solved without departures in this window, the panel must say so instead of inventing a
    // service that the allocation never saw. `capacityWindow` is recorded by the solver for exactly
    // this reason.
    const window = od.capacityWindow;
    const inWindow = Array.isArray(od.departureMinutes) ? od.departureMinutes : [];
    if (!window || !inWindow.length) {
        return {
            available: false, routeKey,
            reason: 'this route has no departure inside the window the allocation was solved for',
            fix: 'Check its service span (or the cycle a fleet-derived service needs) in 🕐 Route service.'
        };
    }
    const legs = od.legs.map(leg => ({
        legIndex: leg.index,
        stops: leg.stopIds,
        board: (od.stopBoardings && od.stopBoardings[leg.index]) || {},
        alight: (od.stopAlightings && od.stopAlightings[leg.index]) || {}
    }));

    const stopOffsets = stopClockOffsets(route, path, profile.speedKmH, legs);
    // Where each rider gets OFF, from the solver's own cells, restricted to pairs that lie inside one
    // leg and in travel order. This is what makes an alighting the people who actually boarded: with
    // only the per-stop totals, a rider refused at stop 5 still "alighted" at stop 20 and drained the
    // bus a leg early (owner spotted the consequence: "why does the segment list below show flow for
    // the segments you show as 0?"). Cells change no boarding total — they only say who is who.
    const floatCells = od.allocFloat || {};
    const cellMatrix = od.legs.map(leg => {
        const order = new Map((leg.stopIds || []).map((id, i) => [id, i]));
        const out = {};
        for (const [so, row] of Object.entries(floatCells)) {
            const i = order.get(so);
            if (i == null) continue;
            for (const [sd, flow] of Object.entries(row || {})) {
                const j = order.get(sd);
                if (j == null || j <= i) continue;
                out[so] = out[so] || {};
                out[so][sd] = (out[so][sd] || 0) + (Number(flow) || 0);
            }
        }
        return out;
    });
    const loads = perDepartureLoads({ legs, departures: inWindow, window, vehicle, stopOffsets, cells: cellMatrix });
    const capacity = windowCapacity(loads.runs, vehicle);
    // The fleet is a DAILY figure, so it is the whole day's departures that are counted, through the
    // one interval method the editor and the preview use (AGENTS.md E2/E5).
    const fleet = routeFleet(expanded.out, path, profile.speedKmH, dwell.totalMinutes);
    const caps = vehicleCapacities(vehicle);

    return {
        available: true,
        routeKey,
        window: describeWindow(window, currentPeriodLabel()),
        service: {
            mode: spec.mode,
            source,
            departuresInWindow: loads.runs,
            departuresPerDay: expanded.out.length,
            // A rate, not an observation: the panel says so.
            headwayMin: loads.runs > 0 && window.lengthMin > 0 ? window.lengthMin / loads.runs : null
        },
        vehicle: vehicle
            ? {
                id: vehicle.id,
                name: vehicle.name,
                seated: caps.seated,
                standing: caps.standing,
                total: caps.total,
                seatsOnly: caps.standing <= 0
            }
            : null,
        capacityKnown: loads.capacityKnown && capacity.known,
        capacityPerRun: capacity.perRun,
        capacityWindow: capacity.places,
        loads,
        fleet: {
            vehicles: fleet.vehicles,
            cycleMinutes: fleet.cycleMinutes,
            runs: fleet.runs,
            busHours: fleet.busHours,
            busKm: fleet.busKm,
            // The minimum fleet is an operating floor, not a plan: no spares, no maintenance.
            note: 'minimum fleet: peak overlapping runs, both directions; no spares or maintenance'
        },
        provenance: {
            capacity: vehicle
                ? { badge: 'vehicle library', detail: `${vehicle.name}: ${caps.seated} seated + ${caps.standing} standing` }
                : { badge: 'no vehicle', detail: 'assign a vehicle in Route service; capacity is unknown, not zero' },
            departures: { badge: 'route service', detail: `${spec.mode} service, ${expanded.out.length} departures/day` },
            loads: { badge: 'uncalibrated', detail: 'head counts from the demand model, not observed loads' },
            arrival: ARRIVAL_ASSUMPTION,
            lowerBound: LOWER_BOUND_NOTE
        }
    };
}
