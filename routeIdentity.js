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

export function routeTitle(route, routeKey = '') {
    const number = normalizeRouteNumber(route && route.number, routeKey) || String(routeKey || '?');
    const name = normalizeRouteName(route && route.name);
    return name ? `${number} — ${name}` : number;
}
