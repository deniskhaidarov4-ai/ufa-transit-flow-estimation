// math.js — v2.3.10: pure model code. DOM rendering moved to render.js and
// re-exported for backward compatibility.
import { state } from './state.js';
import { computeRouteOD, computeRouteODAsync } from './allocation.js';
import { computeRawOD } from './places.js';
import { invalidate, KINDS } from './invalidation.js';

export { computeRouteOD, computeRouteGeometry, allocationIsFresh, cachedRouteOD, getValidSegments, computeLegs, getProposedMaximalDemand, getNetworkSummary } from './allocation.js';
export { legLabel, tripLengthMultiplier } from './utils.js';
export { recalculateModel } from './render.js';

// Restored for voronoi.js compatibility
export function bumpModelVersion() {
    state.modelVersion = (state.modelVersion || 0) + 1;
}


// Stop model data (population, POIs, position, exclusive population, waypoint flag): bumps the
// stop's own dataVersion through the invalidation registry, which invalidates places, rawOD and the
// allocation but never the demand zones.
export function bumpStopVersion(stopId) {
    invalidate(KINDS.STOP_DATA, stopId);
}

// Travel-time inputs (drawn paths, typed link times, route speed/mode/lines, standing time): bumps
// the segment cache version and the route-travel revision, so tracks, allocation and capacity move
// while places, rawOD and demand wiring stay cached.
export function bumpSegmentCacheVersion() {
    invalidate(KINDS.ROUTE_TRAVEL);
}

export function invalidateSegmentsForStop(stopId, options = {}) {
    const keepOverrides = !!options.keepOverrides;
    for (const key in state.segmentCache) {
        const parts = key.split('||');
        if (parts[0] === stopId || parts[1] === stopId) {
            delete state.segmentCache[key];
        }
    }
    if (state.segmentFallbackCache) {
        for (const key in state.segmentFallbackCache) {
            const parts = key.split('||');
            if (parts[0] === stopId || parts[1] === stopId) {
                delete state.segmentFallbackCache[key];
            }
        }
    }
    if (!keepOverrides) {
        for (const key in state.segmentOverrides) {
            const parts = key.split('||');
            if (parts[0] === stopId || parts[1] === stopId) {
                delete state.segmentOverrides[key];
            }
        }
    }
    const s = state.stopDatabase[stopId];
    if (s) {
        delete s.trajectoryLat;
        delete s.trajectoryLon;
    }
}

export function getAffectedSegmentKeys(stopId) {
    const keys = new Set();
    for (let op in state.operators) {
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            const refs = routes[rte].stopRefs || [];
            for (let i = 0; i < refs.length; i++) {
                if (refs[i].id !== stopId) continue;
                if (i > 0) keys.add(`${refs[i-1].id}||${stopId}`);
                if (i < refs.length - 1) keys.add(`${stopId}||${refs[i+1].id}`);
            }
        }
    }
    return keys;
}

function beta0Observed() {
    let sumObserved = 0;
    let count = 0;
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== 'current') continue;
            const annual = parseFloat(route.annualRidership) || 0;
            if (annual <= 0) continue;
            sumObserved += annual / 365;
            count++;
        }
    }
    return { sumObserved, count };
}

function beta0Result(sumObserved, count, servedPairs) {
    const { matrix: rawOD } = computeRawOD();
    let sumRaw = 0;
    for (const pk of servedPairs) {
        const [op_, dp_] = pk.split('||');
        sumRaw += rawOD[op_]?.[dp_] || 0;
    }
    if (sumRaw <= 0) return null;

    const currentB0 = state.sliders?.b0 ?? 1.5;
    return { solved: currentB0 * sumObserved / sumRaw, count, servedPairs: servedPairs.size };
}

export function solveBeta0() {
    const { sumObserved, count } = beta0Observed();
    if (sumObserved <= 0) return null;

    const servedPairs = new Set();
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== 'current') continue;
            const od = computeRouteOD(op, rte);
            if (!od) continue;
            for (const pk of od.servedPlacePairs) servedPairs.add(pk);
        }
    }
    return beta0Result(sumObserved, count, servedPairs);
}

// Async twin for UI paths: waits for the yielding allocation cache instead of starting a blocking
// solve from a click or a deferred refresh.
export async function solveBeta0Async() {
    const { sumObserved, count } = beta0Observed();
    if (sumObserved <= 0) return null;

    const servedPairs = new Set();
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== 'current') continue;
            const od = await computeRouteODAsync(op, rte);
            if (!od) continue;
            for (const pk of od.servedPlacePairs) servedPairs.add(pk);
        }
    }
    return beta0Result(sumObserved, count, servedPairs);
}