// validation.mjs — observed loads against the model, and the price of running a route.
//
//     node dev/checks/validation.mjs
//
// Standalone rather than folded into dev/checks.mjs, for the same reason the observations check is:
// 2.4.4 is a self-contained slice of pure arithmetic with no state, no DOM and no schema, so it can
// be pinned from a terminal without a page.
//
// What is pinned, in the order the feature fails:
//   1. no rows means NOT MEASURED — `ready: false` and a reason, never a matrix of zeros, because
//      zeros read as "the model agrees perfectly with nothing";
//   2. the join — one fabricated row against the model's own projection: level 3 vs 3 is exact,
//      3 vs 4 is within ±1 but not exact, 3 vs 5 is neither;
//   3. `5+` — matched only by unmet demand at that stop, never by a model level of 5, and an
//      observed 5 against a model that refused people is a miss on the exact column;
//   4. saturated/unsaturated — the bucket comes from the capacity report, so the SAME row moves
//      when the report's capacity moves and nothing else does;
//   5. a row the model cannot place (a departure it does not run) is reported unscorable, never
//      dropped, because a dropped row would leave the denominator and improve the rate;
//   6. cost — vehicle-km is the route's own length × its departures; a missing money input is
//      refused; farebox recovery is fare revenue ÷ cost;
//   7. determinism, and the observations map is not mutated.
//
// Every fixture here is an in-file test value. Nothing is written to a workspace, and no sample
// observation enters the repository.

import '../env.mjs';                 // browser globals first: state.js is imported below
import assert from 'node:assert/strict';
import { state } from '../../state.js';
import { perDepartureLoads } from '../../capacityLoads.js';
import { observationKey } from '../../observations.js';
import { buildRouteProfile } from '../../routeProfile.js';
import { validateObservations, VALIDATION_PROVENANCE, GATE_ID } from '../../loadValidation.js';
import { operatingCost } from '../../operatingCost.js';

const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        results.push({ name, ok: false, note: e.message });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
    }
}

// ── Fixtures ────────────────────────────────────────────────────────
// One vehicle with standing room (so the scale is 1..5), one leg a→b→c, one departure at 08:00
// inside a 07:00–09:00 window. capacityLoads.departureWeights() gives that single departure half the
// window's riders, so a stop demand of 2N puts N on board.
const VEHICLE = { id: 'v1', name: 'Test bus', seated: 20, capacity: 40 };
const DEPARTURE = 480;
const WINDOW = { startMin: 420, lengthMin: 120 };
const STOPS = ['a', 'b', 'c'];

function loadsFor(boardAtA) {
    return perDepartureLoads({
        legs: [{ legIndex: 0, stops: STOPS, board: { a: boardAtA }, alight: {} }],
        departures: [DEPARTURE],
        window: WINDOW,
        vehicle: VEHICLE
    });
}

// The report shape routeCapacity.buildRouteCapacity() returns, trimmed to what the comparison reads.
function reportFor(routeKey, loads, { capacityPerRun = loads.capacityPerRun, window } = {}) {
    return {
        available: true,
        routeKey,
        capacityKnown: loads.capacityKnown,
        capacityPerRun,
        service: { departuresInWindow: loads.departures.length, departuresPerDay: loads.departures.length },
        loads,
        fleet: { vehicles: 2, cycleMinutes: 46 },
        window: window || { id: 'period', label: 'Morning peak', clock: '07:00–09:00', startMin: 420, lengthMin: 120 }
    };
}

function stopNamed(loads, stopId) {
    return loads.departures[0].legs[0].stops.find(s => s.stopId === stopId);
}

// The persisted observations shape, built through the key the table is stored under.
function obsMap(rows) {
    const map = {};
    for (const row of rows) {
        const identity = {
            opKey: row.opKey || 'op',
            routeKey: row.routeKey || '39',
            legIndex: row.legIndex === undefined ? 0 : row.legIndex,
            stopId: row.stopId,
            departureMin: row.departureMin === undefined ? DEPARTURE : row.departureMin
        };
        map[observationKey(identity)] = row.passUp
            ? { level: null, passUp: true, provenance: 'observed' }
            : { level: row.level, passUp: false, provenance: 'observed' };
    }
    return map;
}

