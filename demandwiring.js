// demandwiring.js — adapter between the demand core and the existing
// place-based allocation.
//
// The demand core works on derived zones. The existing allocation works on
// place pairs (stop clusters). This module maps each zone to its nearest
// place within a walk-access threshold, streams tours from the demand model,
// and builds a place-pair one-way demand matrix for the existing logit.
//
// Access choice: every place within the walk threshold is a candidate at both
// ends of a tour (up to four each, distance-decay weighted). Destination tours
// are first spread over the destination's candidate places, then allocated to
// the origin's candidates, excluding same-place pairs. The short-trip ramp is
// applied to the access-place pair, not to zone centroids.
//
// No state writes, no schema change. Enabled in memory only.

import { getDistance } from './geo.js';
import { tripLengthMultiplier } from './utils.js';
import { computeDemandZones } from './demandzones.js';
import { streamOriginTours } from './demandmodel.js';

export const DEMAND_WIRING_VERSION = 1;

const DEFAULT_RATE = 2.0;
const DEFAULT_MAX_ACCESS_KM = 1.0;
const MAX_ACCESS_CANDIDATES = 4;
const ACCESS_DECAY_KM = 0.5;

function initialDemandEnabled() {
    if (typeof window === 'undefined' || !window.location) return false;
    const params = new URLSearchParams(window.location.search);
    // The demand model is the primary allocation. The legacy coverage path is
    // a developer comparison only: ?legacy=1 (or ?coverage=1) forces it.
    if (params.get('legacy') === '1' || params.get('coverage') === '1') return false;
    if (params.get('demand') === '0') return false;
    return true;
}

let _enabled = initialDemandEnabled();
let _rate = DEFAULT_RATE;
let _maxAccessWalkKm = DEFAULT_MAX_ACCESS_KM;
let _cache = { sig: null, result: null };

export function isDemandModelEnabled() {
    return _enabled;
}

export function setDemandModelEnabled(enabled) {
    const next = !!enabled;
    if (next === _enabled) return;
    _enabled = next;
    _cache = { sig: null, result: null };
}

export function getDemandRate() {
    return _rate;
}

export function setDemandRate(rate) {
    const n = Number(rate);
    if (Number.isFinite(n) && n > 0 && n !== _rate) {
        _rate = n;
        _cache = { sig: null, result: null };
    }
}

export function getMaxAccessWalkKm() {
    return _maxAccessWalkKm;
}

export function setMaxAccessWalkKm(km) {
    const n = Number(km);
    if (Number.isFinite(n) && n > 0 && n !== _maxAccessWalkKm) {
        _maxAccessWalkKm = n;
        _cache = { sig: null, result: null };
    }
}

export function getDemandWiringSettings() {
    return {
        enabled: _enabled,
        rate: _rate,
        maxAccessWalkKm: _maxAccessWalkKm,
        version: DEMAND_WIRING_VERSION
    };
}

function placeSignature(places) {
    return (places || []).map(p => {
        const c = p.centroid || {};
        return `${p.id}:${Number(c.lat).toFixed(6)}:${Number(c.lon).toFixed(6)}`;
    }).join('|');
}

function wireSignature(places, zones) {
    return `v${DEMAND_WIRING_VERSION}|rate=${_rate}|walk=${_maxAccessWalkKm}|z=${zones?.signature || 'none'}|p=${placeSignature(places)}`;
}

/**
 * All places a zone can reach on foot, nearest first. The first entry is the
 * primary access point; the rest compete through a distance-decay weight.
 * Returns [{ place, placeId, distanceKm, weight }].
 */
function accessCandidates(zone, places, maxKm) {
    const c = zone?.centroid;
    if (!c) return [];
    const found = [];
    for (let i = 0; i < places.length; i++) {
        const p = places[i];
        const pc = p?.centroid;
        if (!pc) continue;
        const km = getDistance(c.lat, c.lon, pc.lat, pc.lon);
        if (!Number.isFinite(km) || km > maxKm) continue;
        found.push({ place: p, placeId: p.id, distanceKm: km, weight: Math.exp(-km / ACCESS_DECAY_KM) });
    }
    found.sort((a, b) => a.distanceKm - b.distanceKm || String(a.placeId).localeCompare(String(b.placeId)));
    return found.slice(0, MAX_ACCESS_CANDIDATES);
}

function normalizeAccess(candidates) {
    const sum = candidates.reduce((acc, c) => acc + c.weight, 0);
    if (!(sum > 0)) return candidates;
    for (const c of candidates) c.weight /= sum;
    return candidates;
}

