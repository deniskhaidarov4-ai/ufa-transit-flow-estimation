// transferRouting.js — pure transfer-path search for the allocation solver.
//
// A trip can use up to MAX_TRANSFERS transfers (three rides). A transfer happens inside one
// place: the arrival place of one ride is the departure place of the next. The transfer penalty
// is the walking time between the two physical stops: straight-line distance × √2 at 4.5 km/h.
//
// The search is cost-based. One ride costs its in-vehicle minutes plus the waiting charge at its
// boarding stop. A transfer adds the walking time computed from the stop coordinates. The solver
// passes these itineraries to the route-choice formula beside the direct routes.
//
// No state, DOM or solver imports: Tier 1 checks can pin the graph and the hard limit directly.

import { getDistance } from './geo.js';

export const MAX_TRANSFERS = 2;
export const DEFAULT_TRANSFER_ROUTING = Object.freeze({ enabled: false });
export const WALK_SPEED_KMH = 4.5;
export const WALK_DETOUR_FACTOR = Math.SQRT2;
export const MAX_TRANSFER_OPTIONS_PER_PAIR = 4;
const MAX_LABELS_PER_PLACE = 4;
const MAX_EDGES_PER_LEG_PLACE_PAIR = 4;
const EPS = 1e-9;

export function normalizeTransferRouting(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return { enabled: source.enabled === true };
}

/** Walking minutes between two stops: straight-line km × √2 at the walking speed. */
export function transferWalkMinutes(fromStopId, toStopId, stopCoords = {}, walkSpeedKmH = WALK_SPEED_KMH) {
    if (!fromStopId || !toStopId) return Infinity;
    if (fromStopId === toStopId) return 0;
    const a = stopCoords && stopCoords[fromStopId];
    const b = stopCoords && stopCoords[toStopId];
    const latA = Number(a && a.lat);
    const lonA = Number(a && a.lon);
    const latB = Number(b && b.lat);
    const lonB = Number(b && b.lon);
    if (![latA, lonA, latB, lonB].every(Number.isFinite)) return Infinity;
    const speed = Number(walkSpeedKmH) > 0 ? Number(walkSpeedKmH) : WALK_SPEED_KMH;
    const km = getDistance(latA, lonA, latB, lonB) * WALK_DETOUR_FACTOR;
    return (km / speed) * 60;
}

function betterEdge(a, b) {
    if (a.cost < b.cost - EPS) return true;
    if (a.cost > b.cost + EPS) return false;
    if (a.so !== b.so) return a.so < b.so;
    return a.sd < b.sd;
}

function betterLabel(a, b) {
    if (a.cost < b.cost - EPS) return true;
    if (a.cost > b.cost + EPS) return false;
    return a.signature < b.signature;
}

/**
 * Build transfer itineraries between the origin-destination places that have demand.
 *
 * `legs`: [{ routeKey, legIndex, stops: [stopId...], tAt: [minute...], waitAt: [minute...] }]
 * `placeOfStop`: stop id -> place id
 * `stopCoords`: stop id -> { lat, lon }
 * `demandOD`: origin place -> destination place -> demand
 *
 * Returns an object keyed `originPlace||destinationPlace`. Each value is a ranked list of
 * itineraries:
 *   { transfers, cost, legs: [{ routeKey, legIndex, so, sd, T, wait, walkBefore }] }
 *
 * A place pair gets at most MAX_TRANSFER_OPTIONS_PER_PAIR options, and the hard limit is
 * MAX_TRANSFERS transfers. A route is never used twice in one itinerary.
 */
