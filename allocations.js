// allocation.js — v2.3.1: network allocation of raw place-to-place OD onto
// Current-category routes via softmax logit on travel time (Policy A).
//
// Canonical OD. computeRouteOD(op, rte, view) is the sole source of truth.
// Legacy math.js re-exports this for backward compat.
//
// Leg-scoped semantics: each leg is its own competitor. A route with two
// legs both serving place pair (A, B) occupies two softmax slots. Each leg's
// allocation flows through that leg's own best pair — never across legs.
//
// Barrier rule: s_o must precede s_d within the same leg. That is
// computeRouteOD's existing maxJ restated, not a new rule.

import { state } from './state.js';
import { getRoadDistance } from './geo.js';
import { computePlaces, computeRawOD } from './places.js';

// ─────────────────────────────────────────────────────────────
// Segments builder (moved from math.js in 2.3.1).
// ─────────────────────────────────────────────────────────────
export function getValidSegments(routeStopRefs) {
    if (!Array.isArray(routeStopRefs)) return [];
    const segments = []; 
    let currentStartId = null; 
    let currentDist = 0;
    let currentPath = [];
    let lastStopId = null;
    let legIndex = 0;

    for (let i = 0; i < routeStopRefs.length; i++) {
        const ref = routeStopRefs[i]; 
        if (!ref || !ref.id) continue;
        const s = state.stopDatabase[ref.id]; 
        if (!s) continue;
        const lat = parseFloat(s.lat);
        const lon = parseFloat(s.lon);
        if (isNaN(lat) || isNaN(lon)) continue;

        if (i > 0) {
            const prevRef = routeStopRefs[i-1];
            const prev = prevRef && prevRef.id ? state.stopDatabase[prevRef.id] : null; 
            if (prev) {
                const pLat = parseFloat(prev.lat);
                const pLon = parseFloat(prev.lon);
                if (!isNaN(pLat) && !isNaN(pLon)) {
                    const segKey = `${prevRef.id}||${s.id}`;
                    const cachedPath = state.segmentCache[segKey];
                    currentDist += getRoadDistance(cachedPath, prev, s);
                    const stepPath = (cachedPath && Array.isArray(cachedPath) && cachedPath.length > 0) ? cachedPath : [[pLat, pLon], [lat, lon]];
                    if (currentPath.length === 0) currentPath.push(...stepPath);
                    else currentPath.push(...stepPath.slice(1));
                }
            }
        }

        lastStopId = s.id;

        if (!s.isWaypoint) { 
            if (currentStartId !== null) {
                segments.push({ 
                    startId: currentStartId, endId: s.id, dist: currentDist, 
                    isEndStop: ref.isEndStop, isTerminalWaypoint: false,
                    legIndex, path: [...currentPath] 
                }); 
                if (ref.isEndStop) legIndex++;
            }
            currentStartId = s.id; currentDist = 0; currentPath = []; 
        }
    }

    if (currentStartId !== null && lastStopId !== null && lastStopId !== currentStartId) {
        segments.push({
            startId: currentStartId, endId: lastStopId, dist: currentDist,
            isEndStop: false, isTerminalWaypoint: true, legIndex, path: [...currentPath]
        });
    }
    return segments;
}

function computeLegs(segments, segmentLoads, legBoardings) {
    const legsMap = new Map();
    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (!legsMap.has(seg.legIndex)) {
            legsMap.set(seg.legIndex, {
                index: seg.legIndex, startId: seg.startId, endId: seg.endId,
                segmentIndices: [], distance: 0, peakLoad: 0, boardings: 0, stopIds: []
            });
        }
        const leg = legsMap.get(seg.legIndex);
        leg.segmentIndices.push(i);
        leg.endId = seg.endId;
        if (!seg.isTerminalWaypoint) {
            leg.distance += seg.dist;
            const load = segmentLoads[i] || 0;
            if (load > leg.peakLoad) leg.peakLoad = load;
            if (!leg.stopIds.includes(seg.startId)) leg.stopIds.push(seg.startId);
            if (!leg.stopIds.includes(seg.endId)) leg.stopIds.push(seg.endId);
        }
    }
    const legs = [...legsMap.values()].sort((a, b) => a.index - b.index);
    for (const leg of legs) leg.boardings = legBoardings[leg.index] || 0;
    return legs.filter(leg => leg.segmentIndices.some(i => !segments[i].isTerminalWaypoint));
}

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────
function buildPlaceOfStop(places) {
    const map = {};
    for (const p of places) for (const sid of p.memberStopIds) map[sid] = p.id;
    return map;
}