function addFlow(matrix, fromId, toId, tours) {
    if (!matrix[fromId]) matrix[fromId] = {};
    matrix[fromId][toId] = (matrix[fromId][toId] || 0) + tours;
}

/**
 * Build a directed place-pair one-way demand matrix from zone tours.
 *
 * Each tour H_ij becomes two one-way legs: i→j and j→i. Therefore the matrix
 * sum is 2 × allocated tours, and the transit one-way total is control
 * population × rate minus the excluded access share.
 *
 * `zones` is the result object from computeDemandZones() (or a synthetic
 * equivalent with { ready, zones, signature }).
 */
export function buildDemandPlaceOD({ places, zones, rate = _rate, maxAccessWalkKm = _maxAccessWalkKm, eligible } = {}) {
    if (!zones?.ready || !Array.isArray(zones.zones)) {
        return { ready: false, reason: zones?.reason || 'Demand zones are not ready.' };
    }
    const placeList = places || [];
    if (!placeList.length) {
        return { ready: false, reason: 'No places to attach demand to.' };
    }

    const list = zones.zones;
    const indexById = new Map();
    for (let i = 0; i < list.length; i++) indexById.set(list[i].id, i);

    const access = new Array(list.length);
    const accessIdSets = new Array(list.length);
    const mapping = new Array(list.length).fill(null);
    let originsNoAccess = 0;
    let destinationsNoAccess = 0;
    let originPopulationNoAccess = 0;
    let attractionMassNoAccess = 0;
    let multiAccessZones = 0;
    let accessCandidateTotal = 0;

    for (let i = 0; i < list.length; i++) {
        const zone = list[i];
        const candidates = normalizeAccess(accessCandidates(zone, placeList, maxAccessWalkKm));
        access[i] = candidates;
        accessIdSets[i] = new Set(candidates.map(c => c.placeId));
        mapping[i] = candidates[0]?.placeId || null;
        if (candidates.length === 0) {
            if ((Number(zone.population) || 0) > 0) {
                originsNoAccess++;
                originPopulationNoAccess += Number(zone.population) || 0;
            }
            if ((Number(zone.attractionMass) || 0) > 0) {
                destinationsNoAccess++;
                attractionMassNoAccess += Number(zone.attractionMass) || 0;
            }
            continue;
        }
        accessCandidateTotal += candidates.length;
        if (candidates.length > 1) multiAccessZones++;
    }

    const matrix = {};
    const placeById = new Map();
    for (const p of placeList) placeById.set(p.id, p);
    const attractionToursByZone = new Float64Array(list.length);
    const eligibleAttractionToursByZone = new Float64Array(list.length);
    let shortTripExcludedTours = 0;
    let samePlaceExcludedTours = 0;

    const eligibleFn = (origin, destination) => {
        const oi = indexById.get(origin.id);
        const di = indexById.get(destination.id);
        if (oi == null || di == null) return false;
        const origins = access[oi];
        const destinations = access[di];
        if (!origins.length || !destinations.length) return false;
        // At least one origin/destination access-point pair must be distinct.
        // This is checked on zones, before allocation; individual same-place
        // pairs are removed later rather than renormalising the whole zone away.
        if (!destinations.some(d => !accessIdSets[oi].has(d.placeId))) return false;
        return typeof eligible === 'function' ? !!eligible(origin, destination) : true;
    };

    // Place-pair distance/ramp cache. Access candidates are stops/places, so
    // the pair space is tiny (~places²), while zone pairs are millions.
    const pairRampCache = new Map();
    const pairRamp = (originPlace, destinationPlace) => {
        const key = `${originPlace.id}||${destinationPlace.id}`;
        let cached = pairRampCache.get(key);
        if (cached) return cached;
        const a = originPlace?.centroid;
        const b = destinationPlace?.centroid;
        const km = (a && b) ? getDistance(a.lat, a.lon, b.lat, b.lon) : null;
        cached = { km, ramp: km == null ? 1 : tripLengthMultiplier(km) };
        pairRampCache.set(key, cached);
        return cached;
    };

    const summary = streamOriginTours(list, { rate, eligible: eligibleFn }, (originResult, i) => {
        const origins = access[i];
        if (!origins.length) return;

        // First spread each destination zone's tours across that zone's
        // attraction-end access places. This is independent of the origin, so
        // the result collapses to at most one bucket per destination place.
        // Latent attraction: every destination that received a share before
        // the access/mode filter. This is the demand-zone destination layer.
        for (const d of (originResult.allDestinations || originResult.destinations)) {
            const j = indexById.get(d.zoneId);
            if (j != null) attractionToursByZone[j] += d.tours;
        }

        const byDestPlace = {};
        for (const d of originResult.destinations) {
            const j = indexById.get(d.zoneId);
            if (j == null) continue;
            // Accessible attraction, used for the place-pair matrix.
            eligibleAttractionToursByZone[j] += d.tours;
            const destinations = access[j];
            for (const destCandidate of destinations) {
                byDestPlace[destCandidate.placeId] =
                    (byDestPlace[destCandidate.placeId] || 0) + d.tours * destCandidate.weight;
            }
        }

        // Then spread each destination-place bucket over the origin candidates,
        // excluding the destination place itself. This is the same allocation
        // as a full origin×destination pair product, but avoids a pair loop per
        // destination zone.
        for (const dp in byDestPlace) {
            const toursAtDest = byDestPlace[dp];
            const destPlace = placeById.get(dp);
            const valid = origins.filter(c => c.placeId !== dp);
            const weightSum = valid.reduce((sum, c) => sum + c.weight, 0);
            if (!(weightSum > 0)) {
                // This origin can only reach the destination through the same
                // place: the trip is walk/other, not a transit boarding.
                samePlaceExcludedTours += toursAtDest;
                continue;
            }
            for (const c of valid) {
                const candidateTours = toursAtDest * (c.weight / weightSum);
                const { ramp } = pairRamp(c.place, destPlace);
                // Short-trip ramp is applied at the access-place level, never to
                // zone centroids. Tours below the ramp are walk/other, not transit.
                const tours = candidateTours * ramp;
                shortTripExcludedTours += candidateTours - tours;
                if (!(tours > 0)) continue;
                // One tour = outbound i→j plus return j→i.
                addFlow(matrix, c.placeId, dp, tours);
                addFlow(matrix, dp, c.placeId, tours);
            }
        }
    });

    let matrixSum = 0;
    for (const op in matrix) {
        for (const dp in matrix[op]) matrixSum += matrix[op][dp];
    }

    return {
        ready: true,
        version: DEMAND_WIRING_VERSION,
        rate,
        maxAccessWalkKm,
        matrix,
        mapping,
        access,
        summary,
        zoneAttractionTours: Array.from(eligibleAttractionToursByZone),
        zoneAttractionToursAll: Array.from(attractionToursByZone),
        zoneProductionTours: list.map(z => (Number(z.population) || 0) * rate / 2),
        signature: wireSignature(placeList, zones),
        stats: {
            zoneCount: list.length,
            originNoAccess: originsNoAccess,
            destinationNoAccess: destinationsNoAccess,
            originPopulationNoAccess,
            attractionMassNoAccess,
            multiAccessZones,
            accessCandidateTotal,
            controlOneWayTrips: summary.totalProductionTours * 2,
            allocatedOneWayTrips: matrixSum,
            excludedOneWayTrips: (summary.totalExcludedTours + samePlaceExcludedTours + shortTripExcludedTours) * 2,
            shortTripExcludedOneWayTrips: shortTripExcludedTours * 2,
            samePlaceExcludedOneWayTrips: samePlaceExcludedTours * 2,
            matrixSum
        }
    };
}

