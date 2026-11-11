// allocation.js — v2.3.5: leg-time constants now read from state.modelConstants.
import { state } from './state.js';
import { getRoadDistance } from './geo.js';
import { computePlaces, computeRawOD, computeRawODSignature } from './places.js';
import { getSegmentGeometry } from './api.js';
import { getWeightedPoiMass } from './api.js';

export function getValidSegments(routeStopRefs) {
    if (!Array.isArray(routeStopRefs)) return [];
    const segments = []; 
    let currentStartId = null; 
    let currentDist = 0;
    let currentPath = [];
    let currentSubSegments = [];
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
        
        const tLat = s.trajectoryLat !== undefined ? s.trajectoryLat : lat;
        const tLon = s.trajectoryLon !== undefined ? s.trajectoryLon : lon;

        if (i > 0) {
            const prevRef = routeStopRefs[i-1];
            const prev = prevRef && prevRef.id ? state.stopDatabase[prevRef.id] : null; 
            if (prev) {
                const pLat = parseFloat(prev.lat);
                const pLon = parseFloat(prev.lon);
                if (!isNaN(pLat) && !isNaN(pLon)) {
                    const ptLat = prev.trajectoryLat !== undefined ? prev.trajectoryLat : pLat;
                    const ptLon = prev.trajectoryLon !== undefined ? prev.trajectoryLon : pLon;

                    const subKey = `${prevRef.id}||${s.id}`;
                    const geo = getSegmentGeometry(prevRef.id, s.id);
                    
                    const hopDist = getRoadDistance(geo, {lat: ptLat, lon: ptLon}, {lat: tLat, lon: tLon});
                    currentDist += hopDist;
                    
                    const stepPath = (geo && Array.isArray(geo) && geo.length > 0) ? geo : [[ptLat, ptLon], [tLat, tLon]];
                    
                    const startIdx = currentPath.length === 0 ? 0 : currentPath.length - 1;
                    
                    if (currentPath.length === 0) currentPath.push(...stepPath);
                    else currentPath.push(...stepPath.slice(1));
                    
                    currentSubSegments.push({
                        fromId: prevRef.id, toId: s.id, key: subKey, dist: hopDist,
                        startIdx: startIdx, endIdx: currentPath.length - 1
                    });
                }
            }
        }

        lastStopId = s.id;

        if (!s.isWaypoint) { 
            if (currentStartId !== null) {
                segments.push({ 
                    startId: currentStartId, endId: s.id, dist: currentDist, 
                    isEndStop: ref.isEndStop, isTerminalWaypoint: false,
                    legIndex, path: [...currentPath], subSegments: [...currentSubSegments]
                }); 
                if (ref.isEndStop) legIndex++;
            }
            currentStartId = s.id; 
            currentDist = 0; 
            currentPath = []; 
            currentSubSegments = [];
        }
    }

    if (currentStartId !== null && lastStopId !== null && lastStopId !== currentStartId) {
        segments.push({
            startId: currentStartId, endId: lastStopId, dist: currentDist,
            isEndStop: false, isTerminalWaypoint: true, legIndex, path: [...currentPath], subSegments: [...currentSubSegments]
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

export function getLegStopSequence(leg, segments) {
    if (!leg || !leg.segmentIndices || !segments) return [];
    const seq = [];
    for (const idx of leg.segmentIndices) {
        const seg = segments[idx];
        if (!seg || seg.isTerminalWaypoint) continue;
        if (seq.length === 0) seq.push(seg.startId);
        seq.push(seg.endId);
    }
    return seq;
}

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

function largestRemainderRound(floatMap, target) {
    const keys = Object.keys(floatMap);
    const floors = {};
    let sumFloors = 0;
    const fractions = [];
    for (const k of keys) {
        const v = floatMap[k];
        const f = Math.floor(v);
        floors[k] = f;
        sumFloors += f;
        fractions.push({ k, rem: v - f });
    }
    let remainder = target - sumFloors;
    fractions.sort((a, b) => {
        if (b.rem !== a.rem) return b.rem - a.rem;
        return a.k.localeCompare(b.k);
    });
    for (let i = 0; i < remainder && i < fractions.length; i++) {
        floors[fractions[i].k]++;
    }
    return floors;
}

function pairWeight(so, sd) {
    const a = state.stopDatabase[so];
    const b = state.stopDatabase[sd];
    if (!a || !b) return 0;
    const popA = a.exclusivePopulation !== undefined ? a.exclusivePopulation : (a.population || 0);
    const popB = b.exclusivePopulation !== undefined ? b.exclusivePopulation : (b.population || 0);
    const massA = getWeightedPoiMass(a);
    const massB = getWeightedPoiMass(b);
    return (popA * massB) + (popB * massA);
}

let _sigCacheValue = null;
let _sigCacheActive = false;

function computeAllocationSig() {
    if (_sigCacheActive) return _sigCacheValue;
    const rawSig = computeRawODSignature();
    const parts = [];
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            const refsSig = route.stopRefs.map(r => `${r.id}:${r.isEndStop ? 1 : 0}`).join(',');
            parts.push(`${op}||${rte}||${route.category || 'current'}||${refsSig}`);
        }
    }
    parts.sort();
    const sens = state.allocationSensitivity ?? 5;
    const seg = state.segmentCacheVersion || 0;
    const sig = `${rawSig}|${parts.join('$')}|${sens}|${seg}`;
    _sigCacheValue = sig;
    _sigCacheActive = true;
    Promise.resolve().then(() => { _sigCacheActive = false; });
    return sig;
}

function computeAllAllocations() {
    const places = computePlaces();
    const { matrix: rawOD } = computeRawOD();
    const placeOfStop = buildPlaceOfStop(places);

    const routeStructs = {};
    const pairCompetitors = {};
    const allocByCell = {};
    const rawByCell = {};
    const floatLegBoardings = {};

    // v2.3.5: read leg-time constants from state so calibration actually affects route choice.
    const speedKmH = state.modelConstants?.speedKmH ?? 18.0;
    const waitTimeMin = state.modelConstants?.waitTimeMin ?? 1.5;

    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            const routeKey = `${op}||${rte}`;
            const segments = getValidSegments(route.stopRefs);
            const legStops = getLegStopLists(segments);

            allocByCell[routeKey] = {};
            rawByCell[routeKey] = {};
            floatLegBoardings[routeKey] = {};

            const legs = [];
            for (const leg of legStops) {
                const stops = leg.stops;
                const tStart = {};
                tStart[stops[0]] = 0;
                for (let i = 1; i < stops.length; i++) {
                    const seg = leg.segments[i - 1];
                    tStart[stops[i]] = tStart[stops[i-1]] + (seg.dist / speedKmH) * 60.0 + waitTimeMin;
                }
                const pairsByPlacePair = {};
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
                        if (!pairsByPlacePair[pk]) pairsByPlacePair[pk] = [];
                        pairsByPlacePair[pk].push({ so, sd, T });
                    }
                }
                legs.push({ legIndex: leg.legIndex, stops, tStart, pairsByPlacePair });

                if (route.category === 'current') {
                    for (const pk in pairsByPlacePair) {
                        const pairs = pairsByPlacePair[pk];
                        let minT = Infinity;
                        for (const p of pairs) if (p.T < minT) minT = p.T;
                        if (!pairCompetitors[pk]) pairCompetitors[pk] = [];
                        pairCompetitors[pk].push({
                            routeKey, legIndex: leg.legIndex,
                            T: minT,
                            pairs
                        });
                    }
                } else if (route.category === 'proposed') {
                    for (const pk in pairsByPlacePair) {
                        const [oPlace, dPlace] = pk.split('||');
                        const raw = rawOD[oPlace]?.[dPlace] || 0;
                        if (raw <= 0) continue;
                        const pairs = pairsByPlacePair[pk];
                        const weights = pairs.map(p => pairWeight(p.so, p.sd));
                        const totalWeight = weights.reduce((a, b) => a + b, 0);

                        floatLegBoardings[routeKey][leg.legIndex] = (floatLegBoardings[routeKey][leg.legIndex] || 0) + raw;

                        if (totalWeight <= 0) {
                            const n = pairs.length;
                            for (const p of pairs) {
                                const ck = `${p.so}||${p.sd}`;
                                rawByCell[routeKey][ck] = (rawByCell[routeKey][ck] || 0) + raw / n;
                            }
                        } else {
                            for (let i = 0; i < pairs.length; i++) {
                                const w = weights[i] / totalWeight;
                                const ck = `${pairs[i].so}||${pairs[i].sd}`;
                                rawByCell[routeKey][ck] = (rawByCell[routeKey][ck] || 0) + raw * w;
                            }
                        }
                    }
                }
            }
            routeStructs[routeKey] = { legs, segments, category: route.category };
        }
    }

    const sensitivity = state.allocationSensitivity ?? 5;
    const beta = sensitivity * 0.03;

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
                const routeShare = raw * probs[k];
                const pairs = c.pairs;
                const weights = pairs.map(p => pairWeight(p.so, p.sd));
                const totalWeight = weights.reduce((a, b) => a + b, 0);

                floatLegBoardings[c.routeKey][c.legIndex] = (floatLegBoardings[c.routeKey][c.legIndex] || 0) + routeShare;

                if (totalWeight <= 0) {
                    const n = pairs.length;
                    for (const p of pairs) {
                        const ck = `${p.so}||${p.sd}`;
                        allocByCell[c.routeKey][ck] = (allocByCell[c.routeKey][ck] || 0) + routeShare / n;
                        rawByCell[c.routeKey][ck] = (rawByCell[c.routeKey][ck] || 0) + raw / n;
                    }
                } else {
                    for (let i = 0; i < pairs.length; i++) {
                        const w = weights[i] / totalWeight;
                        const ck = `${pairs[i].so}||${pairs[i].sd}`;
                        allocByCell[c.routeKey][ck] = (allocByCell[c.routeKey][ck] || 0) + routeShare * w;
                        rawByCell[c.routeKey][ck] = (rawByCell[c.routeKey][ck] || 0) + raw * w;
                    }
                }
            }
            servedPairs.add(pk);
            totalServed += raw;
        }
    }

    const perRoute = {};
    for (const routeKey in routeStructs) {
        const struct = routeStructs[routeKey];
        const segments = struct.segments;
        const floatAlloc = allocByCell[routeKey];
        const floatRaw = rawByCell[routeKey];

        let targetAlloc = 0, targetRaw = 0;
        for (const ck in floatAlloc) targetAlloc += floatAlloc[ck];
        for (const ck in floatRaw) targetRaw += floatRaw[ck];
        targetAlloc = Math.round(targetAlloc);
        targetRaw = Math.round(targetRaw);

        const intAlloc = largestRemainderRound(floatAlloc, targetAlloc);
        const intRaw = largestRemainderRound(floatRaw, targetRaw);
        const intLegBoardings = largestRemainderRound(floatLegBoardings[routeKey] || {}, targetAlloc);

        const bestAlloc = {};
        const bestRaw = {};
        const allocFloatNested = {};
        for (const ck in intAlloc) {
            const [so, sd] = ck.split('||');
            if (!bestAlloc[so]) bestAlloc[so] = {};
            bestAlloc[so][sd] = intAlloc[ck];
        }
        for (const ck in intRaw) {
            const [so, sd] = ck.split('||');
            if (!bestRaw[so]) bestRaw[so] = {};
            bestRaw[so][sd] = intRaw[ck];
        }
        for (const ck in floatAlloc) {
            const [so, sd] = ck.split('||');
            if (!allocFloatNested[so]) allocFloatNested[so] = {};
            allocFloatNested[so][sd] = floatAlloc[ck];
        }

        const orderedIds = [];
        const seenIds = new Set();
        const stopLeg = {};
        for (const leg of struct.legs) {
            for (const sid of leg.stops) {
                stopLeg[sid] = leg.legIndex;
                if (!seenIds.has(sid)) { seenIds.add(sid); orderedIds.push(sid); }
            }
        }

        const servedRoutePairs = new Set();
        for (const so in bestRaw) {
            const soPlace = placeOfStop[so];
            for (const sd in bestRaw[so]) {
                const sdPlace = placeOfStop[sd];
                if (soPlace && sdPlace && soPlace !== sdPlace) servedRoutePairs.add(`${soPlace}||${sdPlace}`);
            }
        }

        const segmentLoads = new Array(segments.length).fill(0);
        for (const ck in intAlloc) {
            const [so, sd] = ck.split('||');
            const load = intAlloc[ck];
            if (load === 0) continue;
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

        const legBoardingsToUse = struct.category === 'current' ? intLegBoardings : {};
        const legsComputed = computeLegs(segments, segmentLoads, legBoardingsToUse);

        let totalFloat = 0;
        for (const ck in floatAlloc) totalFloat += floatAlloc[ck];

        perRoute[routeKey] = {
            bestAlloc, bestRaw, allocFloat: allocFloatNested, placeOfStop, stopLeg,
            servedPlacePairs: servedRoutePairs,
            orderedIds, segments, segmentLoads,
            totalBoardings: targetAlloc,
            totalBoardingsFloat: totalFloat,
            legs: legsComputed,
            category: struct.category,
        };
    }

    return {
        perRoute,
        summary: { totalRawAll, totalServed, totalUnserved, servedPairs: servedPairs.size }
    };
}

