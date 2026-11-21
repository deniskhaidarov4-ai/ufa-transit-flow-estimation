// desireLayer.js — the DRAWING half of the demand desire lines.
//
// Kept out of mapLayers.js so the inspector can call it without an import cycle: this
// module imports only the shared map instance, and only mapLayers (to clear on a layer
// change) and the inspector (to draw) import it back.
//
// What it draws, and why each choice:
//   - SOLID straight lines (owner, 2026-02-19). Dashed read as "approximate"; these are a
//     schematic of flows, and the colour already carries the caution.
//   - colour from the SAME seven-band ramp as the demand heatmaps, applied to pair flows
//     (desireLines.flowThresholds), so line colour means one thing across the whole tool.
//   - ARROWHEADS as an origin/destination indicator, not a flow claim. Every tour is a
//     round trip with both legs placed at once, so the pair flow is symmetric today. The
//     arrows say which end is the origin side — a residential cell against an office cell
//     points one way, an evenly matched pair carries none, and more arrows mean a stronger
//     dichotomy (desireLines.pairDirectionalArrows).
//   - lines end at partner PLACE centroids, because a place is what the model solves.
//     Drawing to zone polygons would imply a zone-to-zone matrix that does not exist.
//   - a capped set, not everything: the selection covers a requested share of the cell's
//     flows (desireLines.selectPartners).

import { map } from './leaflet.js';

const FALLBACK_COLOR = '#6c757d';

let group = null;

export function clearDesireLines() {
    if (!group) return;
    group.clearLayers();
    if (map.hasLayer(group)) map.removeLayer(group);
    group = null;
}

function rgb(color) {
    if (Array.isArray(color) && color.length >= 3) return `rgb(${color[0]},${color[1]},${color[2]})`;
    return FALLBACK_COLOR;
}

// A small triangle at fraction t along from→to, pointing towards `to`.
// Built in local metric space (longitude scaled by cos(latitude)) so the triangle is not
// stretched by the projection, then converted back to lat/lon.
function arrowTriangle(from, to, t) {
    const cosLat = Math.cos(((from.lat + to.lat) / 2) * Math.PI / 180) || 1;
    const x0 = from.lon * cosLat, y0 = from.lat;
    const x1 = to.lon * cosLat, y1 = to.lat;
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;      // along the line
    const px = -uy, py = ux;                 // across it
    const size = Math.min(0.004, Math.max(0.0012, len * 0.08));
    const cx = x0 + dx * t, cy = y0 + dy * t;
    const tip = [cx + ux * size * 0.6, cy + uy * size * 0.6];
    const base = [cx - ux * size * 0.4, cy - uy * size * 0.4];
    const left = [base[0] + px * size * 0.45, base[1] + py * size * 0.45];
    const right = [base[0] - px * size * 0.45, base[1] - py * size * 0.45];
    return [tip, left, right].map(([x, y]) => [y, x / cosLat]);
}

/**
 * from:     { lat, lon } of the inspected cell centroid
 * partners: selectPartners().partners, each optionally carrying
 *           color ([r,g,b] from flowColor), arrows (0..3) and direction
 */
export function drawDesireLines({ from, partners = [] } = {}) {
    clearDesireLines();
    const list = Array.isArray(partners)
        ? partners.filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon))
        : [];
    if (!from || !Number.isFinite(from.lat) || !Number.isFinite(from.lon) || !list.length) {
        return { drawn: 0 };
    }

    group = L.layerGroup();
    const maxValue = list.reduce((m, p) => Math.max(m, Number(p.value) || 0), 0) || 1;

    for (const partner of list) {
        const to = { lat: partner.lat, lon: partner.lon };
        const color = rgb(partner.color);
        // Thickness reads the flow; the square root keeps one dominant partner from
        // erasing the others without making small flows invisible.
        const weight = 1.5 + 6 * Math.sqrt((Number(partner.value) || 0) / maxValue);

        L.polyline([[from.lat, from.lon], [to.lat, to.lon]], {
            color,
            weight,
            opacity: 0.85,
            lineCap: 'round'
        }).bindTooltip(
            // The partner view supplies its own wording, because the three layers count three
            // different things and a generic "one-way trips" would be wrong in two of them.
            partner.tooltip || (
                `${Math.round(Number(partner.value) || 0).toLocaleString()} one-way trips/day`
                + ` · ${((Number(partner.share) || 0) * 100).toFixed(1)}% of this cell's flows`
            ),
            { sticky: true }
        ).addTo(group);

        const arrows = Math.max(0, Math.min(3, Math.round(Number(partner.arrows) || 0)));
        if (arrows > 0) {
            const towardsPartner = partner.direction !== 'partner-to-self';
            const a = towardsPartner ? from : to;
            const b = towardsPartner ? to : from;
            for (let i = 0; i < arrows; i++) {
                const t = arrows === 1 ? 0.55 : 0.38 + (0.44 * i) / (arrows - 1);
                L.polygon(arrowTriangle(a, b, t), {
                    color,
                    weight: 1,
                    fillColor: color,
                    fillOpacity: 1,
                    interactive: false
                }).addTo(group);
            }
        }
    }

    group.addTo(map);
    return { drawn: list.length };
}
