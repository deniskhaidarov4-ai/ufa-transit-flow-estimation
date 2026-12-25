// transitModes.js — the transit modes a route and a vehicle model can belong to.
//
// Pure: no state import, no DOM, so the migration and the node checks can use it.
// This is the single list of modes. A route and a vehicle model carry one, and every
// reader goes through normalizeMode() so a missing or junk value lands on bus.

import { t } from './i18n.js';

export const TRANSIT_MODES = ['bus', 'trolleybus', 'tram', 'railroad', 'subway', 'ferry'];
export const DEFAULT_TRANSIT_MODE = 'bus';

export const MODE_LABELS = {
    bus: 'Bus',
    trolleybus: 'Trolleybus',
    tram: 'Tram',
    railroad: 'Railroad',
    subway: 'Subway',
    ferry: 'Ferry'
};

// The shared geometry group each mode belongs to. Bus and trolleybus share the road
// network. The rail and water modes use their own drawn lines.
export const MODE_GEOMETRY_GROUP = {
    bus: 'road',
    trolleybus: 'road',
    tram: 'line',
    railroad: 'line',
    subway: 'line',
    ferry: 'line'
};

export function isTransitMode(value) {
    return typeof value === 'string' && TRANSIT_MODES.includes(value);
}

// Total and idempotent: a missing, unknown or malformed value becomes the fallback
// (bus unless another valid mode is named). A valid mode is returned unchanged.
export function normalizeMode(value, fallback = DEFAULT_TRANSIT_MODE) {
    if (isTransitMode(value)) return value;
    return isTransitMode(fallback) ? fallback : DEFAULT_TRANSIT_MODE;
}

export function modeLabel(value) {
    const key = normalizeMode(value);
    return t('mode.' + key) || MODE_LABELS[key];
}

// One HTML mode pill, shared by every route selector and route list. A native
// <select> cannot hold markup, so selectors show this pill beside the control.
export function modePillHtml(value) {
    const key = normalizeMode(value);
    const label = modeLabel(key);
    const title = t('sidebar.routeModeTitle', { mode: label });
    const esc = (text) => String(text)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    return `<span class="mode-badge" data-mode-key="${key}" title="${esc(title)}">${esc(label)}</span>`;
}

export function modeGeometryGroup(value) {
    return MODE_GEOMETRY_GROUP[normalizeMode(value)];
}

// Tram, railroad, subway and ferry use drawn lines, not OSRM road geometry.
export function isCustomGeometryMode(value) {
    return modeGeometryGroup(value) === 'line';
}

// The stop kind a new stop gets on a route of this mode. Bus and trolleybus share road
// stops (kind 'bus'). A rail or water route gives a stop of its own mode. A missing mode
// becomes bus, so an orphan stop stays a bus stop.
export function stopTypeForMode(value) {
    const mode = normalizeMode(value);
    return mode === 'trolleybus' ? 'bus' : mode;
}

// A stop joins a route of its own kind: bus and trolleybus routes take bus stops, and a rail
// or water route takes stops of its own mode. A waypoint may join any route, because it only
// marks geometry between route stops.
export function stopFitsRoute(stop, route) {
    if (!stop) return false;
    if (stop.isWaypoint) return true;
    return (stop.stopType || 'bus') === stopTypeForMode(route && route.mode);
}

// True once a route has stops or a drawn line. From then on its mode is fixed: its
// stops, geometry and timings belong to the mode that built them. Road geometry can
// only exist between stops, so stops already cover the drawn-segment case.
export function routeModeLocked(route) {
    if (!route || typeof route !== 'object') return false;
    if (route.lineId) return true;
    if (Array.isArray(route.lines) && route.lines.some(entry => entry && entry.lineId)) return true;
    return Array.isArray(route.stopRefs) && route.stopRefs.length > 0;
}
