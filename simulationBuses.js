// simulationBuses.js — where is every bus of every route shown, at a given minute?
//
// This is the whole of the "simulation time" feature, and it is intentionally pure: give it a
// minute, get back positions. The map layer draws what it returns and does no arithmetic, so a
// circle can never disagree with the timetable that produced it.
//
// Routes answer independently — that is what "synchronise the routes" means. Route 39 and route
// 12 are asked the same question and their buses are drawn together, because a bus network is
// not one route at a time. Previously each movement preview cleared the map and drew its own
// route, so showing a second route appeared to do nothing.
//
// WHAT IS DRAWN DEPENDS ON THE ROUTE'S SHAPE (routeShape.js), and this is the fix for a real
// mistake: the code used to mirror the outgoing times into a "return" leg and draw those vehicles
// travelling the same road backwards. On a closed loop that bus does not exist — the same vehicle
// carries on round — and on a one-directional route there is no return road in our data at all.
//
//   loop      departures wrap round the loop and keep going. One direction of travel.
//   oneway    departures run from the first stop to the last and stop.
//   return    out AND back, because the planner declared that this road is travelled both ways.
//
// A return leg is drawn only for 'return' routes, so a second set of vehicles is never invented
// from a stop list.
//
// What this is NOT: a load model. A dot says a vehicle is here. How many people are on it comes
// from demand (2.4.3), and until then every circle is hollow (busStyle.js).

import { state } from './state.js';
import { resolveService } from './operatingModel.js';
import { buildRouteProfile } from './routeProfile.js';
import { expandDepartures } from './serviceSchedule.js';
import { busesOnRoute, positionAtKm, routeMinutes } from './busKinematics.js';
import { routeShape, drawsReturnLeg, stopListCloses } from './routeShape.js';

// Every route currently switched on in the sidebar, with its resolved service. Kept as its own
// function because the sidebar and the panel need the same list for different reasons.
export function visibleRoutes(dayTypeId) {
    const out = [];
    for (const opKey of Object.keys(state.operators || {})) {
        const operator = state.operators[opKey] || {};
        if (operator.visible === false) continue;
        for (const routeKey of Object.keys(operator.routes || {})) {
            const route = operator.routes[routeKey];
            if (!route || route.visible === false) continue;
            out.push({ opKey, routeKey, route, service: resolveService(route, dayTypeId) });
        }
    }
    return out;
}

// Buses for one route at one minute, as the route's own shape allows.
export function busesForRoute(route, serviceSpec, minute, note) {
    if (!serviceSpec) return [];
    const profile = buildRouteProfile(route);
    const path = profile.path;
    if (!path || !(path.totalKm > 0)) return [];

    const shape = routeShape(route);
    const expanded = expandDepartures({ ...serviceSpec, departuresReturn: serviceSpec.departuresReturn || [] });

    if (shape === 'loop') {
        const loopMinutes = routeMinutes(path, profile.speedKmH);
        if (!(loopMinutes > 0)) return [];
        const closed = stopListCloses(route);
        if (note) note.loopNotClosed = !closed;
        // A loop bus has no end: at time t it is (t - departure) minutes into the lap, wrapping
        // as many times as it has been round. Only buses that have actually departed appear, and
        // they keep appearing until the service span ends — no mirrored copy, because this is the
        // same vehicle continuing.
        const spanEnd = Number.isFinite(serviceSpec.span?.[1]) ? serviceSpec.span[1] : 1440;
        const out = [];
        for (const departure of expanded.out || []) {
            if (minute < departure || minute > spanEnd + loopMinutes) continue;
            const elapsed = minute - departure;
            // The last lap is the one that finishes after the span: a bus caught mid-lap is still
            // a bus on the road, not one that has finished.
            const km = (elapsed / loopMinutes) * path.totalKm;
            const wrapped = closed ? ((km % path.totalKm) + path.totalKm) % path.totalKm : km;
            if (!closed && km > path.totalKm) continue;
            const position = positionAtKm(path, wrapped);
            out.push({
                lat: position.lat, lon: position.lon, km: wrapped,
                departureMinute: departure, direction: 'loop',
                lap: Math.floor(elapsed / loopMinutes) + 1
            });
        }
        return out;
    }

    const out = busesOnRoute(expanded.out || [], path, profile.speedKmH, minute)
        .map(bus => ({ ...bus, direction: 'out' }));

    if (!drawsReturnLeg(route)) return out;

    // Only a declared there-and-back route has return runs, and they run along the same road the
    // other way: a bus 3 km into a 10 km route coming back is 7 km from the start.
    const back = busesOnRoute(expanded.ret || [], path, profile.speedKmH, minute)
        .map(bus => {
            const mirrored = positionAtKm(path, path.totalKm - bus.km);
            return { ...bus, lat: mirrored.lat, lon: mirrored.lon, direction: 'ret' };
        });
    return [...out, ...back];
}

// Everything the map should show at this minute, plus an honest account of what is missing: a
// route with no service is not an error, but it must be visible in the panel, not silently absent.
export function busesAt(minute, dayTypeId) {
    const routes = visibleRoutes(dayTypeId);
    const buses = [];
    const drawn = [];
    const withoutService = [];
    const shapeProblems = [];

    for (const entry of routes) {
        const spec = entry.service && entry.service.spec;
        if (!spec) { withoutService.push(`${entry.opKey} · ${entry.routeKey}`); continue; }
        const note = {};
        const positions = busesForRoute(entry.route, spec, minute, note);
        if (note.loopNotClosed) {
            shapeProblems.push(`${entry.opKey} · ${entry.routeKey} is marked a loop but does not end where it starts`);
        }
        if (positions.length) {
            drawn.push(`${entry.opKey} · ${entry.routeKey}`);
            for (const bus of positions) {
                buses.push({
                    ...bus,
                    opKey: entry.opKey,
                    routeKey: entry.routeKey,
                    label: `${entry.opKey} · ${entry.routeKey}`
                });
            }
        }
    }

    return { buses, drawn, withoutService, shapeProblems, routeCount: routes.length };
}
