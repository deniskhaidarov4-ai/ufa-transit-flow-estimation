// followup.mjs — ridership follow-up: place radius, transfer caps, loop visits, dwell and crowding
// convergence, and route-network destination cost.
//
//     node --import ./dev/register.mjs dev/checks/followup.mjs

import '../env.mjs';
import assert from 'node:assert/strict';
import { state, normalizeTripPenalty } from '../../state.js';
import { computePlaces } from '../../places.js';
import { computeAllAllocations } from '../../allocation.js';
import { observationKey, parseObservationKey, inspectObservation } from '../../observations.js';
import { validateObservations } from '../../loadValidation.js';
import { buildTransferOptions } from '../../transferRouting.js';
import { networkPlaceTravelTime } from '../../networkImpedance.js';
import { getDemandWiringSignature } from '../../demandwiring.js';

let passed = 0;
let TOTAL = 0;
function check(name, fn) {
    TOTAL += 1;
    try {
        const note = fn();
        passed += 1;
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        console.log(`  FAIL  ${name}\n        ${e.stack || e.message}`);
        process.exitCode = 1;
    }
}

const FIELDS = [
    'stopDatabase', 'segmentTimes', 'operators', 'vehicleLibrary', 'period', 'periods',
    'activeDayTypeId', 'placeCache', 'rawODCache', 'allocatedCache', 'placeNameOverrides',
    'dutyRules', 'dutyRulesByMode', 'tripPenalty', 'modelConstants', 'transferRouting',
    'trackLines', 'curveRules', 'demandModelEnabled'
];

function withState(fn) {
    const saved = {};
    for (const key of FIELDS) saved[key] = state[key];
    try {
        return fn();
    } finally {
        for (const key of FIELDS) state[key] = saved[key];
    }
}

const stop = (id, lat, lon) => ({
    id, lat, lon, name: id, population: 100, exclusivePopulation: 100,
    pois_attraction_office: 10, dataVersion: 0, isWaypoint: false
});
const headway = (vehicleId, headwayMin = 60) => ({
    mode: 'headway', headwayMin, span: [0, 1200], vehicleId,
    headwayBands: [], peakBands: [], fleetSize: null
});
const route = (number, stops, service, ends) => ({
    number, name: number, color: '0d6efd', mode: 'bus', category: 'current',
    stopRefs: stops.map((id, i) => ({ id, isEndStop: ends.includes(i) })),
    service: { base: service, byDayType: {} }
});
function baseState() {
    state.segmentTimes = {};
    state.trackLines = [];
    state.curveRules = [];
    state.period = 'daily';
    state.periods = null;
    state.activeDayTypeId = 'default';
    state.placeNameOverrides = {};
    state.dutyRules = null;
    state.dutyRulesByMode = null;
    state.tripPenalty = { minKm: 0.4, fullKm: 1.0, placeKm: 0.4 };
    state.modelConstants = { speedKmH: 18, waitTimeMin: 1.5, gravityScale: 0.01, observedTripKm: null, walkAccessKm: null };
    state.transferRouting = { enabled: false };
    state.placeCache = { result: null, sig: null };
    state.rawODCache = null;
    state.allocatedCache = { sig: null, perRoute: {}, summary: null };
    state.vehicleLibrary = [
        { id: 'small', name: 'Small', mode: 'bus', seated: 5, capacity: 5 },
        { id: 'big', name: 'Big', mode: 'bus', seated: 20, capacity: 20 }
    ];
}

check('place radius is independent of the short-trip ramp', () => withState(() => {
    baseState();
    // ~0.35 km apart: inside the default 0.4 km place radius, outside a 0.1 km one.
    state.stopDatabase = {
        a1: stop('a1', 54.7000, 55.9000),
        a2: stop('a2', 54.7030, 55.9000)
    };
    state.operators = { Op: { visible: true, routes: { R: route('R', ['a1', 'a2'], headway('big'), [1]) } } };
    const clustered = computePlaces();
    assert.equal(clustered.length, 1, 'default 0.4 km radius merges stops 0.35 km apart');
    state.placeCache = { result: null, sig: null };
    state.tripPenalty = { minKm: 5, fullKm: 8, placeKm: 0.4 };
    const samePlaces = computePlaces();
    assert.equal(samePlaces.length, 1, 'changing minKm must not change place clustering');
    assert.equal(computePlaces().length, clustered.length);
    state.placeCache = { result: null, sig: null };
    state.tripPenalty = { minKm: 5, fullKm: 8, placeKm: 0.1 };
    const split = computePlaces();
    assert.equal(split.length, 2, 'changing placeKm splits the two stops');
    return 'minKm 0.4→5 kept 1 place; placeKm 0.4→0.1 made 2';
}));

