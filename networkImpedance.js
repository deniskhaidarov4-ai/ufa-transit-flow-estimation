// networkImpedance.js — travel time between places along the current route network.
//
// Destination choice needs the cost of reaching a place, not just its straight-line distance. This
// module reads the current routes and their service and builds a place-to-place minimum travel time
// (ride + wait + one transfer). Places with no routed connection stay absent; callers fall back to
// straight-line time there. Pure read of state; no allocation, no demand, no DOM.
import { state } from './state.js';
import { getDistance } from './geo.js';
import { resolveService } from './operatingModel.js';
import { segmentTimeFor, roundSegmentMinutes } from './segmentTimes.js';

const DEFAULT_SPEED_KMH = 18;
const DEFAULT_WAIT_MIN = 1.5;
const TRANSFER_PENALTY_MIN = 4;
const DEFAULT_HEADWAY_MIN = 15;

function hashText(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
}

function waitMinutesFor(route) {
    const spec = resolveService(route, state.activeDayTypeId).spec;
    if (!spec || spec.noService === true) return null;
    // A timetable's real beat is its departure list. normalizeService always carries a headwayMin
    // (default 15) even for timetable mode, so checking that first would ignore typed times.
    if (spec.mode === 'timetable') {
        const departures = Array.isArray(spec.departures)
            ? spec.departures.map(Number).filter(Number.isFinite).sort((a, b) => a - b) : [];
        if (departures.length >= 2) {
            const gap = (departures[departures.length - 1] - departures[0]) / (departures.length - 1);
            if (Number.isFinite(gap) && gap > 0) return Math.min(30, gap / 2);
        }
        return DEFAULT_HEADWAY_MIN / 2;
    }
    const headway = Number(spec.headwayMin);
    if (Number.isFinite(headway) && headway > 0) return Math.min(30, headway / 2);
    return DEFAULT_HEADWAY_MIN / 2;
}

function networkSignature(places) {
    const routeParts = [];
    for (const op in state.operators) {
        const routes = state.operators[op]?.routes || {};
        for (const rte in routes) {
            const route = routes[rte];
            if (!route || (route.category || 'current') !== 'current') continue;
            routeParts.push([
                op, rte, route.mode || 'bus', route.category || 'current',
                Number(route.speedKmH) || '', route.service ? JSON.stringify(route.service) : '',
                (route.stopRefs || []).map(ref => `${ref && ref.id}:${ref && ref.isEndStop ? 1 : 0}`).join(',')
            ].join(':'));
        }
    }
    routeParts.sort();
    const constants = state.modelConstants || {};
    const placePart = (places || []).map(p => `${p.id}:${Number(p.centroid?.lat).toFixed(5)},${Number(p.centroid?.lon).toFixed(5)}:${(p.memberStopIds || []).join(',')}`).join('|');
    return hashText(`${routeParts.join('$')}|${placePart}|${JSON.stringify(state.segmentTimes || {})}|${constants.speedKmH || ''}:${constants.waitTimeMin || ''}|${state.activeDayTypeId || ''}`);
}

function splitLegs(refs) {
    const legs = [];
    let current = [];
    for (const ref of refs) {
        if (!ref || !ref.id) continue;
        if (!current.length) {
            current.push(ref);
            continue;
        }
        current.push(ref);
        if (ref.isEndStop) {
            if (current.length > 1) legs.push(current);
            current = [ref];
        }
    }
    if (current.length > 1) legs.push(current);
    return legs;
}

