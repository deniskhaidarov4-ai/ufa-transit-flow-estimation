// desireLines.js — which partner cells to draw a line to, and what the inspected cell's
// one-way character is. Pure: no Leaflet, no state, no DOM, so Tier 1 can pin both rules
// without booting a map.
//
// Owner's rule (2026-02-19): do not draw every partner — draw the ones that together
// account for 50% or 80% of the traffic. So the selection is CUMULATIVE COVERAGE, not a
// top-N: rank partners by flow, add until the running share reaches the threshold, and
// include the partner that crosses it, so the drawn set always covers at least the share
// asked for. Typically that is a handful of lines, which is the point.
//
// Two honest limits, stated here because they shape what the map can say:
//
// 1. Every journey in the model today is a round trip with both legs placed at once, so
//    the place-pair matrix is symmetric: a partner sends exactly what it receives. The
//    ranking is therefore the same on the origins and destinations layers. The layers
//    differ in what the inspected CELL is, which is what cellSkew() reports, and they
//    begin to differ per partner once 2.4.2 puts the two legs in different periods.
// 2. Lines end at partner PLACE centroids, because a place is the unit the model actually
//    solves. Drawing them to zone polygons would imply a zone-to-zone matrix that does not
//    exist.

import { TRIP_COLORS, demandBinThresholds, tripBin } from './demandBins.js';

export const DESIRE_THRESHOLDS = [0.5, 0.8];
export const MAX_DESIRE_LINES = 20;

/**
 * Ranked cumulative-coverage selection.
 * entries: [{ id, value, ...extra }]
 * Returns { partners, total, covered, reached, capped, considered }.
 * `covered` is the share actually drawn, which is >= threshold when reached is true.
 */
export function selectPartners(entries, threshold = 0.5, maxLines = MAX_DESIRE_LINES) {
    const list = (Array.isArray(entries) ? entries : [])
        .filter(e => e && Number(e.value) > 0)
        .map(e => Object.assign({}, e, { value: Number(e.value) }))
        .sort((a, b) => b.value - a.value || String(a.id).localeCompare(String(b.id)));

    const total = list.reduce((sum, e) => sum + e.value, 0);
    if (!(total > 0)) {
        return { partners: [], total: 0, covered: 0, reached: false, capped: false, considered: 0 };
    }

    const wanted = Math.max(0, Math.min(1, Number(threshold)));
    const limit = Math.max(1, Math.floor(Number(maxLines)) || MAX_DESIRE_LINES);
    const partners = [];
    let covered = 0;
    let reached = false;

    for (const entry of list) {
        if (partners.length >= limit) break;
        partners.push(Object.assign({}, entry, {
            share: entry.value / total,
            cumulative: (covered + entry.value) / total
        }));
        covered += entry.value;
        if (covered / total >= wanted) { reached = true; break; }
    }

    return {
        partners,
        total,
        covered: covered / total,
        reached,
        capped: partners.length >= limit && !reached,
        considered: list.length
    };
}

// A cell's one-way character, from the two quantities the model already reports for it:
// the tour ends it produces and the tour ends it attracts. A production-constrained model
// makes these equal in TOTAL across the city but never per cell — a residential block sends
// far more than it receives, an office the reverse — which is what makes this a real signal
// rather than a restatement of the network total.
export const SKEW_TOLERANCE = 0.15; // ±15 points around even counts as balanced

export function cellSkew(producedOneWay, attractedOneWay) {
    const p = Math.max(0, Number(producedOneWay) || 0);
    const a = Math.max(0, Number(attractedOneWay) || 0);
    const sum = p + a;
    if (!(sum > 0)) {
        return { kind: 'unknown', originShare: 0, destinationShare: 0, label: 'no trip ends' };
    }
    const originShare = p / sum;
    const destinationShare = a / sum;
    let kind = 'balanced';
    if (originShare >= 0.5 + SKEW_TOLERANCE) kind = 'origin';
    else if (destinationShare >= 0.5 + SKEW_TOLERANCE) kind = 'destination';

    const pct = Math.round(originShare * 100);
    const label = kind === 'origin'
        ? `mainly an ORIGIN — ${pct}% of its trip ends start here`
        : kind === 'destination'
            ? `mainly a DESTINATION — ${100 - pct}% of its trip ends end here`
            : `balanced — ${pct}% of its trip ends start here`;
    return { kind, originShare, destinationShare, label };
}

