// invalidation.js — which edits invalidate which derived data in the model.
//
// The model derives five expensive layers from workspace inputs:
//
//   places      stop clustering and place totals        stop positions, waypoint flag, dataVersion,
//                                                       attraction mass, minKm
//   rawOD       the coverage gravity matrix             places + model constants, sliders, weights,
//                                                       trip penalty, period
//   demand      demand-zone wiring and period matrices  grids, zone offsets, weights, ghost scale,
//                                                       rate, walk radius, deterrence, profiles, day type
//   allocation  route choice + constrained loads        rawOD + demand + routes, stopRefs and
//                                                       boundaries, service, vehicles, travel times,
//                                                       duty rules
//   capacity    per-departure loads for one route       allocation entry + route profile, track,
//                                                       departures, stop offsets
//
// A change must invalidate that layer and the layers built on it, and nothing else. LABEL-ONLY
// edits — a stop name, a place name, a route number/name/colour, a stop's bus/tram badge — are NOT
// model inputs: they touch display caches only. They bump the `label` revision and must never make
// the allocation stale or start a solve. Renaming a stop also leaves its `dataVersion` alone, so
// places, rawOD and demand wiring stay cached.
//
// The revisions below are session-only counters per domain. The model ones are appended to the
// allocation signature, so a recorded change always invalidates the solver; the content signatures
// in places.js / demandwiring.js / allocation.js remain the final guard, so a direct state change
// that forgot a bump is still caught when its content is hashed.
import { state } from './state.js';

export const KINDS = Object.freeze({
    LABEL: 'label',
    STOP_DATA: 'stopData',
    ROUTE_TOPOLOGY: 'routeTopology',
    ROUTE_SERVICE: 'routeService',
    ROUTE_TRAVEL: 'routeTravel',
    VEHICLE: 'vehicle',
    DUTY_RULES: 'dutyRules',
    DEMAND_INPUT: 'demandInput',
    PERIOD: 'period',
    GRIDS: 'grids'
});

// The dependency contract, for readers and tests. `keeps` names caches that must survive the edit.
export const INVALIDATION_MAP = Object.freeze({
    [KINDS.LABEL]: Object.freeze({
        invalidates: ['map labels', 'table labels', 'place display names'],
        keeps: ['places', 'rawOD', 'demandWiring', 'allocation', 'capacity', 'routeProfile', 'zones']
    }),
    [KINDS.STOP_DATA]: Object.freeze({
        invalidates: ['places', 'rawOD', 'demandWiring', 'allocation', 'capacity'],
        keeps: ['zones']
    }),
    [KINDS.ROUTE_TOPOLOGY]: Object.freeze({
        invalidates: ['allocation', 'capacity', 'routeProfile', 'route geometry'],
        keeps: ['places', 'rawOD', 'demandWiring', 'zones']
    }),
    [KINDS.ROUTE_SERVICE]: Object.freeze({
        invalidates: ['allocation', 'capacity', 'shift plan'],
        keeps: ['places', 'rawOD', 'demandWiring', 'zones']
    }),
    [KINDS.ROUTE_TRAVEL]: Object.freeze({
        invalidates: ['routeProfile', 'vehiclePositions tracks', 'allocation', 'capacity', 'shift plan'],
        keeps: ['places', 'rawOD', 'demandWiring', 'zones']
    }),
    [KINDS.VEHICLE]: Object.freeze({
        invalidates: ['allocation', 'capacity'],
        keeps: ['places', 'rawOD', 'demandWiring', 'zones', 'routeProfile']
    }),
    [KINDS.DUTY_RULES]: Object.freeze({
        invalidates: ['basic service expansion', 'allocation', 'capacity', 'shift plan'],
        keeps: ['places', 'rawOD', 'demandWiring', 'zones']
    }),
    [KINDS.DEMAND_INPUT]: Object.freeze({
        invalidates: ['demandWiring', 'allocation', 'capacity'],
        keeps: ['places', 'zones']
    }),
    [KINDS.PERIOD]: Object.freeze({
        invalidates: ['demandWiring period matrices', 'allocation', 'capacity'],
        keeps: ['places', 'rawOD', 'zones']
    }),
    [KINDS.GRIDS]: Object.freeze({
        invalidates: ['demand zones', 'demandWiring', 'rawOD', 'allocation', 'capacity'],
        keeps: ['routeProfile', 'vehiclePositions tracks']
    })
});

const MODEL_KINDS = Object.freeze([
    KINDS.STOP_DATA, KINDS.ROUTE_TOPOLOGY, KINDS.ROUTE_SERVICE, KINDS.ROUTE_TRAVEL,
    KINDS.VEHICLE, KINDS.DUTY_RULES, KINDS.DEMAND_INPUT, KINDS.PERIOD, KINDS.GRIDS
]);

const revisions = {
    label: 0,
    stopData: 0,
    routeTopology: 0,
    routeService: 0,
    routeTravel: 0,
    vehicle: 0,
    dutyRules: 0,
    demandInput: 0,
    period: 0,
    grids: 0
};

export function revisionOf(kind) {
    return revisions[kind] || 0;
}

export function isModelKind(kind) {
    return MODEL_KINDS.includes(kind);
}

// The model-side revision stamp. The label revision is deliberately absent: renaming a stop, place
// or route cannot move any number the solver computes.
export function modelRevisionKey() {
    return MODEL_KINDS.map(kind => `${kind}:${revisions[kind] || 0}`).join(',');
}

/**
 * Record one edit and perform only the invalidations that edit needs.
 * `detail` names the stop when a stop's model data changed, so its own `dataVersion` moves.
 * Returns the new revision for the domain.
 */
export function invalidate(kind, detail = null) {
    if (!(kind in revisions)) return 0;
    revisions[kind] += 1;
    if (kind === KINDS.STOP_DATA && detail != null) {
        const stop = state.stopDatabase && state.stopDatabase[detail];
        if (stop) stop.dataVersion = (stop.dataVersion || 0) + 1;
    } else if (kind === KINDS.ROUTE_TRAVEL) {
        // Track caches and the allocation signature read segmentCacheVersion. A typed link time,
        // a drawn path, a route speed/mode/line change or a standing-time change must move it.
        state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
    }
    return revisions[kind];
}
