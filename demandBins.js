// demandBins.js — bin edges and colours for the demand heatmap layers.
//
// Pure: no Leaflet, no state, no DOM. Lives apart from mapLayers.js so the
// harness can pin the binning without booting a map.
//
// Why not plain quantiles: destination density is heavy-tailed (measured on
// the 126-stop workspace: median 42, q75 522, q90 4,108, max 98,736
// trips/km²/day). Quantile bins put the entire top quintile — a 100× range
// covering the whole central city — into one darkest colour, and the map
// reads as a uniform wash exactly where the differences matter. These edges
// are concentration-weighted instead: median, upper quartile, then decile and
// percentile breaks. Half the zones (the outskirts) share the palest bin, and
// the tail is split where its mass actually changes: residential core /
// commercial strips / CBD / peaks.

export const TRIP_COLORS = [
    [255, 237, 160], // palest yellow
    [254, 196, 79],
    [253, 141, 60],
    [240, 59, 32],
    [189, 0, 38]     // darkest red
];

export function demandQuantile(sorted, q) {
    const pos = Math.max(0, Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1))));
    return sorted[pos];
}

/**
 * Bin edges for a demand density sample. `bins` colours → bins-1 edges.
 *
 * Five bins use the concentration-weighted schedule (median / q75 / q90 /
 * q97). Other bin counts fall back to even quantiles. Edges are
 * de-duplicated so a flat distribution never produces empty bins; fewer
 * edges simply means fewer bins, which tripBin handles.
 */
export function demandBinThresholds(values, bins = 5) {
    if (!values.length) return [];
    const sorted = values.slice().sort((a, b) => a - b);
    const qs = bins === 5 ? [0.5, 0.75, 0.9, 0.97] : [];
    if (bins !== 5) for (let i = 1; i < bins; i++) qs.push(i / bins);
    const seen = new Set();
    const thresholds = [];
    for (const q of qs) {
        const t = demandQuantile(sorted, q);
        const key = t > 0 ? t.toPrecision(9) : t;
        if (!seen.has(key)) { seen.add(key); thresholds.push(t); }
    }
    return thresholds;
}

/** Bin index for `value` against ascending thresholds; bins = thresholds+1. */
export function tripBin(value, thresholds) {
    for (let i = 0; i < thresholds.length; i++) {
        if (value <= thresholds[i]) return i;
    }
    return thresholds.length;
}