function getAllocationResult(op, rte) {
    const sig = computeAllocationSig();
    if (state.allocatedCache?.sig !== sig) {
        const result = computeAllAllocations();
        state.allocatedCache = { sig, perRoute: result.perRoute, summary: result.summary };
    }
    return state.allocatedCache.perRoute[`${op}||${rte}`] || null;
}

export function getNetworkSummary() {
    const sig = computeAllocationSig();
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

export function computeRouteOD(op, rte, view = 'allocated') {
    const base = getAllocationResult(op, rte);
    if (!base) {
        return { orderedIds: [], segments: [], flowByOD: {}, segmentLoads: [], totalBoardings: 0, totalBoardingsFloat: 0, legs: [], bestAlloc: {}, bestRaw: {}, allocFloat: {}, placeOfStop: {}, stopLeg: {}, servedPlacePairs: new Set(), category: null };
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
        totalBoardingsFloat: base.totalBoardingsFloat,
        legs: base.legs,
        bestAlloc: base.bestAlloc,
        bestRaw: base.bestRaw,
        allocFloat: base.allocFloat,
        placeOfStop: base.placeOfStop,
        stopLeg: base.stopLeg,
        servedPlacePairs: base.servedPlacePairs,
        category: base.category,
    };
}

export { computeLegs };