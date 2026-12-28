// utils.js — shared helpers with state dependency only.
// Extracted in v2.3.1 to break the math.js ↔ allocation.js cycle.
// v2.3.2: legLabel renders "(loop)" for closed-loop legs.

import { state } from './state.js';

export function tripLengthMultiplier(km) {
    const minKm = state.tripPenalty?.minKm ?? 0.4;
    const fullKm = state.tripPenalty?.fullKm ?? 1.0;
    if (fullKm <= minKm) return km >= fullKm ? 1 : 0;
    if (km <= minKm) return 0;
    if (km >= fullKm) return 1;
    const t = (km - minKm) / (fullKm - minKm);
    return t * t * (3 - 2 * t);
}

export function legLabel(leg) {
    const sn = state.stopDatabase[leg.startId]?.name || leg.startId;
    if (leg.startId === leg.endId) return `${sn} (loop)`;
    const en = state.stopDatabase[leg.endId]?.name || leg.endId;
    return `${sn} → ${en}`;
}

// HTML escape for any user- or data-supplied text that goes into innerHTML.
// Stop names are the reason this exists: today every stop is named "Stop N",
// but real OSM names arrive with &, <, quotes and «guillemets». Unescaped,
// those break the layout at best and inject markup at worst (a shared
// workspace is other people's input). Escape at the interpolation site, not
// at the model layer: names in `state` stay the literal text the user typed.
export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Skeleton placeholder for a view whose data is still being built on a worker
// or over a yielded async plan. The visible caption tells the user that the
// page is responsive and that numbers are still on the way.
export function skeletonHtml({ label = 'Calculating…', rows = 5, chart = false } = {}) {
    const widths = [92, 76, 84, 68, 88, 72];
    const lines = Array.from({ length: Math.max(1, rows) }, (_, i) =>
        `<div class="skeleton-line" style="width:${widths[i % widths.length]}%"></div>`).join('');
    const body = chart
        ? '<div class="skeleton-chart"></div>'
        : `<div class="skeleton-lines">${lines}</div>`;
    const caption = label
        ? `<div class="skeleton-caption"><span class="skeleton-dot" aria-hidden="true"></span>${escapeHtml(label)}</div>`
        : '';
    return `<div class="stats-skeleton" role="status" aria-live="polite" aria-busy="true">${caption}${body}</div>`;
}