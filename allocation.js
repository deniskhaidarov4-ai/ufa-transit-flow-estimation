import { state, getAttractionMass } from './state.js';
import { getRoadDistance } from './geo.js';
import { computePlaces, computeRawOD, computeRawODSignature } from './places.js';
import { getSegmentGeometry } from './api.js';
import { getDemandPlaceOD, getDemandWiringSignature, isDemandModelEnabled, ensureDemandPlaceODAsync } from './demandwiring.js';
import { logitShares, stopPairCosts, timePenalisedShares, largestRemainderRound } from './allocationMath.js';
import { ALLOCATION_CACHE_VERSION, packAllocationCache, unpackAllocationCache } from './allocationCache.js';
import { findVehicle, resolveService } from './operatingModel.js';
import { vehicleCapacities } from './demandLevels.js';
import { expandDepartures, runsServingStop, waitPenaltyMinutes } from './serviceSchedule.js';
import { MINUTES_PER_DAY } from './demandProfiles.js';
import { DEFAULT_PERIODS } from './periods.js';
import { normalizeFareCollection, dwellMapFromFlows } from './dwellModel.js';
import { routeCycleMinutes } from './vehiclePositions.js';
import { buildRouteCapacity } from './routeCapacity.js';
import { routeSpeed } from './routeProfile.js';
import { segmentTimeFor, roundSegmentMinutes } from './segmentTimes.js';
import { routeCurveCapKmH, customRoutePathResolver } from './trackCurves.js';
import { isCustomGeometryMode } from './transitModes.js';
import { dutyRulesForMode } from './modeDutyRules.js';
import { modelRevisionKey } from './invalidation.js';
import { runPlanSync, runPlanAsync } from './asyncPlan.js';
import { buildTransferOptions, normalizeTransferRouting, MAX_TRANSFERS, WALK_SPEED_KMH, WALK_DETOUR_FACTOR } from './transferRouting.js';

export function getValidSegments(routeStopRefs, route = null) {
    if (!Array.isArray(routeStopRefs)) return [];
    const segments = []; 
    let currentStartId = null; 
    let currentDist = 0;
    let currentPath = [];
    let currentSubSegments = [];
    let lastStopId = null;
    let legIndex = 0;
    const customMode = !!(route && isCustomGeometryMode(route.mode));
    const custom = customMode
        ? customRoutePathResolver(route, state.stopDatabase, state.trackLines, state.curveRules, routeSpeed(route).speedKmH)
        : null;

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
                    const geo = customMode
                        ? (custom ? custom.pathBetween(prevRef.id, s.id) : null)
                        : getSegmentGeometry(prevRef.id, s.id);
                    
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
                segmentIndices: [], distance: 0, peakLoad: 0, boardings: 0, stopIds: [], stopSequence: []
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
            if (!leg.stopSequence.length || leg.stopSequence[leg.stopSequence.length - 1] !== seg.startId) {
                leg.stopSequence.push(seg.startId);
            }
            leg.stopSequence.push(seg.endId);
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
    for (let segIndex = 0; segIndex < segments.length; segIndex++) {
        const seg = segments[segIndex];
        if (seg.isTerminalWaypoint) continue;
        if (!current || current.legIndex !== seg.legIndex) {
            if (current) legs.push(current);
            current = { legIndex: seg.legIndex, stops: [seg.startId], segments: [], segmentIndices: [] };
        }
        current.stops.push(seg.endId);
        current.segments.push(seg);
        current.segmentIndices.push(segIndex);
    }
    if (current) legs.push(current);
    return legs;
}

// Internal visit-position flow map: routeKey -> legIndex -> originPos -> destinationPos -> riders.
// Stop IDs alone cannot tell two visits of the same stop apart (A-B-A-C has two A visits), so the
// solver keeps its exact flows here while the public stop-keyed matrices stay unchanged.
function addVisitFlow(store, routeKey, legIndex, soPos, sdPos, flow) {
    if (!(flow > 0) || !(soPos >= 0) || !(sdPos > soPos)) return;
    if (!store[routeKey]) store[routeKey] = {};
    const legCells = store[routeKey][legIndex] || (store[routeKey][legIndex] = {});
    const row = legCells[soPos] || (legCells[soPos] = {});
    row[sdPos] = (row[sdPos] || 0) + flow;
}

// Every writer of an entry's cells bumps cellsRev; routeCapacity caches its cell matrices on it.
function bumpCellsRev(entry) {
    if (entry) entry.cellsRev = (typeof entry.cellsRev === 'number' ? entry.cellsRev : 0) + 1;
}

function addEntryVisitFlow(entry, legIndex, soPos, sdPos, flow) {
    if (!(flow > 0) || !(soPos >= 0) || !(sdPos > soPos)) return;
    if (!entry.visitCells) entry.visitCells = {};
    const legCells = entry.visitCells[legIndex] || (entry.visitCells[legIndex] = {});
    const row = legCells[soPos] || (legCells[soPos] = {});
    row[sdPos] = (row[sdPos] || 0) + flow;
    bumpCellsRev(entry);
}

function subtractEntryVisitFlow(entry, legIndex, soPos, sdPos, delta) {
    if (!(delta > 0) || soPos == null || sdPos == null) return;
    const legCells = entry.visitCells && entry.visitCells[legIndex];
    const row = legCells && legCells[soPos];
    if (row && row[sdPos] != null) { row[sdPos] = Math.max(0, row[sdPos] - delta); bumpCellsRev(entry); }
}

function syncVisitFlows(entry) {
    entry.visitBoardings = {};
    entry.visitAlightings = {};
    const legs = entry.visitCells || {};
    for (const legIndex in legs) {
        const board = {};
        const alight = {};
        for (const soPos in legs[legIndex] || {}) {
            let total = 0;
            for (const sdPos in legs[legIndex][soPos] || {}) {
                const flow = Math.max(0, Number(legs[legIndex][soPos][sdPos]) || 0);
                if (!(flow > 0)) continue;
                total += flow;
                alight[sdPos] = (alight[sdPos] || 0) + flow;
            }
            if (total > 0) board[soPos] = total;
        }
        entry.visitBoardings[legIndex] = board;
        entry.visitAlightings[legIndex] = alight;
    }
}

function segmentLoadsFromVisits(visitCells, struct, segmentCount) {
    const segmentLoads = new Array(segmentCount).fill(0);
    for (const leg of (struct && struct.legs) || []) {
        const cells = visitCells && visitCells[leg.legIndex];
        if (!cells) continue;
        const indices = leg.segmentIndices || [];
        for (const soPos in cells) {
            const i = Number(soPos);
            for (const sdPos in cells[soPos] || {}) {
                const j = Number(sdPos);
                const load = Number(cells[soPos][sdPos]) || 0;
                if (!(load > 0) || !(j > i)) continue;
                for (let p = i; p < j; p++) {
                    const segIndex = indices[p];
                    if (segIndex != null) segmentLoads[segIndex] += load;
                }
            }
        }
    }
    return segmentLoads;
}

// ── 2.4.5 constrained reassignment ────────────────────────────────
//
// The owner's Wave 8 answers are the contract:
//   * a refused rider tries another route serving the SAME origin place -> destination place, or a
//     later departure of the same route, inside the SAME reporting period;
//   * walking to another place pair and transfers are not options in this wave;
//   * refusal is proportional, and physical seats + standing are the only limit;
//   * a rider with no departure before the period ends is REJECTED, and rejected demand is reported
//     per place pair because it is the network's unmet demand.
//
// A route's own later departures are already handled inside capacityLoads.perDepartureLoads() (the
// queue). This layer moves only the remainder between routes. It is iterative because a route that
// accepts riders can itself become full; the loop stops when no new refusal appears, when no
// candidate has room, or at the explicit cap. It never invents walking or a transfer.
const REASSIGNMENT_MAX_ITERATIONS = 12;
// Minutes of route-choice penalty at a bus that is exactly full. The penalty grows with the square
// of the load ratio, so light buses are barely affected and overcrowded routes lose riders.
export const CROWDING_WEIGHT_MIN = 4;
export const CROWDING_MAX_ITERATIONS = 3;

function flattenAlloc(entry) {
    const flat = {};
    for (const so in entry.allocFloat || {}) {
        for (const sd in entry.allocFloat[so]) {
            const flow = Number(entry.allocFloat[so][sd]) || 0;
            if (flow > 0) flat[so + '||' + sd] = flow;
        }
    }
    return flat;
}

function nestedFromFlat(flat) {
    const nested = {};
    for (const key in flat) {
        if (!(flat[key] > 0)) continue;
        const at = key.indexOf('||');
        const so = key.slice(0, at);
        const sd = key.slice(at + 2);
        if (!nested[so]) nested[so] = {};
        nested[so][sd] = flat[key];
    }
    return nested;
}

function rebuildRouteDerived(entry, struct) {
    const flat = flattenAlloc(entry);
    let total = 0;
    for (const key in flat) total += flat[key];
    const target = Math.round(total);
    const intMap = largestRemainderRound(flat, target);

    entry.allocFloat = nestedFromFlat(flat);
    bumpCellsRev(entry);
    entry.bestAlloc = {};
    for (const key in intMap) {
        const at = key.indexOf('||');
        const so = key.slice(0, at);
        const sd = key.slice(at + 2);
        if (!entry.bestAlloc[so]) entry.bestAlloc[so] = {};
        entry.bestAlloc[so][sd] = intMap[key];
    }
    entry.totalBoardings = target;
    entry.totalBoardingsFloat = total;

    // Per-stop boarding and alighting HEAD COUNTS are adjusted at the point a flow is removed or
    // added, not rebuilt from the flat cells. A loop route lists the same stop more than once and the
    // flat cell key cannot say which visit it belongs to; rebuilding would move those riders between
    // visits. Keep the solver's own per-leg assignment and change only the cells that changed.
    syncVisitFlows(entry);
    const legBoard = {};
    for (const leg of struct.legs) {
        const visitBoard = entry.visitBoardings && entry.visitBoardings[leg.legIndex];
        if (visitBoard) {
            let sum = 0;
            for (const pos in visitBoard) sum += Number(visitBoard[pos]) || 0;
            legBoard[leg.legIndex] = sum;
            continue;
        }
        const board = entry.stopBoardings && entry.stopBoardings[leg.legIndex] || {};
        const seen = new Set();
        let sum = 0;
        for (const sid of leg.stops || []) {
            if (seen.has(sid)) continue;
            seen.add(sid);
            sum += Number(board[sid]) || 0;
        }
        legBoard[leg.legIndex] = sum;
    }

    entry.segmentLoads = segmentLoadsFromVisits(entry.visitCells, struct, entry.segments.length);
    entry.legs = computeLegs(entry.segments, entry.segmentLoads,
        struct.category === 'current' ? legBoard : {});
}

function routeBuiltLoads(routeKey, perRoute, staticCache) {
    const entry = perRoute[routeKey];
    if (!entry || !Array.isArray(entry.legs) || !entry.legs.length) return null;
    if (!entry.capacityWindow || !Array.isArray(entry.departureMinutes) || !entry.departureMinutes.length) return null;
    const at = routeKey.indexOf('||');
    if (at < 0) return null;
    const opKey = routeKey.slice(0, at);
    const routeKey2 = routeKey.slice(at + 2);
    const built = buildRouteCapacity(opKey, routeKey2, entry, { loadsOnly: true, staticCache, omitOdCells: true, compactLoads: true });
    return built && built.available ? built : null;
}

// Per built route loads, each queried pair stores the spare seats of every departure once, sorted
// by its boarding clock with prefix sums. pairFree() is called many times per chunk and round on the
// same (route, leg, stop pair); the old scan re-walked every departure and stop each time. The cache
// dies with the built object, which is exactly when its loads change.
const _pairFreeCache = new WeakMap();

// How many extra riders the route could carry between these two stops, summed over its departures.
// A departure's own queue already used the later runs, so this is the room left after that.
function pairFree(built, legIndex, so, sd, afterMinute = null, soPos = null, sdPos = null) {
    const cap = built && built.loads ? built.loads.capacityPerRun : null;
    if (!(cap > 0)) return 0;
    let routeCache = _pairFreeCache.get(built);
    if (!routeCache) { routeCache = new Map(); _pairFreeCache.set(built, routeCache); }
    const cacheKey = `${legIndex}::${so}||${sd}::${soPos == null ? '' : soPos}:${sdPos == null ? '' : sdPos}`;
    let entry = routeCache.get(cacheKey);
    if (!entry) {
        const timed = [];
        let untimed = 0;
        for (const departure of built.loads.departures) {
            const leg = departure.legs.find(item => item.legIndex === legIndex);
            if (!leg) continue;
            const stops = leg.stops || [];
            let i = -1;
            let j = -1;
            if (Number.isInteger(soPos) && stops[soPos] && stops[soPos].stopId === so) i = soPos;
            else for (let k = 0; k < stops.length; k++) if (stops[k].stopId === so) { i = k; break; }
            if (i < 0) continue;
            if (Number.isInteger(sdPos) && sdPos > i && stops[sdPos] && stops[sdPos].stopId === sd) j = sdPos;
            else for (let k = i + 1; k < stops.length; k++) if (stops[k].stopId === sd) { j = k; break; }
            if (j < 0) continue;
            let peak = 0;
            for (let k = i; k < j; k++) if (stops[k].onboard > peak) peak = stops[k].onboard;
            const spare = Math.max(0, cap - peak);
            if (!(spare > 0)) continue;
            // The rider has been waiting at this stop since the first refusal. A competing route's
            // earlier bus cannot be caught, so only a departure STRICTLY after that clock minute
            // contributes room. A null minute means the route has no timed path; it stays eligible
            // rather than inventing a time, and the same-period window is still enforced above.
            const minute = stops[i].minute;
            if (Number.isFinite(minute)) timed.push([minute, spare]);
            else untimed += spare;
        }
        timed.sort((a, b) => a[0] - b[0]);
        const minutes = new Float64Array(timed.length);
        const prefix = new Float64Array(timed.length + 1);
        let running = 0;
        for (let i = 0; i < timed.length; i++) {
            minutes[i] = timed[i][0];
            running += timed[i][1];
            prefix[i + 1] = running;
        }
        entry = { untimed, minutes, prefix, total: untimed + running };
        routeCache.set(cacheKey, entry);
    }
    if (afterMinute == null) return entry.total;
    // First timed departure at or after the waiting clock; earlier buses are already gone.
    let lo = 0, hi = entry.minutes.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (entry.minutes[mid] < afterMinute) lo = mid + 1;
        else hi = mid;
    }
    return entry.untimed + (entry.prefix[entry.minutes.length] - entry.prefix[lo]);
}

