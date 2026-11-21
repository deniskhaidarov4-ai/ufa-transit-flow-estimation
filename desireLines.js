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
// 1. partnerEntries() below reads the two-leg matrix, which is symmetric: a partner sends
//    exactly what it receives. That is why the partner view does NOT use it — see the
//    "partner view" section, which reads the production-directed tour matrix so the origins
//    and destinations layers can disagree about a partner, as they must.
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

// ── The partner view ────────────────────────────────────────────────────────────────
//
// Inspecting cell A asks three different questions, and they have three different answers
// because a tour is not symmetric: A's residents going OUT to B is a different quantity from
// B's residents coming IN to A. The leg matrix cannot tell them apart — it holds both legs of
// every tour, so a cell and its partner always appear to send each other exactly the same
// amount, and every partner would be painted "balanced". These functions read the
// PRODUCTION-DIRECTED tour matrix instead (demandwiring.tourMatrix).
//
//   origins       where A's residents travel:  tour[A][B]
//   destinations  whose residents travel TO A: tour[B][A]
//   total         both, split into the pair's direction:
//                   green  = A's trips go there   (A produces, B attracts)
//                   red    = they come from there (B produces, A attracts)
//                   yellow = the pair is balanced
//
// Hue carries the MEANING (which question, which direction); saturation carries MAGNITUDE
// (the partner's share of this cell's flows). Both are needed: a partner with a tiny share is
// dim, not absent, so the shape of the cell's world stays visible while its main partners stand out.

export const PARTNER_LAYERS = ['origins', 'destinations', 'total'];

export const PARTNER_HUES = {
    origins: '#1c7ed6',      // cooler: what leaves this cell
    destinations: '#f76707', // warmer: what arrives at this cell
    produces: '#2f9e44',     // in the total layer: this cell produces, the partner attracts
    attracts: '#e03131',     // the partner produces, this cell attracts
    balanced: '#f0b429'
};

// Saturation floor: the dimmest partner stays visible against water and parks.
export const PARTNER_MIN_TINT = 0.18;

