// busLayer.js — buses as circles on the actual map.
//
// The owner's scheme (2026-02-19): a bus is a plain circle, filled by how loaded it is — levels
// 1 to 3 green, 4 amber, 5 red, and the seats-only 1-2-5 scale where the vehicle has no standing
// room. The level and the head count behind it now arrive with each bus from vehicleLoads.js; a
// minute the solve did not cover is still drawn hollow and grey, with a tooltip that says why.
// Drawing it green because "we have no data" would be a lie by omission — green reads as "there is
// room" on a map where we simply do not know.
//
// This module is loaded LAZILY, by dynamic import, from the panel that draws the simulation. It
// needs the live Leaflet map, and the editor modules must not pull Leaflet into their import
// graph or they stop being testable without a map (see persistence.js for the same lesson).
//
// REWRITTEN 2026-02-19 after a real bug: the layer was a single group that every caller cleared.
// Showing a second route therefore erased the first, and — because nothing moved the map — the
// new circles were usually drawn off-screen, so the button appeared to do nothing at all. Now
// each route draws into its own group, and drawing can focus the map on what was just drawn.

import { map } from './leaflet.js';
import { busCircleStyle, busTooltip } from './busStyle.js';

// Re-exported so callers that already import the layer do not need a second import. The rules
// themselves live in busStyle.js, which is pure and therefore testable without a map.
export { BUS_COLOURS, busCircleStyle, busTooltip, busColourForLevel, busLegend } from './busStyle.js';

// One group per key, so a route can be updated without disturbing the others. Keys are route
// labels ("Op · 39") or the simulation's single group.
const groups = new Map();
let attached = false;

function ensureRoot() {
    if (typeof L === 'undefined' || !L.layerGroup) return null;
    if (!attached) {
        // No separate root group object is needed: each key's group is added to the map directly,
        // which keeps `map.hasLayer` meaningful for each one.
        attached = true;
    }
    return true;
}

function groupFor(key) {
    if (!ensureRoot()) return null;
    let group = groups.get(key);
    if (!group) {
        group = L.layerGroup();
        group.addTo(map);
        groups.set(key, group);
    }
    return group;
}

// Draw (or replace) one group. `loadOf(bus)` returns vehicleLoads' descriptor (level, head count,
// capacity, or a reason it is unknown); `levelOf(bus)` is kept for a caller that has a level but no
// descriptor, and such a marker's tooltip still says the number is missing rather than implying one.
export function drawBuses(key, buses, { levelOf = () => null, loadOf = null } = {}) {
    const group = groupFor(key);
    if (!group) return 0;
    group.clearLayers();
    for (const bus of Array.isArray(buses) ? buses : []) {
        if (!Number.isFinite(bus.lat) || !Number.isFinite(bus.lon)) continue;
        const load = loadOf ? loadOf(bus) : null;
        const level = load && load.known ? load.level : levelOf(bus);
        const marker = L.circleMarker([bus.lat, bus.lon], busCircleStyle(level));
        marker.bindTooltip(busTooltip(bus, load), { direction: 'top' });
        marker.addTo(group);
    }
    return group.getLayers().length;
}

export function clearBuses(key) {
    const group = groups.get(key);
    if (!group) return;
    group.clearLayers();
}

// Remove every group this module owns. Used when the simulation is switched off.
export function clearBusLayer() {
    for (const [key, group] of groups) {
        if (map.hasLayer(group)) map.removeLayer(group);
        groups.delete(key);
    }
    attached = false;
}

// Kept for callers written before groups existed: one shared group that behaves as it used to.
export function showBusesOnMap(buses, options = {}) {
    return drawBuses('__default__', buses, options);
}

export function hideBusLayer() {
    clearBusLayer();
}

// Move the map so the drawn buses are actually visible. This is the fix for "I pressed the button
// and nothing happened": the circles were being drawn somewhere else in the city. Dirty rects are
// padded, and a single bus still gets a sensible zoom rather than the maximum.
export function focusOnPoints(points, { maxZoom = 16 } = {}) {
    const usable = (Array.isArray(points) ? points : [])
        .filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon));
    if (!usable.length || !map || !L.latLngBounds) return false;
    const bounds = L.latLngBounds(usable.map(p => [p.lat, p.lon]));
    if (!bounds.isValid()) return false;
    if (usable.length === 1) {
        map.setView(bounds.getCenter(), Math.max(map.getZoom() || 12, 14));
        return true;
    }
    map.fitBounds(bounds.pad(0.08), { maxZoom });
    return true;
}

export function focusOnBuses(key, options) {
    const group = groups.get(key);
    if (!group) return false;
    const points = group.getLayers().map(layer => {
        const latlng = layer.getLatLng && layer.getLatLng();
        return latlng ? { lat: latlng.lat, lon: latlng.lng } : null;
    });
    return focusOnPoints(points, options);
}

export function isBusLayerVisible() {
    return groups.size > 0;
}

export function busGroupKeys() {
    return [...groups.keys()];
}
