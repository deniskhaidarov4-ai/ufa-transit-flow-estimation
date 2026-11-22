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
import { routeFleet } from './busKinematics.js';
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

    const { spec, source } = resolveService(route, state.activeDayTypeId);
    if (!spec) {
        return {
            available: false, routeKey,
            reason: 'no service described for this route, so it has no capacity',
            fix: 'Describe a frequency or timetable in 🕐 Route service.'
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

    const loads = perDepartureLoads({ legs, departures: inWindow, window, vehicle });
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