check('transfer search reports cap hits instead of silently truncating', () => withState(() => {
    baseState();
    const placeOfStop = { a: 'A', b: 'B', c: 'C', d: 'D', e: 'E' };
    const stopCoords = {
        a: { lat: 54.70, lon: 55.90 }, b: { lat: 54.72, lon: 55.90 },
        c: { lat: 54.74, lon: 55.90 }, d: { lat: 54.76, lon: 55.90 }, e: { lat: 54.78, lon: 55.90 }
    };
    const legs = [];
    for (let i = 0; i < 6; i++) {
        legs.push({ routeKey: 'R' + i, legIndex: 0, stops: ['a', 'b'], tAt: [0, 10 + i], waitAt: [5, 5] });
        legs.push({ routeKey: 'S' + i, legIndex: 0, stops: ['b', 'c'], tAt: [0, 10 + i], waitAt: [5, 5] });
    }
    const stats = {};
    const options = buildTransferOptions({
        legs, placeOfStop, stopCoords, demandOD: { A: { C: 10 } }, maxOptionsPerPair: 1, stats
    });
    assert.ok(Array.isArray(options['A||C']) && options['A||C'].length > 0, 'transfer options exist');
    assert.ok((stats.edgeCapHits || 0) + (stats.labelCapHits || 0) + (stats.optionCapHits || 0) > 0,
        'the crowded fixture must hit at least one documented cap');
    return `cap hits: edges ${stats.edgeCapHits || 0}, labels ${stats.labelCapHits || 0}, options ${stats.optionCapHits || 0}`;
}));

check('loop visits keep separate observation identities and validation joins the right visit', () => withState(() => {
    const first = observationKey({ opKey: 'Op', routeKey: '39', legIndex: 0, stopId: 'a', departureMin: 480, stopPosition: 0 });
    const second = observationKey({ opKey: 'Op', routeKey: '39', legIndex: 0, stopId: 'a', departureMin: 480, stopPosition: 2 });
    assert.notEqual(first, second, 'two visits of the same stop need different observation keys');
    assert.equal(parseObservationKey(first).stopPosition, 0);
    assert.equal(parseObservationKey(second).stopPosition, 2);
    const oldKey = first.split('||').slice(0, 5).join('||');
    assert.equal(parseObservationKey(oldKey).stopPosition, undefined, 'an old 5-part key still parses, without a visit position');
    const inspected = inspectObservation({
        key: second, opKey: 'Op', routeKey: '39', legIndex: 0, stopId: 'a', departureMin: 480,
        stopPosition: 2, level: 5, passUp: false
    });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.value.stopPosition, 2);

    const routes = { 39: { stopRefs: [{ id: 'a' }, { id: 'b' }, { id: 'a', isEndStop: true }] } };
    const report = {
        available: true,
        routeKey: '39',
        capacityKnown: true,
        capacityPerRun: 40,
        vehicle: { id: 'big', seated: 40, capacity: 40 },
        loads: {
            departures: [{
                minute: 480,
                legs: [{
                    legIndex: 0,
                    stops: [
                        { stopId: 'a', stopPosition: 0, level: 2, onboard: 10, unmet: 0, passUp: false },
                        { stopId: 'b', stopPosition: 1, level: 2, onboard: 10, unmet: 0, passUp: false },
                        { stopId: 'a', stopPosition: 2, level: 5, onboard: 40, unmet: 0, passUp: false }
                    ]
                }]
            }]
        }
    };
    const observations = {
        [first]: { level: 2, passUp: false, provenance: 'observed' },
        [second]: { level: 5, passUp: false, provenance: 'observed' }
    };
    const result = validateObservations({ observations, routes, capacityReports: { 39: report } });
    assert.equal(result.agreement.scored, 2, 'both visits are scored');
    assert.equal(result.agreement.exact, 2, 'each visit joins its own predicted level');
    return 'visit 0 level 2, visit 2 level 5: both exact';
}));

