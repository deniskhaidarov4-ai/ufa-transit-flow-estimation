// allocationCache.js — compact serialized form of one daily allocation solve.
//
// The cache is derived data, never a model input: it stores the solver's per-route
// allocation and summary under the model input key that produced them. On load the
// full runtime perRoute shape is rebuilt from this compact form, so every reader
// (routeODFromBase, routeCapacityReport, matrix, redundancy, diagnostics) sees the
// same object shape it sees after a fresh solve.
//
// What is omitted and rebuilt:
//   - segment geometry (path, subSegments): rebuilt from the route inputs and the
//     workspace segmentCache by the caller's resolveSegments callback;
//   - placeOfStop: rebuilt once from the live places, then shared by every route;
//   - servedPlacePairs: rebuilt from bestRaw and placeOfStop;
//   - bestAlloc / bestRaw: rebuilt from allocFloat / rawFloat with the same
//     largest-remainder rounding the solver uses;
//   - visitBoardings / visitAlightings and segmentLoads: rebuilt from visitCells;
//   - visitCells on the common case: when each stop pair maps to exactly one leg
//     position, the visit cells are rebuilt from allocFloat and the legs instead
//     of being stored twice. Routes with repeated visits store visitCells and omit
//     allocFloat when it can be rebuilt from them.
//
// Flow maps are stored as flat index triples [soIndex, sdIndex, value, ...], where an
// index points into the route's orderedIds (plus a small extra list if a stop is not
// in orderedIds). That removes repeated stop-ID strings and braces from every value.
// Numbers are stored exactly as the solver produced them.
//
// Pure module: no state, no DOM, no solver import. The caller supplies route geometry,
// places and the key because those belong to the live workspace.

import { largestRemainderRound } from './allocationMath.js';

export const ALLOCATION_CACHE_VERSION = 1;

function stopIndexer(ids) {
    const index = {};
    for (let i = 0; i < ids.length; i++) index[ids[i]] = i;
    const extra = [];
    return {
        extra,
        add(id) {
            if (Object.prototype.hasOwnProperty.call(index, id)) return index[id];
            index[id] = ids.length + extra.length;
            extra.push(id);
            return index[id];
        }
    };
}

function stopLookup(ids, extra) {
    return (idx) => idx < ids.length ? ids[idx] : extra[idx - ids.length];
}

function encodeMap(nested, indexer) {
    const flat = [];
    for (const so in (nested || {})) {
        const row = nested[so];
        if (!row || typeof row !== 'object') continue;
        for (const sd in row) {
            const flow = Number(row[sd]);
            if (!Number.isFinite(flow) || flow < 0) continue;
            flat.push(indexer.add(so), indexer.add(sd), flow);
        }
    }
    return flat;
}

function decodeMap(flat, ids, extra) {
    const out = {};
    if (!Array.isArray(flat) || flat.length % 3 !== 0) return null;
    const at = stopLookup(ids, extra);
    for (let i = 0; i < flat.length; i += 3) {
        const so = at(flat[i]);
        const sd = at(flat[i + 1]);
        const flow = Number(flat[i + 2]);
        if (so == null || sd == null || !Number.isFinite(flow) || flow < 0) return null;
        if (!out[so]) out[so] = {};
        out[so][sd] = flow;
    }
    return out;
}

// Same partition the solver applies to allocByCell / rawByCell.
function roundedNested(nested) {
    const flat = {};
    let total = 0;
    for (const so in (nested || {})) {
        const row = nested[so];
        if (!row || typeof row !== 'object') continue;
        for (const sd in row) {
            const flow = Number(row[sd]) || 0;
            if (flow > 0) {
                flat[`${so}||${sd}`] = flow;
                total += flow;
            }
        }
    }
    const intMap = largestRemainderRound(flat, Math.round(total));
    const out = {};
    // Keep zero-valued cells: the solver's bestAlloc / bestRaw include every pair the
    // float map had, even when largest-remainder rounding gave it 0. The raw view and
    // servedPlacePairs read those keys.
    for (const key in intMap) {
        const at = key.indexOf('||');
        const so = key.slice(0, at);
        const sd = key.slice(at + 2);
        if (!out[so]) out[so] = {};
        out[so][sd] = intMap[key];
    }
    return out;
}