const ROUTES = { 39: { stopRefs: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } };

// One shared cell of the confusion matrix, so a test reads as the question it asks.
function cell(confusion, observed, predicted) {
    const i = confusion.observedLabels.indexOf(observed);
    const j = confusion.predictedLabels.indexOf(predicted);
    assert.ok(i >= 0, `${observed} is not an observed label`);
    assert.ok(j >= 0, `${predicted} is not a predicted label`);
    return confusion.counts[i][j];
}

function deepFreeze(value, seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const key of Object.keys(value)) deepFreeze(value[key], seen);
    return Object.freeze(value);
}

// The model's own projection for each fixture, asserted rather than assumed: every test below is
// only meaningful if the fixture really is level 3 / level 5 / saturated.
const UNSATURATED_L3 = loadsFor(36);          // 18 on board  -> level 3, below capacity
const UNSATURATED_L5 = loadsFor(70);          // 35 on board  -> level 5, nobody refused
const SATURATED = loadsFor(200);              // 40 on board  -> level 5, 60 refused at 'a'

check('the fixtures really project what the tests assume', () => {
    assert.equal(stopNamed(UNSATURATED_L3, 'a').onboard, 18);
    assert.equal(stopNamed(UNSATURATED_L3, 'a').level, 3);
    assert.equal(stopNamed(UNSATURATED_L3, 'a').unmet, 0);

    assert.equal(stopNamed(UNSATURATED_L5, 'a').onboard, 35);
    assert.equal(stopNamed(UNSATURATED_L5, 'a').level, 5);
    assert.equal(stopNamed(UNSATURATED_L5, 'a').passUp, false, 'a full bus with nobody refused is not a pass-up');

    assert.equal(stopNamed(SATURATED, 'a').onboard, 40);
    assert.equal(stopNamed(SATURATED, 'a').level, 5);
    assert.equal(stopNamed(SATURATED, 'a').unmet, 60);
    assert.equal(stopNamed(SATURATED, 'a').passUp, true);
    return 'level 3 unsaturated, level 5 unsaturated, level 5 + 60 refused';
});

check('no observations is NOT a result: ready:false with a reason and no matrix', () => {
    const empty = validateObservations({ observations: {}, routes: ROUTES, capacityReports: { 39: reportFor('39', UNSATURATED_L3) } });
    assert.equal(empty.ready, false);
    assert.ok(typeof empty.reason === 'string' && empty.reason.length > 20, empty.reason);
    assert.ok(!('confusion' in empty), 'an empty table must not produce a matrix — zeros would read as perfect agreement');
    assert.equal(empty.provenance, VALIDATION_PROVENANCE);
    assert.equal(empty.gate.passed, false);
    assert.equal(empty.coverage.count, 0);

    // Absent input is the same answer, and so is a table whose only rows cannot be read.
    assert.equal(validateObservations().ready, false);
    assert.equal(validateObservations({ observations: { 'garbage-key': { level: 3 } } }).ready, false);
    return empty.reason.slice(0, 48) + '…';
});