check('dwell feedback iterates and reports convergence or the cap', () => withState(() => {
    baseState();
    state.stopDatabase = {
        aO: stop('aO', 54.700, 55.900), b: stop('b', 54.710, 55.900), aD: stop('aD', 54.750, 55.900)
    };
    state.operators = {
        Op: { visible: true, routes: { L: route('L', ['aO', 'b', 'aD', 'b', 'aO'], headway('big'), [4]) } }
    };
    const places = computePlaces();
    const org = places.find(p => p.memberStopIds.includes('aO')).id;
    const dst = places.find(p => p.memberStopIds.includes('aD')).id;
    const matrix = { [org]: { [dst]: 300 } };
    const result = computeAllAllocations(matrix, { ignorePeriod: true, constraints: false });
    assert.equal(result.dwell.applied, true, 'dwell feedback ran');
    assert.ok(result.dwell.passes >= 2 && result.dwell.passes <= 4, `dwell passes within cap, got ${result.dwell.passes}`);
    assert.equal(typeof result.dwell.converged, 'boolean');
    assert.ok(Number.isFinite(result.dwell.maxChangeMinutes) && result.dwell.maxChangeMinutes >= 0);
    assert.ok(Number.isFinite(result.dwell.toleranceMinutes) && result.dwell.toleranceMinutes > 0);

    const capped = computeAllAllocations(matrix, {
        ignorePeriod: true, constraints: false, dwellMaxPasses: 2, dwellToleranceMin: 0
    });
    assert.equal(capped.dwell.passes, 2, 'a two-pass cap stops at two passes');
    assert.equal(capped.dwell.converged, capped.dwell.maxChangeMinutes <= 0,
        'a zero tolerance converges only when the dwell map is exactly stable');
    return `settled in ${result.dwell.passes} pass(es); cap 2 residual ${capped.dwell.maxChangeMinutes.toFixed(4)} min, converged=${capped.dwell.converged}`;
}));

check('crowding feedback shifts riders off the fuller route and stays conserved', () => withState(() => {
    baseState();
    state.stopDatabase = {
        aO: stop('aO', 54.700, 55.900), bO: stop('bO', 54.7005, 55.900),
        aD: stop('aD', 54.750, 55.900), bD: stop('bD', 54.7505, 55.900)
    };
    state.operators = {
        Op: { visible: true, routes: {
            small: route('S', ['aO', 'aD'], headway('small'), [1]),
            big: route('B', ['bO', 'bD'], headway('big'), [1])
        } }
    };
    const places = computePlaces();
    const org = places.find(p => p.memberStopIds.includes('aO')).id;
    const dst = places.find(p => p.memberStopIds.includes('aD')).id;
    const matrix = { [org]: { [dst]: 100 } };
    const off = computeAllAllocations(matrix, { skipDwell: true, ignorePeriod: true, crowding: false });
    const on = computeAllAllocations(matrix, { skipDwell: true, ignorePeriod: true });
    const share = (r, key) => (r.perRoute[key]?.totalBoardingsFloat || 0);
    assert.equal(on.crowding.applied, true, 'crowding feedback ran');
    assert.ok(on.crowding.iterations >= 1, 'at least one route-choice pass used the penalties');
    assert.equal(typeof on.crowding.converged, 'boolean');
    assert.ok(on.crowding.penalties['Op||small'] > on.crowding.penalties['Op||big'],
        'the smaller route gets the larger crowding penalty');
    assert.ok(share(on, 'Op||small') < share(off, 'Op||small') - 1e-6,
        `crowding must move riders off the small route: ${share(off, 'Op||small')} -> ${share(on, 'Op||small')}`);
    assert.ok(Math.abs(on.summary.totalServed + on.summary.rejected + (on.summary.unresolved || 0) - 100) < 1e-6,
        'served + rejected + unresolved must still equal demand');
    return `small route ${share(off, 'Op||small').toFixed(1)} -> ${share(on, 'Op||small').toFixed(1)}; settled=${on.crowding.converged}`;
}));

