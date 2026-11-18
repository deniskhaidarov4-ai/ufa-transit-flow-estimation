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
// Both DIRECTIONS are included, and they are not the same picture: a return run travels the same
// road the other way, so its position is mirrored along the path. Drawing return buses on the
// forward path would show them driving the wrong way up a street.
//
// What this is NOT: a load model. A dot says a vehicle is here. How many people are on it comes
// from demand (2.4.3), and until then every circle is hollow (busStyle.js).

import { state } from './state.js';
import { resolveService } from './operatingModel.js';
import { buildRouteProfile } from './routeProfile.js';
import { expandDepartures } from './serviceSchedule.js';
import { busesOnRoute, positionAtKm } from './busKinematics.js';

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

// Buses for one route at one minute. `direction` is 'out' or 'ret'; a return bus is the same
// vehicle coming back, so its geometry is mirrored rather than re-derived.
export function busesForRoute(route, serviceSpec, minute) {
    if (!serviceSpec) return [];
    const profile = buildRouteProfile(route);
    const path = profile.path;
    if (!path || !(path.totalKm > 0)) return [];

    const expanded = expandDepartures({ ...serviceSpec, departuresReturn: serviceSpec.departuresReturn || [] });
    const out = busesOnRoute(expanded.out || [], path, profile.speedKmH, minute)
        .map(bus => ({ ...bus, direction: 'out' }));
    const back = busesOnRoute(expanded.ret || [], path, profile.speedKmH, minute)
        .map(bus => {
            // Mirror along the path: a bus that has travelled 3 km of a 10 km route coming back
            // is 7 km from the start of the forward direction.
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

    for (const entry of routes) {
        const spec = entry.service && entry.service.spec;
        if (!spec) { withoutService.push(`${entry.opKey} · ${entry.routeKey}`); continue; }
        const positions = busesForRoute(entry.route, spec, minute);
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

    return { buses, drawn, withoutService, routeCount: routes.length };
}
