// busLayer.js — buses as circles on the actual map.
//
// The owner's scheme (2026-02-19): a bus is a plain circle, filled by how loaded it is —
// levels 1 to 3 green, 4 amber, 5 red. That is a LOAD picture, so it cannot be complete yet:
// load comes from demand in 2.4.3. Until then the same circles are drawn hollow and grey,
// with a tooltip that says so. Drawing them green because "we have no data" would be a lie by
// omission — green reads as "there is room" on a map where we simply do not know.
//
// This module is loaded LAZILY, by dynamic import, from the preview. Reason: it needs the live
// Leaflet map, and the editor modules must not pull Leaflet into their import graph or they
// stop being testable without a map (see persistence.js for the same lesson learned).

import { map } from './leaflet.js';
import { busCircleStyle, busTooltip } from './busStyle.js';

// Re-exported so callers that already import the layer do not need a second import. The rules
// themselves live in busStyle.js, which is pure and therefore testable without a map.
export { BUS_COLOURS, busCircleStyle, busTooltip, busColourForLevel, busLegend } from './busStyle.js';

let busLayer = null;

function ensureLayer() {
    if (!busLayer) {
        busLayer = (typeof L !== 'undefined' && L.layerGroup) ? L.layerGroup() : null;
        if (busLayer) busLayer.addTo(map);
    }
    return busLayer;
}

export function clearBusLayer() {
    if (busLayer) busLayer.clearLayers();
}

export function hideBusLayer() {
    if (busLayer) { map.removeLayer(busLayer); busLayer = null; }
}

// Green 1–3, amber 4, red 5. Grey and hollow when the load is not known.

// Draw one frame. `levelOf(bus)` returns a 1–5 level or null; 2.4.1 always passes null, and
// when 2.4.3 lands the caller starts returning real levels without anything else changing.
export function showBusesOnMap(buses, { levelOf = () => null } = {}) {
    const layer = ensureLayer();
    if (!layer) return 0;
    layer.clearLayers();
    for (const bus of Array.isArray(buses) ? buses : []) {
        const level = levelOf(bus);
        const marker = L.circleMarker([bus.lat, bus.lon], busCircleStyle(level));
        marker.bindTooltip(busTooltip(bus, level), { direction: 'top' });
        marker.addTo(layer);
    }
    return (buses || []).length;
}

export function isBusLayerVisible() {
    return Boolean(busLayer);
}
