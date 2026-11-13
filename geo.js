// geo.js — shared geodesic helpers.
// Extracted from api.js to break the api.js ↔ grid.js cycle.
// Pure math, no imports.
//
// v2.3.11.1: added getCellRowFloat / getCellColFloat / getCellIndexAt
// so map.js (inspector) and grid.js/baseline.js (accessors) share a
// single row/col convention. Documentation only on the convention —
// no behavior change. See the "Grid cell lookup" block below.

export function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; const dLat = (lat2 - lat1) * Math.PI / 180; const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon/2) * Math.sin(dLon/2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

export function getRoadDistance(path, s1, s2) {
    if (!path || path.length < 2) return getDistance(s1.lat, s1.lon, s2.lat, s2.lon);
    let total = 0; for (let i = 0; i < path.length - 1; i++) { total += getDistance(path[i][0], path[i][1], path[i+1][0], path[i+1][1]); } return total;
}

// Web Mercator Y projection (matches Leaflet's EPSG:3857 coordinate system)
export function getMercatorY(lat) {
    return Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
}

// ─────────────────────────────────────────────────────────────────
// Grid cell lookup (v2.3.11.1)
//
// Canonical convention used by grid.js, baseline.js, and map.js:
//   row (from north) = (Y(north) − Y(lat)) / (Y(north) − Y(south)) * height
//   col              = (lon − west) / (east − west) * width
//
// `meta` is expected to have: north, south, west, east, width, height.
// Offsets follow the existing convention: pass the grid's offset
// (state.populationGridOffset / state.baselineGridOffset) as `offset`.
//
// NOTE (2.3.12 spatial-audit): data arrays (ufa_population.json,
// ufa_osm_baseline.json) are linear-degree spaced, but row indexing
// here is Web Mercator to match Leaflet's canvas. The two conventions
// drift by 1–2 cells at mid-bbox. Accepted as-is because the urban
// core (calibration focus) is spatially smooth and Voronoi uses a
// linear convention on its own (see geometry.js). If bbox expands
// or rural stops become primary, revisit — likely by switching all
// accessors to linear indexing.
// ─────────────────────────────────────────────────────────────────

export function getCellRowFloat(lat, meta) {
    const yTop = getMercatorY(meta.north);
    const yBot = getMercatorY(meta.south);
    return (yTop - getMercatorY(lat)) / (yTop - yBot) * meta.height;
}

export function getCellColFloat(lon, meta) {
    return (lon - meta.west) / (meta.east - meta.west) * meta.width;
}

export function getCellIndexAt(lat, lon, meta, offset = { x: 0, y: 0 }) {
    const adjLat = lat - (offset.y || 0);
    const adjLon = lon - (offset.x || 0);
    if (adjLat > meta.north || adjLat < meta.south || adjLon < meta.west || adjLon > meta.east) return null;
    const row = Math.floor(getCellRowFloat(adjLat, meta));
    const col = Math.floor(getCellColFloat(adjLon, meta));
    if (row < 0 || row >= meta.height || col < 0 || col >= meta.width) return null;
    return { row, col, idx: row * meta.width + col };
}