check('destination cost uses route-network time and its cache signature follows service', () => withState(() => {
    baseState();
    state.stopDatabase = {
        A: stop('A', 54.700, 55.900), B: stop('B', 54.720, 55.900), C: stop('C', 54.740, 55.900)
    };
    state.operators = {
        Op: { visible: true, routes: {
            R: route('R', ['A', 'B', 'C'], headway('big', 60), [2])
        } }
    };
    const places = computePlaces();
    const pa = places.find(p => p.memberStopIds.includes('A')).id;
    const pc = places.find(p => p.memberStopIds.includes('C')).id;
    const net = networkPlaceTravelTime(places);
    assert.equal(net.ready, true, 'a connected network produces a travel-time matrix');
    assert.ok(Number.isFinite(net.matrix[pa]?.[pc]) && net.matrix[pa][pc] > 0,
        'the place pair has a routed travel time');
    const straightMin = (0.040 / 18) * 60 + 1.5;
    assert.ok(net.matrix[pa][pc] > straightMin, 'routed time includes wait/ride/dwell and exceeds bare straight-line time');
    const beforeSig = getDemandWiringSignature(places);
    const beforeNet = net.signature;
    state.placeCache = { result: null, sig: null };
    state.operators.Op.routes.R.service.base = headway('big', 30);
    const next = networkPlaceTravelTime(computePlaces());
    assert.notEqual(next.signature, beforeNet, 'a headway change moves the network signature');
    assert.ok(next.matrix[pa][pc] < net.matrix[pa][pc], 'a shorter headway lowers the routed travel time');
    assert.notEqual(getDemandWiringSignature(computePlaces()), beforeSig,
        'the demand wiring signature follows the network travel time');
    return `routed A→C ${net.matrix[pa][pc].toFixed(1)} min vs straight+wait ${straightMin.toFixed(1)} min`;
}));

check('a timetable route waits on its real departure gap, not the default headway field', () => withState(() => {
    baseState();
    state.stopDatabase = {
        A: stop('A', 54.700, 55.900), B: stop('B', 54.720, 55.900)
    };
    const minutes = Array.from({ length: 61 }, (_, i) => i * 10);
    const timetable = { mode: 'timetable', departures: minutes, span: [0, 600], vehicleId: 'big' };
    state.operators = { Op: { visible: true, routes: {
        T: route('T', ['A', 'B'], timetable, [1]),
        H: route('H', ['A', 'B'], headway('big', 60), [1])
    } } };
    // Remove T alone: the 10-min timetable wait is 5 min, while the 15-min default headway field
    // (which normalizeService fills in for timetable mode too) would have charged 7.5 min.
    delete state.operators.Op.routes.H;
    const places = computePlaces();
    const pa = places.find(p => p.memberStopIds.includes('A')).id;
    const pb = places.find(p => p.memberStopIds.includes('B')).id;
    const timetableTime = networkPlaceTravelTime(places).matrix[pa][pb];
    state.placeCache = { result: null, sig: null };
    state.operators.Op.routes.H = route('H', ['A', 'B'], headway('big', 60), [1]);
    delete state.operators.Op.routes.T;
    const headwayTime = networkPlaceTravelTime(computePlaces()).matrix[pa][pb];
    assert.ok(timetableTime < headwayTime, `10-min timetable (${timetableTime}) must beat 60-min headway (${headwayTime})`);
    assert.ok(Math.abs((headwayTime - timetableTime) - 25) < 1e-6,
        `wait difference must be 30 - 10/2 = 25 min, got ${headwayTime - timetableTime}`);
    return `timetable ${timetableTime.toFixed(1)} min vs headway ${headwayTime.toFixed(1)} min`;
}));

check('legacy trip penalty keeps its clustering radius and an explicit zero place radius', () => {
    const legacy = normalizeTripPenalty({ minKm: 1.2, fullKm: 2 });
    assert.equal(legacy.placeKm, 1.2, 'a workspace without placeKm uses its old minKm as the place radius');
    const zero = normalizeTripPenalty({ minKm: 0.4, fullKm: 1, placeKm: 0 });
    assert.equal(zero.placeKm, 0, 'an explicit zero place radius is kept');
    return 'legacy 1.2 km copied; explicit 0 kept';
});

console.log(`\n${passed}/${TOTAL} checks passed`);
