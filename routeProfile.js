// routeProfile.js — one place that turns a route into travel times.
//
// Both the schedule editor and the movement preview need the same answer to the same
// question: how long does this route take, link by link? Computing it twice is how the two
// screens start disagreeing about when a bus reaches the fifth stop.
//
// The chain, in order, for each link between consecutive stops:
//   1. the planner's typed time for this exact stop pair (shared by every route over it)
//   2. otherwise the link length ÷ the route's speed, or ÷ the global speed if the route has none
//
// Every link time is rounded to WHOLE MINUTES by roundSegmentMinutes(), typed or derived, so the
// column a planner reads, the sum in the total, and the time the bus actually takes are the same
// numbers. A 200 m link is one minute rather than 0.67 — a link cannot take no time.
//
// Nothing derived is ever written back into state.segmentTimes: a stored derivation would
// freeze today's speed into the data and make a later speed change silently do nothing.

import { state } from './state.js';
import { buildRoutePath } from './busKinematics.js';
import { getSegmentGeometry } from './api.js';
import { segmentMinutes, countOverrides, setSegmentTime, roundSegmentMinutes, segmentTimeFor, segmentKey } from './segmentTimes.js';
import { getDistance } from './geo.js';
import { normalizeMode, isCustomGeometryMode } from './transitModes.js';
import { routeCurveCapKmH, customRoutePathResolver } from './trackCurves.js';

// The speed to fall back on for links without a typed time. Per-route speed ships EMPTY by
// default and falls back to the global 18 km/h (AGENTS.md, 2.4 data-owed list), and the UI
// marks an unsourced speed as a placeholder.
export function routeSpeed(route) {
    const perRoute = Number(route && route.speedKmH);
    if (Number.isFinite(perRoute) && perRoute > 0) return { speedKmH: perRoute, sourced: true };
    const global = Number(state.modelConstants?.speedKmH);
    const speedKmH = Number.isFinite(global) && global > 0 ? global : 18;
    return { speedKmH, sourced: false };
}

// Consecutive stop pairs of a route, in travel order. Waypoints included: a bus really does
// pass through them, and leaving them out would misplace every arrival after one.
export function routeLinks(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    const ids = refs.map(r => r && r.id).filter(Boolean);
    const links = [];
    for (let i = 1; i < ids.length; i++) links.push({ fromStopId: ids[i - 1], toStopId: ids[i] });
    return links;
}

// The full travel profile of a route: geometry, per-link times and where each time came from.
export function buildRouteProfile(route) {
    const baseSpeed = routeSpeed(route);
    // v34: a route on a custom line runs at the lower of its own speed and the line's curve cap.
    const curveCapKmH = routeCurveCapKmH(route, state.curveRules, state.trackLines, baseSpeed.speedKmH);
    const speedKmH = curveCapKmH != null ? Math.min(baseSpeed.speedKmH, curveCapKmH) : baseSpeed.speedKmH;
    const sourced = baseSpeed.sourced;
    const mode = route && route.mode;
    const customMode = isCustomGeometryMode(mode);
    const custom = customMode
        ? customRoutePathResolver(route, state.stopDatabase, state.trackLines, state.curveRules, baseSpeed.speedKmH)
        : null;
    const getPath = customMode
        ? (a, b) => (custom ? custom.pathBetween(a, b) : null)
        : (a, b) => getSegmentGeometry(a, b);
    const ids = (Array.isArray(route && route.stopRefs) ? route.stopRefs : []).map(r => r && r.id).filter(Boolean);
    const overrides = state.segmentTimes || {};

    const path = buildRoutePath(
        ids,
        id => state.stopDatabase?.[id] || null,
        getPath,
        // The default for each link is length ÷ speed, computed here because this is the only
        // layer that knows both the geometry and the speed.
        (fromId, toId, km) => segmentMinutes(overrides, fromId, toId, roundSegmentMinutes((km / speedKmH) * 60), mode)
    );

    const links = path.links.map(link => ({
        ...link,
        derivedMinutes: speedKmH > 0 ? roundSegmentMinutes((link.km / speedKmH) * 60) : 0,
        isManual: link.source === 'manual'
    }));

    return {
        path,
        links,
        speedKmH,
        speedSourced: sourced,
        curveCapKmH,
        stopIds: ids,
        manual: countOverrides(overrides, links, mode)
    };
}

// A row per link, ready for the editor table. `manualMinutes` is null when the planner has not
// typed anything, so the UI can show the derived value greyed out and the box empty.
export function segmentRows(route) {
    const profile = buildRouteProfile(route);
    const overrides = state.segmentTimes || {};
    const mode = route && route.mode;
    return {
        profile,
        rows: profile.links.map((link, index) => {
            const typed = segmentTimeFor(overrides, link.fromStopId, link.toStopId, mode);
            return {
                index,
                fromStopId: link.fromStopId,
                toStopId: link.toStopId,
                fromName: stopName(link.fromStopId),
                toName: stopName(link.toStopId),
                km: link.km,
                derivedMinutes: link.derivedMinutes,
                manualMinutes: Number.isFinite(typed) && typed > 0 ? typed : null,
                minutes: link.minutes,
                isManual: link.isManual,
                straight: link.km > 0 && !hasGeometry(link.fromStopId, link.toStopId, route)
            };
        })
    };
}

function stopName(id) {
    return state.stopDatabase?.[id]?.name || id;
}

function hasGeometry(fromId, toId, route) {
    if (isCustomGeometryMode(route && route.mode)) {
        const speed = routeSpeed(route).speedKmH;
        const custom = customRoutePathResolver(route, state.stopDatabase, state.trackLines, state.curveRules, speed);
        return Boolean(custom && custom.pathBetween(fromId, toId));
    }
    return Boolean(getSegmentGeometry(fromId, toId));
}

// Write a typed time (or clear it with a blank/zero value). Returns the profile so the caller
// can repaint without rebuilding.
export function applySegmentTime(route, fromStopId, toStopId, minutes) {
    state.segmentTimes = state.segmentTimes || {};
    setSegmentTime(state.segmentTimes, fromStopId, toStopId, minutes, route && route.mode);
    return buildRouteProfile(route);
}

// Total travel time of a route in minutes, for the schedule editor's summary line.
export function routeTravelMinutes(route) {
    return buildRouteProfile(route).path.totalMinutes;
}

// How many other routes use a link, so the editor can warn that a typed time propagates.
export function routesSharingLink(fromStopId, toStopId, exceptRouteKey, mode = 'bus') {
    const wanted = normalizeMode(mode);
    const out = [];
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            if (`${opKey}||${routeKey}` === exceptRouteKey) continue;
            const other = routes[routeKey] || {};
            if (normalizeMode(other.mode) !== wanted) continue;
            const ids = (other.stopRefs || []).map(r => r && r.id);
            for (let i = 1; i < ids.length; i++) {
                if (ids[i - 1] === fromStopId && ids[i] === toStopId) { out.push(`${opKey} · ${routeKey}`); break; }
            }
        }
    }
    return out;
}

// Straight-line length of a link, for the editor when geometry is missing.
export function straightLinkKm(fromStopId, toStopId) {
    const a = state.stopDatabase?.[fromStopId];
    const b = state.stopDatabase?.[toStopId];
    if (!a || !b) return 0;
    return getDistance(a.lat, a.lon, b.lat, b.lon);
}