function getLegStopLists(segments) {
    const legs = [];
    let current = null;
    for (const seg of segments) {
        if (seg.isTerminalWaypoint) continue;
        if (!current || current.legIndex !== seg.legIndex) {
            if (current) legs.push(current);
            current = { legIndex: seg.legIndex, stops: [seg.startId], segments: [] };
        }
        current.stops.push(seg.endId);
        current.segments.push(seg);
    }
    if (current) legs.push(current);
    return legs;
}

// ─────────────────────────────────────────────────────────────
// Global allocation signature
// ─────────────────────────────────────────────────────────────
function computeAllocationSig() {
    const rawSig = state.rawODCache?.sig;
    if (!rawSig) return null;
    const parts = [];
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== 'current') continue;
            const refsSig = route.stopRefs.map(r => `${r.id}:${r.isEndStop ? 1 : 0}`).join(',');
            parts.push(`${op}||${rte}||${refsSig}`);
        }
    }
    parts.sort();
    const sens = state.allocationSensitivity ?? 5;
    const seg = state.segmentCacheVersion || 0;
    return `${rawSig}|${parts.join('$')}|${sens}|${seg}`;
}

// ─────────────────────────────────────────────────────────────
// Full network allocation
// ─────────────────────────────────────────────────────────────
function computeAllAllocations() {
    const places = computePlaces();
    const { matrix: rawOD } = computeRawOD();
    const placeOfStop = buildPlaceOfStop(places);

    const routeStructs = {};   // routeKey -> { legs, segments, category }
    const pairCompetitors = {}; // "A||B" -> [{routeKey, legIndex, T, so, sd}]

    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            const routeKey = `${op}||${rte}`;
            const segments = getValidSegments(route.stopRefs);
            const legStops = getLegStopLists(segments);

            const legs = [];
            for (const leg of legStops) {
                const stops = leg.stops;
                const tStart = {};
                tStart[stops[0]] = 0;
                for (let i = 1; i < stops.length; i++) {
                    const seg = leg.segments[i - 1];
                    tStart[stops[i]] = tStart[stops[i-1]] + (seg.dist / 18.0) * 60.0 + 1.5;
                }
                const bestPairs = {};
                for (let i = 0; i < stops.length; i++) {
                    const so = stops[i];
                    const soPlace = placeOfStop[so];
                    if (!soPlace) continue;
                    for (let j = i + 1; j < stops.length; j++) {
                        const sd = stops[j];
                        const sdPlace = placeOfStop[sd];
                        if (!sdPlace || sdPlace === soPlace) continue;
                        const T = tStart[sd] - tStart[so];
                        const pk = `${soPlace}||${sdPlace}`;
                        if (!bestPairs[pk] || T < bestPairs[pk].T) {
                            bestPairs[pk] = { so, sd, T };
                        }
                    }
                }
                legs.push({ legIndex: leg.legIndex, stops, tStart, bestPairs });

                if (route.category === 'current') {
                    for (const pk in bestPairs) {
                        if (!pairCompetitors[pk]) pairCompetitors[pk] = [];
                        pairCompetitors[pk].push({
                            routeKey, legIndex: leg.legIndex,
                            T: bestPairs[pk].T, so: bestPairs[pk].so, sd: bestPairs[pk].sd
                        });
                    }
                }
            }
            routeStructs[routeKey] = { legs, segments, category: route.category };
        }
    }

    // Softmax allocation per place pair
    const sensitivity = state.allocationSensitivity ?? 5;
    const beta = sensitivity * 0.03;

    const allocByCell = {};
    const rawByCell = {};
    for (const rk in routeStructs) { allocByCell[rk] = {}; rawByCell[rk] = {}; }

    let totalRawAll = 0, totalServed = 0, totalUnserved = 0;
    const servedPairs = new Set();

    for (const oPlace in rawOD) {
        for (const dPlace in rawOD[oPlace]) {
            const raw = rawOD[oPlace][dPlace];
            if (raw <= 0) continue;
            totalRawAll += raw;
            const pk = `${oPlace}||${dPlace}`;
            const competitors = pairCompetitors[pk] || [];
            if (competitors.length === 0) { totalUnserved += raw; continue; }

            const utils = competitors.map(c => -beta * c.T);
            const maxU = Math.max(...utils);
            let sumExp = 0;
            const exps = utils.map(u => { const e = Math.exp(u - maxU); sumExp += e; return e; });
            const probs = exps.map(e => e / sumExp);

            for (let k = 0; k < competitors.length; k++) {
                const c = competitors[k];
                const alloc = raw * probs[k];
                const cellKey = `${c.so}||${c.sd}`;
                allocByCell[c.routeKey][cellKey] = (allocByCell[c.routeKey][cellKey] || 0) + alloc;
                rawByCell[c.routeKey][cellKey] = (rawByCell[c.routeKey][cellKey] || 0) + raw;
            }
            servedPairs.add(pk);
            totalServed += raw;
        }
    }

    // Build per-route results
    const perRoute = {};
    for (const routeKey in routeStructs) {
        const struct = routeStructs[routeKey];
        const segments = struct.segments;
        const alloc = allocByCell[routeKey];
        const rawCells = rawByCell[routeKey];

        const bestAlloc = {};
        const bestRaw = {};
        for (const ck in alloc) {
            const [so, sd] = ck.split('||');
            if (!bestAlloc[so]) bestAlloc[so] = {};
            bestAlloc[so][sd] = Math.floor(alloc[ck]);
        }
        for (const ck in rawCells) {
            const [so, sd] = ck.split('||');
            if (!bestRaw[so]) bestRaw[so] = {};
            bestRaw[so][sd] = Math.floor(rawCells[ck]);
            if (!bestAlloc[so]) bestAlloc[so] = {};
            if (bestAlloc[so][sd] === undefined) bestAlloc[so][sd] = 0;
        }

        // orderedIds, unique stop order
        const orderedIds = [];
        const seenIds = new Set();
        for (const leg of struct.legs) {
            for (const sid of leg.stops) {
                if (!seenIds.has(sid)) { seenIds.add(sid); orderedIds.push(sid); }
            }
        }

        const servedRoutePairs = new Set();
        for (const so in bestRaw) {
            for (const sd in bestRaw[so]) {
                const soPlace = placeOfStop[so];
                const sdPlace = placeOfStop[sd];
                if (soPlace && sdPlace && soPlace !== sdPlace) servedRoutePairs.add(`${soPlace}||${sdPlace}`);
            }
        }

        // Segment loads
        const segmentLoads = new Array(segments.length).fill(0);
        for (const ck in alloc) {
            const [so, sd] = ck.split('||');
            const load = alloc[ck];
            let startIdx = -1, endIdx = -1;
            for (let i = 0; i < segments.length; i++) {
                const seg = segments[i];
                if (seg.isTerminalWaypoint) continue;
                if (seg.startId === so && startIdx < 0) startIdx = i;
                if (startIdx >= 0 && seg.endId === sd) { endIdx = i; break; }
            }
            if (startIdx >= 0 && endIdx >= startIdx) {
                for (let k = startIdx; k <= endIdx; k++) segmentLoads[k] += load;
            }
        }
        for (let i = 0; i < segmentLoads.length; i++) segmentLoads[i] = Math.floor(segmentLoads[i]);

        let totalBoardings = 0;
        for (const ck in alloc) totalBoardings += alloc[ck];
        totalBoardings = Math.floor(totalBoardings);

        // Leg boardings — attribute to leg of origin
        const legBoardings = {};
        for (const ck in alloc) {
            const [so, sd] = ck.split('||');
            // find leg whose stops include so and sd (same leg by construction)
            let legIdx = -1;
            for (const leg of struct.legs) {
                if (leg.stops.includes(so) && leg.stops.includes(sd)) {
                    legIdx = leg.legIndex;
                    break;
                }
            }
            if (legIdx >= 0) legBoardings[legIdx] = (legBoardings[legIdx] || 0) + alloc[ck];
        }
        const legsComputed = computeLegs(segments, segmentLoads, legBoardings);

        perRoute[routeKey] = {
            bestAlloc, bestRaw, placeOfStop,
            servedPlacePairs: servedRoutePairs,
            orderedIds, segments, segmentLoads, totalBoardings,
            legs: legsComputed,
            category: struct.category,
        };
    }

    return {
        perRoute,
        summary: { totalRawAll, totalServed, totalUnserved, servedPairs: servedPairs.size }
    };
}