function buildMatrix(places) {
    const placeOfStop = {};
    for (const place of places || []) {
        for (const stopId of place.memberStopIds || []) placeOfStop[stopId] = place.id;
    }
    const matrix = {};
    const setEdge = (from, to, minutes) => {
        if (!from || !to || from === to || !Number.isFinite(minutes) || !(minutes > 0)) return;
        if (!matrix[from]) matrix[from] = {};
        if (!(matrix[from][to] <= minutes)) matrix[from][to] = minutes;
    };
    const globalSpeed = Number(state.modelConstants?.speedKmH) > 0 ? Number(state.modelConstants.speedKmH) : DEFAULT_SPEED_KMH;
    const dwellMin = Number.isFinite(Number(state.modelConstants?.waitTimeMin)) ? Math.max(0, Number(state.modelConstants.waitTimeMin)) : DEFAULT_WAIT_MIN;
    for (const op in state.operators) {
        const routes = state.operators[op]?.routes || {};
        for (const rte in routes) {
            const route = routes[rte];
            if (!route || (route.category || 'current') !== 'current') continue;
            const wait = waitMinutesFor(route);
            if (wait == null) continue;
            const speed = Number(route.speedKmH) > 0 ? Number(route.speedKmH) : globalSpeed;
            const mode = route.mode || 'bus';
            for (const leg of splitLegs(route.stopRefs || [])) {
                const stops = [];
                for (const ref of leg) {
                    const stop = state.stopDatabase?.[ref.id];
                    if (!stop) continue;
                    const lat = Number(stop.lat);
                    const lon = Number(stop.lon);
                    if (Number.isFinite(lat) && Number.isFinite(lon)) stops.push({ id: ref.id, lat, lon, placeId: placeOfStop[ref.id] || null });
                }
                // Hop times once per consecutive stop pair, then prefix sums, so an S-stop leg
                // does S distance lookups instead of one per (i, j) pair. A missing hop cuts the
                // leg at that point, the same as the old per-pair break.
                const hopTimes = [];
                let usableStops = stops.length;
                for (let k = 0; k < stops.length - 1; k++) {
                    const prev = stops[k];
                    const next = stops[k + 1];
                    const typed = segmentTimeFor(state.segmentTimes, prev.id, next.id, mode);
                    let hop = typed != null ? roundSegmentMinutes(typed) : null;
                    if (hop == null) {
                        const km = getDistance(prev.lat, prev.lon, next.lat, next.lon);
                        hop = Number.isFinite(km) ? Math.max(1, Math.round((km / speed) * 60)) : null;
                    }
                    if (hop == null) { usableStops = k + 1; break; }
                    hopTimes.push(hop);
                }
                const prefix = new Float64Array(usableStops);
                for (let k = 0; k < usableStops - 1; k++) prefix[k + 1] = prefix[k] + hopTimes[k];
                for (let i = 0; i < usableStops; i++) {
                    const from = stops[i];
                    if (!from.placeId) continue;
                    for (let j = i + 1; j < usableStops; j++) {
                        const next = stops[j];
                        if (!next.placeId || next.placeId === from.placeId) continue;
                        const travelMin = prefix[j] - prefix[i] + (j - i > 1 ? dwellMin * (j - i - 1) : 0);
                        setEdge(from.placeId, next.placeId, travelMin + wait);
                    }
                }
            }
        }
    }
    // One transfer: combine two direct ride edges through an intermediate place.
    const withTransfer = {};
    for (const from in matrix) {
        withTransfer[from] = { ...matrix[from] };
    }
    // Walk the existing direct edges only: O(E × degree) instead of O(places³).
    for (const from in matrix) {
        const fromRow = matrix[from];
        for (const mid in fromRow) {
            const midRow = matrix[mid];
            if (!midRow) continue;
            const first = fromRow[mid];
            for (const to in midRow) {
                if (to === from || to === mid) continue;
                const second = midRow[to];
                if (!(second > 0)) continue;
                const total = first + second + TRANSFER_PENALTY_MIN;
                if (!withTransfer[from]) withTransfer[from] = {};
                if (!(withTransfer[from][to] <= total)) withTransfer[from][to] = total;
            }
        }
    }
    return withTransfer;
}

let _cache = { sig: null, signature: null, matrix: null, ready: false };

export function networkPlaceTravelTime(places) {
    const sig = networkSignature(places);
    if (_cache.sig === sig && _cache.matrix) return _cache;
    const matrix = buildMatrix(places || []);
    const ready = Object.keys(matrix).length > 0;
    _cache = { sig, signature: sig, matrix, ready };
    return _cache;
}

export function clearNetworkImpedanceCache() {
    _cache = { sig: null, signature: null, matrix: null, ready: false };
}