function* constrainAllocationsPlan({ perRoute, routeStructs, pairCompetitors, placeOfStop, transferFlows = null, maxIterations = REASSIGNMENT_MAX_ITERATIONS, rebuildEachPlacement = false, staticCache = null, solveLabel = null }) {
    const slice = { t: nowMs() };
    const progressBase = progressBaseFor({ solveLabel });
    reportAllocationProgress(`${progressBase} · taking refused riders off routes`);
    const pending = new Map();
    const rejected = new Map();
    const changed = new Set();
    // One static cache serves every solve of a computeAllAllocations() call (dwell and crowding
    // passes included): profile, track, expanded departures and stop clocks are rebuilt once per
    // route. Loads still rebuild when a route's cells change.
    const routeStaticCache = staticCache instanceof Map ? staticCache : new Map();
    let cache = new Map();
    // Riders added to a route since its capacity loads were last built. A placement updates the
    // route's cells at once but leaves the full perDepartureLoads rebuild until the next query
    // actually needs it, so many placements a chunk makes on one route share one rebuild.
    // `rebuildEachPlacement` is the unbatched loop, kept for tests to compare exact results.
    const pendingAdded = new Map();
    let moved = 0;
    let unattributed = 0;
    // Wave 8's UI remainder: the same refusal must be readable at the STOP where it happened, not
    // only as a network total. A chunk can pool several stops with the same pair and clock, so the
    // chunk carries its own per-origin weights; every placement and every rejection is charged back
    // to those origins. This is presentation data only: it never changes which rider moves.
    const reassignedByOrigin = new Map();
    const rejectedByOrigin = new Map();
    let iterations = 0;
    let converged = true;

    // Transfer itineraries board on several routes. When one leg refuses a rider, the whole trip
    // is taken off every route it used and moved as ONE demand chunk for its original place pair.
    // This keeps the passenger count and the capacity arithmetic consistent.
    const transferIndex = new Map();
    if (Array.isArray(transferFlows)) {
        for (const record of transferFlows) {
            for (const leg of record.legs || []) {
                const key = `${leg.routeKey}|${leg.legIndex}|${leg.soPos != null ? leg.soPos : leg.so}`;
                if (!transferIndex.has(key)) transferIndex.set(key, []);
                transferIndex.get(key).push(record);
            }
        }
    }
    function removeTransferAmount(record, take) {
        const delta = Math.min(Math.max(0, Number(take) || 0), record.amount || 0);
        if (!(delta > 1e-9)) return 0;
        record.amount -= delta;
        for (const leg of record.legs || []) {
            const entry = perRoute[leg.routeKey];
            if (!entry) continue;
            subtractEntryVisitFlow(entry, leg.legIndex, leg.soPos, leg.sdPos, delta);
            const row = entry.allocFloat && entry.allocFloat[leg.so];
            if (row && row[leg.sd] != null) row[leg.sd] = Math.max(0, row[leg.sd] - delta);
            const board = entry.stopBoardings && entry.stopBoardings[leg.legIndex];
            if (board && board[leg.so] != null) board[leg.so] = Math.max(0, board[leg.so] - delta);
            const alight = entry.stopAlightings && entry.stopAlightings[leg.legIndex];
            if (alight && alight[leg.sd] != null) alight[leg.sd] = Math.max(0, alight[leg.sd] - delta);
            changed.add(leg.routeKey);
            cache.delete(leg.routeKey);
            pendingAdded.delete(leg.routeKey);
        }
        return delta;
    }

    function builtFor(routeKey) {
        if (cache.has(routeKey) && !(pendingAdded.get(routeKey) > 0)) return cache.get(routeKey);
        const built = routeBuiltLoads(routeKey, perRoute, routeStaticCache);
        cache.set(routeKey, built);
        pendingAdded.delete(routeKey);
        return built;
    }

    // One origin is one (route, leg, stop) refusal. JSON keeps arbitrary route names safe: the key is
    // parsed only when the UI asks for rows, never used as a display label.
    function originKey(routeKey, legIndex, stopId, stopPosition = null) {
        return JSON.stringify([routeKey, Number(legIndex), String(stopId), Number.isInteger(stopPosition) ? stopPosition : null]);
    }

    function originMapToRows(map) {
        const rows = [];
        for (const [key, count] of map) {
            if (!(count > 1e-9)) continue;
            let routeKey, legIndex, stopId, stopPosition;
            try { [routeKey, legIndex, stopId, stopPosition] = JSON.parse(key); } catch (_) { continue; }
            const row = { routeKey, legIndex, stopId: String(stopId), count };
            if (Number.isInteger(stopPosition)) row.stopPosition = stopPosition;
            rows.push(row);
        }
        return rows.sort((a, b) => b.count - a.count);
    }

    function addToOrigin(map, key, amount) {
        if (!(amount > 1e-9)) return;
        map.set(key, (map.get(key) || 0) + amount);
    }

    // Remove `amount` from a chunk's origin weights, proportionally, and return what each origin gave.
    // Called on every placement so a partly-served chunk's remaining weights still describe the
    // riders who are actually left, not the original mix.
    function takeOrigins(chunk, amount) {
        const taken = new Map();
        let total = 0;
        for (const value of chunk.byOrigin.values()) total += value;
        if (!(total > 1e-9) || !(amount > 1e-9)) return taken;
        const entries = [...chunk.byOrigin.entries()];
        let remaining = Math.min(amount, total);
        for (let i = 0; i < entries.length; i++) {
            const [key, value] = entries[i];
            const share = i === entries.length - 1
                ? remaining
                : Math.min(value, amount * (value / total));
            if (!(share > 1e-9)) continue;
            const left = value - share;
            if (left > 1e-9) chunk.byOrigin.set(key, left);
            else chunk.byOrigin.delete(key);
            addToOrigin(taken, key, share);
            remaining -= share;
            if (!(remaining > 1e-9)) break;
        }
        return taken;
    }

    function addPending(from, oPlace, dPlace, amount, afterMinute = null, origin = null) {
        if (!(amount > 1e-9) || !oPlace || !dPlace || oPlace === dPlace) return;
        const clock = afterMinute == null ? '-' : String(Math.round(afterMinute * 1000) / 1000);
        const key = from + '|' + oPlace + '||' + dPlace + '|' + clock;
        const current = pending.get(key);
        if (current) {
            current.amount += amount;
            if (origin) current.byOrigin.set(origin, (current.byOrigin.get(origin) || 0) + amount);
        } else {
            const byOrigin = new Map();
            if (origin) byOrigin.set(origin, amount);
            pending.set(key, { from, oPlace, dPlace, amount, afterMinute, byOrigin });
        }
    }

    // Remove an amount from this origin's destination cells and return it SPLIT BY PLACE PAIR, so a
    // refusal can be reported per pair rather than as one anonymous route total. The queue's own
    // unmet counts are per stop; the destination split comes from the allocation cells behind them.
    function removeOrigin(routeKey, entry, leg, stopId, amount, stopPosition = null) {
        const sequence = Array.isArray(leg.stopSequence) && leg.stopSequence.length
            ? leg.stopSequence
            : (leg.stopIds || []);
        const i0 = Number.isInteger(stopPosition) && sequence[stopPosition] === stopId
            ? stopPosition
            : sequence.indexOf(stopId);
        const byPair = new Map();
        if (i0 < 0 || !(amount > 1e-9)) return { leftover: amount, removed: 0, byPair };
        const oPlace = placeOfStop[stopId];

        // Visit-position mode: remove from the exact visit that was refused, then mirror the
        // change into the stop-keyed totals the rest of the UI reads.
        const visitLeg = entry.visitCells && entry.visitCells[leg.index];
        const visitRow = visitLeg && visitLeg[i0];
        if (visitRow) {
            const cells = [];
            let total = 0;
            for (const sdPos in visitRow) {
                const j = Number(sdPos);
                const sd = sequence[j];
                if (j <= i0 || !sd) continue;
                if (!oPlace || !placeOfStop[sd] || placeOfStop[sd] === oPlace) continue;
                const flow = Number(visitRow[sdPos]) || 0;
                if (flow > 0) { cells.push({ sd, sdPos: j, flow }); total += flow; }
            }
            if (!(total > 0)) return { leftover: amount, removed: 0, byPair };
            const take = Math.min(amount, total);
            for (const cell of cells) {
                const delta = take * (cell.flow / total);
                visitRow[cell.sdPos] = Math.max(0, visitRow[cell.sdPos] - delta);
                const legacyRow = entry.allocFloat && entry.allocFloat[stopId];
                if (legacyRow && legacyRow[cell.sd] != null) legacyRow[cell.sd] = Math.max(0, legacyRow[cell.sd] - delta);
                const board = entry.stopBoardings && entry.stopBoardings[leg.index];
                if (board && board[stopId] != null) board[stopId] = Math.max(0, board[stopId] - delta);
                const alight = entry.stopAlightings && entry.stopAlightings[leg.index];
                if (alight && alight[cell.sd] != null) alight[cell.sd] = Math.max(0, alight[cell.sd] - delta);
                const pair = oPlace + '||' + placeOfStop[cell.sd];
                byPair.set(pair, (byPair.get(pair) || 0) + delta);
            }
            bumpCellsRev(entry);
            return { leftover: amount - take, removed: take, byPair };
        }

        // Fallback for an entry with no visit cells (older cached shapes and hand-built fixtures).
        const order = new Map((leg.stopIds || []).map((id, i) => [id, i]));
        const legacyStart = order.get(stopId);
        if (legacyStart == null) return { leftover: amount, removed: 0, byPair };
        const cells = [];
        let total = 0;
        for (const sd in (entry.allocFloat[stopId] || {})) {
            const j = order.get(sd);
            if (j == null || j <= legacyStart) continue;
            // A destination without a place cannot be named as a pair, so it cannot be reported
            // honestly. Leave it in the route and let the amount fall through as unattributed.
            if (!oPlace || !placeOfStop[sd] || placeOfStop[sd] === oPlace) continue;
            const flow = Number(entry.allocFloat[stopId][sd]) || 0;
            if (flow > 0) { cells.push({ sd, flow }); total += flow; }
        }
        if (!(total > 0)) return { leftover: amount, removed: 0, byPair };
        const take = Math.min(amount, total);
        for (const cell of cells) {
            const delta = take * (cell.flow / total);
            entry.allocFloat[stopId][cell.sd] -= delta;
            // The capacity readout walks these head counts, so they must lose exactly the riders
            // removed here. Clamp at zero: the solver's own rounding can leave a stop a hair below
            // the amount being taken, and a negative boarding would be worse than a one-head gap.
            const board = entry.stopBoardings && entry.stopBoardings[leg.index];
            if (board && board[stopId] != null) board[stopId] = Math.max(0, board[stopId] - delta);
            const alight = entry.stopAlightings && entry.stopAlightings[leg.index];
            if (alight && alight[cell.sd] != null) alight[cell.sd] = Math.max(0, alight[cell.sd] - delta);
            byPair.set(oPlace + '||' + placeOfStop[cell.sd],
                (byPair.get(oPlace + '||' + placeOfStop[cell.sd]) || 0) + delta);
        }
        bumpCellsRev(entry);
        return { leftover: amount - take, removed: take, byPair };
    }

    // A refusal is extracted exactly ONCE per route. Re-extracting it after another route accepts it
    // made the same rider ping-pong between routes for every round of the cap and inflated both
    // "reassigned" and "rejected" beyond the demand that existed.
    function lastClockForStop(built, legIndex, stopId, stopPosition = null) {
        for (let d = built.loads.departures.length - 1; d >= 0; d--) {
            const leg = built.loads.departures[d].legs.find(item => item.legIndex === legIndex);
            const stops = (leg && leg.stops) || [];
            const row = Number.isInteger(stopPosition) && stops[stopPosition] && stops[stopPosition].stopId === stopId
                ? stops[stopPosition]
                : stops.find(stop => stop.stopId === stopId);
            if (row) return Number.isFinite(row.minute) ? row.minute : null;
        }
        return null;
    }

    function extractFromRoute(routeKey) {
        const built = builtFor(routeKey);
        if (!built || !built.loads || !built.loads.capacityKnown) return;
        const entry = perRoute[routeKey];
        let removed = 0;
        const walk = (list) => {
            for (const item of list || []) {
                const leg = entry.legs.find(candidate => candidate.index === item.legIndex);
                if (!leg) continue;
                // These riders are standing at the stop from `sinceMinute` onwards. A competing
                // route whose only remaining room is on an earlier bus cannot carry them, and a bus
                // leaving in the same minute is already gone.
                const since = Number.isFinite(item.sinceMinute) ? item.sinceMinute : lastClockForStop(built, item.legIndex, item.stopId, item.stopPosition);
                const afterMinute = since == null ? null : since + 1e-6;
                const origin = originKey(routeKey, item.legIndex, item.stopId, item.stopPosition);
                let remaining = Number(item.count) || 0;
                if (remaining > 1e-9 && transferIndex.size) {
                    const records = transferIndex.get(`${routeKey}|${item.legIndex}|${Number.isInteger(item.stopPosition) ? item.stopPosition : item.stopId}`) || [];
                    for (const record of records) {
                        if (!(remaining > 1e-9)) break;
                        if (!(record.amount > 1e-9)) continue;
                        const take = removeTransferAmount(record, remaining);
                        if (!(take > 1e-9)) continue;
                        removed += take;
                        remaining -= take;
                        addPending(routeKey, record.oPlace, record.dPlace, take, afterMinute, origin);
                    }
                }
                if (remaining > 1e-9) {
                    const result = removeOrigin(routeKey, entry, leg, item.stopId, remaining, item.stopPosition);
                    removed += result.removed;
                    for (const [pair, value] of result.byPair) {
                        const at = pair.indexOf('||');
                        addPending(routeKey, pair.slice(0, at), pair.slice(at + 2), value, afterMinute, origin);
                    }
                    if (result.leftover > 1e-9) unattributed += result.leftover;
                }
            }
        };
        // Riders refused by a departure inside the window can wait for a later run of ANOTHER route
        // serving the same place pair. The window tail gets the same test, but only on departures
        // strictly after the last run that serves its stop: an earlier bus would board them before
        // they arrived. If nothing later exists, the pending demand is rejected by the loop below.
        walk(built.loads.unmetByStop);
        walk(built.loads.spillByStop);
        if (removed > 1e-9) changed.add(routeKey);
    }

    function* rebuildChanged() {
        if (!changed.size) return;
        for (const routeKey of changed) {
            const struct = routeStructs[routeKey];
            if (struct) rebuildRouteDerived(perRoute[routeKey], struct);
            // Only a changed route's capacity loads are stale. Clearing the whole map made every
            // other route rebuild its per-departure loads in the next round, which is the dominant
            // cost of the reassignment pass.
            cache.delete(routeKey);
            pendingAdded.delete(routeKey);
            yield* slicePause(slice);
        }
        changed.clear();
    }

    // Extract the initial refusal once. Everything after this point is a MOVE of that fixed demand:
    // a route that accepts riders is not re-read for its own unmet, because those riders were already
    // taken out of its cells and are now either carried elsewhere or waiting in `pending`.
    for (const routeKey in perRoute) {
        extractFromRoute(routeKey);
        yield* slicePause(slice);
    }
    yield* rebuildChanged();
    // One departure can carry capacity on every leg it serves, so the route's physical ceiling is
    // the sum over departures of capacity times the legs that departure actually serves.
    const capacityTotalCache = new WeakMap();
    const routeCapacityTotal = (built) => {
        const loads = built && built.loads;
        const cap = Number(loads && loads.capacityPerRun);
        if (!(cap > 0)) return 0;
        let cached = capacityTotalCache.get(loads);
        if (cached != null) return cached;
        let legCount = 0;
        for (const departure of loads.departures || []) {
            for (const leg of departure.legs || []) {
                if (leg && Array.isArray(leg.stops) && leg.stops.length) legCount += 1;
            }
        }
        const total = cap * legCount;
        capacityTotalCache.set(loads, total);
        return total;
    };
    // Peak spill extraction can leave a small weighted tail above the physical route ceiling (a
    // departure choice weight that sits between two runs). Trim that tail so the route never reports
    // more boardings than seats across its legs; the trimmed riders go back to the pending queue.
    const trimRouteToCeiling = (routeKey) => {
        const entry = perRoute[routeKey];
        if (!entry) return;
        const built = builtFor(routeKey);
        const ceiling = routeCapacityTotal(built);
        if (!(ceiling > 0)) return;
        let over = (Number(entry.totalBoardingsFloat) || 0) - ceiling;
        if (!(over > 1e-7)) return;
        // entry.legs is the shape with leg.index and the full stopSequence (repeated visits kept),
        // which is what removeOrigin() and visitCells are keyed by. Route structs carry the deduped
        // stops only, so reading those here would find no visit rows and trim nothing.
        for (const leg of entry.legs || []) {
            if (!(over > 1e-7)) break;
            const visitLeg = entry.visitCells && entry.visitCells[leg.index];
            if (!visitLeg) continue;
            const sequence = Array.isArray(leg.stopSequence) && leg.stopSequence.length
                ? leg.stopSequence : (leg.stopIds || []);
            for (let pos = 0; pos < sequence.length && over > 1e-7; pos++) {
                const row = visitLeg[pos];
                if (!row) continue;
                let total = 0;
                for (const sdPos in row) {
                    if (Number(sdPos) > pos) total += Number(row[sdPos]) || 0;
                }
                if (!(total > 1e-7)) continue;
                const stopId = sequence[pos];
                const result = removeOrigin(routeKey, entry, leg, stopId, Math.min(over, total), pos);
                if (!(result.removed > 1e-7)) continue;
                // The cells changed: rebuild totals and drop the stale capacity cache like any
                // other removal, or the route reports more boardings than its ceiling forever.
                changed.add(routeKey);
                const origin = originKey(routeKey, leg.index, stopId, pos);
                for (const [pair, value] of result.byPair) {
                    const at = pair.indexOf('||');
                    addPending(routeKey, pair.slice(0, at), pair.slice(at + 2), value, null, origin);
                }
                over -= result.removed;
            }
        }
    };
    for (const routeKey in perRoute) {
        trimRouteToCeiling(routeKey);
        yield* slicePause(slice);
    }
    yield* rebuildChanged();
    let stalled = false;
    while (pending.size && iterations < maxIterations) {
        yield;
        iterations += 1;
        let movedThisRound = 0;
        let roundDone = 0;
        let lastProgressAt = nowMs();
        reportAllocationProgress(`${progressBase} · capacity round ${iterations}/${maxIterations} · ${pending.size} pairs waiting`);
        // Boardings added this round are not in the route total until the round ends, so keep a
        // running count as they are placed; routeRoomFor() subtracts it. Otherwise two chunks in
        // the same round could each spend the same spare seat.
        const addedByRoute = new Map();

        const routeRoomFor = (routeKey, built) => {
            const capacityTotal = routeCapacityTotal(built);
            const used = Math.max(perRoute[routeKey].totalBoardings, perRoute[routeKey].totalBoardingsFloat || 0);
            return Math.max(0, capacityTotal - used - (addedByRoute.get(routeKey) || 0));
        };

        // `enough`, when given, lets a dirty route skip its rebuild: return `enough` only when
        // fresh room is proved to be at least that much. Each rider added since the build can
        // remove at most one seat from a pair's spare; a destination-mix change can move existing
        // riders as well, so subtract twice the added riders. Any query the bound cannot clear
        // rebuilds the loads.
        const legRoomFor = (leg, afterMinute, enough = null) => {
            const routeKey = leg.routeKey;
            const pending = pendingAdded.get(routeKey) || 0;
            const stale = pending > 0 ? cache.get(routeKey) : null;
            if (enough != null && stale && stale.loads && stale.loads.capacityKnown
                && routeRoomFor(routeKey, stale) >= enough
                && pairFree(stale, leg.legIndex, leg.so, leg.sd, afterMinute, leg.soPos, leg.sdPos) - 2 * pending >= enough) {
                return enough;
            }
            const built = builtFor(routeKey);
            if (!built || !built.loads || !built.loads.capacityKnown) return 0;
            const pairRoom = pairFree(built, leg.legIndex, leg.so, leg.sd, afterMinute, leg.soPos, leg.sdPos);
            // A route's total physical capacity is also a ceiling. The pair spare can overstate it
            // when the stop profile leaves a departure under-filled; the total guard is what keeps
            // reassignment from printing more boardings than the buses have places.
            return Math.min(pairRoom, routeRoomFor(routeKey, built));
        };
        // A transfer option needs room on EVERY leg. The tightest leg decides how many riders fit.
        const optionRoomFor = (option, afterMinute, enough = null) => {
            if (!option.transfer) return legRoomFor(option, afterMinute, enough);
            let bound = enough;
            let min = Infinity;
            for (const leg of option.legs || []) {
                const room = legRoomFor(leg, afterMinute, bound);
                if (!(room > 1e-9)) return 0;
                if (room < min) min = room;
                if (bound != null && min < bound) bound = min;
            }
            return min === Infinity ? 0 : min;
        };

        for (const [key, chunk] of pending) {
            const candidates = pairCompetitors[chunk.oPlace + '||' + chunk.dPlace] || [];
            const options = [];
            const seen = new Set();
            for (const candidate of candidates) {
                yield* slicePause(slice);
                if (candidate.transfer) {
                    const legs = candidate.legs || [];
                    if (!legs.length || legs.some(leg => leg.routeKey === chunk.from)) continue;
                    const dedupe = 'T|' + legs.map(leg => `${leg.routeKey}|${leg.legIndex}|${leg.soPos == null ? leg.so : leg.soPos}||${leg.sdPos == null ? leg.sd : leg.sdPos}`).join('>');
                    if (seen.has(dedupe)) continue;
                    const option = { transfer: true, legs, free: optionRoomFor({ transfer: true, legs }, chunk.afterMinute) };
                    if (!(option.free > 1e-9)) continue;
                    seen.add(dedupe);
                    options.push(option);
                    continue;
                }
                if (candidate.routeKey === chunk.from) continue;
                const built = builtFor(candidate.routeKey);
                if (!built || !built.loads || !built.loads.capacityKnown) continue;
                for (const pair of candidate.pairs || []) {
                    const dedupe = candidate.routeKey + '|' + candidate.legIndex + '|'
                        + (pair.soPos == null ? pair.so : pair.soPos) + '||' + (pair.sdPos == null ? pair.sd : pair.sdPos);
                    if (seen.has(dedupe)) continue;
                    const option = {
                        routeKey: candidate.routeKey, legIndex: candidate.legIndex,
                        so: pair.so, sd: pair.sd, soPos: pair.soPos, sdPos: pair.sdPos
                    };
                    const free = optionRoomFor(option, chunk.afterMinute);
                    if (!(free > 1e-9)) continue;
                    seen.add(dedupe);
                    options.push({ ...option, free });
                }
            }
            const totalFree = options.reduce((sum, option) => sum + option.free, 0);
            if (!(totalFree > 1e-9)) continue;
            const place = Math.min(chunk.amount, totalFree);
            let placed = 0;
            for (const option of options) {
                const desired = place * (option.free / totalFree);
                if (!(desired > 1e-9)) continue;
                const add = Math.min(desired, optionRoomFor(option, chunk.afterMinute, desired));
                if (!(add > 1e-9)) continue;
                const legs = option.transfer ? option.legs : [option];
                for (const leg of legs) {
                    const entry = perRoute[leg.routeKey];
                    if (!entry) continue;
                    addEntryVisitFlow(entry, leg.legIndex, leg.soPos, leg.sdPos, add);
                    if (!entry.allocFloat[leg.so]) entry.allocFloat[leg.so] = {};
                    entry.allocFloat[leg.so][leg.sd] = (entry.allocFloat[leg.so][leg.sd] || 0) + add;
                    bumpCellsRev(entry);
                    const board = entry.stopBoardings && entry.stopBoardings[leg.legIndex];
                    if (board) board[leg.so] = (board[leg.so] || 0) + add;
                    const alight = entry.stopAlightings && entry.stopAlightings[leg.legIndex];
                    if (alight) alight[leg.sd] = (alight[leg.sd] || 0) + add;
                    addedByRoute.set(leg.routeKey, (addedByRoute.get(leg.routeKey) || 0) + add);
                    // Leave the route dirty; the next query that needs exact room rebuilds its loads
                    // once with every placement batched so far. A skipped rebuild is already covered
                    // by the bound in optionRoomFor().
                    if (rebuildEachPlacement) cache.delete(leg.routeKey);
                    else pendingAdded.set(leg.routeKey, (pendingAdded.get(leg.routeKey) || 0) + add);
                    changed.add(leg.routeKey);
                }
                if (option.transfer && Array.isArray(transferFlows)) {
                    transferFlows.push({
                        pk: chunk.oPlace + '||' + chunk.dPlace,
                        oPlace: chunk.oPlace, dPlace: chunk.dPlace,
                        transfers: option.legs.length - 1,
                        legs: option.legs.map(leg => ({ ...leg })),
                        amount: add
                    });
                }
                placed += add;
            }
            // Charge the move back to the stops that supplied it before reducing the chunk. The
            // placement loop may split one chunk over several routes, so this is done per chunk.
            const taken = takeOrigins(chunk, placed);
            for (const [origin, amount] of taken) addToOrigin(reassignedByOrigin, origin, amount);
            chunk.amount -= placed;
            moved += placed;
            movedThisRound += placed;
            if (chunk.amount <= 1e-9) pending.delete(key);
            roundDone += 1;
            if (nowMs() - lastProgressAt > 250) {
                lastProgressAt = nowMs();
                reportAllocationProgress(`${progressBase} · capacity round ${iterations}/${maxIterations} · ${roundDone} checked · ${pending.size} pairs waiting`);
            }
            yield* slicePause(slice);
        }
        reportAllocationProgress(`${progressBase} · capacity round ${iterations}/${maxIterations} · ${roundDone} checked · ${pending.size} pairs waiting`);
        yield* rebuildChanged();
        if (!movedThisRound) { stalled = true; break; }
    }
    // Settled means every refusal was either placed or proved impossible: either the queue
    // emptied, or a whole round found no candidate with room left. Reaching the cap while still
    // moving riders is NOT convergence — some demand is still in flight.
    converged = pending.size === 0 || stalled;

    // Settled pending demand is genuinely rejected inside this period, whether it was proved
    // impossible by a stalled round or the queue emptied. When the iteration cap stopped the
    // search, the remaining riders were never fully retried: keep them unresolved instead of
    // calling them rejected, and exclude them from served demand.
    const unresolvedByPair = {};
    let unresolvedTotal = 0;
    if (converged) {
        for (const chunk of pending.values()) {
            rejected.set(chunk.oPlace + '||' + chunk.dPlace,
                (rejected.get(chunk.oPlace + '||' + chunk.dPlace) || 0) + chunk.amount);
            for (const [origin, amount] of chunk.byOrigin) addToOrigin(rejectedByOrigin, origin, amount);
        }
    } else {
        for (const chunk of pending.values()) {
            const pair = chunk.oPlace + '||' + chunk.dPlace;
            unresolvedByPair[pair] = (unresolvedByPair[pair] || 0) + chunk.amount;
            unresolvedTotal += chunk.amount;
        }
    }
    // `unattributed` is a data-quality signal: demand that could not be named as a place pair. It is
    // NOT added to the rejected total, because those riders were never removed from the route either;
    // adding it would subtract them from served demand twice.
    let rejectedTotal = 0;
    for (const value of rejected.values()) rejectedTotal += value;
    const byPair = {};
    for (const [pair, value] of rejected) byPair[pair] = value;

    return {
        maxIterations,
        iterations,
        converged,
        reassigned: moved,
        rejected: rejectedTotal,
        rejectedByPair: byPair,
        rejectedPairs: rejected.size,
        unresolved: unresolvedTotal,
        unresolvedByPair,
        // Per-stop presentation of the same fixed demand. These rows are NOT used by the solver; they
        // let the Diagnostics view name the stop (and departure leg) that lost the riders, beside the
        // route-level "left by this route" figure and the per-departure pass-up in Capacity.
        reassignmentByStop: originMapToRows(reassignedByOrigin),
        rejectionByStop: originMapToRows(rejectedByOrigin),
        unattributed
    };
}

