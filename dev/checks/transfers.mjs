// transfers.mjs — transfer routing: hard limit, same-place transfers, and solver integration.
//
//     node --import ./dev/register.mjs dev/checks/transfers.mjs

import '../env.mjs';
import assert from 'node:assert/strict';
import { state } from '../../state.js';
import { computePlaces } from '../../places.js';
import { computeAllAllocations, setTransferRoutingEnabled, getTransferRoutingSettings } from '../../allocation.js';
import { buildTransferOptions, MAX_TRANSFERS, normalizeTransferRouting, transferWalkMinutes } from '../../transferRouting.js';
import { getDistance } from '../../geo.js';

let passed = 0;
function check(name, fn) {
    try {
        const note = fn();
        passed += 1;
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        console.log(`  FAIL  ${name}\n        ${e.stack || e.message}`);
        process.exitCode = 1;
    }
}
const near = (a, b, eps = 1e-6) => Math.abs(Number(a) - Number(b)) <= eps;

check('transfer options: walking penalty uses the real stop distance, and the hard limit is two', () => {
    const placeOfStop = { a: 'A', b1: 'B', b2: 'B', c1: 'C', c2: 'C', d1: 'D', d2: 'D', e: 'E' };
    const stopCoords = {
        a: { lat: 54.700, lon: 55.900 }, b1: { lat: 54.720, lon: 55.900 }, b2: { lat: 54.722, lon: 55.900 },
        c1: { lat: 54.740, lon: 55.900 }, c2: { lat: 54.742, lon: 55.900 },
        d1: { lat: 54.760, lon: 55.900 }, d2: { lat: 54.760, lon: 55.900 }, e: { lat: 54.780, lon: 55.900 }
    };
    const legs = [
        { routeKey: 'R1', legIndex: 0, stops: ['a', 'b1'], tAt: [0, 10], waitAt: [5, 5] },
        { routeKey: 'R2', legIndex: 0, stops: ['b2', 'c1'], tAt: [0, 10], waitAt: [5, 5] },
        { routeKey: 'R3', legIndex: 0, stops: ['c2', 'd1'], tAt: [0, 10], waitAt: [5, 5] },
        { routeKey: 'R4', legIndex: 0, stops: ['d2', 'e'], tAt: [0, 10], waitAt: [5, 5] }
    ];
    const walkB = transferWalkMinutes('b1', 'b2', stopCoords);
    const walkC = transferWalkMinutes('c1', 'c2', stopCoords);
    const straightKm = getDistance(54.720, 55.900, 54.722, 55.900);
    assert.ok(near(walkB, straightKm * Math.SQRT2 / 4.5 * 60), 'walking time is straight-line km × √2 at 4.5 km/h');
    assert.ok(near(transferWalkMinutes('b1', 'b1', stopCoords), 0), 'the same stop has zero walking time');
    const demandOD = { A: { C: 10, D: 10, E: 10 } };
    const options = buildTransferOptions({ legs, placeOfStop, stopCoords, demandOD, maxTransfers: 99 });
    assert.ok(Array.isArray(options['A||C']) && options['A||C'].length, 'one transfer A->C is built');
    assert.equal(options['A||C'][0].transfers, 1, 'A->C has one transfer');
    assert.ok(near(options['A||C'][0].cost, 30 + walkB), `A->C cost must include 30 min of rides/waits and ${walkB.toFixed(2)} min walk, got ${options['A||C'][0].cost}`);
    assert.ok(near(options['A||C'][0].legs[1].walkBefore, walkB), 'the leg records its real walking time');
    assert.deepEqual(options['A||C'][0].legs.map(leg => leg.routeKey), ['R1', 'R2'], 'A->C rides R1 then R2');
    assert.equal(options['A||C'][0].legs[0].sd, 'b1', 'R1 alights at b1');
    assert.equal(options['A||C'][0].legs[1].so, 'b2', 'R2 boards at b2');
    assert.ok(Array.isArray(options['A||D']) && options['A||D'].length, 'two transfers A->D are built');
    assert.equal(options['A||D'][0].transfers, 2, 'A->D has two transfers');
    assert.ok(near(options['A||D'][0].cost, 45 + walkB + walkC), `A->D adds both walks, got ${options['A||D'][0].cost}`);
    assert.equal(options['A||E'], undefined, 'three transfers A->E are rejected even when a caller asks for more');
    assert.equal(MAX_TRANSFERS, 2, 'the exported hard limit is two transfers');
    return `1 transfer ${walkB.toFixed(2)} min walk, 2 transfers add ${walkC.toFixed(2)} min, 3 transfers excluded`;
});