/**
 * Current enabled wiring result, or {ready:false} when disabled/unavailable.
 * The result is cached by zone signature, places, rate and access threshold.
 */
export function getDemandPlaceOD({ places, force = false } = {}) {
    if (!_enabled) return { ready: false, reason: 'Demand model is disabled.', enabled: false };
    const zones = computeDemandZones();
    if (!zones.ready) {
        return { ready: false, reason: zones.reason || 'Demand zones are not ready.', enabled: true };
    }
    const sig = wireSignature(places || [], zones);
    if (!force && _cache.result && _cache.sig === sig) return _cache.result;
    const result = buildDemandPlaceOD({
        places: places || [],
        zones,
        rate: _rate,
        maxAccessWalkKm: _maxAccessWalkKm
    });
    result.signature = sig;
    _cache = { sig, result };
    return result;
}

/** Short signature for allocation cache invalidation. */
export function getDemandWiringSignature(places) {
    if (!_enabled) return 'off';
    const zones = computeDemandZones();
    return wireSignature(places || [], zones);
}

if (typeof window !== 'undefined') {
    window.setDemandModelEnabled = setDemandModelEnabled;
    window.isDemandModelEnabled = isDemandModelEnabled;
    window.setDemandRate = setDemandRate;
    window.setMaxAccessWalkKm = setMaxAccessWalkKm;
    window.getDemandWiringSettings = getDemandWiringSettings;
    window.getDemandPlaceOD = getDemandPlaceOD;
}