/**
 * Line colour: the same ramp and the same banding idea as the demand heatmaps, applied to
 * PAIR FLOWS instead of zone density. The thresholds are taken over every flow in the
 * matrix, not just the inspected cell's partners, so a dark line means the same thing on
 * every cell you click — a colour that is comparable is the whole point of having a scale.
 * Cached by the wiring signature so re-clicking never rescans the matrix.
 */
let _flowBins = { sig: null, thresholds: [] };

export function flowThresholds(wiring) {
    const sig = (wiring && wiring.signature) || 'none';
    if (_flowBins.sig === sig) return _flowBins.thresholds;
    const values = [];
    const matrix = (wiring && wiring.matrix) || {};
    for (const from in matrix) {
        const row = matrix[from] || {};
        for (const to in row) {
            const value = Number(row[to]);
            if (value > 0) values.push(value);
        }
    }
    const thresholds = values.length ? demandBinThresholds(values, TRIP_COLORS.length) : [];
    _flowBins = { sig, thresholds };
    return thresholds;
}

export function flowColor(value, thresholds) {
    const list = Array.isArray(thresholds) ? thresholds : [];
    const index = Math.max(0, Math.min(TRIP_COLORS.length - 1, tripBin(Number(value) || 0, list)));
    return TRIP_COLORS[index];
}

/**
 * How many arrowheads a PAIR earns, and which end they point at.
 *
 * The inputs are each cell's origin share (cellSkew().originShare). The pair's dichotomy is
 * the difference between them: one cell mostly an origin, the other mostly a destination,
 * gives the residential→POI reading a direction. No arrowheads inside the tolerance — an
 * evenly matched pair says nothing — and one to three as the gap widens (owner, 2026-02-19).
 *
 * This is an indicator of CHARACTER, not of flow asymmetry: the pair flow itself is still
 * symmetric today because every tour is a round trip.
 */
export const MAX_PAIR_ARROWS = 3;

export function pairDirectionalArrows(originShareSelf, originSharePartner, tolerance = SKEW_TOLERANCE) {
    const a = Number(originShareSelf);
    const b = Number(originSharePartner);
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
        return { arrows: 0, direction: 'none', strength: 0 };
    }
    const delta = a - b;
    const tol = Math.max(0, Number(tolerance) || 0);
    if (Math.abs(delta) <= tol) return { arrows: 0, direction: 'none', strength: Math.abs(delta) };
    const span = Math.max(1e-9, 1 - tol);
    const normalized = Math.max(0, Math.min(1, (Math.abs(delta) - tol) / span));
    return {
        arrows: 1 + Math.round(normalized * (MAX_PAIR_ARROWS - 1)),
        direction: delta > 0 ? 'self-to-partner' : 'partner-to-self',
        strength: Math.abs(delta)
    };
}

// placeId → centroid, built from the wiring's own access lists. A place appears as an
// access candidate for every zone it serves, so this needs no extra data source.
export function placeCentroids(wiring) {
    const out = new Map();
    for (const list of (wiring && wiring.access) || []) {
        for (const candidate of list || []) {
            if (!candidate || !candidate.placeId) continue;
            if (out.has(candidate.placeId)) continue;
            const centroid = candidate.place && candidate.place.centroid;
            if (centroid && Number.isFinite(centroid.lat) && Number.isFinite(centroid.lon)) {
                out.set(candidate.placeId, centroid);
            }
        }
    }
    return out;
}

/**
 * The flows leaving an inspected zone's access places, aggregated per partner place and
 * weighted by how strongly the zone actually uses each of its own access points.
 * Returns entries ready for selectPartners().
 */
export function partnerEntries(wiring, zoneIndex, centroids) {
    const own = (wiring && wiring.access && wiring.access[zoneIndex]) || [];
    if (!own.length || !wiring.matrix) return [];
    const cents = centroids || placeCentroids(wiring);
    const ownIds = new Set(own.map(c => c && c.placeId).filter(Boolean));
    const totals = new Map();

    for (const candidate of own) {
        if (!candidate || !candidate.placeId) continue;
        const weight = Number.isFinite(Number(candidate.weight)) ? Number(candidate.weight) : 0;
        if (!(weight > 0)) continue;
        const row = wiring.matrix[candidate.placeId] || {};
        for (const partnerId in row) {
            if (ownIds.has(partnerId)) continue;
            const value = Number(row[partnerId]) || 0;
            if (!(value > 0)) continue;
            totals.set(partnerId, (totals.get(partnerId) || 0) + value * weight);
        }
    }

    const entries = [];
    for (const [id, value] of totals) {
        const centroid = cents.get(id);
        if (!centroid) continue;
        entries.push({ id, value, lat: centroid.lat, lon: centroid.lon });
    }
    return entries;
}