check('transfer options: the same route is never reused inside one itinerary', () => {
    const placeOfStop = { a: 'A', b: 'B', c: 'C' };
    const legs = [
        { routeKey: 'R1', legIndex: 0, stops: ['a', 'b'], tAt: [0, 10], waitAt: [5, 5] },
        { routeKey: 'R1', legIndex: 1, stops: ['b', 'c'], tAt: [0, 10], waitAt: [5, 5] }
    ];
    const stopCoords = { a: { lat: 54.70, lon: 55.90 }, b: { lat: 54.72, lon: 55.90 }, c: { lat: 54.74, lon: 55.90 } };
    const options = buildTransferOptions({ legs, placeOfStop, stopCoords, demandOD: { A: { C: 10 } } });
    assert.equal(options['A||C'], undefined, 'two legs of the same route cannot form a transfer');
    return 'same-route legs are not chained';
});

check('transfer routing setting normalises and is off by default', () => {
    assert.deepEqual(normalizeTransferRouting(null), { enabled: false });
    assert.deepEqual(normalizeTransferRouting({ enabled: true, penaltyMin: 2 }), { enabled: true });
    assert.deepEqual(normalizeTransferRouting({ enabled: 'yes' }), { enabled: false });
    return 'disabled default, only the enable flag is kept';
});

function setupNetwork(vehicleCapacity) {
    const stop = (id, lat, lon) => ({
        id, lat, lon, name: id, population: 100, exclusivePopulation: 100,
        pois_attraction_office: 10, dataVersion: 0, isWaypoint: false
    });
    state.stopDatabase = {
        a: stop('a', 54.700, 55.900),
        b1: stop('b1', 54.720, 55.900),
        b2: stop('b2', 54.722, 55.900),
        c1: stop('c1', 54.740, 55.900),
        c2: stop('c2', 54.742, 55.900),
        d: stop('d', 54.760, 55.900)
    };
    const timetable = departures => ({
        mode: 'timetable', span: [420, 540], vehicleId: 'v1', departures,
        departureStarts: [], departureEnds: [], headwayMin: 15,
        headwayBands: [], peakBands: [], fleetSize: null
    });
    const route = (number, stops) => ({
        number, name: number, color: '0d6efd', mode: 'bus', category: 'current',
        stopRefs: stops.map((id, i) => ({ id, isEndStop: i === stops.length - 1 })),
        service: { base: timetable([420, 480, 539]), byDayType: {} }
    });
    state.operators = {
        Op: { routes: {
            R1: route('1', ['a', 'b1']),
            R2: route('2', ['b2', 'c1']),
            R3: route('3', ['c2', 'd'])
        } }
    };
    state.segmentTimes = {};
    state.trackLines = [];
    state.period = 'daily';
    state.activeDayTypeId = 'default';
    state.placeNameOverrides = {};
    state.dutyRules = null;
    state.dutyRulesByMode = null;
    state.tripPenalty = { minKm: 0.4, fullKm: 1.0 };
    state.modelConstants = { speedKmH: 18, waitTimeMin: 1.5, gravityScale: 0.01, observedTripKm: null, walkAccessKm: null };
    state.vehicleLibrary = [{ id: 'v1', name: 'Bus', mode: 'bus', seated: Math.min(10, vehicleCapacity), capacity: vehicleCapacity }];
    state.placeCache = { result: null, sig: null };
    state.allocatedCache = { sig: null, perRoute: {}, summary: null };
    const places = computePlaces();
    const placeOf = stopId => places.find(place => place.memberStopIds.includes(stopId))?.id;
    return { a: placeOf('a'), d: placeOf('d'), b: placeOf('b1'), b2: placeOf('b2') };
}

