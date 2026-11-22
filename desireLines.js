// desireLines.js — how two places relate, from the production-directed tour matrix.
//
// This module used to draw desire LINES: polylines from the inspected cell to its partners, with
// arrows for direction and a colour ramp for magnitude. That was the wrong instrument (owner,
// 2026-02-19): the map already paints demand per zone, a partnership is the same kind of quantity,
// and a line needs an arrow plus a legend to say which way a flow goes — while crossing the city in
// spaghetti and only ever showing the top few partners.
//
// So the partnership is PAINTED on the zones instead: pick a zone, and every other zone is coloured
// by its relationship with it — green where this zone's residents travel, red where the partner's
// residents come here, yellow where both happen in comparable quantity. Colour strength is the
// partner's share of the inspected zone's trips. The drawing lives in mapLayers.js; what lives here
// is the arithmetic and the choice of colour, both pure, so Tier 1 can pin them.
//
// Two facts this module exists to keep straight:
//
// 1. A tour is directional. `buildDemandPlaceOD` writes BOTH legs of every tour into the leg matrix,
//    so that matrix is symmetric by construction and would describe every pair as perfectly
//    balanced. The tour matrix has one entry per journey, in the direction its residents travel, and
//    that is what a partnership is read from.
// 2. Zones reach the network through several access places, each weighted. Flows are aggregated to
//    zones with those same weights, so a zone is not represented by its primary place alone.

export const SKEW_TOLERANCE = 0.15; // ±15 points around even counts as balanced

// A cell's one-way character, from the two quantities the model already reports for it: the tour
// ends it produces and the tour ends it attracts. A production-constrained model makes these equal
// in TOTAL across the city but never per cell — a residential block sends far more than it receives,
// an office the reverse — which is what makes this a real signal rather than a restatement of the
// network total.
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

// ── Colour ───────────────────────────────────────────────────────────────────────────
//
// Hue carries the meaning, strength carries the magnitude. Both are needed: a partner with a tiny
// share must be dim, not absent, so the city keeps its shape while the real partners stand out.

// Blue and red, and their mixture. Green was the first attempt and it disappeared into parks, woods
// and the OSM green fill — a partner that is invisible is worse than a wrong colour. Blue is the one
// hue the base map almost never uses, so "this zone sends its residents there" reads against any
// background, and purple is what blue and red make, which is the honest colour for "both".
export const PARTNER_HUES = {
    produces: '#1e40af',     // dark blue: this zone sends its residents there
    attracts: '#e03131',     // red: their residents come here
    balanced: '#7b2d8e'      // purple: both, in comparable quantity
};

// Saturation floor: the weakest partner stays visible against parks and water.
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
 * The colour for one partner zone.
 * `share` is the partner's share of the inspected zone's trips; `maxShare` is the largest share in
 * the painted set, so the strongest partner always reaches the full colour.
 */
export function partnerCellColour({ out = 0, in: inbound = 0, share = 0, maxShare = 0 } = {}) {
    const skew = cellSkew(out, inbound);
    const scale = maxShare > 0 ? Math.min(1, Math.max(0, Number(share) / maxShare)) : 0;
    const ratio = PARTNER_MIN_TINT + (1 - PARTNER_MIN_TINT) * scale;
    const hue = skew.kind === 'origin' ? PARTNER_HUES.produces
        : skew.kind === 'destination' ? PARTNER_HUES.attracts
            : PARTNER_HUES.balanced;
    return {
        rgb: tintColour(hue, ratio),
        // Alpha reads the same as colour strength, so a partner with a tiny share stays present
        // without competing with the ones that matter.
        alpha: Math.round(70 + 165 * scale),
        kind: skew.kind,
        originShare: skew.originShare
    };
}

// ── Flows ────────────────────────────────────────────────────────────────────────────

/**
 * Origin→destination tours and their transpose, cached by the wiring signature.
 * Returns { out, inbound, ready, kind } where both are Map<placeId, Map<placeId, tours>>.
 *
 * For the whole day the source is the TOUR matrix. For a single reporting period it is that
 * period's LEG matrix, which is correct rather than a shortcut: inside a window a leg's direction
 * IS the traveller's direction, because a tour's outbound leg and its return can land in different
 * windows. `kind` says which, so the caller can word the numbers honestly.
 */