check('a fabricated row: predicted 3 vs observed 3 is exact, and it is an unsaturated row', () => {
    const report = validateObservations({
        observations: obsMap([{ stopId: 'a', level: 3 }]),
        routes: ROUTES,
        capacityReports: { 39: reportFor('39', UNSATURATED_L3) }
    });
    assert.equal(report.ready, true);
    assert.equal(report.provenance, VALIDATION_PROVENANCE);
    assert.equal(report.agreement.scored, 1);
    assert.equal(report.agreement.exact, 1);
    assert.equal(report.agreement.withinOne, 1);
    assert.equal(report.agreement.exactRate, 1);
    assert.equal(cell(report.confusion, 3, 3), 1);
    assert.equal(report.confusion.predictedTotals[report.confusion.predictedLabels.indexOf(3)], 1,
        'the model projected exactly one level, and it was 3');

    // The bucket comes from the report's capacity (18 on board against 40 places).
    assert.equal(report.split.unsaturated.scored, 1);
    assert.equal(report.split.unsaturated.exact, 1);
    assert.equal(report.split.saturated.scored, 0);
    assert.equal(report.routes.length, 1);
    assert.equal(report.routes[0].routeKey, '39');
    assert.equal(report.routes[0].exactRate, 1);
    assert.equal(report.unscorable.length, 0);
    return '1 scored, 1 exact, 1 within ±1, unsaturated';
});

check('predicted 3 vs observed 4 is within ±1 but not exact; 3 vs 5 is neither', () => {
    const near = validateObservations({
        observations: obsMap([{ stopId: 'a', level: 4 }]),
        routes: ROUTES,
        capacityReports: { 39: reportFor('39', UNSATURATED_L3) }
    });
    assert.equal(near.agreement.scored, 1);
    assert.equal(near.agreement.exact, 0);
    assert.equal(near.agreement.withinOne, 1);
    assert.equal(near.agreement.exactRate, 0);
    assert.equal(cell(near.confusion, 4, 3), 1);
    assert.equal(near.split.unsaturated.exactShortfall, 1,
        'a miss below capacity is a shortfall against the exact match that is required there');

    const far = validateObservations({
        observations: obsMap([{ stopId: 'a', level: 5 }]),
        routes: ROUTES,
        capacityReports: { 39: reportFor('39', UNSATURATED_L3) }
    });
    assert.equal(far.agreement.exact, 0);
    assert.equal(far.agreement.withinOne, 0, 'a two-level gap is not a near miss');
    assert.equal(cell(far.confusion, 5, 3), 1);
    return '4 within ±1, 5 outside it';
});

check('5+ matches only unmet demand at that stop, and is never scored as level 5', () => {
    const satReport = reportFor('39', SATURATED);
    const matched = validateObservations({
        observations: obsMap([{ stopId: 'a', passUp: true }]),
        routes: ROUTES,
        capacityReports: { 39: satReport }
    });
    assert.equal(cell(matched.confusion, '5+', '5+'), 1);
    assert.equal(matched.agreement.exact, 1);
    assert.equal(matched.passUp.observed, 1);
    assert.equal(matched.passUp.matched, 1);
    assert.equal(matched.passUp.missed, 0);
    assert.equal(matched.split.saturated.scored, 1, 'the model reached capacity, so this is a saturated row');

    // The model says level 5 — a full bus with nobody left behind. That is NOT a 5+.
    const miss = validateObservations({
        observations: obsMap([{ stopId: 'a', passUp: true }]),
        routes: ROUTES,
        capacityReports: { 39: reportFor('39', UNSATURATED_L5) }
    });
    assert.equal(miss.agreement.exact, 0, 'a model level of 5 without a pass-up must not satisfy 5+');
    assert.equal(cell(miss.confusion, '5+', 5), 1, 'the observed 5+ lands against the model level 5, which is a miss');
    assert.equal(miss.passUp.missed, 1);
    assert.equal(miss.passUp.misses[0].stopId, 'a');
    assert.equal(miss.passUp.misses[0].modelLevel, 5);
    assert.equal(miss.passUp.misses[0].modelUnmet, 0);

    // The reverse, and the tolerance's one concession: observed 5 where the model refused people is
    // a miss on the exact column, and a near miss because 5+ sits one step beyond 5.
    const observedFive = validateObservations({
        observations: obsMap([{ stopId: 'a', level: 5 }]),
        routes: ROUTES,
        capacityReports: { 39: satReport }
    });
    assert.equal(observedFive.agreement.exact, 0);
    assert.equal(observedFive.agreement.withinOne, 1);
    assert.equal(cell(observedFive.confusion, 5, '5+'), 1);
    assert.equal(observedFive.passUp.modelOnly, 1, 'the model refused where the department saw nobody refused');

    // A 5+ row is never counted as a level-5 observation in the matrix.
    assert.equal(cell(matched.confusion, 5, 5), 0);
    return '5+ vs unmet: match; 5+ vs level 5: miss; observed 5 vs refusals: exact miss, ±1 hit';
});