export function buildTransferOptions({
    legs = [],
    placeOfStop = {},
    stopCoords = {},
    demandOD = {},
    maxTransfers = MAX_TRANSFERS,
    walkSpeedKmH = WALK_SPEED_KMH,
    maxOptionsPerPair = MAX_TRANSFER_OPTIONS_PER_PAIR,
    stats = null
} = {}) {
    const transferLimit = Math.min(MAX_TRANSFERS, Math.max(0, Math.floor(Number(maxTransfers) || 0)));
    if (!(transferLimit > 0) || !Array.isArray(legs) || !legs.length) return {};

    // Keep a few best ride variants per (leg, origin place, destination place). A place can have
    // more than one stop, and the stop a transfer walks from matters.
    const edgeBuckets = new Map();
    for (const leg of legs) {
        const stops = Array.isArray(leg && leg.stops) ? leg.stops : [];
        const tAt = Array.isArray(leg && leg.tAt) ? leg.tAt : [];
        const waitAt = Array.isArray(leg && leg.waitAt) ? leg.waitAt : [];
        const routeKey = String(leg.routeKey || '');
        const legIndex = Number(leg.legIndex) || 0;
        const legKey = `${routeKey}|${legIndex}`;
        for (let i = 0; i < stops.length; i++) {
            const so = stops[i];
            const fromPlace = placeOfStop[so];
            const wait = Number(waitAt[i]);
            const start = Number(tAt[i]);
            if (!so || !fromPlace || !Number.isFinite(wait) || !Number.isFinite(start)) continue;
            for (let j = i + 1; j < stops.length; j++) {
                const sd = stops[j];
                const toPlace = placeOfStop[sd];
                const end = Number(tAt[j]);
                if (!sd || !toPlace || toPlace === fromPlace || !Number.isFinite(end)) continue;
                const T = end - start;
                if (!(T >= 0)) continue;
                const edge = {
                    routeKey, legIndex, so, sd, soPos: i, sdPos: j, fromPlace, toPlace,
                    T, wait, cost: T + wait
                };
                const key = `${legKey}|${fromPlace}|${toPlace}`;
                if (!edgeBuckets.has(key)) edgeBuckets.set(key, []);
                edgeBuckets.get(key).push(edge);
            }
        }
    }
    if (!edgeBuckets.size) return {};

    const edgesFromPlace = new Map();
    for (const bucket of edgeBuckets.values()) {
        bucket.sort((a, b) => (betterEdge(a, b) ? -1 : betterEdge(b, a) ? 1 : 0));
        const kept = [];
        const seenStops = new Set();
        for (const edge of bucket) {
            const stopKey = `${edge.so}||${edge.sd}`;
            if (seenStops.has(stopKey)) continue;
            if (kept.length >= MAX_EDGES_PER_LEG_PLACE_PAIR) {
                if (stats) stats.edgeCapHits = (stats.edgeCapHits || 0) + 1;
                break;
            }
            seenStops.add(stopKey);
            kept.push(edge);
        }
        for (const edge of kept) {
            if (!edgesFromPlace.has(edge.fromPlace)) edgesFromPlace.set(edge.fromPlace, []);
            edgesFromPlace.get(edge.fromPlace).push(edge);
        }
    }
    for (const list of edgesFromPlace.values()) {
        list.sort((a, b) => (a.cost - b.cost) || a.routeKey.localeCompare(b.routeKey)
            || (a.legIndex - b.legIndex) || a.so.localeCompare(b.so) || a.sd.localeCompare(b.sd));
    }

    const origins = new Map();
    for (const oPlace in demandOD) {
        const destinations = new Set();
        const row = demandOD[oPlace] || {};
        for (const dPlace in row) {
            if (dPlace !== oPlace && Number(row[dPlace]) > 0) destinations.add(dPlace);
        }
        if (destinations.size) origins.set(oPlace, destinations);
    }

    const found = {};
    const record = (oPlace, dPlace, label) => {
        const key = `${oPlace}||${dPlace}`;
        if (!found[key]) found[key] = [];
        found[key].push({
            transfers: label.rides.length - 1,
            cost: label.cost,
            signature: label.signature,
            legs: label.rides.map((edge, index) => ({
                routeKey: edge.routeKey, legIndex: edge.legIndex,
                so: edge.so, sd: edge.sd, soPos: edge.soPos, sdPos: edge.sdPos,
                T: edge.T, wait: edge.wait,
                walkBefore: label.walks[index] || 0
            }))
        });
    };

    for (const [oPlace, destinations] of origins) {
        let frontier = new Map([[oPlace, [{
            place: oPlace, cost: 0, rides: [], walks: [], routes: [], places: [oPlace], lastStop: null, signature: ''
        }]]]);
        for (let rideCount = 1; rideCount <= transferLimit + 1 && frontier.size; rideCount++) {
            const next = new Map();
            for (const labels of frontier.values()) {
                for (const label of labels) {
                    const edges = edgesFromPlace.get(label.place) || [];
                    for (const edge of edges) {
                        if (label.routes.includes(edge.routeKey)) continue;
                        if (label.places.includes(edge.toPlace)) continue;
                        const walk = rideCount > 1
                            ? transferWalkMinutes(label.lastStop, edge.so, stopCoords, walkSpeedKmH)
                            : 0;
                        if (!Number.isFinite(walk)) continue;
                        const signature = `${label.signature}>${edge.routeKey}|${edge.legIndex}|${edge.so}>${edge.sd}|${edge.fromPlace}>${edge.toPlace}`;
                        const candidate = {
                            place: edge.toPlace,
                            cost: label.cost + edge.cost + walk,
                            rides: [...label.rides, edge],
                            walks: [...label.walks, walk],
                            routes: [...label.routes, edge.routeKey],
                            places: [...label.places, edge.toPlace],
                            lastStop: edge.sd,
                            signature
                        };
                        if (!next.has(edge.toPlace)) next.set(edge.toPlace, []);
                        next.get(edge.toPlace).push(candidate);
                    }
                }
            }
            for (const [place, list] of next) {
                list.sort(betterLabel);
                const kept = [];
                const seen = new Set();
                for (const label of list) {
                    if (seen.has(label.signature)) continue;
                    if (kept.length >= MAX_LABELS_PER_PLACE) {
                        if (stats) stats.labelCapHits = (stats.labelCapHits || 0) + 1;
                        break;
                    }
                    seen.add(label.signature);
                    kept.push(label);
                }
                next.set(place, kept);
                if (rideCount >= 2 && destinations.has(place)) {
                    for (const label of kept) record(oPlace, place, label);
                }
            }
            frontier = next;
        }
    }

    const result = {};
    for (const key in found) {
        const list = found[key];
        list.sort((a, b) => (a.cost - b.cost) || (a.transfers - b.transfers) || a.signature.localeCompare(b.signature));
        const kept = [];
        const seen = new Set();
        for (const option of list) {
            if (seen.has(option.signature)) continue;
            if (kept.length >= maxOptionsPerPair) {
                if (stats) stats.optionCapHits = (stats.optionCapHits || 0) + 1;
                break;
            }
            seen.add(option.signature);
            const { signature, ...rest } = option;
            kept.push(rest);
        }
        if (kept.length) result[key] = kept;
    }
    return result;
}