function hexToRgb(hex) {
    const h = String(hex || '').replace('#', '');
    if (h.length !== 6) return [108, 117, 125];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Blend a colour towards white. ratio 0 = white, 1 = the colour itself. */
export function tintColour(hex, ratio) {
    const rgb = hexToRgb(hex);
    const t = Math.max(0, Math.min(1, Number(ratio) || 0));
    return rgb.map(c => Math.round(255 - (255 - c) * t));
}

/**
 * The colour for one partner, in one layer.
 * `share` is the partner's share of what the layer ranks; `maxShare` is the largest share in
 * the drawn set, so the brightest line on the map is always a full-strength colour.
 */
export function partnerTint({ layer = 'total', kind = 'balanced', share = 0, maxShare = 0 } = {}) {
    const scale = maxShare > 0 ? Math.min(1, Math.max(0, Number(share) / maxShare)) : 0;
    const ratio = PARTNER_MIN_TINT + (1 - PARTNER_MIN_TINT) * scale;
    if (layer === 'origins') return tintColour(PARTNER_HUES.origins, ratio);
    if (layer === 'destinations') return tintColour(PARTNER_HUES.destinations, ratio);
    const hue = kind === 'origin' ? PARTNER_HUES.produces
        : kind === 'destination' ? PARTNER_HUES.attracts
            : PARTNER_HUES.balanced;
    return tintColour(hue, ratio);
}

/**
 * Origin→destination tours and their transpose, cached by the wiring signature.
 * Returns { out, inbound, ready } where both are Map<placeId, Map<placeId, tours>>.
 * `ready` is false when the wiring predates the tour matrix, in which case callers must fall
 * back to the leg matrix and say so rather than pretend the direction is known.
 */
let _tourCache = { sig: null, value: null };

/**
 * Directed flows for the partner view.
 *
 * For the whole day the source is the TOUR matrix: one entry per journey, in the direction its
 * residents travel. For a single reporting period the source is that period's LEG matrix, which is
 * a different and equally honest object — inside a window a leg's direction IS the traveller's
 * direction, because the outbound leg of a tour and its return can land in different windows. Both
 * are read the same way: [from][to] is people leaving `from`, and `inbound` is the transpose.
 */
export function tourFlows(wiring, periodId = null) {
    const sig = `${(wiring && wiring.signature) || 'none'}|${periodId || 'daily'}`;
    if (_tourCache.sig === sig) return _tourCache.value;
    let source = wiring && wiring.tourMatrix;
    let kind = 'tours';
    if (periodId && periodId !== 'daily') {
        const period = ((wiring && wiring.periods) || []).find(p => p && p.id === periodId);
        source = period ? period.matrix : null;
        kind = 'legs';
    }
    if (!source) {
        const value = { out: new Map(), inbound: new Map(), ready: false, kind };
        _tourCache = { sig, value };
        return value;
    }
    const out = new Map();
    const inbound = new Map();
    for (const from in source) {
        const row = source[from] || {};
        let outRow = out.get(from);
        if (!outRow) { outRow = new Map(); out.set(from, outRow); }
        for (const to in row) {
            const value = Number(row[to]);
            if (!(value > 0)) continue;
            outRow.set(to, (outRow.get(to) || 0) + value);
            let inRow = inbound.get(to);
            if (!inRow) { inRow = new Map(); inbound.set(to, inRow); }
            inRow.set(from, (inRow.get(from) || 0) + value);
        }
    }
    const value = { out, inbound, ready: true, kind };
    _tourCache = { sig, value };
    return value;
}

/**
 * Partner entries for one inspected zone, in one layer.
 * Same aggregation as partnerEntries() — a zone uses several access places, weighted by how
 * strongly it uses each — but the two directions are kept apart instead of summed.
 * Each entry carries { id, outbound, inbound, total, value, lat, lon }, where `value` is what
 * the layer ranks and what selectPartners() consumes.
 */
export function directedPartnerEntries(wiring, zoneIndex, centroids, layer = 'total') {
    const own = (wiring && wiring.access && wiring.access[zoneIndex]) || [];
    if (!own.length) return [];
    const flows = tourFlows(wiring);
    const cents = centroids || placeCentroids(wiring);
    const ownIds = new Set(own.map(c => c && c.placeId).filter(Boolean));
    const totals = new Map();

    for (const candidate of own) {
        if (!candidate || !candidate.placeId) continue;
        const weight = Number.isFinite(Number(candidate.weight)) ? Number(candidate.weight) : 0;
        if (!(weight > 0)) continue;
        const rowOut = flows.out.get(candidate.placeId) || new Map();
        const rowIn = flows.inbound.get(candidate.placeId) || new Map();
        const partners = new Set([...rowOut.keys(), ...rowIn.keys()]);
        for (const partnerId of partners) {
            if (ownIds.has(partnerId)) continue;
            const outbound = rowOut.get(partnerId) || 0;
            const inbound = rowIn.get(partnerId) || 0;
            if (!(outbound > 0) && !(inbound > 0)) continue;
            const entry = totals.get(partnerId) || { outbound: 0, inbound: 0 };
            entry.outbound += outbound * weight;
            entry.inbound += inbound * weight;
            totals.set(partnerId, entry);
        }
    }

    const entries = [];
    for (const [id, entry] of totals) {
        const centroid = cents.get(id);
        if (!centroid) continue;
        const total = entry.outbound + entry.inbound;
        const value = layer === 'origins' ? entry.outbound
            : layer === 'destinations' ? entry.inbound
                : total;
        if (!(value > 0)) continue;
        entries.push({
            id,
            outbound: entry.outbound,
            inbound: entry.inbound,
            total,
            value,
            lat: centroid.lat,
            lon: centroid.lon
        });
    }
    return entries;
}

/** Which way a partner pair leans, and the line colour that says it. */
export function partnerDirection(outbound, inbound, share, maxShare) {
    const skew = cellSkew(outbound, inbound);
    return {
        kind: skew.kind,
        originShare: skew.originShare,
        label: skew.kind === 'origin' ? 'this cell produces for it'
            : skew.kind === 'destination' ? 'this cell attracts its residents'
                : 'balanced pair',
        color: partnerTint({ layer: 'total', kind: skew.kind, share, maxShare })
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