function pairWeight(so, sd) {
    const a = state.stopDatabase[so];
    const b = state.stopDatabase[sd];
    if (!a || !b) return 0;
    const popA = a.exclusivePopulation !== undefined ? a.exclusivePopulation : (a.population || 0);
    const popB = b.exclusivePopulation !== undefined ? b.exclusivePopulation : (b.population || 0);
    const massA = getAttractionMass(a);
    const massB = getAttractionMass(b);
    return (popA * massB) + (popB * massA);
}

// The normalized service is fixed in shape (normalizeService in serviceSchedule.js), so this
// fingerprint is stable for equal services and changes on every field the solver reads: a departure
// minute, a headway band, a per-run boundary, the fleet size, the vehicle id, noService, duties.
// A length/span summary missed an edited timetable minute or band and served the old allocation.
function serviceFingerprint(service) {
    if (!service) return 'none';
    return JSON.stringify([
        service.mode, service.vehicleId || null, service.span, service.spanEndOpen === true,
        service.headwayMin, service.fleetSize == null ? null : service.fleetSize,
        service.headwayBands || [], service.peakBands || [],
        service.departures || [], service.departureStarts || [], service.departureEnds || [],
        service.departuresReturn || [], service.assumedReturn === true,
        service.noService === true, service.dutiesMode === true, service.duties || null
    ]);
}

function segmentTimesFingerprint() {
    const times = state.segmentTimes || {};
    const keys = Object.keys(times).sort();
    const parts = [];
    for (const key of keys) parts.push(`${key}=${Number(times[key])}`);
    return parts.join(',');
}

function allocationContentSignature({ daily = false } = {}) {
    const rawSig = computeRawODSignature(daily ? 'daily' : null);
    const transferSig = JSON.stringify(normalizeTransferRouting(state.transferRouting));
    let demandSig = getDemandWiringSignature(computePlaces());
    // `gridsVersion` is a load counter, not a model input: it moves whenever the same
    // global grids are re-applied after a reload. The persisted key strips it so a
    // saved daily result still matches after the next page load. The real grid inputs
    // (offsets, weights, ghost scale, zone version) stay inside the zone signature.
    if (daily) demandSig = demandSig.replace(/\|gv=\d+/, '|gv=stable');
    const rulesSig = JSON.stringify([state.dutyRules || null, state.dutyRulesByMode || null]);
    const segmentTimesSig = segmentTimesFingerprint();
    let customGeometrySig = null;
    const customGeometry = () => {
        if (customGeometrySig === null) {
            customGeometrySig = `${JSON.stringify(state.curveRules || null)}|${JSON.stringify(state.trackLines || null)}`;
        }
        return customGeometrySig;
    };
    const parts = [];
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            const refsSig = route.stopRefs.map(r => `${r.id}:${r.isEndStop ? 1 : 0}`).join(',');
            // Garage boundaries move where a generated run starts/ends and what the shift plan works.
            const startBoundaries = Array.isArray(route.startBoundaries) ? route.startBoundaries : [];
            const endBoundaries = Array.isArray(route.endBoundaries) ? route.endBoundaries : [];
            const boundariesSig = `${startBoundaries.join(',')}/${endBoundaries.join(',')}`;
            // 2.4.2 (c): waiting now comes from the route's own departures, so a service edit changes
            // the answer and MUST change the signature. The whole normalized service is included.
            const service = resolveService(route, state.activeDayTypeId).spec;
            // 2.4.5: capacity now decides who is refused and where they can go, so the vehicle on
            // the route is part of the answer.
            const vehicle = service ? findVehicle(state.vehicleLibrary, service.vehicleId) : null;
            const caps = vehicleCapacities(vehicle);
            const vehicleSig = vehicle ? `${caps.seated}+${caps.standing}+${caps.total}` : 'no-vehicle';
            const serviceSig = service ? `${serviceFingerprint(service)}|${vehicleSig}` : 'none';
            // Travel inputs of this route: mode, speed, standing time, fare collection and the
            // custom-line geometry it follows. A change here moves journey times, dwell or cycles.
            const mode = route.mode || 'bus';
            const routeTravelSig = [
                mode,
                Number(route.speedKmH) || '',
                route.fareCollection || '',
                JSON.stringify(route.stopDwell || null),
                JSON.stringify(route.lines || null),
                JSON.stringify(route.stopPositions || null),
                isCustomGeometryMode(mode) ? customGeometry() : ''
            ].join(':');
            parts.push(`${op}||${rte}||${route.category || 'current'}||${refsSig}||${boundariesSig}||${serviceSig}||${routeTravelSig}`);
        }
    }
    parts.sort();
    return {
        rawSig,
        parts,
        sens: state.allocationSensitivity ?? 5,
        seg: state.segmentCacheVersion || 0,
        mv: state.modelVersion || 0,
        demandSig,
        rulesSig,
        segmentTimesSig,
        transferSig
    };
}