check('solver: transfers are off by default, and a two-transfer trip appears only when enabled', () => {
    const before = getTransferRoutingSettings();
    try {
        const places = setupNetwork(100);
        assert.equal(places.b, places.b2, 'b1 and b2 must share one place');
        const matrix = { [places.a]: { [places.d]: 100 } };
        setTransferRoutingEnabled(false);
        const off = computeAllAllocations(matrix, { constraints: false, skipDwell: true, ignorePeriod: true });
        assert.equal(off.transfers.enabled, false, 'transfer routing starts disabled');
        assert.equal(off.summary.totalServed, 0, 'with no direct route the trip is unserved when transfers are off');
        assert.equal(off.perRoute['Op||R1'].totalBoardings ?? 0, 0, 'no boardings when disabled');

        setTransferRoutingEnabled(true);
        const on = computeAllAllocations(matrix, { constraints: false, skipDwell: true, ignorePeriod: true });
        assert.equal(on.transfers.enabled, true, 'transfer routing is enabled');
        assert.ok(near(on.summary.totalServed, 100), `all 100 passengers are served, got ${on.summary.totalServed}`);
        assert.ok(near(on.transfers.passengers, 100), `100 transfer passengers, got ${on.transfers.passengers}`);
        assert.ok(near(on.transfers.byTransfers[2], 100), `all use two transfers, got ${JSON.stringify(on.transfers.byTransfers)}`);
        assert.ok(near(on.transfers.boardings, 300), `each passenger boards three times, got ${on.transfers.boardings}`);
        for (const key of ['Op||R1', 'Op||R2', 'Op||R3']) {
            assert.ok(near(on.perRoute[key].totalBoardingsFloat, 100), `${key} carries 100 boardings, got ${on.perRoute[key].totalBoardingsFloat}`);
        }
        return 'off: 0 served; on: 100 passengers, 300 boardings, two transfers';
    } finally {
        state.transferRouting = before;
    }
});

check('capacity: a refused transfer trip is removed from every leg and counted once', () => {
    const before = getTransferRoutingSettings();
    try {
        const places = setupNetwork(20);
        const matrix = { [places.a]: { [places.d]: 100 } };
        setTransferRoutingEnabled(true);
        const result = computeAllAllocations(matrix, { constraints: true, skipDwell: true, ignorePeriod: true });
        assert.ok(result.summary.rejected > 0, 'a 20-seat fleet cannot carry all 100 riders');
        assert.ok(near(result.summary.totalServed + result.summary.rejected, 100),
            `served + rejected must equal demand, got ${result.summary.totalServed} + ${result.summary.rejected}`);
        assert.ok(near(result.transfers.passengers, result.summary.totalServed),
            'transfer passengers are counted once in served demand');
        assert.ok(near(result.transfers.boardings, result.transfers.passengers * 3),
            'each transfer passenger boards each of the three legs once');
        assert.ok(near(result.summary.rejectedByPair[`${places.a}||${places.d}`], result.summary.rejected),
            `rejection keeps the original place pair, got ${JSON.stringify(result.summary.rejectedByPair)}`);
        for (const key of ['Op||R1', 'Op||R2', 'Op||R3']) {
            const boardings = result.perRoute[key].totalBoardingsFloat;
            assert.ok(near(boardings, result.transfers.passengers), `${key} carries one boarding per remaining passenger`);
            assert.ok(boardings <= 60 + 1e-6, `${key} must not carry more than its 60 seats, got ${boardings}`);
        }
        return '20-seat buses: capacity bound holds, rejected riders stay one original place pair';
    } finally {
        state.transferRouting = before;
    }
});

if (!process.exitCode) console.log(`  ${passed} transfer checks passed`);