check('the saturated/unsaturated split is read from the capacity report, not from the row', () => {
    const observations = obsMap([{ stopId: 'a', level: 3 }]);
    const bigBus = validateObservations({ observations, routes: ROUTES, capacityReports: { 39: reportFor('39', UNSATURATED_L3, { capacityPerRun: 40 }) } });
    const smallBus = validateObservations({ observations, routes: ROUTES, capacityReports: { 39: reportFor('39', UNSATURATED_L3, { capacityPerRun: 10 }) } });

    assert.equal(bigBus.split.unsaturated.scored, 1);
    assert.equal(bigBus.split.saturated.scored, 0);
    // The same row, the same projection, a smaller bus: only the report changed.
    assert.equal(smallBus.split.saturated.scored, 1);
    assert.equal(smallBus.split.unsaturated.scored, 0);
    assert.equal(smallBus.agreement.exact, 1, 'the level agreement did not change, only the bucket');
    assert.equal(bigBus.split.unsaturated.required, 'exact');
    assert.equal(bigBus.split.saturated.required, null);
    return 'capacity 40 → unsaturated, capacity 10 → saturated, same row';
});

check('a row the model cannot place is reported unscorable, never dropped', () => {
    const report = validateObservations({
        observations: obsMap([{ stopId: 'a', level: 3, departureMin: 481 }]),
        routes: ROUTES,
        capacityReports: { 39: reportFor('39', UNSATURATED_L3) }
    });
    assert.equal(report.ready, true);
    assert.equal(report.coverage.count, 1, 'the row is still in the table');
    assert.equal(report.coverage.scorable, 0);
    assert.equal(report.coverage.unscorable, 1);
    assert.equal(report.agreement.scored, 0);
    assert.equal(report.agreement.exactRate, null, 'no scored rows is "not measured", never a perfect rate');
    assert.equal(report.unscorable[0].stopId, 'a');
    assert.ok(report.unscorable[0].reason.includes('08:01'), report.unscorable[0].reason);

    // A route with no report at all is unscorable for the same reason: no projection, no comparison.
    const noReport = validateObservations({ observations: obsMap([{ stopId: 'a', level: 3 }]), routes: ROUTES });
    assert.equal(noReport.agreement.scored, 0);
    assert.ok(noReport.unscorable[0].reason.includes('no capacity report'), noReport.unscorable[0].reason);
    return '08:01 is not a departure the model runs';
});

check('agreement is reported overall and per route', () => {
    const report = validateObservations({
        observations: obsMap([
            { routeKey: '39', stopId: 'a', level: 3 },
            { routeKey: '40', stopId: 'a', level: 3 },
            { routeKey: '40', stopId: 'b', level: 4 }
        ]),
        routes: { 39: ROUTES[39], 40: ROUTES[39] },
        capacityReports: { 39: reportFor('39', UNSATURATED_L3), 40: reportFor('40', UNSATURATED_L3) }
    });
    assert.equal(report.agreement.scored, 3);
    assert.equal(report.agreement.exact, 2);
    assert.equal(report.agreement.withinOne, 3);
    assert.equal(report.routes.length, 2);
    assert.deepEqual(report.routes.map(r => r.routeKey), ['39', '40'], 'the per-route table is sorted');

    const route40 = report.routes.find(r => r.routeKey === '40');
    assert.equal(route40.scored, 2);
    assert.equal(route40.exact, 1);
    assert.equal(route40.withinOne, 2);
    assert.equal(route40.exactRate, 0.5);
    assert.equal(cell(route40.confusion, 3, 3), 1);
    assert.equal(cell(route40.confusion, 4, 3), 1);
    return '39: 1/1 exact; 40: 1/2 exact, 2/2 within ±1';
});