function computeAllocationSig() {
    const p = allocationContentSignature();
    // The revision stamp records edits made through the domain API; the content parts above stay
    // the final guard so a direct state change is still noticed.
    return `${p.rawSig}|${p.parts.join('$')}|${p.sens}|${p.seg}|${p.mv}|demand=${p.demandSig}|rules=${p.rulesSig}|times=${p.segmentTimesSig}|rev=${modelRevisionKey()}|transfers=${p.transferSig}`;
}

// Stable hash for workspace geometry content. The session counter `segmentCacheVersion`
// moves on every page load, so the persisted key uses this content hash instead.
function stableValueHash(value) {
    let h = 2166136261;
    const mix = (text) => {
        for (let i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
    };
    const walk = (v) => {
        if (v === null) { mix('null;'); return; }
        const t = typeof v;
        if (t === 'number') { mix('n' + (Number.isFinite(v) ? v : String(v)) + ';'); return; }
        if (t === 'string') { mix('s' + v.length + ':' + v + ';'); return; }
        if (t === 'boolean') { mix(v ? 't;' : 'f;'); return; }
        if (Array.isArray(v)) {
            mix('a' + v.length + '[');
            for (let i = 0; i < v.length; i++) walk(v[i]);
            mix(']');
            return;
        }
        if (t === 'object') {
            const keys = Object.keys(v).sort();
            mix('o' + keys.length + '{');
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                mix(k.length + ':' + k + '=');
                walk(v[k]);
            }
            mix('}');
            return;
        }
        mix(t + ':' + String(v) + ';');
    };
    walk(value);
    return (h >>> 0).toString(36);
}

function segmentCacheFingerprint() {
    return stableValueHash({
        segmentCache: state.segmentCache || {},
        segmentOverrides: state.segmentOverrides || {}
    });
}

// A short, stable digest for the long input key. The raw place signature is hundreds of
// kilobytes on a large city, so the payload stores a 2x32-bit content fingerprint (plus the
// source length) instead of repeating the whole model signature in every save.
function stableTextDigest(text) {
    let h1 = 2166136261;
    let h2 = 3735928559;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 16777619);
        h2 = Math.imul(h2 ^ code, 2246822519);
        h2 = (h2 << 13) | (h2 >>> 19);
    }
    return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

// The key saved with a daily allocation result. It covers the same model inputs as the runtime
// signature, except the session-only counters that change on reload (segmentCacheVersion,
// modelRevisionKey, gridsVersion). The content those counters guard is hashed directly.
function computePersistedDailyAllocationKey() {
    const p = allocationContentSignature({ daily: true });
    const material = `cache-v${ALLOCATION_CACHE_VERSION}|${p.rawSig}|${p.parts.join('$')}|${p.sens}`
        + `|seg=${segmentCacheFingerprint()}|mv=${p.mv}`
        + `|demand=${p.demandSig}|rules=${p.rulesSig}|times=${p.segmentTimesSig}|transfers=${p.transferSig}`;
    return `d${ALLOCATION_CACHE_VERSION}:${stableTextDigest(material)}`;
}

let _pendingAllocationCache = null;

export function primePersistedAllocationCache(block) {
    _pendingAllocationCache = (block && typeof block === 'object') ? block : null;
}

function resolveCachedRouteSegments(routeKey) {
    const at = String(routeKey).indexOf('||');
    if (at < 0) return null;
    const op = routeKey.slice(0, at);
    const rte = routeKey.slice(at + 2);
    const route = state.operators?.[op]?.routes?.[rte];
    if (!route) return null;
    try { return getValidSegments(route.stopRefs || [], route); }
    catch (e) { return null; }
}

function tryRestorePersistedAllocationCache() {
    if (!_pendingAllocationCache) return false;
    if ((state.period || 'daily') !== 'daily') return false;
    const block = _pendingAllocationCache;
    _pendingAllocationCache = null;
    if (!block || block.v !== ALLOCATION_CACHE_VERSION) return false;
    if (!block.routes || typeof block.routes !== 'object' || !Object.keys(block.routes).length) return false;
    const key = computePersistedDailyAllocationKey();
    if (block.key !== key) return false;
    let places = [];
    try { places = computePlaces(); } catch (e) { return false; }
    const unpacked = unpackAllocationCache(block, {
        resolveSegments: resolveCachedRouteSegments,
        placeOfStop: buildPlaceOfStop(places)
    });
    if (!unpacked) return false;
    state.allocatedCache = {
        sig: computeAllocationSig(),
        persistedKey: key,
        source: unpacked.source,
        perRoute: unpacked.perRoute,
        summary: unpacked.summary
    };
    return true;
}

// The compact daily cache written into the workspace payload. Returns null when the
// active window is not the whole day or the in-memory allocation is stale.
export function getPersistedDailyAllocationCache() {
    if ((state.period || 'daily') !== 'daily') return null;
    if (!allocationIsFresh()) return null;
    const cache = state.allocatedCache;
    if (!cache || !cache.perRoute || !Object.keys(cache.perRoute).length) return null;
    const key = cache.persistedKey || computePersistedDailyAllocationKey();
    return packAllocationCache({ key, source: cache.source, summary: cache.summary, perRoute: cache.perRoute });
}

// Cheap check for the post-solve autosave hook (no packing).
export function hasFreshDailyAllocationCache() {
    if ((state.period || 'daily') !== 'daily') return false;
    if (!allocationIsFresh()) return false;
    return Boolean(state.allocatedCache?.perRoute && Object.keys(state.allocatedCache.perRoute).length);
}

function getActiveDemandMatrix(places, matrixOverride) {
    // 2.4.2: a period is the SAME day seen through one window, so the solver is handed that
    // window's matrix instead of re-deciding anything. Passing a matrix must not touch the
    // daily path at all, which is why the override is checked before the enable flag.
    if (matrixOverride) return { matrix: matrixOverride, source: 'demand-period' };
    const raw = computeRawOD();
    if (!isDemandModelEnabled()) {
        return { matrix: raw.matrix, source: 'coverage' };
    }
    const demand = getDemandPlaceOD({ places });
    if (!demand.ready) {
        console.warn('[Demand] enabled but unavailable; falling back to coverage:', demand.reason);
        return { matrix: raw.matrix, source: 'coverage-fallback', demand };
    }
    return { matrix: demand.matrix, source: 'demand', demand };
}

// A stop's boardings and alightings for one leg. Keyed the same way the dwell map is.
function addStopFlow(boardAt, alightAt, routeKey, legIndex, so, sd, flow) {
    if (!(flow > 0)) return;
    const bKey = `${routeKey}|${legIndex}|${so}`;
    const aKey = `${routeKey}|${legIndex}|${sd}`;
    boardAt[bKey] = (boardAt[bKey] || 0) + flow;
    alightAt[aKey] = (alightAt[aKey] || 0) + flow;
}

// Which departures actually run inside a window. ONE convention, used both to count runs (the
// divide-by for "per run") and to report the departures a capacity readout has to place riders on.
// Handles a window that wraps midnight (the night period does): a departure counts if it is inside,
// however the window is arranged on the clock.
export function departuresInWindowList(departures, window) {
    const list = Array.isArray(departures) ? departures : [];
    const start = Number(window && window.startMin);
    const length = Number(window && window.lengthMin);
    if (!Number.isFinite(start) || !(length > 0) || length >= MINUTES_PER_DAY) {
        return list.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    }
    const end = start + length;
    const inside = [];
    for (const d of list) {
        const minute = Number(d);
        if (!Number.isFinite(minute)) continue;
        const shifted = minute < start ? minute + MINUTES_PER_DAY : minute;
        if (shifted >= start && shifted < end) inside.push(shifted);
    }
    return inside.sort((a, b) => a - b);
}

// ── Which slice of the day the app is showing ────────────────────────────────────────
//
// The day is still computed once; a period is a WINDOW onto it. Selecting one hands the solver
// that window's matrix and that window's clock, so the same code produces the morning peak, the
// evening peak and the whole day. Nothing is scaled and nothing is recomputed from scratch, which
// is why selecting a period cannot move the daily total: the daily solve never sees the selection.
//
// 'daily' is the default and means exactly what it did before 2.4.2 shipped.

