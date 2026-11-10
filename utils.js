// utils.js — shared helpers with state dependency only.
// Extracted in v2.3.1 to break the math.js ↔ allocation.js cycle.
// v2.3.1.8: legLabel renders "(loop)" for closed-loop legs instead of "A → A".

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