check('saturated routes: unmeasured unless the department supplies its list', () => {
    const observations = obsMap([{ stopId: 'a', passUp: true }]);
    const capacityReports = { 39: reportFor('39', SATURATED) };

    const unmeasured = validateObservations({ observations, routes: ROUTES, capacityReports });
    assert.equal(unmeasured.saturatedRoutes.status, 'unmeasured');
    assert.ok(unmeasured.saturatedRoutes.note.includes('not supplied'), unmeasured.saturatedRoutes.note);

    const measured = validateObservations({ observations, routes: ROUTES, capacityReports, departmentSaturatedRoutes: ['39', '41'] });
    assert.equal(measured.saturatedRoutes.status, 'measured');
    assert.deepEqual(measured.saturatedRoutes.model, ['39']);
    assert.deepEqual(measured.saturatedRoutes.department, ['39', '41']);
    assert.deepEqual(measured.saturatedRoutes.agree, ['39']);
    assert.deepEqual(measured.saturatedRoutes.departmentOnly, ['41'], 'the department knows 41 saturates and the model is quiet about it');
    assert.deepEqual(measured.saturatedRoutes.modelOnly, []);
    assert.deepEqual(measured.saturatedRoutes.unmeasured, ['41'], 'no capacity report for 41, so nothing was compared');

    const disagreeing = validateObservations({ observations, routes: ROUTES, capacityReports, departmentSaturatedRoutes: [] });
    assert.deepEqual(disagreeing.saturatedRoutes.modelOnly, ['39'], 'the model saturates a route the department does not list');
    return 'unmeasured → measured: 1 agree, 1 department-only, 1 unmeasured';
});

check('the gate is NOT passed, and every figure says it is uncalibrated', () => {
    const report = validateObservations({
        observations: obsMap([{ stopId: 'a', level: 3 }]),
        routes: ROUTES,
        capacityReports: { 39: reportFor('39', UNSATURATED_L3) }
    });
    assert.equal(report.gate.passed, false, 'agreement over uncalibrated rows is never a pass');
    assert.equal(report.gate.status, 'not passed');
    assert.equal(report.gate.id, GATE_ID);
    assert.ok(report.gate.blocking.length >= 1);
    const calibration = report.gate.criteria.find(c => c.id === 'calibration');
    assert.equal(calibration.state, 'not met', 'no calibration exists, so the gate cannot close');
    assert.ok(report.gate.blocking.includes(calibration.detail),
        'the calibration criterion must be among the blockers: ' + JSON.stringify(report.gate.blocking));
    // A criterion that has been met does not remove the others, and one that has not been met
    // cannot be hidden by a criterion that has.
    assert.equal(report.gate.criteria.find(c => c.id === 'observed-rows').state, 'met');
    assert.equal(report.gate.criteria.find(c => c.id === 'saturated-routes').state, 'not met');

    for (const key of ['confusion', 'agreement', 'split', 'passUp', 'saturatedRoutes']) {
        assert.equal(report[key].provenance, VALIDATION_PROVENANCE, `${key} must carry its provenance`);
    }
    for (const section of ['unsaturated', 'saturated', 'unmeasured']) {
        assert.equal(report.split[section].provenance, VALIDATION_PROVENANCE, `split.${section} must carry its provenance`);
    }
    for (const route of report.routes) {
        assert.equal(route.provenance, VALIDATION_PROVENANCE, 'every per-route figure too');
    }
    // A perfect unsaturated rate still does not pass the gate: one row is not a calibration.
    assert.equal(report.split.unsaturated.exactRate, 1);
    assert.equal(report.gate.passed, false);
    return `${report.gate.blocking.length} blockers, none of them flipped by the numbers`;
});

