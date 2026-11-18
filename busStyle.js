// busStyle.js — how a bus looks on the map.
//
// Owner's scheme (2026-02-19): a bus is a plain circle filled by how loaded it is — levels 1 to
// 3 green, 4 amber, 5 red.
//
// Kept pure and separate from busLayer.js on purpose. busLayer needs the live Leaflet map, so
// anything defined in it cannot be tested without a map; the COLOUR RULE is the part that
// matters and the part most likely to be got wrong, so it lives here where Tier 1 can pin it.
//
// An unknown load is drawn HOLLOW AND GREY, not green. Load arrives from demand in 2.4.3; until
// then green would read as "there is room" on a map where we simply do not know.

export const BUS_COLOURS = {
    low: '#198754',    // levels 1–3: seats available
    high: '#ffc107',   // level 4: seats full, some standing room used
    full: '#dc3545',   // level 5 / 5+: at or beyond capacity
    unknown: '#6c757d'
};

export function busColourForLevel(level) {
    const n = Number(level);
    if (!Number.isFinite(n) || n <= 0) return BUS_COLOURS.unknown;
    if (n >= 5) return BUS_COLOURS.full;
    if (n >= 4) return BUS_COLOURS.high;
    return BUS_COLOURS.low;
}

// Leaflet circleMarker options. Unknown = hollow, so "no data" cannot look like "plenty of room".
export function busCircleStyle(level) {
    const n = Number(level);
    if (!Number.isFinite(n) || n <= 0) {
        return { radius: 7, color: BUS_COLOURS.unknown, weight: 2, fillColor: '#ffffff', fillOpacity: 0.9 };
    }
    return { radius: 7, color: '#212529', weight: 1.5, fillColor: busColourForLevel(n), fillOpacity: 0.95 };
}

export function formatMinute(minute) {
    const n = Math.max(0, Math.min(1439, Math.round(Number(minute) || 0)));
    return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
}

export function busTooltip(bus, level) {
    const known = Number.isFinite(Number(level)) && Number(level) > 0;
    const load = known ? `load level ${level}` : 'load not modelled yet (arrives in 2.4.3)';
    return `Departed ${formatMinute(bus.departureMinute)} · ${bus.km.toFixed(1)} km along · ${load}`;
}

// The legend the map layer and the preview both show, so the colours mean one thing.
export function busLegend() {
    return [
        { colour: BUS_COLOURS.low, label: 'levels 1–3 — seats available' },
        { colour: BUS_COLOURS.high, label: 'level 4 — all seats taken' },
        { colour: BUS_COLOURS.full, label: 'level 5 or 5+ — at capacity' },
        { colour: BUS_COLOURS.unknown, label: 'load not modelled yet' }
    ];
}