export function periodWindows() {
    const list = Array.isArray(state.periods) && state.periods.length ? state.periods : DEFAULT_PERIODS;
    return list.map(period => {
        const from = Number(period.from);
        const to = Number(period.to);
        const lengthMin = Number.isFinite(from) && Number.isFinite(to)
            ? (((to - from) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY || MINUTES_PER_DAY
            : MINUTES_PER_DAY;
        return { id: period.id, label: period.label, emoji: period.emoji, from, to, lengthMin };
    });
}

export function activePeriodId() {
    const id = state.period || 'daily';
    if (id === 'daily') return 'daily';
    return periodWindows().some(p => p.id === id) ? id : 'daily';
}

/**
 * The selected period's matrix and clock, or null for the whole day.
 * Reads the wiring's per-period matrices, which are written at the leg emission site and are NOT
 * scaled copies of the day (the two legs of a tour land in different windows when the profiles
 * differ, and each leg moves earlier by its own journey time).
 */
export function selectedPeriodSolve() {
    const id = activePeriodId();
    if (id === 'daily') return null;
    if (!isDemandModelEnabled()) return null;
    const demand = getDemandPlaceOD({ places: computePlaces() });
    if (!demand.ready || !Array.isArray(demand.periods)) return null;
    const period = demand.periods.find(p => p.id === id);
    if (!period) return null;
    const window = periodWindows().find(p => p.id === id);
    return {
        id,
        label: period.label,
        matrix: period.matrix,
        matrixSum: period.matrixSum,
        waitWindow: window && Number.isFinite(window.from)
            ? { startMin: window.from, lengthMin: window.lengthMin }
            : null
    };
}

/** Select the slice of the day the readouts describe. 'daily' restores the whole day. */
export function setPeriod(id) {
    const next = !id || String(id) === 'daily' ? 'daily' : String(id);
    if (state.period === next) return state.period;
    state.period = next;
    state.allocatedCache = null;
    _periodAllocCache = { sig: null, result: null };
    return state.period;
}

// One allocation call as a plan of solve passes. Both the synchronous and the UI-facing async
// entry points run this same plan, so they cannot drift apart.
function* allocationPassPlan(matrixOverride, options) {
    // Dwell feedback: dwell depends on how many people board, and boarding depends on journey
    // times, which include dwell. Pass one solves with the flat per-hop constant; each later pass
    // re-solves with the dwell map computed from the previous stop counts. The loop stops when the
    // map stops moving within the tolerance, or at the pass cap, and reports both the residual and
    // whether it converged instead of assuming it did.
    // A period is applied here, once, so every caller that asks for "the allocation" gets the
    // slice the app is showing. An explicit matrix always wins, and `ignorePeriod` is for the
    // callers that must always describe the whole day (the period report itself).
    if (!matrixOverride && !options.ignorePeriod) {
        const selected = selectedPeriodSolve();
        if (selected) {
            matrixOverride = selected.matrix;
            if (!options.waitWindow && selected.waitWindow) {
                options = { ...options, waitWindow: selected.waitWindow };
            }
        }
    }

    // One route-static cache (profile, track, departures) for every solve in this call, so the
    // dwell and crowding passes do not rebuild each route's geometry and timetable from scratch.
    options = { ...options, staticCache: options.staticCache instanceof Map ? options.staticCache : new Map() };
    const feedbackStaticCache = options.staticCache;
    const maxDiff = (a, b) => {
        let diff = 0;
        const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
        for (const key of keys) {
            const d = Math.abs((Number(a && a[key]) || 0) - (Number(b && b[key]) || 0));
            if (d > diff) diff = d;
        }
        return diff;
    };
    let current;
    let dwellMap = null;
    let dwellReport;
    if (options.skipDwell) {
        current = yield* solveAllocationsPlan(matrixOverride, options);
        dwellReport = { applied: false, reason: 'skipped', converged: true, passes: 1 };
    } else {
        const maxPasses = Math.max(2, Math.floor(Number(options.dwellMaxPasses) > 0 ? Number(options.dwellMaxPasses) : 4));
        const tolerance = Number.isFinite(Number(options.dwellToleranceMin))
            ? Math.max(0, Number(options.dwellToleranceMin))
            : 0.05;
        let lastBuilt = null;
        let passes = 1;
        let converged = false;
        let maxChange = null;
        current = yield* solveAllocationsPlan(matrixOverride, { ...options, solveLabel: 'pass 1' });
        for (let pass = 1; pass < maxPasses; pass++) {
            const built = buildDwellMap(current, options);
            if (!built.map) {
                lastBuilt = built;
                converged = true;
                break;
            }
            const change = dwellMap ? maxDiff(built.map, dwellMap) : null;
            if (change !== null && change <= tolerance) {
                lastBuilt = built;
                maxChange = change;
                converged = true;
                break;
            }
            dwellMap = built.map;
            lastBuilt = built;
            current = yield* solveAllocationsPlan(matrixOverride, { ...options, dwellMap, solveLabel: `pass ${passes + 1}` });
            passes++;
        }
        if (!converged && lastBuilt && lastBuilt.map) {
            const check = buildDwellMap(current, options);
            if (check.map) {
                lastBuilt = check;
                maxChange = maxDiff(check.map, dwellMap || {});
                converged = maxChange <= tolerance;
            } else {
                converged = true;
                maxChange = 0;
            }
        }
        const report = lastBuilt ? { ...lastBuilt.report } : { applied: false, reason: 'no dwell map' };
        dwellReport = {
            ...report,
            passes,
            maxPasses,
            converged,
            maxChangeMinutes: maxChange == null ? 0 : maxChange,
            toleranceMinutes: tolerance
        };
    }

    // Crowding feedback: a crowded route pays extra minutes in the next route-choice pass. The
    // loop is capped and reports whether the penalties settled, so a planner can see the result
    // rather than assume convergence.
    const crowdingWeight = Number.isFinite(Number(options.crowdingWeightMin))
        ? Math.max(0, Number(options.crowdingWeightMin))
        : CROWDING_WEIGHT_MIN;
    const crowdingMax = Math.max(0, Math.floor(Number(options.crowdingMaxIterations) >= 0
        ? Number(options.crowdingMaxIterations) : CROWDING_MAX_ITERATIONS));
    const crowdingOff = options.crowding === false || options.constraints === false || !(crowdingWeight > 0) || crowdingMax === 0;
    let crowdingReport = { applied: false, reason: crowdingOff ? 'off' : 'no cap iterations', weightMin: crowdingWeight, iterations: 0, converged: true, maxChangeMinutes: 0, penalties: {} };
    if (!crowdingOff) {
        const tolerance = Number.isFinite(Number(options.crowdingToleranceMin))
            ? Math.max(0, Number(options.crowdingToleranceMin)) : 0.05;
        let used = {};
        let iterations = 0;
        let converged = false;
        let maxChange = null;
        for (let i = 0; i < crowdingMax; i++) {
            const next = routeCrowdingPenalties(current, crowdingWeight, feedbackStaticCache);
            const change = maxDiff(next, used);
            if (change <= tolerance) {
                converged = true;
                maxChange = change;
                break;
            }
            used = next;
            current = yield* solveAllocationsPlan(matrixOverride, {
                ...options, dwellMap, crowdingPenalties: used, solveLabel: `crowding pass ${i + 1}/${crowdingMax}`
            });
            iterations++;
        }
        if (!converged) {
            const check = routeCrowdingPenalties(current, crowdingWeight, feedbackStaticCache);
            maxChange = maxDiff(check, used);
            converged = maxChange <= tolerance;
        }
        let maxPenalty = 0;
        for (const key in used) if ((Number(used[key]) || 0) > maxPenalty) maxPenalty = Number(used[key]);
        crowdingReport = {
            applied: true,
            weightMin: crowdingWeight,
            iterations,
            maxIterations: crowdingMax,
            converged,
            maxChangeMinutes: maxChange == null ? 0 : maxChange,
            toleranceMinutes: tolerance,
            maxPenaltyMinutes: maxPenalty,
            penalties: used
        };
    }
    return { ...current, dwell: dwellReport, crowding: crowdingReport };
}

export function computeAllAllocations(matrixOverride = null, options = {}) {
    return runPlanSync(allocationPassPlan(matrixOverride, options));
}

// Async entry for UI paths: same result as computeAllAllocations, but each solve pass runs in its
// own task so the browser tab can repaint and handle input between passes.
export async function computeAllAllocationsAsync(matrixOverride = null, options = {}) {
    // A cold demand matrix is the largest single piece of work. Build it in slices first when the
    // caller did not hand us an explicit matrix, so this call cannot lock the tab on that step.
    if (!matrixOverride) await ensureDemandPlaceODAsync();
    return runPlanAsync(allocationPassPlan(matrixOverride, options));
}

// Peak load over capacity on each current route, turned into route-choice minutes. Routes with no
// service or no vehicle are skipped: they already have no finite wait or unknown capacity.
function routeCrowdingPenalties(result, weightMin, staticCache = null) {
    const out = {};
    if (!(weightMin > 0) || !result || !result.perRoute) return out;
    for (const routeKey in result.perRoute) {
        const entry = result.perRoute[routeKey];
        if (!entry || entry.category !== 'current') continue;
        const at = routeKey.indexOf('||');
        if (at < 0) continue;
        const opKey = routeKey.slice(0, at);
        const rteKey = routeKey.slice(at + 2);
        let built;
        try {
            built = buildRouteCapacity(opKey, rteKey, entry, { loadsOnly: true, staticCache, omitOdCells: true, compactLoads: true });
        } catch (_) { built = null; }
        if (!built || !built.available || !built.loads || !(built.loads.capacityPerRun > 0)) continue;
        const cap = built.loads.capacityPerRun;
        let peakRatio = 0;
        for (const departure of built.loads.departures || []) {
            for (const leg of departure.legs || []) {
                for (const stop of leg.stops || []) {
                    const ratio = (Number(stop.onboard) || 0) / cap;
                    if (ratio > peakRatio) peakRatio = ratio;
                }
            }
        }
        if (peakRatio > 0) out[routeKey] = weightMin * peakRatio * peakRatio;
    }
    return out;
}

/**
 * Turn pass one's stop counts into per-stop dwell minutes.
 *
 * Per RUN, not per period: the divide-by is the departures that actually run in the window, which
 * is why a higher frequency automatically reduces dwell per departure. A route with no described
 * service keeps the flat constant and is counted, for the same reason waiting falls back there —
 * an undescribed proposal must not be punished for a missing field.
 */
export function buildDwellMap(first, options = {}) {
    const flows = first.stopFlows;
    if (!flows) return { map: null, report: { applied: false, reason: 'no stop flows' } };

    const map = {};
    const perRoute = {};
    let fallbacks = 0;

    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            const routeKey = `${op}||${rte}`;
            const spec = resolveService(route, state.activeDayTypeId).spec;
            const runs = flows.runsInWindow ? flows.runsInWindow[routeKey] : null;
            if (!spec || !(runs > 0)) { fallbacks += 1; continue; }

            const mode = normalizeFareCollection(route.fareCollection);
            // The arithmetic lives in dwellModel.js so the harness pins the same function the
            // solver uses; this function only gathers the route's service and fare mode.
            const built = dwellMapFromFlows({
                boardAt: flows.boardAt,
                alightAt: flows.alightAt,
                routeKey,
                mode,
                runs
            });
            if (!built) { fallbacks += 1; continue; }
            Object.assign(map, built.map);
            perRoute[routeKey] = {
                mode,
                runs,
                stops: built.stops,
                meanMinutes: built.meanMinutes,
                maxMinutes: built.maxMinutes
            };
        }
    }

    const stops = Object.keys(map).length;
    if (!stops) return { map: null, report: { applied: false, reason: 'no stop had a countable flow', fallbacks } };
    return {
        map,
        report: {
            applied: true,
            passes: 2,
            stops,
            fallbacks,
            perRoute
        }
    };
}

function* slicePause(slice) {
    if (nowMs() - slice.t >= 20) {
        yield;
        slice.t = nowMs();
    }
}