check('deterministic, and the observations map is never mutated', () => {
    const observations = deepFreeze(obsMap([
        { routeKey: '40', stopId: 'b', level: 4 },
        { routeKey: '39', stopId: 'a', passUp: true },
        { routeKey: '39', stopId: 'b', level: 5 }
    ]));
    const before = JSON.stringify(observations);
    const capacityReports = deepFreeze({ 39: reportFor('39', SATURATED), 40: reportFor('40', UNSATURATED_L3) });
    const routes = deepFreeze({ 39: ROUTES[39], 40: ROUTES[39] });
    const ask = () => validateObservations({ observations, capacityReports, routes, departmentSaturatedRoutes: ['39'] });

    const first = ask();
    const second = ask();
    assert.equal(JSON.stringify(first), JSON.stringify(second), 'the same table must give the same report');
    assert.equal(JSON.stringify(observations), before, 'the caller\'s table must come back untouched');
    assert.equal(first.agreement.scored, 3);
    return 'two identical reports, input unchanged';
});

check('cost: vehicle-km is the route\'s own length × its departures', () => {
    const saved = state.stopDatabase;
    try {
        // Two stops 0.01° of latitude apart. One hundredth of a degree of latitude is about 1.11 km
        // anywhere on earth, so the expected length is a real-world fact and not a copy of the
        // model's own arithmetic.
        state.stopDatabase = {
            s1: { id: 's1', name: 'First', lat: 54.7388, lon: 55.9721 },
            s2: { id: 's2', name: 'Second', lat: 54.7488, lon: 55.9721 }
        };
        const route = {
            stopRefs: [{ id: 's1' }, { id: 's2' }],
            service: { base: { mode: 'headway', headwayMin: 30, span: [360, 480], vehicleId: null } }
        };
        const profile = buildRouteProfile(route);
        assert.ok(profile.path.totalKm > 1.10 && profile.path.totalKm < 1.14,
            `0.01° of latitude is about 1.11 km, got ${profile.path.totalKm}`);

        const capacityReport = {
            available: true,
            routeKey: 'c1',
            capacityKnown: true,
            capacityPerRun: 80,
            service: { departuresInWindow: 4, departuresPerDay: 4 },
            loads: { totals: { boarded: 240 } },
            fleet: { vehicles: 2, cycleMinutes: 46 },
            window: { id: 'daily', label: 'Whole day', clock: '06:00–08:00' }
        };
        const result = operatingCost({ route, capacityReport, costPerVehicleKm: 95, farePerPassenger: 30 });
        assert.equal(result.ok, true, result.reason);

        assert.equal(result.distance.km, profile.path.totalKm, 'the distance is the profile\'s own figure, not a second one');
        assert.equal(result.service.departuresPerDay, 4);
        assert.equal(result.vehicleKm, result.distance.km * 4, 'vehicle-km = route length × departures');
        assert.ok(Math.abs(result.vehicleKm - 4 * 1.1119) < 0.2, `expected about 4.45 vehicle-km, got ${result.vehicleKm}`);
        assert.equal(result.vehicles.needed, 2, 'the vehicles needed come from the capacity report');
        assert.equal(result.passengers.count, 240);
        assert.deepEqual(result.warnings, [], 'a whole-day report mixes nothing');
        // This fixture carries no vehicle: CASK has no denominator, so it is null — never 0.
        assert.equal(result.cask, null, 'no vehicle total in the report → no CASK');
        assert.equal(result.capacityKm, null);
        assert.equal(result.capacity.places, null);
        return `${result.distance.km.toFixed(3)} km × 4 departures = ${result.vehicleKm.toFixed(3)} vehicle-km`;
    } finally {
        state.stopDatabase = saved;
    }
});

