import { normalizeMode } from './transitModes.js';

// routeIdentity.js — the two human labels of a route: its number and its name.
//
// Pure: no state import, no DOM. The route key in the operators map is the route number,
// so a rename of the number is also the identifier rename the app has always done.
// Schema 32 gave every route a stored `number` and a stored `name` (the name may be
// empty). routeTitle() is the one way a surface prints them: number first, then the
// name when there is one.

export function normalizeRouteNumber(value, fallbackKey = '') {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (raw) return raw;
    const fallback = fallbackKey == null ? '' : String(fallbackKey).trim();
    return fallback;
}

export function normalizeRouteName(value) {
    return typeof value === 'string' ? value.trim() : '';
}

// Route scope: a municipal route stays inside one municipality; an intermunicipal route
// connects municipalities. Old routes and junk values read as municipal.
export const ROUTE_SCOPE_MUNICIPAL = 'municipal';
export const ROUTE_SCOPE_INTERMUNICIPAL = 'intermunicipal';

export function normalizeRouteScope(value) {
    return value === ROUTE_SCOPE_INTERMUNICIPAL ? ROUTE_SCOPE_INTERMUNICIPAL : ROUTE_SCOPE_MUNICIPAL;
}

// A route number is unique inside one operator and one mode. One operator can run two modes
// with the same number (a tram and a trolleybus), and those two routes have different keys.
export function routeNumberConflict(routes, number, mode, ignoreKey = null) {
    if (!routes || typeof routes !== 'object') return null;
    const wantedNumber = normalizeRouteNumber(number);
    const wantedMode = normalizeMode(mode);
    for (const key of Object.keys(routes)) {
        if (ignoreKey != null && key === ignoreKey) continue;
        const route = routes[key];
        if (!route) continue;
        if (normalizeRouteNumber(route.number, key) === wantedNumber && normalizeMode(route.mode) === wantedMode) {
            return key;
        }
    }
    return null;
}

// The route number is the map key unless another route already holds that key, such as the
// route of another mode with the same number. Then the mode names the extra key.
export function freeRouteKey(routes, number, mode, ignoreKey = null) {
    const baseNumber = normalizeRouteNumber(number);
    const map = routes && typeof routes === 'object' ? routes : {};
    const taken = (key) => Object.prototype.hasOwnProperty.call(map, key) && key !== ignoreKey;
    if (!taken(baseNumber)) return baseNumber;
    const modeKey = normalizeMode(mode);
    let key = `${baseNumber} (${modeKey})`;
    if (!taken(key)) return key;
    let n = 2;
    while (taken(`${baseNumber} (${modeKey} ${n})`)) n++;
    return `${baseNumber} (${modeKey} ${n})`;
}

export function routeTitle(route, routeKey = '') {
    const number = normalizeRouteNumber(route && route.number, routeKey) || String(routeKey || '?');
    const name = normalizeRouteName(route && route.name);
    return name ? `${number} — ${name}` : number;
}