function* solveAllocationsPlan(matrixOverride = null, options = {}) {
    const slice = { t: nowMs() };
    yield;
    reportAllocationProgress(`${progressBaseFor(options)} · assigning riders`);
    const places = computePlaces();
    const active = getActiveDemandMatrix(places, matrixOverride);
    const demandOD = active.matrix;
    const placeOfStop = buildPlaceOfStop(places);

    // Value of time. ONE declaration, used by two decisions: which ROUTE a passenger takes
    // (the place-pair logit) and which STOP of a place they use when one route serves that
    // place more than once inside a leg (timePenalisedShares). A minute must cost the same
    // in both, or the model can prefer a route for being fast and then put its passengers
    // on that route's slow variant — which is exactly the spoon-route defect.
    const sensitivity = state.allocationSensitivity ?? 5;
    const beta = sensitivity * 0.03;

    // 2.4.2 (c), owner's ruling §8d(4): ROUTE choice varies by period, while destination choice
    // stays fixed for the day. The window is the reporting period being solved (`options.waitWindow`),
    // or null for the daily solve, where it is the route's own service span — the day is "arrivals
    // spread across the time the bus actually runs", not "arrivals at 4 a.m.".
    const waitWindow = options.waitWindow || null;

    const routeStructs = {};
    const pairCompetitors = {};
    const allocByCell = {};
    const rawByCell = {};
    const visitAllocByCell = {};
    const floatLegBoardings = {};
    // Waiting, per route, for this window. Reported because it is the thing that makes the peaks
    // differ, and a planner should be able to read the number the model charged.
    const waitPenalties = {};
    let waitFallbacks = 0;
    // Per-stop boardings and alightings for THIS solve, keyed `routeKey|legIndex|stopId`. This is
    // what dwell is built from: a stop nobody uses does not hold the bus up, and a stop where a
    // full bus unloads does (owner, 2026-02-19). Collected here because the solver already walks
    // every stop pair; asking again later would be the same work twice.
    const boardAt = {};
    const alightAt = {};
    // Departures per route in the window being solved: dwell is per RUN, and this is the divisor.
    const runsInWindow = {};
    // The same departures as MINUTES, plus the window they were counted in. 2.4.3 needs both to
    // place the window's riders on individual departures; counting runs alone cannot say WHERE in
    // the window a bus leaves. Recorded here, once, rather than expanded a second time by the
    // reporting code — one expansion, one departure list (AGENTS.md §8d D5).
    const departureMinutesInWindow = {};
    const windowUsed = {};
    const transferSettings = normalizeTransferRouting(state.transferRouting);
    const transferActive = transferSettings.enabled === true;
    const transferLegs = [];
    const transferFlows = transferActive ? [] : null;
    const transferStats = { edgeCapHits: 0, labelCapHits: 0, optionCapHits: 0 };
    const stopCoords = {};
    if (transferActive) {
        for (const id in state.stopDatabase) {
            const stop = state.stopDatabase[id];
            if (!stop) continue;
            const lat = Number(stop.lat);
            const lon = Number(stop.lon);
            if (Number.isFinite(lat) && Number.isFinite(lon)) stopCoords[id] = { lat, lon };
        }
    }

    const waitTimeMin = state.modelConstants?.waitTimeMin ?? 1.5;
    // Second pass: a map of computed per-stop dwell minutes. Absent on the first pass, where every
    // hop keeps the flat constant, which is what the model did before dwell was modelled.
    const dwellMap = options.dwellMap || null;
    const crowdingPenalties = options.crowdingPenalties || null;

    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            const routeKey = `${op}||${rte}`;
            // Step 7: this route's own speed (falling back to the workspace speed) and its
            // mode's typed link times, not the global 18 km/h and not the bus time table.
            const routeSpeedInfo = routeSpeed(route);
            const curveCap = routeCurveCapKmH(route, state.curveRules, state.trackLines, routeSpeedInfo.speedKmH);
            const routeSpeedKmH = curveCap != null ? Math.min(routeSpeedInfo.speedKmH, curveCap) : routeSpeedInfo.speedKmH;
            // Waiting for THIS route in THIS window. A route with NO departures in the window is not
            // a choice, so it drops out of the choice set (§8d(4), owner's ruling: "a route with no
            // departures in that period drops out of the route choice set for that period — a
            // zero-frequency option is not a choice"). That covers a route with no service described,
            // a fleet route whose cycle cannot be derived, and a service that expands to nothing.
            //
            // It used to score 0 minutes instead: thought of as "not punishing a data gap", it made an
            // undescribed route the FASTEST option in the network, so it out-competed every route with
            // a real headway. On the baseline workspace route 3 (no service at all) captured 100% of
            // its potential and 71,823 riders/day, while the capacity panel correctly said it had no
            // service — the two screens contradicted each other and the diagnostics ladder could not
            // reconcile them. Infinity puts those pairs where they belong: `unservedNoService`, which
            // the diagnostics now reports by name.
            const serviceSpec = resolveService(route, state.activeDayTypeId).spec;
            let waitPenalty = Infinity;
            let waitState = 'no-service';
            // Waiting at one stop of this route. Full-route service keeps the route-wide number; a
            // boundary route replaces it per position below.
            let waitForPosition = () => waitPenalty;
            // True once any run of this route starts or ends off the route's own endpoints. Every
            // branch below keeps the ORIGINAL expression when it is false, so a boundary-free
            // workspace is not merely equal to the old numbers — it is computed by the old code.
            let spanActive = false;
            if (serviceSpec) {
                // A fleet-derived service has no timetable until it knows the cycle: the headway is
                // the cycle divided by the bus count. The cycle is a property of the route (lap +
                // standing), NOT of the departures. Before this, allocation called
                // expandDepartures() with no cycle, got zero departures, and dropped the route from
                // the choice set -- so a fleet route showed demand nowhere while the capacity panel
                // said it had buses (owner, 2026-02-20).
                //
                // And the cycle must be THE cycle, not a second opinion about it (R14, 2026-02-20):
                // routeCycleMinutes() is buildTrack's own number, the one the map drives and the
                // capacity panel prints. Deriving it here from buildRouteProfile().path.totalMinutes
                // + routeDwell() summed the typed links BEFORE the speed floor, which on the real
                // workspace is 103 min against buildTrack's 97.34 on route 3 and 13 against 14.88 on
                // "fleet test" -- so a fleet service expanded to one departure list in the assignment
                // and another in the report, and the headway a planner typed was not the headway the
                // riders were charged for.
                let cycleMinutes = options.cycleMinutes?.[routeKey];
                // Basic is fleet-derived too: its interval is cycle / fleet. Without the cycle the
                // expansion returns no departures and the route silently drops out of allocation,
                // which is why a route with a valid Basic service showed 0 boardings in Route
                // insights (owner, 2026-02-24).
                if ((serviceSpec.mode === 'fleet' || serviceSpec.mode === 'basic') && !(Number(cycleMinutes) > 0)) {
                    cycleMinutes = routeCycleMinutes(route);
                }
                const departureList = expandDepartures(serviceSpec, { cycleMinutes, rules: dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, route.mode) || null });
                if (departureList.needsCycle) {
                    waitState = 'no-cycle';
                    waitFallbacks++;
                } else {
                    // A Basic blank end is a derived minute held in departureList.basic.span, not the
                    // stored placeholder. Price the day over the span the runs actually serve.
                    const servedSpan = departureList.basic && Array.isArray(departureList.basic.span)
                        ? departureList.basic.span
                        : serviceSpec.span;
                    const window = waitWindow || {
                        startMin: servedSpan[0],
                        lengthMin: Math.max(1, servedSpan[1] - servedSpan[0])
                    };
                    const inWindow = departuresInWindowList(departureList.out, window);
                    const hasDepartureInWindow = inWindow.length > 0;
                    const penalty = hasDepartureInWindow
                        ? waitPenaltyMinutes(departureList.out, { ...window, beta })
                        : Infinity;
                    waitPenalty = Number.isFinite(penalty) ? penalty : Infinity;
                    waitState = !hasDepartureInWindow
                        ? 'no-departures'
                        : (Number.isFinite(penalty) ? (waitWindow ? 'period' : 'day') : 'no-departures');
                    // schema 22: waiting at a STOP is the waiting of the runs that actually call there.
                    // A run that enters service at a boundary has no bus for the stops before it, so it
                    // must not be priced into their choice set. The position is the route's own stopRefs
                    // position; legs share their boundary stop, so a run's span is compared once.
                    const startIds = Array.isArray(departureList.starts) ? departureList.starts : [];
                    const endIds = Array.isArray(departureList.ends) ? departureList.ends : [];
                    spanActive = startIds.some(Boolean) || endIds.some(Boolean);
                    const routeOrder = (Array.isArray(route.stopRefs) ? route.stopRefs : [])
                        .map(ref => ref && ref.id);
                    const positionOf = (id, last) => {
                        if (id == null) return null;
                        const at = last ? routeOrder.lastIndexOf(id) : routeOrder.indexOf(id);
                        return at >= 0 ? at : null;
                    };
                    const spanStarts = startIds.map(id => {
                        const at = positionOf(id, false);
                        return at == null ? 0 : at;
                    });
                    const spanEnds = endIds.map(id => {
                        const at = positionOf(id, true);
                        return at == null ? Infinity : at;
                    });
                    const waitAtStop = new Map();
                    waitForPosition = (index) => {
                        // No boundary anywhere is the old route-wide number, computed the old way, so a
                        // workspace that never used a boundary keeps byte-identical figures.
                        if (!spanActive) return waitPenalty;
                        if (waitAtStop.has(index)) return waitAtStop.get(index);
                        const serving = runsServingStop(spanStarts, spanEnds, index);
                        const minutes = serving.map(i => departureList.out[i]);
                        const penalty = departuresInWindowList(minutes, window).length
                            ? waitPenaltyMinutes(minutes, { ...window, beta })
                            : Infinity;
                        const value = Number.isFinite(penalty) ? penalty : Infinity;
                        waitAtStop.set(index, value);
                        return value;
                    };
                    runsInWindow[routeKey] = inWindow.length;
                    departureMinutesInWindow[routeKey] = inWindow;
                    windowUsed[routeKey] = { startMin: window.startMin, lengthMin: window.lengthMin };
                }
            } else {
                waitFallbacks++;
            }
            waitPenalties[routeKey] = { minutes: waitPenalty, state: waitState };
            const segments = getValidSegments(route.stopRefs, route);
            const legStops = getLegStopLists(segments);

            allocByCell[routeKey] = {};
            rawByCell[routeKey] = {};
            visitAllocByCell[routeKey] = {};
            floatLegBoardings[routeKey] = {};

            const legs = [];
            // The route position of a leg's first stop: legs share their boundary stop, so each
            // leg after the first starts where the previous one ended. This is what turns a leg
            // position into the route position a run's span is compared against.
            let positionBase = 0;
            for (let legIndex = 0; legIndex < legStops.length; legIndex++) {
                const leg = legStops[legIndex];
                const stops = leg.stops;
                // Time by POSITION, not by stop id. A route may visit the same stop twice (a loop
                // closes on its own terminus, an out-and-back starts and ends at Уфимский ДОК); a
                // map keyed by stop id keeps the LAST visit, so the pair terminus -> next stop got
                // a NEGATIVE journey time (-292 min on route 74). That negative cost made the loop
                // route the fastest option from its own terminus and starved every other route
                // serving it: route 167п got 6e-20 of the share and the matrix row read 0 (owner,
                // 2026-02-20). tAt keeps one time per position, so a pair is always forward.
                const legStopBase = positionBase;
                positionBase += Math.max(0, stops.length - 1);
                const stopWaitAt = index => waitForPosition(legStopBase + index);
                const tAt = new Array(stops.length);
                tAt[0] = 0;
                for (let i = 1; i < stops.length; i++) {
                    const seg = leg.segments[i - 1];
                    // Dwell at the stop the bus is LEAVING: a passenger who boards there sits through
                    // it, one who alights there does not. Absent a computed map this is the flat
                    // per-hop constant, which is exactly what the model did before.
                    const dwellKey = `${routeKey}|${leg.legIndex}|${stops[i - 1]}`;
                    const dwellMin = dwellMap && Number.isFinite(dwellMap[dwellKey])
                        ? dwellMap[dwellKey]
                        : waitTimeMin;
                    // Typed times win per sub-link; the rest is length ÷ this route's speed,
                    // rounded to whole minutes exactly as routeProfile does.
                    const subs = Array.isArray(seg.subSegments) && seg.subSegments.length
                        ? seg.subSegments
                        : [{ fromId: seg.startId, toId: seg.endId, dist: seg.dist }];
                    let travelMin = 0;
                    for (const sub of subs) {
                        const typed = segmentTimeFor(state.segmentTimes, sub.fromId, sub.toId, route.mode);
                        if (typed != null) travelMin += roundSegmentMinutes(typed);
                        else travelMin += routeSpeedKmH > 0 ? (sub.dist / routeSpeedKmH) * 60.0 : 0;
                    }
                    tAt[i] = tAt[i - 1] + travelMin + dwellMin;
                }
                // Keep a first-visit view for callers that want "time at stop id"; it is NOT used
                // for pair costs, where only the position is unambiguous.
                const tStart = {};
                for (let i = 0; i < stops.length; i++) if (!(stops[i] in tStart)) tStart[stops[i]] = tAt[i];
                const pairsByPlacePair = {};
                for (let i = 0; i < stops.length; i++) {
                    const so = stops[i];
                    const soPlace = placeOfStop[so];
                    if (!soPlace) continue;
                    for (let j = i + 1; j < stops.length; j++) {
                        const sd = stops[j];
                        const sdPlace = placeOfStop[sd];
                        if (!sdPlace || sdPlace === soPlace) continue;
                        const T = tAt[j] - tAt[i];
                        const pk = `${soPlace}||${sdPlace}`;
                        if (!pairsByPlacePair[pk]) pairsByPlacePair[pk] = [];
                        // The waiting is the BOARDING stop's, not the route's best stop.
                        pairsByPlacePair[pk].push({ so, sd, soPos: i, sdPos: j, T, wait: stopWaitAt(i) });
                    }
                }
                // A repeated visit of the SAME boarding and alighting stops is not a second
                // choice: riding around the loop to the same stop is strictly slower. Keep the
                // fastest visit of each so||sd pair, leaving the logit to choose between genuinely
                // different stops of a place.
                for (const pk in pairsByPlacePair) {
                    const bestByStop = new Map();
                    for (const pair of pairsByPlacePair[pk]) {
                        const stopKey = `${pair.so}||${pair.sd}`;
                        // A visit nobody can board at (wait Infinity) is not a choice, even when its
                        // ride is shorter. Only compare ride-plus-wait when both numbers are usable.
                        const usable = Number.isFinite(pair.T) && Number.isFinite(pair.wait);
                        const score = {
                            usable,
                            cost: usable ? pair.T + pair.wait : Infinity,
                            t: Number.isFinite(pair.T) ? pair.T : Infinity
                        };
                        const current = bestByStop.get(stopKey);
                        const better = !current
                            || (score.usable !== current.usable ? score.usable
                                : (score.cost !== current.cost ? score.cost < current.cost : score.t < current.t));
                        if (better) bestByStop.set(stopKey, { pair, ...score });
                    }
                    pairsByPlacePair[pk] = [...bestByStop.values()].map(item => item.pair);
                }
                legs.push({ legIndex: leg.legIndex, stops, tStart, pairsByPlacePair, segmentIndices: leg.segmentIndices });
                if (transferActive && route.category === 'current') {
                    transferLegs.push({
                        routeKey, legIndex: leg.legIndex, stops, tAt,
                        waitAt: stops.map((_, i) => stopWaitAt(i))
                    });
                }

                if (route.category === 'current') {
                    for (const pk in pairsByPlacePair) {
                        // Only pairs a bus actually calls at can carry anyone. A pair whose boarding
                        // stop is served by no run in the window is dropped, not priced at a wait
                        // the rider never experiences. The route's ONE utility is its best usable
                        // pair (ride plus that stop's wait), which is the old min-T rule when every
                        // run serves every stop.
                        let pairs = pairsByPlacePair[pk];
                        let entryT;
                        let entryWait;
                        if (spanActive) {
                            pairs = pairs.filter(p => Number.isFinite(p.wait));
                            let best = null;
                            for (const p of pairs) {
                                if (!best || p.T + p.wait < best.T + best.wait) best = p;
                            }
                            entryT = best ? best.T : NaN;
                            entryWait = best ? best.wait : Infinity;
                        } else {
                            entryT = Infinity;
                            for (const p of pairs) if (p.T < entryT) entryT = p.T;
                            entryWait = waitPenalty;
                        }
                        if (!pairCompetitors[pk]) pairCompetitors[pk] = [];
                        pairCompetitors[pk].push({
                            routeKey, legIndex: leg.legIndex,
                            T: entryT,
                            waitPenalty: entryWait,
                            crowdingPenalty: crowdingPenalties ? Math.max(0, Number(crowdingPenalties[routeKey]) || 0) : 0,
                            // The route's span flag must travel WITH the competitor: the
                            // distribution below runs after the route loop has ended, so a local
                            // there would be out of scope (and threw "spanActive is not defined",
                            // taking the whole allocation and every readout built on it down).
                            spanActive,
                            pairs
                        });
                    }
                } else if (route.category === 'proposed') {
                    for (const pk in pairsByPlacePair) {
                        const [oPlace, dPlace] = pk.split('||');
                        const raw = demandOD[oPlace]?.[dPlace] || 0;
                        if (raw <= 0) continue;
                        const pairs = pairsByPlacePair[pk];
                        const shares = timePenalisedShares(
                            pairs.map(p => pairWeight(p.so, p.sd)),
                            pairs.map(p => p.T),
                            beta
                        );

                        floatLegBoardings[routeKey][leg.legIndex] = (floatLegBoardings[routeKey][leg.legIndex] || 0) + raw;

                        for (let i = 0; i < pairs.length; i++) {
                            const ck = `${pairs[i].so}||${pairs[i].sd}`;
                            rawByCell[routeKey][ck] = (rawByCell[routeKey][ck] || 0) + raw * shares[i];
                            const flow = raw * shares[i];
                            addVisitFlow(visitAllocByCell, routeKey, leg.legIndex, pairs[i].soPos, pairs[i].sdPos, flow);
                            addStopFlow(boardAt, alightAt, routeKey, leg.legIndex, pairs[i].so, pairs[i].sd, flow);
                        }
                    }
                }
            }
            routeStructs[routeKey] = { legs, segments, category: route.category };
            yield* slicePause(slice);
        }
    }

    if (transferActive) {
        const transferByPair = buildTransferOptions({
            legs: transferLegs,
            placeOfStop,
            stopCoords,
            demandOD,
            maxTransfers: MAX_TRANSFERS,
            stats: transferStats
        });
        for (const pk in transferByPair) {
            if (!pairCompetitors[pk]) pairCompetitors[pk] = [];
            for (const option of transferByPair[pk]) {
                let crowdingPenalty = 0;
                if (crowdingPenalties) {
                    for (const leg of option.legs || []) {
                        const value = Math.max(0, Number(crowdingPenalties[leg.routeKey]) || 0);
                        if (value > crowdingPenalty) crowdingPenalty = value;
                    }
                }
                pairCompetitors[pk].push({
                    transfer: true,
                    routeKey: option.legs[0].routeKey,
                    legIndex: option.legs[0].legIndex,
                    T: option.cost,
                    waitPenalty: 0,
                    crowdingPenalty,
                    pairs: null,
                    legs: option.legs,
                    transfers: option.transfers
                });
            }
        }
    }

    let totalRawAll = 0, totalServed = 0, totalUnserved = 0;
    let unservedNoRoute = 0, unservedOneWay = 0, unservedNoService = 0;
    const servedPairs = new Set();

    // Coverage capture only needs pairs some route can serve. Walking the whole dense raw matrix
    // just to count unserved pairs makes one solve pass much slower than the route shares need.
    const servedOnly = options.servedOnly === true;
    const processCell = (oPlace, dPlace, raw) => {
            totalRawAll += raw;
            const pk = `${oPlace}||${dPlace}`;
            const allCompetitors = pairCompetitors[pk] || [];
            // A route with no departures reachable in this window is not a choice in this window:
            // its weight is zero, so the logit would give it nothing anyway. Dropping it explicitly
            // keeps the arithmetic finite and makes "the bus does not run then" visible as unserved
            // rather than as a very small number nobody can read.
            const competitors = allCompetitors.filter(c => Number.isFinite(c.waitPenalty));
            if (competitors.length === 0) {
                totalUnserved += raw;
                if (allCompetitors.length) unservedNoService += raw;
                else {
                    const reverseRaw = demandOD[dPlace]?.[oPlace] || 0;
                    const reverseServed = reverseRaw > 0 && (pairCompetitors[`${dPlace}||${oPlace}`]?.length > 0);
                    if (reverseServed) unservedOneWay += raw;
                    else unservedNoRoute += raw;
                }
                return;
            }

            const probs = logitShares(competitors.map(c => c.T + c.waitPenalty + (Number(c.crowdingPenalty) || 0)), beta);

            for (let k = 0; k < competitors.length; k++) {
                const c = competitors[k];
                const routeShare = raw * probs[k];
                if (c.transfer) {
                    if (!(routeShare > 0)) continue;
                    for (const ride of c.legs || []) {
                        floatLegBoardings[ride.routeKey][ride.legIndex] =
                            (floatLegBoardings[ride.routeKey][ride.legIndex] || 0) + routeShare;
                        const ck = `${ride.so}||${ride.sd}`;
                        allocByCell[ride.routeKey][ck] = (allocByCell[ride.routeKey][ck] || 0) + routeShare;
                        rawByCell[ride.routeKey][ck] = (rawByCell[ride.routeKey][ck] || 0) + routeShare;
                        addVisitFlow(visitAllocByCell, ride.routeKey, ride.legIndex, ride.soPos, ride.sdPos, routeShare);
                        addStopFlow(boardAt, alightAt, ride.routeKey, ride.legIndex, ride.so, ride.sd, routeShare);
                    }
                    if (transferFlows) {
                        transferFlows.push({
                            pk, oPlace, dPlace,
                            transfers: c.transfers,
                            legs: (c.legs || []).map(ride => ({
                                routeKey: ride.routeKey, legIndex: ride.legIndex, so: ride.so, sd: ride.sd,
                                soPos: ride.soPos, sdPos: ride.sdPos
                            })),
                            amount: routeShare
                        });
                    }
                    continue;
                }
                const pairs = c.pairs;
                // Within the route, the pair choice is ALSO stop-specific: a slower pair from a
                // stop the buses actually call at can beat a faster one from a stop they skip.
                const costs = stopPairCosts(pairs, c.spanActive);
                const shares = timePenalisedShares(
                    pairs.map(p => pairWeight(p.so, p.sd)),
                    costs,
                    beta
                );

                floatLegBoardings[c.routeKey][c.legIndex] = (floatLegBoardings[c.routeKey][c.legIndex] || 0) + routeShare;

                for (let i = 0; i < pairs.length; i++) {
                    const ck = `${pairs[i].so}||${pairs[i].sd}`;
                    const flow = routeShare * shares[i];
                    allocByCell[c.routeKey][ck] = (allocByCell[c.routeKey][ck] || 0) + flow;
                    rawByCell[c.routeKey][ck] = (rawByCell[c.routeKey][ck] || 0) + raw * shares[i];
                    addVisitFlow(visitAllocByCell, c.routeKey, c.legIndex, pairs[i].soPos, pairs[i].sdPos, flow);
                    addStopFlow(boardAt, alightAt, c.routeKey, c.legIndex, pairs[i].so, pairs[i].sd, flow);
                }
            }
            servedPairs.add(pk);
            totalServed += raw;
    };
    if (servedOnly) {
        const servedByOrigin = new Map();
        for (const pk in pairCompetitors) {
            const at = pk.indexOf('||');
            if (at < 0) continue;
            const oPlace = pk.slice(0, at);
            const dPlace = pk.slice(at + 2);
            let destinations = servedByOrigin.get(oPlace);
            if (!destinations) { destinations = new Set(); servedByOrigin.set(oPlace, destinations); }
            destinations.add(dPlace);
        }
        for (const [oPlace, destinations] of servedByOrigin) {
            const row = demandOD[oPlace];
            if (!row) continue;
            for (const dPlace of destinations) {
                const raw = row[dPlace];
                if (raw > 0) processCell(oPlace, dPlace, raw);
            }
            yield* slicePause(slice);
        }
    } else {
        for (const oPlace in demandOD) {
            const row = demandOD[oPlace];
            for (const dPlace in row) {
                const raw = row[dPlace];
                if (raw > 0) processCell(oPlace, dPlace, raw);
            }
            yield* slicePause(slice);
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
        const rawFloatNested = {};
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
        // The float twin of bestRaw. The Share view needs it: dividing two INDEPENDENTLY ROUNDED
        // integers produced 0% for a real few-percent share and >100% where the roundings crossed,
        // which is why a pair with a 96% leader showed 0 on the other routes (owner, 2026-02-20).
        for (const ck in floatRaw) {
            const [so, sd] = ck.split('||');
            if (!rawFloatNested[so]) rawFloatNested[so] = {};
            rawFloatNested[so][sd] = floatRaw[ck];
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

        const visitCells = visitAllocByCell[routeKey] || {};
        const segmentLoads = segmentLoadsFromVisits(visitCells, struct, segments.length);

        const legBoardingsToUse = struct.category === 'current' ? intLegBoardings : {};
        const legsComputed = computeLegs(segments, segmentLoads, legBoardingsToUse);

        // Per stop, per leg, in HEAD COUNTS: who wanted to board and who wanted to alight in this
        // window. The capacity readout walks these to answer "how full was each departure, and who
        // did not fit". Kept out of `segmentLoads` on purpose: a segment load counts everyone whose
        // journey spans it, which is the right number for demand and the wrong one for boarding.
        const stopBoardings = {};
        const stopAlightings = {};
        for (const leg of struct.legs) {
            const board = {};
            const alight = {};
            for (const sid of leg.stops) {
                const key = `${routeKey}|${leg.legIndex}|${sid}`;
                // Assignment, not accumulation. `boardAt[key]` already aggregates every flow with
                // this origin in this leg, and a LOOP leg lists the same stop twice (route 74 has
                // 107 segments and many stops twice) — adding once per occurrence counted those
                // riders twice: 82,979 stop-flow riders against 81,733 allocated, so the capacity
                // panel showed 74 as more crowded than the solver says it is.
                board[sid] = boardAt[key] || 0;
                alight[sid] = alightAt[key] || 0;
            }
            stopBoardings[leg.legIndex] = board;
            stopAlightings[leg.legIndex] = alight;
        }

        let totalFloat = 0;
        for (const ck in floatAlloc) totalFloat += floatAlloc[ck];

        perRoute[routeKey] = {
            bestAlloc, bestRaw, allocFloat: allocFloatNested, rawFloat: rawFloatNested, placeOfStop, stopLeg,
            servedPlacePairs: servedRoutePairs,
            orderedIds, segments, segmentLoads,
            totalBoardings: targetAlloc,
            totalBoardingsFloat: totalFloat,
            legs: legsComputed,
            category: struct.category,
            // 2.4.3: the window these numbers describe, the departures it contains, and the stop
            // flows a capacity readout walks. All DERIVED for this solve; none of it is persisted.
            capacityWindow: windowUsed[routeKey] || null,
            departureMinutes: departureMinutesInWindow[routeKey] || null,
            runs: runsInWindow[routeKey] ?? null,
            stopBoardings,
            stopAlightings,
            visitCells,
            visitBoardings: {},
            visitAlightings: {},
            cellsRev: 0
        };
        syncVisitFlows(perRoute[routeKey]);
        yield* slicePause(slice);
    }

    // 2.4.5: the unconstrained solve above is the choice model. Capacity is applied once, at the
    // end, so a route's logit share is not silently re-weighted by the reassignment loop. A rider
    // who cannot be carried on any same-place-pair route inside this period is rejected here.
    // Coverage capture opts out: its "captured" rung is what COMPETITION took, and charging a full
    // bus to competition would mix the two losses the ladder exists to separate.
    const applyCapacity = options.constraints !== false;
    const constraints = applyCapacity
        ? yield* constrainAllocationsPlan({ perRoute, routeStructs, pairCompetitors, placeOfStop, transferFlows: transferActive ? transferFlows : null, rebuildEachPlacement: options.rebuildEachPlacement === true, maxIterations: options.reassignmentMaxIterations, staticCache: options.staticCache, solveLabel: options.solveLabel })
        : { maxIterations: 0, iterations: 0, converged: true, reassigned: 0, rejected: 0,
            rejectedByPair: {}, rejectedPairs: 0, unresolved: 0, unresolvedByPair: {},
            reassignmentByStop: [], rejectionByStop: [], unattributed: 0 };
    const unresolved = Math.max(0, Number(constraints.unresolved) || 0);
    const servedAfterCapacity = Math.max(0, totalServed - constraints.rejected - unresolved);
    const transferReport = {
        enabled: transferActive, maxTransfers: MAX_TRANSFERS,
        walkSpeedKmH: WALK_SPEED_KMH, walkDetourFactor: WALK_DETOUR_FACTOR,
        passengers: 0, boardings: 0, byTransfers: { 1: 0, 2: 0 },
        search: { ...transferStats, truncated: (transferStats.edgeCapHits + transferStats.labelCapHits + transferStats.optionCapHits) > 0 }
    };
    if (transferActive) {
        for (const record of transferFlows || []) {
            const amount = Math.max(0, Number(record.amount) || 0);
            if (!(amount > 0)) continue;
            transferReport.passengers += amount;
            transferReport.boardings += amount * Math.max(1, (record.legs || []).length);
            const key = Number(record.transfers) || 0;
            transferReport.byTransfers[key] = (transferReport.byTransfers[key] || 0) + amount;
        }
    }

    return {
        perRoute,
        source: active.source,
        constraints,
        transfers: transferReport,
        summary: {
            totalRawAll, totalServed: servedAfterCapacity, totalUnserved,
            transferPassengers: transferReport.passengers,
            transferBoardings: transferReport.boardings,
            transferSearch: transferReport.search,
            rejected: constraints.rejected,
            rejectedByPair: constraints.rejectedByPair,
            rejectedPairs: constraints.rejectedPairs,
            unresolved,
            unresolvedByPair: constraints.unresolvedByPair || {},
            reassigned: constraints.reassigned,
            // Demand the queue refused but whose origin cell had no named place pair to remove. It is
            // NOT in `rejected`, because the rider could not be subtracted from served demand honestly.
            unattributed: constraints.unattributed,
            // The gate is a visible one: a solve that hit the iteration cap is NOT "converged with
            // some rejection", it is a solve whose remaining riders were never fully tested.
            reassignmentConverged: constraints.converged,
            reassignmentIterations: constraints.iterations,
            unservedNoRoute, unservedOneWay, unservedNoService,
            servedPairs: servedPairs.size
        },
        wait: {
            window: waitWindow ? { ...waitWindow } : null,
            penalties: waitPenalties,
            fallbacks: waitFallbacks
        },
        // Feeds the dwell pass, and reported so the readout can show the busiest stop on a route.
        stopFlows: { boardAt, alightAt, runsInWindow }
    };
}


function cacheAllocationResult(sig, result) {
    state.allocatedCache = { sig, source: result.source, perRoute: result.perRoute, summary: result.summary };
}

function ensureAllocationCacheSync() {
    if (allocationIsFresh()) return state.allocatedCache;
    const sig = computeAllocationSig();
    if (state.allocatedCache?.sig !== sig) {
        cacheAllocationResult(sig, computeAllAllocations());
    }
    return state.allocatedCache;
}

let _allocationAsyncPromise = null;

async function solveAllocationCacheAsync() {
    // A model edit can land between yielded passes. Recheck the signature before caching and solve
    // again when it changed, so the cache never stores a result under a signature it did not use.
    let lastResult = null;
    for (let attempt = 0; attempt < 3; attempt++) {
        if (allocationIsFresh()) return state.allocatedCache;
        const sig = computeAllocationSig();
        if (state.allocatedCache?.sig === sig) return state.allocatedCache;
        const result = await computeAllAllocationsAsync();
        lastResult = result;
        if (computeAllocationSig() === sig) {
            cacheAllocationResult(sig, result);
            return state.allocatedCache;
        }
    }
    return lastResult
        ? { source: lastResult.source, perRoute: lastResult.perRoute, summary: lastResult.summary }
        : state.allocatedCache;
}

async function ensureAllocationCacheAsync() {
    if (allocationIsFresh()) return state.allocatedCache;
    // Share one solve between concurrent callers: each pass yields, so two callers could otherwise
    // run the whole allocation chain at the same time and fight over the shared result.
    if (_allocationAsyncPromise) return _allocationAsyncPromise;
    const promise = solveAllocationCacheAsync();
    _allocationAsyncPromise = promise;
    try {
        return await promise;
    } finally {
        if (_allocationAsyncPromise === promise) _allocationAsyncPromise = null;
    }
}

function getAllocationResult(op, rte) {
    const cache = ensureAllocationCacheSync();
    return cache.perRoute[`${op}||${rte}`] || null;
}

export function getAllocationSource() {
    return ensureAllocationCacheSync().source || 'coverage';
}

export async function getAllocationSourceAsync() {
    return (await ensureAllocationCacheAsync()).source || 'coverage';
}

export function getNetworkSummary() {
    return ensureAllocationCacheSync().summary;
}

export async function getNetworkSummaryAsync() {
    return (await ensureAllocationCacheAsync()).summary;
}

export async function computeRouteODAsync(op, rte, view = 'allocated') {
    const cache = await ensureAllocationCacheAsync();
    return routeODFromBase(cache.perRoute[`${op}||${rte}`] || null, view);
}

// The cached summary only. A sidebar note uses this so painting it never starts a full solve.
export function cachedNetworkSummary() {
    return allocationIsFresh() ? state.allocatedCache.summary : null;
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// The UI listens for plain-text progress while a cold solve runs, so a long reassignment pass
// reads as work in progress instead of a frozen label. A listener that throws never breaks a solve.
let _allocationProgress = null;
export function setAllocationProgressListener(listener) {
    _allocationProgress = typeof listener === 'function' ? listener : null;
}
function reportAllocationProgress(text) {
    if (!_allocationProgress) return;
    try { _allocationProgress(text); } catch (e) { /* progress text is never part of the result */ }
}
function progressBaseFor(options) {
    return `Computing figures${options && options.solveLabel ? ' · ' + options.solveLabel : ''}`;
}

/**
 * Coverage, captured by competition.
 *
 * Three quantities live in this tool and only one of them is a rider. This separates the other two,
 * because calling both of them "boardings" is how a coverage figure got reported as ridership:
 *
 *   potential  the raw OD summed over the place pairs this route serves, UNSHARED — the route's
 *              opportunity in a vacuum. Spatial information only: it must not move when headways,
 *              the period or the competing routes change.
 *   captured   that potential multiplied by the route's own share of each pair under the current
 *              logit (journey times, dwell, waiting in this window). potential - captured is what
 *              competition took: to another route, or to nobody. This is where a timetable earns or
 *              loses its catchment.
 *   riders     the demand model's output, from the trip-rate band. Not computed here.
 *
 * The shares behind `captured` are the same ones the rider assignment uses, so the two are directly
 * comparable and the step between them is "how many people there actually are".
 *
 * Always runs on the COVERAGE matrix, whatever the app is assigning with, so the figures stay in the
 * same unit as `potential`.
 */
let _coverageCaptureCache = { key: null, result: null };

function describeCoverageCapture(raw, result) {
    const perRoute = {};
    for (const key in result.perRoute) {
        const entry = result.perRoute[key];
        let potential = 0;
        for (const pk of entry.servedPlacePairs || []) {
            const [o, d] = pk.split('||');
            potential += raw.matrix[o]?.[d] || 0;
        }
        const captured = entry.totalBoardingsFloat || 0;
        perRoute[key] = {
            potential,
            captured,
            lostToCompetition: Math.max(0, potential - captured),
            share: potential > 0 ? captured / potential : null
        };
    }
    return { perRoute, summary: result.summary, source: 'coverage' };
}

function coverageCacheKey(waitWindow, periods) {
    return `${computeAllocationSig()}|window=${JSON.stringify(waitWindow)}|periods=${periods ? 1 : 0}`;
}

function* coverageCapturePlan(raw, waitWindow, periods, solve) {
    const daily = describeCoverageCapture(raw, yield () => solve(raw.matrix, { waitWindow, constraints: false, servedOnly: true }));
    if (!periods) return { ready: true, daily };

    const windows = [];
    for (const period of periodWindows()) {
        const from = Number(period.from);
        const to = Number(period.to);
        if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
        const lengthMin = (((to - from) % 1440) + 1440) % 1440 || 1440;
        const window = { startMin: from, lengthMin };
        const result = yield () => solve(raw.matrix, { waitWindow: window, constraints: false, servedOnly: true });
        windows.push({ id: period.id, label: period.label, window, ...describeCoverageCapture(raw, result) });
    }
    return { ready: true, daily, periods: windows };
}

function* coverageCaptureRun({ waitWindow = null, periods = false } = {}, solve, recheckKey) {
    const raw = computeRawOD();
    if (!raw || !raw.matrix) return { ready: false, reason: 'no coverage matrix' };
    const cacheKey = coverageCacheKey(waitWindow, periods);
    if (_coverageCaptureCache.key === cacheKey && _coverageCaptureCache.result) return _coverageCaptureCache.result;

    const result = yield* coverageCapturePlan(raw, waitWindow, periods, solve);
    // A model edit can land between async solves. Store only a result that still describes the
    // current signature; the next call then recomputes instead of serving an old cache entry.
    if (!recheckKey || coverageCacheKey(waitWindow, periods) === cacheKey) {
        _coverageCaptureCache = { key: cacheKey, result };
    }
    return result;
}

export function computeCoverageCapture(options = {}) {
    return runPlanSync(coverageCaptureRun(options, computeAllAllocations, false));
}

// Async version for the Diagnostics panel: yields between solve passes so the tab stays responsive.
export async function computeCoverageCaptureAsync(options = {}) {
    return runPlanAsync(coverageCaptureRun(options, computeAllAllocationsAsync, true));
}

function sumBoardingsFloat(perRoute) {
    let total = 0;
    for (const key in perRoute) total += perRoute[key].totalBoardingsFloat || 0;
    return total;
}

let _periodAllocCache = { sig: null, result: null };

export function clearAllocationCaches() {
    _periodAllocCache = { sig: null, result: null };
    _coverageCaptureCache = { key: null, result: null };
    _routeWindowCache.clear();
}

/**
 * The day's route loads seen through each reporting period.
 *
 * The solver is volume-linear: which route and which stop variant a passenger uses depends on
 * journey times and place weights, never on how many people are travelling. So a period is the
 * same solve with a different volume matrix, and running it once per period is the honest way to
 * measure what periods cost before optimising anything — that cost is one of the 2.4.2 gates.
 *
 * Reports float boardings, not rounded ones: rounding happens per leg per period, so four rounded
 * numbers cannot add up to the rounded daily number. Use `boardingsFloat` to check conservation
 * and `routes[key].boardings` (the integer the readouts show) for display.
 */
function periodAllocationSig(demand) {
    return `${computeAllocationSig()}|demand=${demand.signature || ''}|periods=${demand.periods.map(p => p.id).join(',')}`;
}

function periodAllocationContext({ force = false, demand = null } = {}) {
    if (!isDemandModelEnabled()) return { ready: false, reason: 'Demand model is disabled.' };
    const resolvedDemand = demand || getDemandPlaceOD({ places: computePlaces() });
    if (!resolvedDemand.ready || !Array.isArray(resolvedDemand.periods) || resolvedDemand.periods.length === 0) {
        return { ready: false, reason: resolvedDemand.reason || 'No period split available.' };
    }
    const sig = periodAllocationSig(resolvedDemand);
    if (!force && _periodAllocCache.sig === sig) return { ready: true, cached: _periodAllocCache.result };
    return { ready: true, sig, demand: resolvedDemand };
}

function periodWaitWindow(period) {
    // The period's own clock window: this is what makes the peaks differ. Waiting is measured
    // for arrivals spread across THIS window, from each route's own departures, so a corridor
    // can prefer one route in the morning and another in the evening (owner's ruling, §8d(4)).
    const fromMin = Number(period.from);
    const toMin = Number(period.to);
    const lengthMin = Number.isFinite(fromMin) && Number.isFinite(toMin)
        ? (((toMin - fromMin) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY || MINUTES_PER_DAY
        : MINUTES_PER_DAY;
    return Number.isFinite(fromMin) ? { startMin: fromMin, lengthMin } : null;
}

function periodAllocationEntry(period, result, ms) {
    const routes = {};
    for (const key in result.perRoute) {
        const entry = result.perRoute[key];
        routes[key] = { boardings: entry.totalBoardings, boardingsFloat: entry.totalBoardingsFloat };
    }
    return {
        id: period.id,
        label: period.label,
        from: period.from,
        to: period.to,
        matrixSum: period.matrixSum,
        boardingsFloat: sumBoardingsFloat(result.perRoute),
        summary: result.summary,
        wait: result.wait,
        dwell: result.dwell,
        routes,
        ms
    };
}

function periodAllocationResult(daily, dailyMs, periods) {
    const periodMs = periods.reduce((total, p) => total + p.ms, 0);
    return {
        ready: true,
        dailyFloat: sumBoardingsFloat(daily.perRoute),
        dailyMs,
        periodMs,
        costRatio: dailyMs > 0 ? periodMs / dailyMs : null,
        dailyWait: daily.wait,
        dailyDwell: daily.dwell,
        periods
    };
}

// One period report as a plan. Both entry points run the same daily and window solves with one
// shared route cache, so the number of solves and their inputs cannot drift apart.
function* periodAllocationPlan(context, solve) {
    // Route geometry, tracks and departures do not change between periods: one static cache serves
    // the daily solve and every period, so each route is built once for the whole report.
    const staticCache = new Map();
    const dailyStart = nowMs();
    // Always the whole day, whatever the selector shows: this report exists to prove that the
    // periods add back up to it, and a period-shaped "daily" would make that proof vacuous.
    const daily = yield () => solve(null, { ignorePeriod: true, staticCache });
    const dailyMs = nowMs() - dailyStart;

    const periods = [];
    for (const period of context.demand.periods) {
        const start = nowMs();
        const result = yield () => solve(period.matrix, { waitWindow: periodWaitWindow(period), staticCache });
        periods.push(periodAllocationEntry(period, result, nowMs() - start));
    }
    return periodAllocationResult(daily, dailyMs, periods);
}

export function getPeriodAllocations({ force = false } = {}) {
    const context = periodAllocationContext({ force });
    if (!context.ready) return context;
    if (context.cached) return context.cached;

    const result = runPlanSync(periodAllocationPlan(context, computeAllAllocations));
    _periodAllocCache = { sig: context.sig, result };
    return result;
}

// Async version for the Stats pivot: yields between solve passes so solving every period does not
// lock the browser tab.
export async function getPeriodAllocationsAsync({ force = false } = {}) {
    let lastResult = null;
    for (let attempt = 0; attempt < 3; attempt++) {
        const demand = await ensureDemandPlaceODAsync();
        if (demand.ready && demand.signature && demand.signature !== getDemandWiringSignature(computePlaces())) {
            continue;
        }
        const context = periodAllocationContext({ force, demand });
        if (!context.ready) return context;
        if (context.cached) return context.cached;

        const result = await runPlanAsync(periodAllocationPlan(context, computeAllAllocationsAsync));
        lastResult = result;
        // A model edit can land between yielded solves. Cache and return only a result that still
        // describes the state it was solved for; otherwise rebuild for the current state.
        if (periodAllocationSig(context.demand) === context.sig) {
            _periodAllocCache = { sig: context.sig, result };
            return result;
        }
    }
    return lastResult;
}

export function getProposedMaximalDemand(op, rte) {
    const base = getAllocationResult(op, rte);
    if (!base) return 0;
    const { matrix: rawOD } = getActiveDemandMatrix(computePlaces());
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
    return routeODFromBase(getAllocationResult(op, rte), view);
}

// Geometry only: the route's segments and legs from the stop list, with no allocation solve.
// The map needs the path to draw a line; it does not need every route's load. This is the shape
// routeODFromBase() returns, with zero loads and no solution behind it.
export function computeRouteGeometry(op, rte) {
    const route = state.operators?.[op]?.routes?.[rte] || null;
    if (!route || !Array.isArray(route.stopRefs) || !route.stopRefs.length) {
        return routeODFromBase(null);
    }
    const segments = getValidSegments(route.stopRefs, route);
    const segmentLoads = new Array(segments.length).fill(0);
    const legs = computeLegs(segments, segmentLoads, {});
    const orderedIds = [];
    const seenIds = new Set();
    const stopLeg = {};
    for (const leg of legs) {
        for (const sid of leg.stops || []) {
            stopLeg[sid] = leg.legIndex;
            if (!seenIds.has(sid)) { seenIds.add(sid); orderedIds.push(sid); }
        }
    }
    return {
        orderedIds, segments, flowByOD: {}, segmentLoads,
        totalBoardings: 0, totalBoardingsFloat: 0, legs,
        bestAlloc: {}, bestRaw: {}, allocFloat: {}, rawFloat: {},
        placeOfStop: {}, stopLeg, servedPlacePairs: new Set(),
        category: route.category || 'current',
        capacityWindow: null, departureMinutes: null, runs: null,
        stopBoardings: {}, stopAlightings: {},
        visitCells: {}, visitBoardings: {}, visitAlightings: {},
        cellsRev: 0
    };
}

// True only when the cached allocation was solved for the state the app holds now. Callers that
// repaint the map use this to decide whether cached loads may be shown; a stale cache is never
// presented as current.
export function allocationSignature() {
    return computeAllocationSig();
}

export function allocationIsFresh() {
    if (!state.allocatedCache || !state.allocatedCache.sig) tryRestorePersistedAllocationCache();
    const cache = state.allocatedCache;
    if (!cache || !cache.sig) return false;
    const sig = computeAllocationSig();
    if (cache.sig === sig) return true;
    // A restored workspace cache may cross a reload that moves a session counter (gridsVersion,
    // segmentCacheVersion). Re-check the stable content key and re-stamp the runtime signature.
    if (cache.persistedKey && (state.period || 'daily') === 'daily') {
        if (cache.persistedKey === computePersistedDailyAllocationKey()) {
            cache.sig = sig;
            return true;
        }
        cache.persistedKey = null;
    }
    return false;
}

// The cached route OD for a caller that has already checked allocationIsFresh(). It never solves
// and returns null when the route has no cached entry.
export function cachedRouteOD(op, rte, view = 'allocated') {
    const base = state.allocatedCache?.perRoute?.[`${op}||${rte}`] || null;
    return base ? routeODFromBase(base, view) : null;
}

// The shape every caller reads, built from ONE solver entry. Shared by the active window and by
// a named period, so the two cannot produce different shapes.
function routeODFromBase(base, view = 'allocated') {
    if (!base) {
        return { orderedIds: [], segments: [], flowByOD: {}, segmentLoads: [], totalBoardings: 0, totalBoardingsFloat: 0, legs: [], bestAlloc: {}, bestRaw: {}, allocFloat: {}, rawFloat: {}, placeOfStop: {}, stopLeg: {}, servedPlacePairs: new Set(), category: null, visitCells: {}, visitBoardings: {}, visitAlightings: {} };
    }

    let flowByOD;
    if (view === 'allocated') {
        flowByOD = base.bestAlloc;
    } else if (view === 'raw') {
        flowByOD = base.bestRaw;
    } else if (view === 'share') {
        flowByOD = {};
        // Share from the FLOAT cells, not from the rounded integers. Integer division showed 0%
        // for a real 2% share and >100% when the two roundings crossed; the cap then hid the
        // overshoot and made the matrix look like a partition it was not. One decimal is enough
        // to see a small share without pretending to precision the demand does not have.
        const addShare = (so, sd) => {
            const raw = (base.rawFloat && base.rawFloat[so] ? base.rawFloat[so][sd] : 0) || 0;
            const alloc = (base.allocFloat && base.allocFloat[so] ? base.allocFloat[so][sd] : 0) || 0;
            if (!flowByOD[so]) flowByOD[so] = {};
            if (!(raw > 0)) { flowByOD[so][sd] = 0; return; }
            const pct = Math.min(100, Math.max(0, (alloc / raw) * 100));
            flowByOD[so][sd] = Math.round(pct * 10) / 10;
        };
        for (const so in (base.rawFloat || {})) for (const sd in base.rawFloat[so]) addShare(so, sd);
        for (const so in base.allocFloat) for (const sd in base.allocFloat[so]) {
            if (!flowByOD[so] || flowByOD[so][sd] === undefined) addShare(so, sd);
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
        rawFloat: base.rawFloat || {},
        placeOfStop: base.placeOfStop,
        stopLeg: base.stopLeg,
        servedPlacePairs: base.servedPlacePairs,
        category: base.category,
        // The capacity readout's inputs: this window's stop flows and its departures.
        capacityWindow: base.capacityWindow || null,
        departureMinutes: base.departureMinutes || null,
        runs: base.runs ?? null,
        stopBoardings: base.stopBoardings || {},
        stopAlightings: base.stopAlightings || {},
        visitCells: base.visitCells || {},
        visitBoardings: base.visitBoardings || {},
        visitAlightings: base.visitAlightings || {},
    };
}

// ── A named window's own solve, without moving the period selector ─────────────────
// Every period is a SEPARATE solve with its own volume matrix (getPeriodAllocations relies on
// exactly this), so a period's OD cells are that period's own allocation, not a share of the
// day's. The chart asks for a window here; state.period is not touched.
const _routeWindowCache = new Map();
const ROUTE_WINDOW_CACHE_LIMIT = 4;

function resolveWindowPeriod(id) {
    // Resolve the window first: its bounds and label are part of what the cached
    // solve was computed FROM. computeAllocationSig already carries the bounds
    // (periodSignature's id@from-to), but the label travelled in the cached
    // entry alone, so a relabel would have served the old name. The demand
    // lookup itself is cached upstream, so resolving here costs no solve.
    if (id === 'daily' || !isDemandModelEnabled()) return null;
    const demand = getDemandPlaceOD({ places: computePlaces() });
    return demand.ready && Array.isArray(demand.periods)
        ? demand.periods.find(p => p.id === id) : null;
}

function windowKeyFor(id, period) {
    return id === 'daily'
        ? 'daily'
        : period ? `${id}@${period.from}-${period.to}:${period.label || id}` : id;
}

function* perRouteForWindowPlan(id, period, solve) {
    const windowKey = windowKeyFor(id, period);
    const sig = `${computeAllocationSig()}|window=${windowKey}`;
    const hit = _routeWindowCache.get(sig);
    if (hit) return { windowKey, sig, solved: hit, hit: true };
    let solved = null;
    if (id === 'daily') {
        const result = yield () => solve(null, { ignorePeriod: true });
        solved = { perRoute: result.perRoute, label: null };
    } else if (period) {
        const result = yield () => solve(period.matrix, { waitWindow: periodWaitWindow(period) });
        solved = { perRoute: result.perRoute, label: period.label || id };
    }
    if (!solved) return null;
    return { windowKey, sig, solved, hit: false };
}

function cacheWindowSolve(sig, solved) {
    if (_routeWindowCache.size >= ROUTE_WINDOW_CACHE_LIMIT) _routeWindowCache.clear();
    _routeWindowCache.set(sig, solved);
}

function routeODFromWindow(op, rte, id, out) {
    const solved = out ? out.solved : null;
    const od = routeODFromBase(solved ? solved.perRoute[`${op}||${rte}`] : null);
    // The report labels its window from this, not from the app's selector: the OD here is the
    // asked-for window, and a label of "Whole day" over a 07:00–10:00 window is the exact bug the
    // panel already fixed once.
    od.windowLabel = id === 'daily' ? null : (solved ? solved.label : null);
    return od;
}

/**
 * One route's allocated OD for a named window, WITHOUT switching the app's period selector.
 * 'daily' is the whole-day solve; a period id is that period's own solve. When the window is
 * already the active one, the active result is returned, so no second solve is paid for.
 */
export function computeRouteODInPeriod(op, rte, periodId) {
    const id = !periodId || String(periodId) === 'daily' ? 'daily' : String(periodId);
    if (id === activePeriodId()) return computeRouteOD(op, rte);
    const period = resolveWindowPeriod(id);
    const out = runPlanSync(perRouteForWindowPlan(id, period, computeAllAllocations));
    if (out && !out.hit) cacheWindowSolve(out.sig, out.solved);
    return routeODFromWindow(op, rte, id, out);
}

// Async twin for the charts and other UI callers: same plan and cache, but each window solve yields.
export async function computeRouteODInPeriodAsync(op, rte, periodId) {
    const id = !periodId || String(periodId) === 'daily' ? 'daily' : String(periodId);
    if (id === activePeriodId()) return computeRouteODAsync(op, rte);
    let last = null;
    for (let attempt = 0; attempt < 3; attempt++) {
        await ensureDemandPlaceODAsync();
        const period = resolveWindowPeriod(id);
        const out = await runPlanAsync(perRouteForWindowPlan(id, period, computeAllAllocationsAsync));
        last = out;
        if (!out) return routeODFromWindow(op, rte, id, null);
        if (out.hit) return routeODFromWindow(op, rte, id, out);
        // Do not cache or return a window solved while the model was changing under it.
        if (`${computeAllocationSig()}|window=${out.windowKey}` === out.sig) {
            cacheWindowSolve(out.sig, out.solved);
            return routeODFromWindow(op, rte, id, out);
        }
    }
    return routeODFromWindow(op, rte, id, last);
}

export function getTransferRoutingSettings() {
    return normalizeTransferRouting(state.transferRouting);
}

export function setTransferRoutingEnabled(enabled) {
    const next = normalizeTransferRouting({ ...getTransferRoutingSettings(), enabled: enabled === true });
    state.transferRouting = next;
    state.allocatedCache = null;
    clearAllocationCaches();
    return next;
}

export { computeLegs };

if (typeof window !== 'undefined') {
    window.getCoverageCapture = computeCoverageCapture;
    window.setPeriod = setPeriod;
    window.activePeriodId = activePeriodId;
    window.periodWindows = periodWindows;
    // Read by the period selector and by cost measurement; the daily readouts never need it.
    window.getPeriodAllocations = getPeriodAllocations;
    window.getPeriodAllocationsAsync = getPeriodAllocationsAsync;
    window.clearAllocationCaches = clearAllocationCaches;
    window.getTransferRoutingSettings = getTransferRoutingSettings;
    window.setTransferRoutingEnabled = setTransferRoutingEnabled;
}