check('cost: the money inputs are required, echoed, and none is guessed', () => {
    const saved = state.stopDatabase;
    try {
        state.stopDatabase = {
            s1: { id: 's1', name: 'First', lat: 54.7388, lon: 55.9721 },
            s2: { id: 's2', name: 'Second', lat: 54.7488, lon: 55.9721 }
        };
        const route = { stopRefs: [{ id: 's1' }, { id: 's2' }], service: { base: { mode: 'headway', headwayMin: 30, span: [360, 480] } } };
        const capacityReport = {
            available: true, routeKey: 'c1', capacityKnown: true, capacityPerRun: 80,
            service: { departuresInWindow: 4, departuresPerDay: 4 },
            loads: { totals: { boarded: 240 } },
            fleet: { vehicles: 2, cycleMinutes: 46 },
            window: { id: 'daily', label: 'Whole day', clock: '06:00–08:00' }
        };

        const noRate = operatingCost({ route, capacityReport, farePerPassenger: 30 });
        assert.equal(noRate.ok, false);
        assert.ok(/cost per vehicle-km is required/.test(noRate.reason), noRate.reason);

        const zeroRate = operatingCost({ route, capacityReport, costPerVehicleKm: 0, farePerPassenger: 30 });
        assert.equal(zeroRate.ok, false, 'a zero cost per vehicle-km is a missing input, not free operation');

        const blankRate = operatingCost({ route, capacityReport, costPerVehicleKm: '', farePerPassenger: 30 });
        assert.equal(blankRate.ok, false, 'an empty box is not a rate');

        const noFare = operatingCost({ route, capacityReport, costPerVehicleKm: 95 });
        assert.equal(noFare.ok, false);
        assert.ok(/fare per passenger is required/.test(noFare.reason), noFare.reason);

        const negativeFare = operatingCost({ route, capacityReport, costPerVehicleKm: 95, farePerPassenger: -1 });
        assert.equal(negativeFare.ok, false);

        const noPassengers = operatingCost({
            route, costPerVehicleKm: 95, farePerPassenger: 30,
            capacityReport: { ...capacityReport, loads: { totals: {} } }
        });
        assert.equal(noPassengers.ok, false);
        assert.ok(/passengers/.test(noPassengers.reason), noPassengers.reason);

        const paid = operatingCost({ route, capacityReport, costPerVehicleKm: 95, farePerPassenger: 30 });
        assert.equal(paid.inputs.costPerVehicleKm, 95);
        assert.equal(paid.inputs.farePerPassenger, 30);

        // A free service is a legal fare: recovery is 0, not a refusal and not a division by nothing.
        const free = operatingCost({ route, capacityReport, costPerVehicleKm: 95, farePerPassenger: 0 });
        assert.equal(free.ok, true, free.reason);
        assert.equal(free.fareRevenue, 0);
        assert.equal(free.fareboxRecovery, 0);
        return 'no rate / zero rate / blank rate / no fare / negative fare / no passengers all refused; 0 fare allowed';
    } finally {
        state.stopDatabase = saved;
    }
});