function visitFlowsFromCells(visitCells) {
    const visitBoardings = {};
    const visitAlightings = {};
    for (const legIndex in (visitCells || {})) {
        const board = {};
        const alight = {};
        const cells = visitCells[legIndex] || {};
        for (const soPos in cells) {
            let total = 0;
            for (const sdPos in (cells[soPos] || {})) {
                const flow = Math.max(0, Number(cells[soPos][sdPos]) || 0);
                if (!(flow > 0)) continue;
                total += flow;
                alight[sdPos] = (alight[sdPos] || 0) + flow;
            }
            if (total > 0) board[soPos] = total;
        }
        visitBoardings[legIndex] = board;
        visitAlightings[legIndex] = alight;
    }
    return { visitBoardings, visitAlightings };
}

function segmentLoadsFromVisits(visitCells, legs, segmentCount) {
    const segmentLoads = new Array(segmentCount).fill(0);
    for (const leg of (legs || [])) {
        const cells = visitCells && visitCells[leg.legIndex ?? leg.index];
        if (!cells) continue;
        const indices = leg.segmentIndices || [];
        for (const soPos in cells) {
            const i = Number(soPos);
            for (const sdPos in (cells[soPos] || {})) {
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

function legSequence(leg) {
    return Array.isArray(leg.stopSequence) && leg.stopSequence.length
        ? leg.stopSequence
        : (Array.isArray(leg.stops) ? leg.stops : []);
}

// Rebuild visit cells from stop-keyed flows and the leg stop sequences. This is only
// possible when every positive stop pair appears at exactly one (leg, i, j) position.
// Returns null when a route repeats a stop pair across positions or legs.
function visitCellsFromAlloc(allocFloat, legs) {
    const positions = new Map();
    for (const leg of (legs || [])) {
        const seq = legSequence(leg);
        const legIndex = leg.legIndex ?? leg.index;
        for (let i = 0; i < seq.length; i++) {
            for (let j = i + 1; j < seq.length; j++) {
                const key = seq[i] + '||' + seq[j];
                let list = positions.get(key);
                if (!list) { list = []; positions.set(key, list); }
                list.push({ legIndex, i, j });
            }
        }
    }
    const visitCells = {};
    for (const so in (allocFloat || {})) {
        const row = allocFloat[so];
        if (!row || typeof row !== 'object') continue;
        for (const sd in row) {
            const flow = Number(row[sd]);
            if (!(flow > 0)) continue;
            const list = positions.get(so + '||' + sd);
            if (!list || list.length !== 1) return null;
            const at = list[0];
            if (!visitCells[at.legIndex]) visitCells[at.legIndex] = {};
            if (!visitCells[at.legIndex][at.i]) visitCells[at.legIndex][at.i] = {};
            visitCells[at.legIndex][at.i][at.j] = flow;
        }
    }
    return visitCells;
}

function positiveCellsEqual(a, b) {
    const keysA = new Set();
    for (const li in (a || {})) for (const i in (a[li] || {})) for (const j in (a[li][i] || {})) {
        if (Number(a[li][i][j]) > 0) keysA.add(`${li}|${i}|${j}`);
    }
    for (const li in (b || {})) for (const i in (b[li] || {})) for (const j in (b[li][i] || {})) {
        const v = Number(b[li][i][j]);
        if (!(v > 0)) continue;
        const key = `${li}|${i}|${j}`;
        if (!keysA.has(key)) return false;
        if (Number(a[li][i][j]) !== v) return false;
        keysA.delete(key);
    }
    return keysA.size === 0;
}

function allocFromVisitCells(visitCells, legs) {
    const legByIndex = {};
    for (const leg of (legs || [])) legByIndex[leg.legIndex ?? leg.index] = leg;
    const alloc = {};
    for (const li in (visitCells || {})) {
        const leg = legByIndex[li];
        if (!leg) return null;
        const seq = legSequence(leg);
        for (const i in (visitCells[li] || {})) {
            for (const j in (visitCells[li][i] || {})) {
                const flow = Number(visitCells[li][i][j]);
                if (!(flow > 0) || !(Number(j) > Number(i))) continue;
                const so = seq[Number(i)];
                const sd = seq[Number(j)];
                if (so == null || sd == null) return null;
                if (!alloc[so]) alloc[so] = {};
                alloc[so][sd] = (alloc[so][sd] || 0) + flow;
            }
        }
    }
    return alloc;
}

function positiveMapEqual(a, b) {
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    for (const so of keys) {
        const ra = a?.[so] || {};
        const rb = b?.[so] || {};
        const subs = new Set([...Object.keys(ra), ...Object.keys(rb)]);
        for (const sd of subs) {
            if ((Number(ra[sd]) || 0) !== (Number(rb[sd]) || 0)) return false;
        }
    }
    return true;
}

function positiveVisitCells(visitCells) {
    const out = {};
    for (const li in (visitCells || {})) {
        for (const i in (visitCells[li] || {})) {
            for (const j in (visitCells[li][i] || {})) {
                const flow = Number(visitCells[li][i][j]);
                if (!(flow > 0)) continue;
                if (!out[li]) out[li] = {};
                if (!out[li][i]) out[li][i] = {};
                out[li][i][j] = flow;
            }
        }
    }
    return out;
}

// The solver derives servedPlacePairs from the raw stop cells (bestRaw has the same
// key set as rawFloat, including cells whose rounded flow is 0), so use rawFloat here.
function servedPairsFrom(rawFloat, placeOfStop) {
    const pairs = new Set();
    for (const so in (rawFloat || {})) {
        const soPlace = placeOfStop[so];
        for (const sd in (rawFloat[so] || {})) {
            const sdPlace = placeOfStop[sd];
            if (soPlace && sdPlace && soPlace !== sdPlace) pairs.add(`${soPlace}||${sdPlace}`);
        }
    }
    return pairs;
}

function packRoute(entry) {
    const ids = Array.isArray(entry.orderedIds) ? entry.orderedIds : [];
    const indexer = stopIndexer(ids);
    const legs = Array.isArray(entry.legs) ? entry.legs : [];
    const allocFloat = entry.allocFloat || {};
    // Common case: visit cells are a pure re-indexing of allocFloat.
    let visitCells = null;
    let allocStored = null;
    const fromAlloc = visitCellsFromAlloc(allocFloat, legs);
    const canOmitVisitCells = fromAlloc !== null
        && positiveCellsEqual(fromAlloc, entry.visitCells);
    if (!canOmitVisitCells) {
        visitCells = positiveVisitCells(entry.visitCells);
        const fromVisits = allocFromVisitCells(visitCells, legs);
        if (fromVisits !== null && positiveMapEqual(fromVisits, allocFloat)) {
            allocStored = undefined; // rebuilt from visitCells
        } else {
            allocStored = encodeMap(allocFloat, indexer);
        }
    } else {
        allocStored = encodeMap(allocFloat, indexer);
    }
    const c = {
        ids,
        leg: legs,
        sl: entry.stopLeg || {},
        cat: entry.category || 'current',
        rf: encodeMap(entry.rawFloat, indexer),
        tb: Number(entry.totalBoardings) || 0,
        tf: Number(entry.totalBoardingsFloat) || 0
    };
    if (allocStored !== undefined) c.af = allocStored;
    if (visitCells !== null) c.vc = visitCells;
    if (indexer.extra.length) c.ex = indexer.extra;
    if (entry.capacityWindow) c.cw = entry.capacityWindow;
    if (Array.isArray(entry.departureMinutes)) c.dm = entry.departureMinutes;
    if (entry.runs != null) c.rn = entry.runs;
    if (entry.stopBoardings && Object.keys(entry.stopBoardings).length) c.sb = entry.stopBoardings;
    if (entry.stopAlightings && Object.keys(entry.stopAlightings).length) c.sa = entry.stopAlightings;
    return c;
}

// Pair-keyed summary maps (rejectedByPair, unresolvedByPair) are large: place IDs repeat
// in every "placeA||placeB" key. Store the distinct place IDs once and the pairs as flat
// [originIndex, destinationIndex, value, ...] triples.
function packPairMap(map) {
    const keys = Object.keys(map || {});
    if (!keys.length) return {};
    const ids = [];
    const index = {};
    const flat = [];
    for (const key of keys) {
        const at = key.indexOf('||');
        if (at < 0) return map;
        const a = key.slice(0, at);
        const b = key.slice(at + 2);
        if (index[a] === undefined) { index[a] = ids.length; ids.push(a); }
        if (index[b] === undefined) { index[b] = ids.length; ids.push(b); }
        flat.push(index[a], index[b], map[key]);
    }
    return { p: ids, v: flat };
}

function unpackPairMap(packed) {
    if (!packed || typeof packed !== 'object') return {};
    if (!Array.isArray(packed.p) || !Array.isArray(packed.v)) return packed;
    const ids = packed.p;
    const flat = packed.v;
    if (flat.length % 3 !== 0) return {};
    const out = {};
    for (let i = 0; i < flat.length; i += 3) {
        const a = ids[flat[i]];
        const b = ids[flat[i + 1]];
        if (a == null || b == null) continue;
        out[`${a}||${b}`] = flat[i + 2];
    }
    return out;
}

function packSummary(summary) {
    const out = { ...(summary || {}) };
    for (const field of ['rejectedByPair', 'unresolvedByPair']) {
        if (out[field] && typeof out[field] === 'object') out[field] = packPairMap(out[field]);
    }
    return out;
}

function unpackSummary(summary) {
    const out = { ...(summary || {}) };
    for (const field of ['rejectedByPair', 'unresolvedByPair']) {
        if (out[field] && typeof out[field] === 'object') out[field] = unpackPairMap(out[field]);
    }
    return out;
}

export function packAllocationCache({ key, source, summary, perRoute }) {
    const routes = {};
    for (const routeKey of Object.keys(perRoute || {})) {
        const entry = perRoute[routeKey];
        if (!entry || typeof entry !== 'object') continue;
        routes[routeKey] = packRoute(entry);
    }
    return {
        v: ALLOCATION_CACHE_VERSION,
        key,
        src: source || 'coverage',
        summary: packSummary(summary),
        routes
    };
}

export function unpackAllocationCache(block, { resolveSegments, placeOfStop } = {}) {
    if (!block || typeof block !== 'object' || block.v !== ALLOCATION_CACHE_VERSION) return null;
    if (typeof block.key !== 'string' || !block.key) return null;
    if (!block.routes || typeof block.routes !== 'object' || Array.isArray(block.routes)) return null;
    if (!block.summary || typeof block.summary !== 'object') return null;
    if (typeof resolveSegments !== 'function') return null;
    const places = placeOfStop && typeof placeOfStop === 'object' ? placeOfStop : {};
    const perRoute = {};
    for (const routeKey of Object.keys(block.routes)) {
        const c = block.routes[routeKey];
        if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
        const segments = resolveSegments(routeKey);
        if (!Array.isArray(segments)) return null;
        const ids = Array.isArray(c.ids) ? c.ids : [];
        const extra = Array.isArray(c.ex) ? c.ex : [];
        const legs = Array.isArray(c.leg) ? c.leg : [];
        const rawFloat = decodeMap(c.rf, ids, extra);
        if (!rawFloat) return null;
        let allocFloat;
        let visitCells;
        if (c.vc && typeof c.vc === 'object') {
            visitCells = positiveVisitCells(c.vc);
            if (c.af !== undefined) {
                allocFloat = decodeMap(c.af, ids, extra);
                if (!allocFloat) return null;
            } else {
                allocFloat = allocFromVisitCells(visitCells, legs);
                if (!allocFloat) return null;
            }
        } else {
            if (c.af === undefined) return null;
            allocFloat = decodeMap(c.af, ids, extra);
            if (!allocFloat) return null;
            visitCells = visitCellsFromAlloc(allocFloat, legs);
            if (!visitCells) return null;
        }
        const flows = visitFlowsFromCells(visitCells);
        const bestAlloc = roundedNested(allocFloat);
        const bestRaw = roundedNested(rawFloat);
        const entry = {
            bestAlloc,
            bestRaw,
            allocFloat,
            rawFloat,
            placeOfStop: places,
            stopLeg: c.sl && typeof c.sl === 'object' ? c.sl : {},
            servedPlacePairs: servedPairsFrom(rawFloat, places),
            orderedIds: ids,
            segments,
            segmentLoads: segmentLoadsFromVisits(visitCells, legs, segments.length),
            totalBoardings: Number(c.tb) || 0,
            totalBoardingsFloat: Number(c.tf) || 0,
            legs,
            category: c.cat || 'current',
            capacityWindow: c.cw || null,
            departureMinutes: Array.isArray(c.dm) ? c.dm : null,
            runs: c.rn ?? null,
            stopBoardings: c.sb && typeof c.sb === 'object' ? c.sb : {},
            stopAlightings: c.sa && typeof c.sa === 'object' ? c.sa : {},
            visitCells,
            visitBoardings: flows.visitBoardings,
            visitAlightings: flows.visitAlightings
        };
        perRoute[routeKey] = entry;
    }
    return {
        source: block.src || 'coverage',
        summary: unpackSummary(block.summary),
        perRoute
    };
}