let _tourCache = { sig: null, value: null };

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

let _placeZoneCache = { sig: null, map: null };

/**
 * placeId -> [{ zoneIndex, weight }] over every zone that can reach it on foot. Cached per wiring.
 *
 * `weight` is a PARTITION share, not an access weight: within one place the zones' shares sum to 1.
 * This matters and is easy to get wrong, so it is stated here rather than derived twice. The access
 * weight answers "how strongly does this zone reach this place" and several zones around one place
 * all answer "strongly" - summing those raw gives every zone in the cluster the place's ENTIRE tour
 * count. Measured on a three-zone cluster that inflated a zone's trades 3x against its own leg
 * matrix, and on the real workspace it turned 4,170 tours into the 31,878 the legend used to print,
 * so the legend could never agree with the popup. A place's tours have to be SHARED between the
 * zones that reach it.
 */
function placeZones(wiring) {
    const sig = (wiring && wiring.signature) || 'none';
    if (_placeZoneCache.sig === sig) return _placeZoneCache.map;
    const raw = new Map();
    const access = (wiring && wiring.access) || [];
    for (let zoneIndex = 0; zoneIndex < access.length; zoneIndex++) {
        for (const candidate of access[zoneIndex] || []) {
            if (!candidate || !candidate.placeId) continue;
            const weight = Number(candidate.weight);
            if (!(weight > 0)) continue;
            let list = raw.get(candidate.placeId);
            if (!list) { list = []; raw.set(candidate.placeId, list); }
            list.push({ zoneIndex, weight });
        }
    }
    const map = new Map();
    for (const [placeId, list] of raw) {
        const sum = list.reduce((acc, entry) => acc + entry.weight, 0);
        // A single-zone place keeps weight 1, so the arithmetic is unchanged where there was only
        // one candidate to choose from.
        map.set(placeId, sum > 0
            ? list.map((entry) => ({ zoneIndex: entry.zoneIndex, weight: entry.weight / sum }))
            : list);
    }
    _placeZoneCache = { sig, map };
    return map;
}

/**
 * Tours between one zone and every other zone, in both directions.
 * Returns { flows: Map<zoneIndex, { out, in }>, total, ready, kind }.
 * `out` is what this zone's residents do to the partner; `in` is what the partner's residents do
 * here. The zone itself is excluded — it is the reference, not a partner.
 */
export function partnerZoneFlows(wiring, zoneIndex, periodId = null) {
    const flows = tourFlows(wiring, periodId);
    const access = (wiring && wiring.access) || [];
    const own = access[zoneIndex] || [];
    if (!flows.ready || !own.length) return { flows: new Map(), total: 0, ready: false, kind: flows.kind };
    const toZones = placeZones(wiring);
    const out = new Map();
    const inbound = new Map();

    const add = (bag, index, value) => {
        if (!(value > 0) || index === zoneIndex) return;
        bag.set(index, (bag.get(index) || 0) + value);
    };

    for (const candidate of own) {
        const weightSelf = Number(candidate.weight) || 0;
        if (!(weightSelf > 0)) continue;
        const rowOut = flows.out.get(candidate.placeId);
        if (rowOut) {
            for (const [placeId, tours] of rowOut) {
                for (const target of toZones.get(placeId) || []) {
                    add(out, target.zoneIndex, tours * weightSelf * target.weight);
                }
            }
        }
        const rowIn = flows.inbound.get(candidate.placeId);
        if (rowIn) {
            for (const [placeId, tours] of rowIn) {
                for (const target of toZones.get(placeId) || []) {
                    add(inbound, target.zoneIndex, tours * weightSelf * target.weight);
                }
            }
        }
    }

    const merged = new Map();
    let total = 0;
    for (const index of new Set([...out.keys(), ...inbound.keys()])) {
        const o = out.get(index) || 0;
        const i = inbound.get(index) || 0;
        merged.set(index, { out: o, in: i });
        total += o + i;
    }
    return { flows: merged, total, ready: true, kind: flows.kind };
}