check('cost: farebox recovery is fare × passengers ÷ cost, and the per-passenger figures follow', () => {
    const saved = state.stopDatabase;
    try {
        state.stopDatabase = {
            s1: { id: 's1', name: 'First', lat: 54.7388, lon: 55.9721 },
            s2: { id: 's2', name: 'Second', lat: 54.7488, lon: 55.9721 }
        };
        const route = { stopRefs: [{ id: 's1' }, { id: 's2' }], service: { base: { mode: 'headway', headwayMin: 30, span: [360, 480] } } };
        const capacityReport = {
            available: true, routeKey: 'c1', capacityKnown: true, capacityPerRun: 80,
            service: { departuresInWindow: 4, departuresPerDay: 4 },
            loads: { totals: { boarded: 240 } },
            fleet: { vehicles: 2, cycleMinutes: 46 },
            window: { id: 'daily', label: 'Whole day', clock: '06:00–08:00' }
        };
        const result = operatingCost({ route, capacityReport, costPerVehicleKm: 95, farePerPassenger: 30 });

        assert.equal(result.cost, result.vehicleKm * 95);
        assert.equal(result.fareRevenue, 30 * 240);
        assert.equal(result.fareboxRecovery, (30 * 240) / result.cost, 'farebox recovery = fare × passengers ÷ cost');
        assert.equal(result.costPerCarriedPassenger, result.cost / 240);
        assert.equal(result.subsidyPerPassenger, result.costPerCarriedPassenger - 30);
        assert.ok(result.subsidyPerPassenger < 0, 'this fixture recovers more than it costs: a surplus, stated as a negative subsidy');
        assert.equal(result.passengers.scope, 'day');

        // CASK: the day's cost over the places on the road — total places (seated + standing) ×
        // vehicle-km. With 80 places and a ₽95 vehicle-km rate it is exactly 95 ÷ 80.
        const withVehicle = operatingCost({
            route, costPerVehicleKm: 95, farePerPassenger: 30,
            capacityReport: { ...capacityReport, vehicle: { seated: 30, standing: 50, total: 80, name: 'City bus' } }
        });
        assert.equal(withVehicle.ok, true, withVehicle.reason);
        assert.equal(withVehicle.capacityKm, 80 * withVehicle.vehicleKm, 'capacity-km = total places × vehicle-km');
        assert.equal(withVehicle.cask, withVehicle.cost / withVehicle.capacityKm);
        assert.ok(Math.abs(withVehicle.cask - 95 / 80) < 1e-12, `one vehicle-km at ₽95 over 80 places, got ${withVehicle.cask}`);
        assert.deepEqual(
            { places: withVehicle.capacity.places, vehicleName: withVehicle.capacity.vehicleName },
            { places: 80, vehicleName: 'City bus' });
        assert.ok(/vehicle\.total/.test(withVehicle.capacity.source), withVehicle.capacity.source);
        // A zero-place vehicle is no denominator either.
        const noPlaces = operatingCost({
            route, costPerVehicleKm: 95, farePerPassenger: 30,
            capacityReport: { ...capacityReport, vehicle: { seated: 0, standing: 0, total: 0, name: 'None' } }
        });
        assert.equal(noPlaces.cask, null, 'total 0 → CASK null, never a division by nothing');

        // A period report is not silently scaled to a day: the passengers are that window's and the
        // result says so instead of inventing the rest of the day.
        const period = operatingCost({
            route, costPerVehicleKm: 95, farePerPassenger: 30,
            capacityReport: {
                ...capacityReport,
                service: { departuresInWindow: 1, departuresPerDay: 4 },
                window: { id: 'period', label: 'Morning peak', clock: '07:00–10:00' }
            }
        });
        assert.equal(period.passengers.scope, 'window');
        assert.equal(period.warnings.length, 1, JSON.stringify(period.warnings));
        assert.ok(period.warnings[0].includes('Morning peak'), period.warnings[0]);

        // No departure count in the report: the route's own service expands to the same list.
        const fallback = operatingCost({
            route, costPerVehicleKm: 95, farePerPassenger: 30,
            capacityReport: { ...capacityReport, service: {} }
        });
        assert.equal(fallback.ok, true, fallback.reason);
        assert.equal(fallback.service.departuresPerDay, 4);
        assert.equal(fallback.service.source, 'serviceSchedule.expandDepartures (the route\'s own service)');
        assert.equal(fallback.vehicleKm, result.vehicleKm, 'the fallback must find the same four departures');

        // Deterministic: the same inputs give the same figures.
        assert.equal(JSON.stringify(operatingCost({ route, capacityReport, costPerVehicleKm: 95, farePerPassenger: 30 })), JSON.stringify(result));
        return `cost ${result.cost.toFixed(2)}, recovery ${result.fareboxRecovery.toFixed(3)}, subsidy ${result.subsidyPerPassenger.toFixed(2)}, cask ${(95 / 80).toFixed(4)} at 80 places, null without a vehicle`;
    } finally {
        state.stopDatabase = saved;
    }
});

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