// ─────────────────────────────────────────────────────────────
// Lazy cache access
// ─────────────────────────────────────────────────────────────
function getAllocationResult(op, rte) {
    const sig = computeAllocationSig();
    if (!sig) return null;
    if (state.allocatedCache?.sig !== sig) {
        const result = computeAllAllocations();
        state.allocatedCache = { sig, perRoute: result.perRoute, summary: result.summary };
    }
    return state.allocatedCache.perRoute[`${op}||${rte}`] || null;
}

export function getNetworkSummary() {
    const sig = computeAllocationSig();
    if (!sig) return null;
    if (state.allocatedCache?.sig !== sig) {
        const result = computeAllAllocations();
        state.allocatedCache = { sig, perRoute: result.perRoute, summary: result.summary };
    }
    return state.allocatedCache.summary;
}

export function getProposedMaximalDemand(op, rte) {
    const base = getAllocationResult(op, rte);
    if (!base) return 0;
    const { matrix: rawOD } = computeRawOD();
    const pairs = new Set();
    for (const so in base.bestRaw) {
        const soPlace = base.placeOfStop[so];
        for (const sd in base.bestRaw[so]) {
            const sdPlace = base.placeOfStop[sd];
            if (soPlace && sdPlace && soPlace !== sdPlace) pairs.add(`${soPlace}||${sdPlace}`);
        }
    }
    let total = 0;
    for (const pk of pairs) {
        const [op_, dp_] = pk.split('||');
        total += rawOD[op_]?.[dp_] || 0;
    }
    return total;
}

// ─────────────────────────────────────────────────────────────
// Canonical OD — per-view
// ─────────────────────────────────────────────────────────────
export function computeRouteOD(op, rte, view = 'allocated') {
    const base = getAllocationResult(op, rte);
    if (!base) {
        return { orderedIds: [], segments: [], flowByOD: {}, segmentLoads: [], totalBoardings: 0, legs: [], bestAlloc: {}, bestRaw: {}, placeOfStop: {}, servedPlacePairs: new Set(), category: null };
    }

    let flowByOD;
    if (view === 'allocated') {
        flowByOD = base.bestAlloc;
    } else if (view === 'raw') {
        flowByOD = base.bestRaw;
    } else if (view === 'share') {
        flowByOD = {};
        for (const so in base.bestAlloc) {
            for (const sd in base.bestAlloc[so]) {
                const raw = base.bestRaw[so]?.[sd] || 0;
                const alloc = base.bestAlloc[so][sd];
                if (!flowByOD[so]) flowByOD[so] = {};
                flowByOD[so][sd] = raw > 0 ? Math.round((alloc / raw) * 100) : 0;
            }
        }
    }

    return {
        orderedIds: base.orderedIds,
        segments: base.segments,
        flowByOD,
        segmentLoads: base.segmentLoads,
        totalBoardings: base.totalBoardings,
        legs: base.legs,
        bestAlloc: base.bestAlloc,
        bestRaw: base.bestRaw,
        placeOfStop: base.placeOfStop,
        servedPlacePairs: base.servedPlacePairs,
        category: base.category,
    };
}

export { computeLegs };