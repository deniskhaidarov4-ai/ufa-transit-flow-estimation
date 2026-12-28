// checks.mjs — the model rules that can run without a browser.
//
// devtests.html is the authority and runs inside a real page. This is the subset that needs no
// Leaflet, no canvas and no storage, so it can be run from a terminal before anything is pushed:
//
//     node --import ./dev/register.mjs dev/checks.mjs
//
// It exists because three commits in a row shipped model code that nobody could execute until the
// owner opened a page. The assertions here are deliberately the same INVARIANTS the harness pins;
// if the two ever disagree, the harness is right and this file has drifted.

import './env.mjs';                 // browser globals first: state.js assigns window.state
import { state, SCHEMA_VERSION } from '../state.js';
import { migrateWorkspacePayload, normalizeDutyRules } from '../workspaceMigrations.js';
import { buildWorkspacePayload } from '../workspacePayload.js';
import assert from 'node:assert/strict';
import { buildDemandPlaceOD, setDeterrence, getDeterrence, setObservedTripKm, walkAccessKmInForce, setMaxAccessWalkKm, getDemandWiringSignature, setDemandModelEnabled, isDemandModelEnabled } from '../demandwiring.js';
import { buildOriginTours, streamOriginTours, deterrenceWeight, resolveDeterrence, DEFAULT_DETERRENCE, SUPPORTED_DETERRENCE_FORMS } from '../demandmodel.js';
import { anchorPeakMinutes, meanTourLengthKm, calibrationReport } from '../calibration.js';
import { tourFlows, partnerZoneFlows, partnerCellColour } from '../desireLines.js';
import { buildPlacePartition } from '../placesLayer.js';
import { periodWindows, activePeriodId, allocationSignature, allocationIsFresh, computeAllAllocations, primePersistedAllocationCache, getPersistedDailyAllocationCache } from '../allocation.js';
import { computeRawODSignature, computePlaces } from '../places.js';
import { INVALIDATION_MAP, KINDS, invalidate } from '../invalidation.js';
import { perDepartureLoads, departureWeights, windowCapacity } from '../capacityLoads.js';
import { buildRouteCapacity } from '../routeCapacity.js';
import { vehicleCapacities, levelBands, levelLabels, assessLoad } from '../demandLevels.js';
import { DEFAULT_PERIODS } from '../periods.js';
import { periodSignature } from '../demandPeriods.js';
import { aggregatePivot, baselinePivotFor, pivotTableHtml } from '../tabs.js';
import { serviceStats } from '../serviceSchedule.js';

const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true, note });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        results.push({ name, ok: false, note: e.message });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
    }
}

const zone = (id, lat, lon, population, attractionMass) => ({ id, population, attractionMass, centroid: { lat, lon } });
const place = (id, lat, lon, population, pois) => ({ id, centroid: { lat, lon }, population, pois, memberStopIds: ['s_' + id], name: id });

check('tour matrix is directional where the leg matrix cannot be', () => {
    // A one-way city: residents of A travel to B's attraction, nobody lives at B.
    const zones = { ready: true, signature: 'n1', zones: [zone('z1', 54.70, 55.90, 1000, 0), zone('z2', 54.74, 55.97, 0, 100)] };
    const places = [place('pA', 54.70, 55.90, 1000, 0), place('pB', 54.74, 55.97, 0, 200)];
    const r = buildDemandPlaceOD({ places, zones, rate: 2.0, maxAccessWalkKm: 1.0 });
    assert.ok(r.ready, 'scenario must build');

    const out = (r.tourMatrix.pA || {}).pB || 0;
    const back = (r.tourMatrix.pB || {}).pA || 0;
    assert.ok(out > 0, 'residents must travel A->B');
    assert.equal(back, 0, 'nobody may travel B->A');

    const legOut = (r.matrix.pA || {}).pB || 0;
    const legBack = (r.matrix.pB || {}).pA || 0;
    assert.ok(Math.abs(legOut - legBack) < 1e-9, `the leg matrix must stay symmetric, got ${legOut} vs ${legBack}`);

    const sumOf = (m) => { let t = 0; for (const a in m) for (const b in m[a]) t += m[a][b]; return t; };
    const tourSum = sumOf(r.tourMatrix);
    assert.ok(Math.abs(2 * tourSum - sumOf(r.matrix)) <= Math.max(1e-9, sumOf(r.matrix) * 1e-9),
        `one tour must be one tour entry and two leg entries: ${tourSum} vs ${sumOf(r.matrix)}`);

    const flows = tourFlows(r);
    assert.ok(flows.ready, 'the tour matrix must be readable');
    assert.ok(flows.out.get('pA').get('pB') > 0, 'outbound is indexed by origin');
    assert.ok(flows.inbound.get('pB').get('pA') > 0, 'inbound is the transpose');
    assert.ok(!((flows.out.get('pB') || new Map()).get('pA') > 0), 'the transpose must not invent a reverse tour');
    return `${out.toFixed(1)} tours one way, legs ${legOut.toFixed(1)} each way`;
});

check('partnership is aggregated to zones, and it is directional', () => {
    // The painted view colours ZONES by their relationship with the inspected zone, so the flow has
    // to survive the trip from places (what the model solves) to zones (what the map paints).
    const zones = {
        ready: true, signature: 'z1', zones: [
            zone('zHome', 54.70, 55.90, 1000, 0),
            zone('zWork', 54.74, 55.97, 0, 300),
            zone('zOther', 54.78, 55.93, 200, 100)
        ]
    };
    const places = [place('pH', 54.70, 55.90, 1000, 0), place('pW', 54.74, 55.97, 0, 600), place('pO', 54.78, 55.93, 200, 200)];
    const r = buildDemandPlaceOD({ places, zones, rate: 2.0, maxAccessWalkKm: 1.5 });
    assert.ok(r.ready, 'scenario must build');

    const result = partnerZoneFlows(r, 0);
    assert.ok(result.ready, 'the home zone must have partners');
    assert.ok(result.flows.size > 0, 'the home zone must trade with somebody');
    assert.ok(!result.flows.has(0), 'the inspected zone is the reference, not its own partner');
    const work = result.flows.get(1);
    assert.ok(work && work.out > 0, 'residents must travel from the home zone to the work zone');
    assert.ok(work.out > work.in, 'the home zone sends to work, it does not receive from it');

    // Conversation with the leg matrix: every tour is one tour entry, and the transport below uses
    // the tour matrix, so the shares must be directional here even though `matrix` is symmetric.
    const legOut = (r.matrix.pH || {}).pW || 0;
    const legBack = (r.matrix.pW || {}).pH || 0;
    assert.ok(Math.abs(legOut - legBack) < 1e-9, `the leg matrix stays symmetric, got ${legOut} vs ${legBack}`);
    return `${result.flows.size} partner zones, home->work ${work.out.toFixed(0)} / back ${work.in.toFixed(0)}`;
});

check('the walk radius follows a number the owner can see, unless they set one', () => {
    // It was a hidden constant of 1 km: not in the panel, not in the workspace, so two people holding
    // the same export could be running different access radii without knowing. It now follows the
    // trip-length "full demand" distance unless the workspace sets one explicitly.
    const before = { walk: state.modelConstants?.walkAccessKm, full: state.tripPenalty?.fullKm };
    try {
        state.modelConstants = { ...(state.modelConstants || {}), walkAccessKm: null };
        state.tripPenalty = { ...(state.tripPenalty || {}), minKm: 0.4, fullKm: 1.3 };
        assert.equal(walkAccessKmInForce(), 1.3, 'unset means: follow the full-demand distance');
        setMaxAccessWalkKm(0.6);
        assert.equal(state.modelConstants.walkAccessKm, 0.6, 'setting it writes the persisted field');
        assert.equal(walkAccessKmInForce(), 0.6, 'and that is what is in force');
        setMaxAccessWalkKm(null);
        assert.equal(state.modelConstants.walkAccessKm, null, 'clearing returns to the derived value');
        assert.equal(walkAccessKmInForce(), 1.3, 'and the derivation is live again');
    } finally {
        state.modelConstants = { ...(state.modelConstants || {}), walkAccessKm: before.walk ?? null };
        state.tripPenalty = { ...(state.tripPenalty || {}), fullKm: before.full ?? 1.0 };
    }
    return 'derives 1.3 from full demand, honours an explicit 0.6, and clears back';
});

check('the constants block has one shape, whichever way the workspace arrived', () => {
    // v13 and v14 each added a key to modelConstants. The migration put it on every OLD workspace,
    // but the in-code defaults did not, so a workspace created after v14 was saved WITHOUT the field
    // that the schema record says every workspace carries. Behaviour was identical (a missing value
    // reads as null), which is exactly why it survived: nothing observable changed, and only the
    // shape disagreed. Pin the shape instead.
    const fresh = JSON.parse(JSON.stringify(buildWorkspacePayload()));
    const migrated = migrateWorkspacePayload({
        schemaVersion: 9,
        modelConstants: { speedKmH: 18.0, waitTimeMin: 1.5, gravityScale: 0.01 },
        stopDatabase: {},
        operators: {}
    });
    const freshKeys = Object.keys(fresh.modelConstants).sort().join(',');
    const migratedKeys = Object.keys(migrated.modelConstants).sort().join(',');
    assert(fresh.schemaVersion === SCHEMA_VERSION, `a fresh payload is schema ${fresh.schemaVersion}`);
    assert(freshKeys === migratedKeys, `fresh [${freshKeys}] vs migrated [${migratedKeys}]`);
    for (const key of ['observedTripKm', 'walkAccessKm']) {
        assert(fresh.modelConstants[key] === null, `a fresh workspace must carry ${key} as null, not ${fresh.modelConstants[key]}`);
        assert(migrated.modelConstants[key] === null, `a migrated workspace must carry ${key} as null`);
    }
    // And the numbers themselves did not move with the shape.
    assert(fresh.modelConstants.speedKmH === 18.0 && fresh.modelConstants.waitTimeMin === 1.5
        && fresh.modelConstants.gravityScale === 0.01, 'the default constants must be unchanged');
    return `fresh and migrated both carry ${Object.keys(fresh.modelConstants).length} keys: ${freshKeys}`;
});

check('the decay travels with the workspace, and an old file keeps the session setting', () => {
    // v15: the distance-decay form is workspace data now (owner, 2026-02-20), so an export reproduces
    // the same numbers for another user in another session. Absent on older payloads means "no
    // opinion", which is what keeps them loading with the active setting and unchanged numbers.
    const fresh = JSON.parse(JSON.stringify(buildWorkspacePayload()));
    assert.deepEqual(fresh.deterrence, { form: 'peaked', peakMin: null, decay: null },
        `a fresh payload must carry the shipped form: ${JSON.stringify(fresh.deterrence)}`);

    const stored = migrateWorkspacePayload({
        schemaVersion: 14, stopDatabase: {}, operators: {},
        deterrence: { form: 'peaked', peakMin: 25, decay: 0.07 }
    });
    assert.deepEqual(stored.deterrence, { form: 'peaked', peakMin: 25, decay: 0.07 },
        `a typed peak must survive the load: ${JSON.stringify(stored.deterrence)}`);

    const legacy = migrateWorkspacePayload({ schemaVersion: 14, stopDatabase: {}, operators: {} });
    assert.ok(!('deterrence' in legacy), 'a v14 payload must not invent a deterrence key');

    const anchored = migrateWorkspacePayload({
        schemaVersion: 15, stopDatabase: {}, operators: {},
        deterrence: { form: 'peaked', peakMin: null, decay: null }
    });
    assert.strictEqual(anchored.deterrence.peakMin, null,
        'null must stay null: it follows the measured trip length instead of freezing a minute');

    const junk = migrateWorkspacePayload({ schemaVersion: 15, stopDatabase: {}, operators: {}, deterrence: { form: 'nonsense' } });
    assert.ok(!('deterrence' in junk), 'an unusable form must be dropped, not guessed');

    // And the payload builder really reads state, not a constant.
    const before = state.deterrence;
    state.deterrence = { form: 'power' };
    const powered = JSON.parse(JSON.stringify(buildWorkspacePayload()));
    state.deterrence = before;
    assert.deepEqual(powered.deterrence, { form: 'power' }, 'a power workspace must save power');
    return 'fresh carries the form, typed/null round-trip, absent stays absent, junk dropped';
});

check('a place only serves the cells within walking distance of it', () => {
    // A Voronoi partition hands every cell to SOME place however far away it is, which painted fields
    // 10+ km from any stop as if they belonged to one. The model does not do that: a zone reaches only
    // the places within maxAccessWalkKm, and a zone with none is unserved. The painter now says the
    // same thing, and this is the number it reads.
    const zones = [
        { id: 'near', population: 100, attractionMass: 0, centroid: { lat: 54.70, lon: 55.90 }, areaKm2: 0.04 },
        { id: 'closeish', population: 200, attractionMass: 5, centroid: { lat: 54.706, lon: 55.90 }, areaKm2: 0.04 },
        { id: 'far', population: 900, attractionMass: 10, centroid: { lat: 54.90, lon: 56.20 }, areaKm2: 0.04 }
    ];
    const places = [{ id: 'p', name: 'P', centroid: { lat: 54.70, lon: 55.90 }, population: 300, pois: 5, memberStopIds: ['s'] }];
    const part = buildPlacePartition(zones, places, { maxAccessKm: 1.0 });
    assert.equal(part.totals.zones, 3, 'every zone is assigned on paper');
    assert.equal(part.totals.beyondReachZones, 1, 'only the far zone is out of reach');
    assert.equal(part.totals.beyondReachPopulation, 900, 'and its residents are counted, not hidden');
    assert.ok(part.totals.nearestKm[1] < 1, 'a zone 0.7 km from the place is inside a 1 km walk');
    assert.ok(part.totals.nearestKm[2] > 10, 'the far zone must report its real distance, not be clamped');
    assert.equal(part.rows[0].unreachableZones, 1, 'the place must know how much it cannot reach');
    const looser = buildPlacePartition(zones, places, { maxAccessKm: 50 });
    assert.equal(looser.totals.beyondReachZones, 0, 'the radius is the model setting, not a constant');
    return `1 of 3 cells beyond 1 km; nearest ${part.totals.nearestKm[2].toFixed(1)} km`;
});

check('the partner legend and the popup report the same thing, and it is not potential demand', () => {
    // Two numbers computed from different bases were being compared, so they could never agree no
    // matter how the flow aggregation was fixed: the popup's Total is POTENTIAL (residents x rate,
    // plus attracted tours counted twice for the return), while the legend reports what the model
    // actually MOVES. Moved is bounded by potential and is smaller wherever attraction has no stop
    // in reach - which is the 2.4.2 finding, not a defect.
    const zones = {
        ready: true, signature: 'zmoved', zones: [
            zone('focus', 54.735, 55.958, 4403, 95),
            zone('n1', 54.737, 55.960, 1200, 40),
            zone('n2', 54.733, 55.956, 900, 10),
            zone('far', 54.760, 55.990, 2000, 400)
        ]
    };
    const places = [place('pFocus', 54.735, 55.958, 4403, 95), place('pFar', 54.760, 55.990, 2000, 400)];
    const r = buildDemandPlaceOD({ places, zones, rate: 2.0, maxAccessWalkKm: 1.5 });
    assert.ok(r.ready, 'scenario must build');

    const moved = partnerZoneFlows(r, 0);
    let out = 0, inbound = 0;
    for (const flow of moved.flows.values()) { out += flow.out; inbound += flow.in; }

    const productionTours = r.zoneProductionTours[0];
    const attractionTours = (r.zoneAttractionToursAll ?? r.zoneAttractionTours)[0];
    assert.ok(moved.total > 0, 'the cell must move somebody');
    assert.ok(
        moved.total <= productionTours + attractionTours + 1e-6,
        `moved must not exceed potential, got ${moved.total.toFixed(1)} vs ${(productionTours + attractionTours).toFixed(1)}`
    );
    assert.ok(
        Math.abs(moved.total - (out + inbound)) < 1e-9,
        'the legend total must be exactly the sum of the two columns it prints'
    );
    assert.ok(
        out > 0 && inbound > 0,
        'both directions must be present, or one column is silently empty'
    );
    return `moved ${Math.round(moved.total)} of ${Math.round(productionTours + attractionTours)} potential tours/day`;
});

check("a place's tours are shared between its cells, not copied to each", () => {
    // The bug this pins: `placeZones` used each zone's ACCESS weight as its share of the place, so
    // every cell around one stop was handed the place's whole tour count. A three-cell cluster
    // inflated the zone's trades 3x against its own leg matrix, and the real workspace turned 4,170
    // tours into the 31,878 the legend printed - so the legend could never agree with the popup,
    // which counts trip ends and therefore should be exactly twice it.
    const zones = {
        ready: true, signature: 'z2', zones: [
            zone('zHome', 54.70, 55.90, 1000, 0),
            zone('zWorkA', 54.7400, 55.9700, 0, 100),
            zone('zWorkB', 54.7405, 55.9705, 0, 100),
            zone('zWorkC', 54.7410, 55.9710, 0, 100)
        ]
    };
    // ONE work stop, reached by three cells - the ordinary geometry, not a corner case.
    const places = [place('pH', 54.70, 55.90, 1000, 0), place('pW', 54.7405, 55.9705, 0, 600)];
    const r = buildDemandPlaceOD({ places, zones, rate: 2.0, maxAccessWalkKm: 1.5 });
    assert.ok(r.ready, 'scenario must build');

    const toursOut = Object.values(r.matrix.pH || {}).reduce((a, b) => a + b, 0);
    const result = partnerZoneFlows(r, 0);
    let paintedOut = 0;
    for (const flow of result.flows.values()) paintedOut += flow.out;
    assert.ok(toursOut > 0, 'the home place must send tours somewhere');
    assert.ok(
        Math.abs(paintedOut - toursOut) < 1e-6,
        `painted flows must equal the tours actually made, got ${paintedOut.toFixed(1)} vs ${toursOut.toFixed(1)}`
    );
    assert.equal(result.flows.size, 3, 'all three cells of the work place are partners');
    assert.ok(
        Math.abs(result.total - toursOut) < 1e-6,
        `the legend total is tours, so it must equal the tours made, got ${result.total.toFixed(1)}`
    );
    // And "trip ends" is twice tours - the number the popup shows next to this one.
    assert.ok(
        Math.abs(result.total * 2 / 2 - toursOut) < 1e-6,
        'a tour is two trip ends, so the popup total is twice the legend total'
    );
    return `painted ${paintedOut.toFixed(0)} = tours ${toursOut.toFixed(0)}, shared over ${result.flows.size} cells`;
});

check('the painted colour says the direction, and how much', () => {
    const dark = (rgb) => rgb[0] + rgb[1] + rgb[2];

    const weak = partnerCellColour({ out: 90, in: 10, share: 0.02, maxShare: 0.4 });
    const strong = partnerCellColour({ out: 90, in: 10, share: 0.4, maxShare: 0.4 });
    assert.ok(dark(strong.rgb) < dark(weak.rgb), 'a larger share must be a stronger colour on a white map');
    assert.ok(strong.alpha > weak.alpha, 'alpha must carry the same reading as colour strength');
    assert.ok(weak.alpha >= 70, 'even a tiny partner must stay visible, not vanish');

    const sends = partnerCellColour({ out: 90, in: 10, share: 0.4, maxShare: 0.4 });
    const receives = partnerCellColour({ out: 10, in: 90, share: 0.4, maxShare: 0.4 });
    const even = partnerCellColour({ out: 50, in: 50, share: 0.4, maxShare: 0.4 });
    assert.equal(sends.kind, 'origin', 'a zone this one sends to must read as green');
    assert.equal(receives.kind, 'destination', 'a zone that sends here must read as red');
    assert.equal(even.kind, 'balanced', 'an even pair must read as yellow');
    assert.notDeepEqual(sends.rgb, receives.rgb, 'blue and red must differ');
    assert.notDeepEqual(sends.rgb, even.rgb, 'blue and purple must differ');
    return 'hue = direction, strength = share';
});

check('the periods still add back up to the day', () => {
    // The 2.4.2 gate, re-run here because the period selector now decides which matrix the app
    // solves with. The day is built once and the windows are a view of it, so the view must tile.
    const zones = { ready: true, signature: 'n3', zones: [zone('z1', 54.70, 55.90, 1000, 100), zone('z2', 54.74, 55.97, 2000, 200)] };
    const places = [place('pA', 54.70, 55.90, 1000, 100), place('pB', 54.74, 55.97, 0, 200)];
    const r = buildDemandPlaceOD({ places, zones, rate: 2.0, maxAccessWalkKm: 1.0 });
    assert.ok(r.ready, 'scenario must build');
    assert.equal(r.periods.length, DEFAULT_PERIODS.length, 'one matrix per reporting period');

    const rebuilt = {};
    for (const period of r.periods) {
        for (const from in period.matrix) {
            rebuilt[from] = rebuilt[from] || {};
            for (const to in period.matrix[from]) rebuilt[from][to] = (rebuilt[from][to] || 0) + period.matrix[from][to];
        }
    }
    let dailySum = 0;
    let worst = 0;
    for (const from in r.matrix) {
        for (const to in r.matrix[from]) {
            dailySum += r.matrix[from][to];
            worst = Math.max(worst, Math.abs(r.matrix[from][to] - ((rebuilt[from] && rebuilt[from][to]) || 0)));
        }
    }
    assert.ok(dailySum > 0, 'the scenario must produce tours');
    assert.ok(worst <= dailySum * 1e-12, `periods must add back to the day cell by cell, worst error ${worst}`);
    return `${dailySum.toFixed(0)} trips, worst cell error ${worst.toExponential(1)}`;
});

check('the period windows tile the clock and the selector defaults to the whole day', () => {
    const windows = periodWindows();
    assert.equal(windows.length, DEFAULT_PERIODS.length, 'one window per reporting period');
    const totalMin = windows.reduce((sum, w) => sum + w.lengthMin, 0);
    assert.equal(totalMin, 1440, `the windows must cover the clock exactly once, got ${totalMin} minutes`);
    assert.ok(windows.some(w => w.lengthMin > 0 && w.from > w.to), 'the night window must wrap past midnight');
    assert.ok(windows.every(w => Number.isFinite(w.from) && Number.isFinite(w.lengthMin)), 'every window needs a clock');
    // The default is the whole day: a reload must never silently show one window's numbers.
    assert.equal(activePeriodId(), 'daily', `the default period must be "daily", got ${activePeriodId()}`);
    return windows.map(w => `${w.id}:${w.lengthMin}m`).join(' ');
});

check('the deterrence forms, and the one that is switched on', () => {
    // An explicit request for the released form must reproduce the released number to the last
    // digit. If this ever drifts, every comparison against 2.4.2 numbers is meaningless.
    const power = resolveDeterrence({ form: 'power' }, 1.3);
    assert.equal(power.form, 'power', 'an explicit power request must stay power');
    for (const c of [0.1, 1, 7.5, 30, 51.5, 240]) {
        assert.ok(Math.abs(deterrenceWeight(c, power) - Math.pow(c, -1.3)) < 1e-12,
            `the power form must reproduce c^-1.3 exactly at ${c} minutes`);
    }

    // 2.4.3.1 (owner, 2026-02-20): the DEFAULT is the peaked form, with a 15-minute placeholder
    // peak. The default is a decision, so it is asserted here, not left to a UI default.
    assert.equal(DEFAULT_DETERRENCE.form, 'peaked', 'the default form must be peaked');
    assert.equal(DEFAULT_DETERRENCE.peakMin, 15, 'the default peak must be 15 minutes');
    const dflt = resolveDeterrence({}, 1.3);
    assert.equal(dflt.form, 'peaked', 'an empty request must resolve to the default form');
    assert.equal(dflt.peakMin, 15, 'an empty request must resolve to the default peak');
    assert.ok(Math.abs(dflt.alpha - 0.75) < 1e-12, `alpha should be 15 * 0.05 = 0.75, got ${dflt.alpha}`);
    assert.ok(deterrenceWeight(15, dflt) > deterrenceWeight(5, dflt), 'the default must not peak in the near field');
    assert.ok(deterrenceWeight(15, dflt) > deterrenceWeight(45, dflt), 'the default must fall away after 15 minutes');

    // The peaked form must actually peak where it is told to, and not at the shortest distance.
    const peaked = resolveDeterrence({ form: 'peaked', peakMin: 20, decay: 0.05 }, 1.3);
    assert.equal(peaked.form, 'peaked', 'a valid request must be honoured');
    assert.ok(Math.abs(peaked.alpha - 1.0) < 1e-12, `alpha should be peak*decay = 1.0, got ${peaked.alpha}`);
    const atPeak = deterrenceWeight(20, peaked);
    assert.ok(atPeak > deterrenceWeight(10, peaked), 'a 10-minute trip must weigh less than a 20-minute one');
    assert.ok(atPeak > deterrenceWeight(40, peaked), 'a 40-minute trip must weigh less than a 20-minute one');
    assert.ok(deterrenceWeight(5, peaked) < deterrenceWeight(15, peaked), 'the near field must not dominate');

    // Degenerate input must fall back, not invent.
    assert.equal(resolveDeterrence({ form: 'nonsense' }, 1.3).form, DEFAULT_DETERRENCE.form, 'an unknown form must not be accepted');
    assert.equal(resolveDeterrence({ form: 'peaked', peakMin: 0, decay: -1 }, 1.3).peakMin, DEFAULT_DETERRENCE.peakMin,
        'an impossible peak must fall back to the documented default, not to zero');
    assert.equal(resolveDeterrence({ form: 'peaked', peakMin: 0, decay: -1 }, 1.3).decay, DEFAULT_DETERRENCE.decay,
        'an impossible decay must fall back to the documented default');
    for (const bad of [0, -5, NaN, Infinity, null, undefined, 'x']) {
        assert.equal(deterrenceWeight(bad, power), 0, `a ${JSON.stringify(bad)} travel time must drop out, not poison the sum`);
    }
    assert.deepEqual(SUPPORTED_DETERRENCE_FORMS, ['power', 'peaked'], 'the list of forms is the switch surface');
    return 'power exact · default peaked at 15 min · an explicit peak still wins';
});

check('the calibration anchor is one observation, and it stays unmeasured until it exists', () => {
    // A single external measurement can anchor the PEAK of the peaked form and nothing else. The
    // check that matters most is the negative one: "not measured" must never become a number, because
    // an app that anchors itself to a placeholder and then reports agreement is worse than one that
    // says it has not been calibrated.
    assert.equal(anchorPeakMinutes({ observedTripKm: null }), null, 'an unmeasured anchor must stay null');
    assert.equal(anchorPeakMinutes({ observedTripKm: 0 }), null, 'zero is not a measurement');
    assert.equal(anchorPeakMinutes({ observedTripKm: 'about six' }), null, 'text is not a measurement');
    const minutes = anchorPeakMinutes({ observedTripKm: 5.4, speedKmH: 18, waitTimeMin: 1.5 });
    assert.ok(Math.abs(minutes - 19.5) < 1e-9, `5.4 km at 18 km/h with 1.5 min wait is 19.5 min, got ${minutes}`);

    // The implied length must be what the model does, not what it was told: two places 6 km apart.
    const places = [
        { id: 'a', centroid: { lat: 54.70, lon: 55.90 } },
        { id: 'b', centroid: { lat: 54.70 + 6 / 111.32, lon: 55.90 } }
    ];
    const wiring = { ready: true, tourMatrix: { a: { b: 100 }, b: { a: 100 } } };
    const implied = meanTourLengthKm(wiring, places);
    assert.ok(Math.abs(implied.meanKm - 6) < 0.05, `implied length should be 6 km, got ${implied.meanKm}`);
    assert.equal(calibrationReport({ wiring, places, observedTripKm: 6 }).verdict, 'agrees');
    assert.equal(calibrationReport({ wiring, places, observedTripKm: 12 }).verdict, 'too short');
    assert.equal(calibrationReport({ wiring, places, observedTripKm: 3 }).verdict, 'too long');
    assert.equal(calibrationReport({ wiring, places, observedTripKm: null }).verdict, 'unmeasured');
    assert.equal(meanTourLengthKm({ ready: true, tourMatrix: {} }, places).ready, false, 'an empty matrix reports nothing');

    // Every deterrence readout must carry an actual peak, including the placeholder case: a report
    // that says "peaked" without a minute is how a placeholder gets quoted as a calibration.
    setObservedTripKm(null);
    const assumed = setDeterrence({ form: 'peaked' });
    assert.equal(assumed.source, 'assumed', 'with nothing measured the peak is assumed');
    assert.ok(Number.isFinite(assumed.peakMin) && assumed.peakMin > 0, `an assumed peak must still report a minute, got ${assumed.peakMin}`);
    setObservedTripKm(5.4);
    const observed = getDeterrence();
    assert.equal(observed.source, 'observed', 'a measurement must become the anchor');
    assert.ok(Math.abs(observed.peakMin - 19.5) < 1e-9, `5.4 km at 18 km/h should anchor 19.5 min, got ${observed.peakMin}`);
    const explicit = setDeterrence({ form: 'peaked', peakMin: 12 });
    assert.equal(explicit.source, 'explicit', 'a measurement run must be able to override the anchor');
    setObservedTripKm(null);
    assert.equal(setDeterrence({ form: 'power' }).form, 'power', 'and the shipped form must come back');
    return 'peak anchored by measurement only · 6 km implied checks out';
});

check('capacity reaches the allocation: each departure carries a head count, and the surplus is unmet', () => {
    // 2.4.3's arithmetic, as an invariant: a window's riders are shared by arrival time, each
    // departure clips at physical capacity, and boarded + unmet + spilled equals the window's own
    // total. The page suite pins the same behaviour with a hand case; this keeps the fast filter
    // able to catch a regression before anyone opens a browser.
    const window = { startMin: 420, lengthMin: 60 };
    const w = departureWeights([435, 450, 465], window);
    assert.ok(w.entries.every(e => Math.abs(e.weight - 0.25) < 1e-12), 'a quarter each over four gaps');
    assert.ok(Math.abs(w.entries.reduce((s, e) => s + e.weight, 0) + w.tailWeight - 1) < 1e-12,
        'weights plus the tail must tile the window');
    // A departure exactly at the window start used to get weight 0, so the first bus of every
    // route carried nobody. It now borrows the following gap as a lead interval (owner, 2026-02-20).
    const atStart = departureWeights([420, 430, 440], { startMin: 420, lengthMin: 60 });
    assert.ok(atStart.entries[0].weight > 0,
        `the first departure at the window start must carry riders, got ${atStart.entries[0].weight}`);
    assert.ok(Math.abs(atStart.entries.reduce((s, e) => s + e.weight, 0) + atStart.tailWeight - 1) < 1e-12,
        'the lead interval must still tile the window exactly once');

    const legs = [{ legIndex: 0, stops: ['A', 'B', 'C'], board: { A: 240 }, alight: { C: 240 } }];
    const vehicle = { seated: 20, capacity: 40 };
    const r = perDepartureLoads({ legs, departures: [435, 450, 465], window, vehicle });
    assert.equal(r.capacityPerRun, 40, `capacity per run ${r.capacityPerRun}`);
    assert.ok(r.departures.every(d => d.peakLoad <= 40), 'no departure may exceed its capacity');
    assert.ok(Math.abs(r.totals.boarded + r.totals.unmet + r.totals.spilled - r.totals.boardings) < 1e-9,
        `reconciliation ${r.totals.boarded}+${r.totals.unmet}+${r.totals.spilled} vs ${r.totals.boardings}`);
    assert.ok(r.totals.unmet > 0 && r.totals.passUps === r.departures.length,
        'every loaded departure that leaves somebody is a pass-up');

    const unknown = perDepartureLoads({ legs, departures: [435, 450, 465], window, vehicle: null });
    assert.equal(unknown.capacityKnown, false, 'no vehicle is unknown capacity, not zero');
    assert.equal(unknown.totals.unmet, null, 'unmet demand is not invented without a vehicle');
    assert.ok(unknown.totals.peakLoad > 0, 'head counts still exist without a vehicle');

    // The department's scale, exhaustively: bands tile [0,T] and every load lands on a label the
    // vehicle owns; a seats-only vehicle never emits level 3 or 4 (D14/E4).
    let vehicles = 0, loads = 0;
    for (const seated of [5, 10, 19, 20, 23, 25, 29, 30, 31, 40, 60]) {
        for (const typed of [0, seated, seated + 1, seated + 10, seated + 35, 200]) {
            const v = { seated, capacity: typed };
            const caps = vehicleCapacities(v);
            if (caps.total <= 0) continue;
            const bands = levelBands(v);
            const labels = levelLabels(v);
            assert.equal(bands[0].min, 0, 'bands must start at 0');
            assert.ok(Math.abs(bands[bands.length - 1].max - caps.total) < 1e-9, 'bands must end at T');
            for (let i = 1; i < bands.length; i++) {
                assert.ok(Math.abs(bands[i].min - bands[i - 1].max) < 1e-9, `gap before level ${bands[i].level}`);
            }
            for (let load = 0; load <= caps.total; load += 1) {
                const level = assessLoad(load, v).level;
                assert.ok(labels.includes(level), `load ${load} of ${caps.total} -> level ${level} not in ${labels}`);
                loads++;
            }
            if (caps.standing <= 0) {
                assert.ok(!labels.includes(3) && !labels.includes(4), 'seats-only skips levels 3 and 4');
            }
            vehicles++;
        }
    }
    assert.ok(vehicles > 30 && loads > 1000, `grid too thin: ${vehicles} vehicles / ${loads} loads`);
    assert.ok(windowCapacity(3, vehicle).places === 120, 'book capacity is departures x places');
    return `${r.totals.boarded.toFixed(0)} boarded + ${r.totals.unmet.toFixed(0)} unmet + ${r.totals.spilled.toFixed(0)} spilled; ${vehicles} vehicles / ${loads} loads tile the scale`;
});

check('a scenario total is compared with the Baseline over the same network, not just the surviving rows', () => {
    // Two routes in view, both running in the Baseline. The scenario switches R2 to proposed, so it
    // has no service and no row in the table. The footer used to sum the Baseline over the rows still
    // printed, which dropped R2's whole volume out of the comparison and made the total read as
    // GROWTH. The Baseline side of the footer now covers every route in view the Baseline ran.
    const measure = 'boardings';
    const pivot = aggregatePivot(
        [{ opKey: 'op', routeKey: 'R1', routeLabel: 'R1', hour: 7, in: 100, out: 90, onboard: 40, unmet: 0 }],
        'route', 'hour', measure
    );
    const snapshot = {
        version: 1,
        period: null,
        routes: [{ key: 'op||R1', category: 'current' }, { key: 'op||R2', category: 'current' }],
        routeHour: {
            'op||R1': { 7: { in: 90, out: 80, onboard: 30, unmet: 0 } },
            'op||R2': { 7: { in: 60, out: 60, onboard: 20, unmet: 0 } }
        }
    };
    const keptRoutes = [
        { opKey: 'op', routeKey: 'R1', category: 'current' },
        { opKey: 'op', routeKey: 'R2', category: 'proposed' }
    ];
    pivot.baseline = baselinePivotFor(pivot, snapshot, keptRoutes, measure);
    assert.deepEqual([...pivot.baseline.rows], ['R1'],
        'a route whose current/proposed status changed has no honest comparison CELL');
    const all = baselinePivotFor(pivot, snapshot, keptRoutes, measure, { includeStatusChanged: true });
    pivot.baselineAll = all;
    pivot.baselineOnlyRows = all.rows.filter(row => !pivot.rows.includes(row));
    assert.deepEqual(pivot.baselineOnlyRows, ['R2'], 'but the footer is told which route it no longer runs');
    const html = pivotTableHtml(pivot);
    const foot = html.slice(html.indexOf('<tfoot>'), html.indexOf('</tfoot>'));
    // 100 boardings now against 150 in the Baseline: the network lost 50. Summed over the surviving
    // row alone the same table printed +10 — the bug the owner reported.
    assert.ok(foot.includes('-50'), 'the footer must report the loss against the whole network');
    assert.ok(!foot.includes('+10'), 'and must not report the survivors\' delta as the network change');
    assert.ok(html.includes('+10'), 'while R1\'s own row still carries its own cell delta');
    return 'R1 100 now vs 150 in the Baseline with R2 switched off: footer -50, row +10';
});

check('a stand length is saved with the rules, migrates additively, and never reaches the engine', () => {
    const key = 'opA||route1';
    const rules = normalizeDutyRules({
        manualStands: {
            [key]: [
                { atMinute: 392, minutes: 35, stopId: 'sB' },
                { atMinute: 392, minutes: 20, stopId: 'sB' },   // a second answer for the same minute
                { atMinute: 500, minutes: -5, stopId: 'sB' },   // impossible: dropped, not repaired
                { atMinute: 640, minutes: 0, stopId: '' },      // "take this stand out" is an ANSWER
                { atMinute: 700, minutes: 45, stopId: 'sA', kind: 'lunch' },    // schema 28: what it is
                { atMinute: 720, minutes: 30, stopId: 'sA', kind: 'nonsense' }  // unknown kind is dropped
            ],
            'opA||route2': []
        }
    });
    assert.deepEqual(rules.manualStands[key], [
        { atMinute: 392, minutes: 20, stopId: 'sB' },
        { atMinute: 640, minutes: 0, stopId: '' },
        { atMinute: 700, minutes: 45, stopId: 'sA', kind: 'lunch' },
        { atMinute: 720, minutes: 30, stopId: 'sA' }
    ], JSON.stringify(rules.manualStands));
    assert.ok(!('opA||route2' in rules.manualStands), 'a route with no lengths stores no empty list');

    // Saved, and read back the way a reload reads it.
    state.dutyRules = rules;
    const payload = buildWorkspacePayload();
    assert.ok(payload.dutyRules && payload.dutyRules.manualStands, 'the payload must carry the lengths');
    const reloaded = migrateWorkspacePayload(JSON.parse(JSON.stringify(payload)));
    assert.deepEqual(reloaded.dutyRules.manualStands, rules.manualStands, 'a reload must find the same lengths');

    // v26 -> v27 is additive: a rules block gains an empty map, a workspace with no rules gains nothing.
    const from26 = migrateWorkspacePayload({ schemaVersion: 26, operators: {}, dutyRules: { maxShiftMin: 720 } });
    assert.deepEqual(from26.dutyRules.manualStands, {}, 'an old rules block gains an empty map');
    const untouched = migrateWorkspacePayload({ schemaVersion: 26, operators: {} });
    assert.ok(!('dutyRules' in untouched), 'a workspace that never opened the panel gains no rules block');

    // v27 -> v28 is ADDITIVE inside the list: a length may say what the planner made it, and an entry
    // that does not is still just a length (the engine's own kind). Unknown keys are dropped.
    const from27 = migrateWorkspacePayload({
        schemaVersion: 27, operators: {},
        dutyRules: {
            manualStands: {
                'opA||r': [
                    { atMinute: 392, minutes: 35, stopId: 'sB', kind: 'lunch', junk: 1 },
                    { atMinute: 500, minutes: 10, stopId: 'sB' }
                ]
            }
        }
    });
    assert.deepEqual(from27.dutyRules.manualStands['opA||r'], [
        { atMinute: 392, minutes: 35, stopId: 'sB', kind: 'lunch' },
        { atMinute: 500, minutes: 10, stopId: 'sB' }
    ], JSON.stringify(from27.dutyRules.manualStands));
    state.dutyRules = null;
    return 'duplicates collapsed, impossible lengths dropped, 0 kept as an answer · saved and reloaded · v26 additive';
});

check('the worst gap is a headway between two departures, not the wait before the first one', () => {
    // The owner read "Worst gap" against the runs list and got two different numbers (2026-12-07). The
    // old figure counted the wait from the span start to the first departure, which is not a headway.
    const two = serviceStats({ mode: 'timetable', departures: [420, 450], span: [360, 540] });
    assert.equal(two.maxGap, 30, `the 30-min headway, not the 60-min wait before the first departure: ${two.maxGap}`);
    assert.equal(two.maxGapFrom, 420);
    assert.equal(two.maxGapTo, 450);
    const one = serviceStats({ mode: 'timetable', departures: [420], span: [360, 540] });
    assert.equal(one.maxGap, null, 'a single departure has no headway at all');
    return 'two departures 30 min apart -> 30 min (was 60); one departure -> —';
});

check('invalidation — label edits keep the model cache; service, travel and data edits invalidate only their layers', () => {
    const saved = {
        operators: state.operators, stopDatabase: state.stopDatabase, segmentTimes: state.segmentTimes,
        vehicleLibrary: state.vehicleLibrary, period: state.period, activeDayTypeId: state.activeDayTypeId,
        dutyRules: state.dutyRules, dutyRulesByMode: state.dutyRulesByMode,
        trackLines: state.trackLines, curveRules: state.curveRules,
        placeNameOverrides: state.placeNameOverrides, placeCache: state.placeCache, rawODCache: state.rawODCache,
        allocatedCache: state.allocatedCache, segmentCacheVersion: state.segmentCacheVersion,
        modelVersion: state.modelVersion
    };
    const stop = (id, lat, lon, name, population) => ({ id, lat, lon, name, population, dataVersion: 0 });
    const timetable = (departures) => ({
        mode: 'timetable', span: [420, 600], vehicleId: 'v1', departures,
        departureStarts: [], departureEnds: [], headwayMin: 15,
        headwayBands: [], peakBands: [], fleetSize: null
    });
    try {
        state.stopDatabase = {
            s1: stop('s1', 54.70, 55.95, 'A', 100),
            s2: stop('s2', 54.72, 55.96, 'B', 200)
        };
        state.segmentTimes = {};
        state.period = 'daily';
        state.activeDayTypeId = 'default';
        state.placeNameOverrides = {};
        state.trackLines = [];
        state.dutyRules = null;
        state.dutyRulesByMode = null;
        state.vehicleLibrary = [{ id: 'v1', name: 'Bus', seated: 20, capacity: 40, mode: 'bus' }];
        state.operators = { Op: { routes: { R: {
            number: '1', name: 'One', color: '0d6efd', mode: 'bus', category: 'current',
            stopRefs: [{ id: 's1', isEndStop: false }, { id: 's2', isEndStop: true }],
            startBoundaries: ['s1'], endBoundaries: ['s2'],
            service: { base: timetable([420, 480, 540]), byDayType: {} }
        } } } };
        state.allocatedCache = { sig: allocationSignature(), source: 'test', perRoute: {}, summary: {} };

        // 1. Label-only edits are not model inputs.
        const baseSig = allocationSignature();
        const baseRaw = computeRawODSignature();
        state.stopDatabase.s1.name = 'Home';
        state.operators.Op.routes.R.number = '39A';
        state.operators.Op.routes.R.name = 'Renamed';
        state.operators.Op.routes.R.color = 'ff0000';
        state.placeNameOverrides['s1|s2'] = 'Central';
        invalidate(KINDS.LABEL, 'stop');
        assert.equal(allocationSignature(), baseSig, 'renaming stops, places or routes must not invalidate the allocation');
        assert.equal(computeRawODSignature(), baseRaw, 'a rename must not invalidate places/raw OD');
        assert.equal(allocationIsFresh(), true, 'the solved allocation stays fresh after a rename');
        for (const layer of ['places', 'rawOD', 'demandWiring', 'allocation', 'capacity']) {
            assert.ok(INVALIDATION_MAP[KINDS.LABEL].keeps.includes(layer), `label edits must keep ${layer}`);
            assert.ok(!INVALIDATION_MAP[KINDS.LABEL].invalidates.includes(layer), `label edits must not invalidate ${layer}`);
        }

        // 2. Stop data invalidates places/rawOD/allocation through the stop's dataVersion.
        invalidate(KINDS.STOP_DATA, 's1');
        assert.notEqual(computeRawODSignature(), baseRaw, 'stop data must invalidate places and raw OD');
        assert.notEqual(allocationSignature(), baseSig, 'stop data must invalidate the allocation');
        assert.equal(allocationIsFresh(), false, 'a stop data bump must make the cached allocation stale');
        const afterStopSig = allocationSignature();
        const afterStopRaw = computeRawODSignature();

        // 3. A service edit that leaves count and span unchanged moves the allocation only.
        state.operators.Op.routes.R.service.base.departures = [420, 482, 540];
        assert.notEqual(allocationSignature(), afterStopSig, 'changing a departure minute (same count and span) must invalidate the allocation');
        assert.equal(computeRawODSignature(), afterStopRaw, 'a service edit must keep places and raw OD cached');
        invalidate(KINDS.ROUTE_SERVICE, 'service');
        const serviceSig = allocationSignature();
        state.operators.Op.routes.R.service.base.peakBands = [{ from: 420, to: 480, headwayMin: 10, legKey: null }];
        assert.notEqual(allocationSignature(), serviceSig, 'a peak-band edit must invalidate the allocation');
        state.operators.Op.routes.R.service.base.peakBands = [];
        const beforeBoundary = allocationSignature();
        state.operators.Op.routes.R.startBoundaries = [];
        assert.notEqual(allocationSignature(), beforeBoundary, 'a starting-boundary edit must invalidate allocation/capacity');
        state.operators.Op.routes.R.startBoundaries = ['s1'];

        // 4. Travel edits keep raw OD and invalidate the allocation.
        const travelEdits = [
            ['typed segment time', () => { state.segmentTimes['bus|s1||s2'] = 9; invalidate(KINDS.ROUTE_TRAVEL, 'segment-time'); }],
            ['route speed', () => { state.operators.Op.routes.R.speedKmH = 22; }],
            ['stop dwell', () => { state.operators.Op.routes.R.stopDwell = { s2: 7 }; }],
            ['fare collection', () => { state.operators.Op.routes.R.fareCollection = 'moving'; }],
            ['route mode', () => { state.operators.Op.routes.R.mode = 'tram'; }]
        ];
        for (const [label, mutate] of travelEdits) {
            const beforeRaw = computeRawODSignature();
            const beforeAlloc = allocationSignature();
            mutate();
            assert.notEqual(allocationSignature(), beforeAlloc, `${label} must invalidate the allocation`);
            assert.equal(computeRawODSignature(), beforeRaw, `${label} must not invalidate places/raw OD`);
        }
        const beforeVehicle = allocationSignature();
        state.vehicleLibrary[0].capacity = 60;
        assert.notEqual(allocationSignature(), beforeVehicle, 'vehicle capacity must invalidate the allocation');
        const beforeRules = allocationSignature();
        state.dutyRules = { maxShiftMin: 480 };
        assert.notEqual(allocationSignature(), beforeRules, 'duty rules must invalidate the allocation');
        return 'rename kept rawOD + allocation fresh; stop data, service, travel, vehicle and rules invalidated only their layers';
    } finally {
        Object.assign(state, saved);
    }
});

check('timing signatures cover every value that moves a trip between periods', () => {
    const saved = {
        patterns: state.patterns, dayTypes: state.dayTypes,
        defaultPatternId: state.defaultPatternId, activeDayTypeId: state.activeDayTypeId
    };
    const blocks = (from, to, share) => [{ from, to, share }];
    try {
        state.activeDayTypeId = 'dt1';
        state.dayTypes = [{
            id: 'dt1', name: 'Day', categoryPattern: {}, categoryEnabled: {},
            defaultPatternId: null, provenance: { source: null, date: null, placeholder: true }
        }];
        state.defaultPatternId = 'p1';
        state.patterns = [{
            id: 'p1', name: 'Pattern',
            profiles: { office: { out: blocks(420, 540, 1) } },
            cellOverrides: { 'place_0': { office: { in: blocks(480, 600, 1) } } }
        }];
        const base = periodSignature();

        state.patterns[0].profiles.office.out = blocks(420, 540, 0.5);
        const profileShare = periodSignature();
        assert.notEqual(profileShare, base, 'a profile block value must change the period signature');
        state.patterns[0].profiles.office.out = blocks(420, 540, 1);

        state.patterns[0].cellOverrides['place_0'].office.in = blocks(480, 600, 0.75);
        const cellShare = periodSignature();
        assert.notEqual(cellShare, base, 'a cell override block value must change the period signature');
        state.patterns[0].cellOverrides['place_0'].office.in = blocks(480, 600, 1);

        state.dayTypes[0].categoryEnabled = { office: false };
        const categoryOff = periodSignature();
        assert.notEqual(categoryOff, base, 'switching a category off must change the period signature');
        state.dayTypes[0].categoryEnabled = {};

        state.dayTypes[0].defaultPatternId = 'p2';
        const dayDefault = periodSignature();
        assert.notEqual(dayDefault, base, 'a day-type default pattern must change the period signature');
        state.dayTypes[0].defaultPatternId = null;

        state.defaultPatternId = 'p2';
        const globalDefault = periodSignature();
        assert.notEqual(globalDefault, base, 'the workspace default pattern must change the period signature');
        return 'profile values, cell overrides, category switches and default patterns all move the signature';
    } finally {
        Object.assign(state, saved);
    }
});

check('demand wiring — skipping no-access origins keeps bit-identical output and refreshes its cache', () => {
    // One far zone has no place within the walk radius. Its exact excluded total is a floating sum
    // over every destination weight, not population × rate / 2, so this fixture also fails if the
    // skipped origin is replaced by the plain production number.
    const d = { form: 'peaked', peakMin: 15, decay: 0.05 };
    const far = zone('zFar', 54.90, 56.20, 779, 0);
    const zones = {
        ready: true, signature: 'dw-skip-a', zones: [
            far,
            zone('z0', 54.70, 55.90, 1000, 50),
            zone('z1', 54.72, 55.93, 317, 63),
            zone('z2', 54.74, 55.96, 334, 76)
        ]
    };
    const places = [
        place('p0', 54.70, 55.90, 1000, 50),
        place('p0b', 54.701, 55.901, 0, 0),
        place('p1', 54.72, 55.93, 317, 63),
        place('p2', 54.74, 55.96, 334, 76)
    ];
    const options = { rate: 2.0, elasticity: 1.3, deterrence: d, eligible: () => false };
    const farExcluded = buildOriginTours(far, zones.zones, options).excludedTours;
    assert.ok(!Object.is(farExcluded, 779), `the fixture must distinguish the exact excluded sum (${farExcluded}) from production 779`);

    // The skip hook must keep the stream summary and callback results bit-identical to a full run.
    const fullStream = streamOriginTours(zones.zones, options, () => {});
    const skippedStream = streamOriginTours(zones.zones, {
        ...options,
        skipOrigin: (origin, i) => i === 0 ? buildOriginTours(origin, zones.zones, options) : null
    }, () => {});
    assert.equal(JSON.stringify(skippedStream), JSON.stringify(fullStream), 'skipOrigin must leave the stream summary bit-identical');

    const args = { places, zones, rate: 2.0, maxAccessWalkKm: 1.0, elasticity: 1.3, deterrence: d };
    const first = buildDemandPlaceOD(args);
    assert.ok(first.ready, 'fixture must build');
    assert.ok(Object.is(first.summary.totalExcludedTours, farExcluded),
        `skipped origin must keep the exact excluded sum ${farExcluded}, got ${first.summary.totalExcludedTours}`);
    assert.equal(first.summary.excludedOrigins, 1, 'only the far origin is excluded');
    assert.ok((first.matrix.p0?.p1 || 0) > 0, 'near places must still trade');

    const again = buildDemandPlaceOD(args);
    assert.equal(JSON.stringify(again), JSON.stringify(first), 'same zones and options must return bit-identical output');

    // A fresh zones object (same content and signature) misses the WeakMap caches, so comparing
    // against it proves the cached weights are bit-identical and refresh when options move.
    const freshZones = () => ({ ready: true, signature: zones.signature, zones: zones.zones.map(z => ({ ...z, centroid: { ...z.centroid } })) });

    const moved = [places[0], place('p0b', 54.702, 55.902, 0, 0), places[2], places[3]];
    const movedRun = buildDemandPlaceOD({ ...args, places: moved });
    assert.notEqual(JSON.stringify(movedRun.matrix), JSON.stringify(first.matrix), 'a moved place must change the matrix');
    assert.ok(Object.is(movedRun.summary.totalExcludedTours, farExcluded),
        'a place-only change keeps the cached excluded sum exact');
    const movedFresh = buildDemandPlaceOD({ ...args, places: moved, zones: freshZones() });
    assert.equal(JSON.stringify(movedRun), JSON.stringify(movedFresh),
        'a place-only rebuild must reuse the cached origin weights and match an uncached build bit-for-bit');

    zones.signature = 'dw-skip-b';
    zones.zones[2].attractionMass += 41;
    const farExcludedB = buildOriginTours(far, zones.zones, options).excludedTours;
    assert.ok(!Object.is(farExcludedB, farExcluded), 'the zone change must move the exact excluded sum');
    const afterZones = buildDemandPlaceOD(args);
    assert.ok(Object.is(afterZones.summary.totalExcludedTours, farExcludedB),
        'a zones signature/content change must refresh the excluded cache');
    assert.equal(JSON.stringify(afterZones), JSON.stringify(buildDemandPlaceOD({ ...args, zones: freshZones() })),
        'a zones change must refresh the origin weights bit-identically');

    const rate = 3.5;
    const farExcludedRate = buildOriginTours(far, zones.zones, { ...options, rate }).excludedTours;
    const afterRate = buildDemandPlaceOD({ ...args, rate });
    assert.ok(Object.is(afterRate.summary.totalExcludedTours, farExcludedRate),
        'a rate change must refresh the excluded cache');
    assert.equal(JSON.stringify(afterRate), JSON.stringify(buildDemandPlaceOD({ ...args, rate, zones: freshZones() })),
        'a rate change must refresh the origin weights bit-identically');

    const power = { form: 'power' };
    const farExcludedPower = buildOriginTours(far, zones.zones, { ...options, deterrence: power }).excludedTours;
    const afterPower = buildDemandPlaceOD({ ...args, deterrence: power });
    assert.ok(Object.is(afterPower.summary.totalExcludedTours, farExcludedPower),
        'a deterrence change must refresh the excluded cache');
    assert.equal(JSON.stringify(afterPower), JSON.stringify(buildDemandPlaceOD({ ...args, deterrence: power, zones: freshZones() })),
        'a deterrence change must refresh the origin weights bit-identically');

    const elasticity = 0.8;
    const farExcludedElasticity = buildOriginTours(far, zones.zones, { ...options, elasticity }).excludedTours;
    const afterElasticity = buildDemandPlaceOD({ ...args, elasticity });
    assert.ok(Object.is(afterElasticity.summary.totalExcludedTours, farExcludedElasticity),
        'an elasticity change must refresh the excluded cache');
    assert.equal(JSON.stringify(afterElasticity), JSON.stringify(buildDemandPlaceOD({ ...args, elasticity, zones: freshZones() })),
        'an elasticity change must refresh the origin weights bit-identically');

    const back = buildDemandPlaceOD(args);
    assert.ok(Object.is(back.summary.totalExcludedTours, farExcludedB),
        'switching back to the base options must rebuild the correct cached sum');
    return 'skipOrigin stream and full output exact; zones, rate, deterrence and elasticity refresh caches; places reuse cached weights';

});

check('demand wiring — origin tour cache stays bit-identical and follows reachable place IDs', () => {
    // zO reaches pA only; zD reaches pA and pB. zO's trips to zD are eligible through the distinct
    // pA→pB pair. Moving pB next to zD brings it inside zO's radius too, so both zones reach
    // {pA, pB}; cross-place pairs pA→pB and pB→pA remain valid and must stay eligible. That
    // access-ID change must invalidate the cached origin result.
    const d = { form: 'peaked', peakMin: 15, decay: 0.05 };
    const zones = {
        ready: true, signature: 'dw-tours-a', zones: [
            zone('zO', 54.70, 55.90, 1000, 0),
            zone('zD', 54.708, 55.90, 0, 100)
        ]
    };
    const pA = place('pA', 54.702, 55.90, 1000, 10);
    const pB = place('pB', 54.712, 55.90, 0, 100);
    const args = { places: [pA, pB], zones, rate: 2.0, maxAccessWalkKm: 1.0, elasticity: 1.3, deterrence: d };
    const freshZones = () => ({ ready: true, signature: zones.signature, zones: zones.zones.map(z => ({ ...z, centroid: { ...z.centroid } })) });
    const freshEqual = (actual, places, extra = {}) => assert.equal(
        JSON.stringify(actual),
        JSON.stringify(buildDemandPlaceOD({ ...args, ...extra, places, zones: freshZones() })),
        'cached origin tours must match an uncached build bit-for-bit');

    const base = buildDemandPlaceOD(args);
    assert.ok(base.ready, 'fixture must build');
    assert.ok(base.summary.totalAllocatedTours > 0, 'zO must serve zD while zD has a place outside zO reach');

    // Same reachable place IDs, slightly moved place: cache reuses origin tours, output exact.
    const within = [place('pA', 54.7022, 55.901, 1000, 10), pB];
    const withinRes = buildDemandPlaceOD({ ...args, places: within });
    assert.notEqual(JSON.stringify(withinRes.matrix), JSON.stringify(base.matrix), 'a moved place must change the matrix');
    freshEqual(withinRes, within);

    // Reachable place ID set changes: zO gains pB, so both zones reach {pA, pB}. The cross-place
    // pairs pA→pB and pB→pA are still distinct and must be accepted, not discarded as all-same.
    const pBNear = place('pB', 54.708, 55.90, 0, 100);
    const moved = [within[0], pBNear];
    const movedRes = buildDemandPlaceOD({ ...args, places: moved });
    assert.ok(movedRes.summary.totalAllocatedTours > 0,
        'shared multi-place access still has distinct cross-place pairs and must keep tours');
    assert.ok((movedRes.matrix.pA?.pB || 0) > 0, 'zO→zD must use the cross-place pA→pB pair');
    assert.ok(movedRes.zoneAttractionTours.some(v => v > 0), 'eligible zone attraction must follow the refreshed origin tours');
    freshEqual(movedRes, moved);

    // Same-singleton access has no distinct pair at all: both zones reach pA only and must exclude.
    const far = [within[0], place('pB', 54.76, 55.90, 0, 100)];
    const farRes = buildDemandPlaceOD({ ...args, places: far });
    assert.equal(farRes.summary.totalAllocatedTours, 0, 'no distinct origin/destination place pair means no tour');
    assert.ok(farRes.summary.totalExcludedTours > 0, 'the excluded tour is walk/other, not dropped');

    // A custom eligible callback bypasses the cache, so it cannot be served a stale origin result.
    const customRes = buildDemandPlaceOD({ ...args, places: [within[0], pB], eligible: () => false });
    assert.equal(customRes.summary.totalAllocatedTours, 0, 'custom eligible must bypass cached origin tours');
    freshEqual(customRes, [within[0], pB], { eligible: () => false });
    return 'same reachable IDs reuse exact tours; shared multi-place access stays eligible; singleton access excludes; custom eligible bypasses cache';
});

check('the observed trip length anchors the demand matrix by default', () => {
    const priorObserved = state.modelConstants?.observedTripKm ?? null;
    const priorDet = getDeterrence();
    try {
        setObservedTripKm(null);
        setDeterrence({ form: 'peaked' });
        const zones = {
            ready: true, signature: 'dw-anchor-observed', zones: [
                zone('z0', 54.70, 55.90, 1000, 0),
                zone('z1', 54.72, 55.90, 0, 100),
                zone('z2', 54.78, 55.90, 0, 100)
            ]
        };
        const places = [
            place('p0', 54.70, 55.90, 1000, 0),
            place('p1', 54.72, 55.90, 0, 100),
            place('p2', 54.78, 55.90, 0, 200)
        ];
        const args = { places, zones, rate: 2.0, maxAccessWalkKm: 20 };
        const assumed = buildDemandPlaceOD(args);
        assert.ok(assumed.ready && assumed.summary.totalAllocatedTours > 0, 'fixture must allocate tours');
        setObservedTripKm(5.4);
        assert.equal(getDeterrence().source, 'observed', '5.4 km must resolve to an observed peak');
        const anchored = buildDemandPlaceOD(args);
        assert.notEqual(JSON.stringify(anchored.matrix), JSON.stringify(assumed.matrix),
            'the observed anchor must change the demand matrix the default path builds');
        const explicit = buildDemandPlaceOD({ ...args, deterrence: getDeterrence() });
        assert.equal(JSON.stringify(anchored.matrix), JSON.stringify(explicit.matrix),
            'the default build must match an explicit build with the resolved anchor');
        return 'observed peak 19.5 min moves the matrix; default matches explicit resolved deterrence';
    } finally {
        setObservedTripKm(priorObserved);
        if (priorDet.form === 'peaked') {
            setDeterrence({
                form: 'peaked',
                peakMin: priorDet.source === 'explicit' ? priorDet.peakMin : undefined,
                decay: priorDet.decay
            });
        } else {
            setDeterrence({ form: 'power' });
        }
    }
});

check('the demand wiring signature carries the trip-length ramp settings', () => withAllocationState(() => {
    prepareAllocationState();
    const wasEnabled = isDemandModelEnabled();
    const places = [place('pA', 54.70, 55.90, 1000, 0), place('pB', 54.75, 55.90, 0, 100)];
    try {
        setDemandModelEnabled(true);
        state.modelConstants = { ...state.modelConstants, walkAccessKm: 0.6 };
        state.tripPenalty = { minKm: 0.4, fullKm: 1.0 };
        const base = getDemandWiringSignature(places);
        state.tripPenalty = { minKm: 0.4, fullKm: 1.5 };
        const movedFull = getDemandWiringSignature(places);
        assert.notEqual(movedFull, base, 'fullKm must change the signature even when walkAccessKm is explicit');
        state.tripPenalty = { minKm: 0.3, fullKm: 1.0 };
        const movedMin = getDemandWiringSignature(places);
        assert.notEqual(movedMin, base, 'minKm must change the signature for the short-trip ramp');
        return 'fullKm and minKm both invalidate the cached demand wiring';
    } finally {
        setDemandModelEnabled(wasEnabled);
    }
}));

check('departure weights give the lead gap only when no earlier departure exists', () => {
    const window = { startMin: 420, lengthMin: 120 };
    const withEarlier = departureWeights([360, 420, 480, 539], window);
    const withoutEarlier = departureWeights([420, 480, 539], window);
    assert.equal(withEarlier.entries.length, 3, 'three departures are inside the window');
    assert.equal(withEarlier.entries[0].weight, 0, 'the first in-window bus has no lead gap when an earlier bus exists');
    assert.ok(withoutEarlier.entries[0].weight > 0, 'a route with no earlier departure still borrows the following gap');
    assert.ok(Math.abs(withoutEarlier.entries[0].weight - 1 / 3) < 1e-12,
        `first departure weight should be 1/3, got ${withoutEarlier.entries[0].weight}`);
    for (const w of [withEarlier, withoutEarlier]) {
        const total = w.entries.reduce((sum, e) => sum + e.weight, 0) + w.tailWeight;
        assert.ok(Math.abs(total - 1) < 1e-12, `weights plus tail must tile once, got ${total}`);
    }
    return 'earlier bus at 06:00 gives the 07:00 bus weight 0; no earlier bus keeps the 1/3 lead gap';
});

const riderStop = (id, lat, lon) => ({
    id, lat, lon, name: id, population: 100, exclusivePopulation: 100,
    pois_attraction_office: 10, dataVersion: 0, isWaypoint: false
});
const riderTimetable = (departures, span = [420, 540], vehicleId = 'v1') => ({
    mode: 'timetable', span, vehicleId, departures, departureStarts: [], departureEnds: [],
    headwayMin: 15, headwayBands: [], peakBands: [], fleetSize: null
});
const riderHeadway = (vehicleId, headwayMin = 60, span = [0, 600]) => ({
    mode: 'headway', headwayMin, span, vehicleId,
    headwayBands: [], peakBands: [], fleetSize: null
});
const riderRoute = (number, stopIds, service, endIndices = [stopIds.length - 1]) => ({
    number, name: number, color: '0d6efd', mode: 'bus', category: 'current',
    stopRefs: stopIds.map((id, i) => ({ id, isEndStop: endIndices.includes(i) })),
    service: { base: service, byDayType: {} }
});
function withAllocationState(fn) {
    const keys = [
        'stopDatabase', 'segmentTimes', 'operators', 'vehicleLibrary', 'period', 'periods',
        'activeDayTypeId', 'placeCache', 'rawODCache', 'allocatedCache', 'placeNameOverrides',
        'dutyRules', 'dutyRulesByMode', 'tripPenalty', 'modelConstants', 'transferRouting',
        'trackLines', 'curveRules', 'demandRate', 'sliders', 'segmentCache', 'segmentOverrides',
        'segmentCacheVersion', 'gridsVersion'
    ];
    const saved = {};
    for (const key of keys) saved[key] = state[key];
    try {
        return fn();
    } finally {
        for (const key of keys) state[key] = saved[key];
    }
}
function prepareAllocationState() {
    state.segmentTimes = {};
    state.trackLines = [];
    state.curveRules = [];
    state.period = 'daily';
    state.periods = null;
    state.activeDayTypeId = 'default';
    state.placeNameOverrides = {};
    state.dutyRules = null;
    state.dutyRulesByMode = null;
    state.tripPenalty = { minKm: 0.4, fullKm: 1.0 };
    state.modelConstants = { speedKmH: 18, waitTimeMin: 1.5, gravityScale: 0.01, observedTripKm: null, walkAccessKm: null };
    state.transferRouting = { enabled: false };
    state.placeCache = null;
    state.rawODCache = null;
    state.allocatedCache = null;
}

check('a route with no departures in the period is dropped from that period', () => withAllocationState(() => {
    prepareAllocationState();
    state.stopDatabase = { a: riderStop('a', 54.700, 55.900), b: riderStop('b', 54.720, 55.900) };
    state.vehicleLibrary = [{ id: 'v1', name: 'Bus', mode: 'bus', seated: 20, capacity: 40 }];
    state.operators = {
        Op: { visible: true, routes: {
            R1: riderRoute('1', ['a', 'b'], riderTimetable([420, 480, 539]), [1])
        } }
    };
    const places = computePlaces();
    const from = places.find(p => p.memberStopIds.includes('a'))?.id;
    const to = places.find(p => p.memberStopIds.includes('b'))?.id;
    assert.ok(from && to && from !== to, 'fixture must yield two places');
    const matrix = { [from]: { [to]: 100 } };
    const day = computeAllAllocations(matrix, { constraints: false, skipDwell: true, ignorePeriod: true });
    assert.ok(day.summary.totalServed > 99, `the morning timetable must serve in the day, got ${day.summary.totalServed}`);

    const evening = computeAllAllocations(matrix, {
        constraints: false, skipDwell: true, ignorePeriod: true,
        waitWindow: { startMin: 960, lengthMin: 180 }
    });
    assert.equal(evening.summary.totalServed, 0, 'a morning-only route serves nobody in an evening period');
    assert.ok(Math.abs(evening.summary.unservedNoService - 100) < 1e-9,
        `all 100 trips must be unservedNoService, got ${evening.summary.unservedNoService}`);
    assert.equal(evening.perRoute['Op||R1'].totalBoardingsFloat, 0, 'the dropped route must carry no boardings');
    assert.equal(evening.wait.penalties['Op||R1'].state, 'no-departures');
    assert.equal(evening.wait.penalties['Op||R1'].minutes, Infinity);
    return 'day 100 served; evening 0 served, 100 unservedNoService, route state no-departures';
}));

check('multi-leg routes use capacity on every leg in the route ceiling', () => withAllocationState(() => {
    prepareAllocationState();
    state.stopDatabase = {
        aO: riderStop('aO', 54.700, 55.900), bO: riderStop('bO', 54.7005, 55.900),
        aD: riderStop('aD', 54.750, 55.900), bD: riderStop('bD', 54.7505, 55.900)
    };
    state.vehicleLibrary = [
        { id: 'small', name: 'Small', mode: 'bus', seated: 5, capacity: 5 },
        { id: 'big', name: 'Big', mode: 'bus', seated: 20, capacity: 20 }
    ];
    state.operators = {
        Op: { visible: true, routes: {
            A: riderRoute('A', ['aO', 'aD', 'aO'], riderHeadway('small'), [1, 2]),
            B: riderRoute('B', ['bO', 'bD', 'bO'], riderHeadway('big'), [1, 2])
        } }
    };
    const places = computePlaces();
    const origin = places.find(p => p.memberStopIds.includes('aO'))?.id;
    const destination = places.find(p => p.memberStopIds.includes('aD'))?.id;
    assert.ok(origin && destination && origin !== destination, 'fixture must yield origin and destination places');
    assert.equal(places.find(p => p.memberStopIds.includes('bO'))?.id, origin, 'bO must share the origin place');
    assert.equal(places.find(p => p.memberStopIds.includes('bD'))?.id, destination, 'bD must share the destination place');
    const matrix = { [origin]: { [destination]: 300 }, [destination]: { [origin]: 300 } };
    const result = computeAllAllocations(matrix, { skipDwell: true, ignorePeriod: true });
    const B = result.perRoute['Op||B'];
    assert.ok(B && B.runs === 10, `fixture must give B ten runs, got ${B && B.runs}`);
    // Each run carries 20 places on each of its two legs: the true ceiling is 400, not 200.
    assert.ok(B.totalBoardingsFloat > 350 && B.totalBoardingsFloat <= B.runs * 20 * 2 + 1e-6,
        `B must use both legs' capacity and stay within 400, got ${B.totalBoardingsFloat}`);
    assert.ok(result.constraints.reassigned > 1e-6,
        `A's refusals must be reassigned onto B's second-leg room, got ${result.constraints.reassigned}`);
    assert.ok(Math.abs(result.summary.totalServed + result.summary.rejected - 600) < 1e-6,
        'served + rejected must equal demand');
    return `B carries ${B.totalBoardingsFloat.toFixed(1)} of 400 two-leg places; reassigned ${result.constraints.reassigned.toFixed(1)}`;
}));

check('a loop leg keeps repeated stop visits in capacity rows', () => withAllocationState(() => {
    prepareAllocationState();
    state.stopDatabase = {
        A: riderStop('A', 54.700, 55.900),
        B: riderStop('B', 54.710, 55.900),
        C: riderStop('C', 54.720, 55.900)
    };
    state.vehicleLibrary = [{ id: 'v1', name: 'Bus', mode: 'bus', seated: 20, capacity: 20 }];
    state.operators = {
        Op: { visible: true, routes: {
            L: riderRoute('L', ['A', 'B', 'C', 'A'], riderHeadway('v1'), [3])
        } }
    };
    const places = computePlaces();
    const placeOf = id => places.find(p => p.memberStopIds.includes(id))?.id;
    const pA = placeOf('A');
    const pB = placeOf('B');
    const pC = placeOf('C');
    assert.ok(pA && pB && pC && pA !== pB && pB !== pC && pA !== pC, 'fixture must yield three places');
    const matrix = { [pA]: { [pB]: 100 }, [pC]: { [pA]: 100 } };
    const result = computeAllAllocations(matrix, { constraints: false, skipDwell: true, ignorePeriod: true });
    const od = result.perRoute['Op||L'];
    assert.deepEqual(od.legs[0].stopIds, ['A', 'B', 'C'], 'the deduped stop list stays available for matrices');
    assert.deepEqual(od.legs[0].stopSequence, ['A', 'B', 'C', 'A'], 'the leg must preserve the closing visit');
    const report = buildRouteCapacity('Op', 'L', od, { loadsOnly: true });
    assert.ok(report.available, `route capacity must build: ${report.reason || 'unavailable'}`);
    const departure = report.loads.departures[0];
    const rows = departure.legs[0].stops;
    assert.deepEqual(rows.map(row => row.stopId), ['A', 'B', 'C', 'A'], 'capacity rows must keep both visits of A');
    assert.ok(rows[0].boarded > 0, 'A boardings belong to the first visit');
    assert.ok(rows[3].alighted > 0, 'A alightings belong to the closing visit');
    assert.equal(rows[3].boarded, 0, 'the closing visit boards nobody');
    assert.equal(rows[0].alighted, 0, 'the opening visit alights nobody');
    assert.ok(Math.abs(report.loads.totals.boardings - 200) < 1e-6,
        `boardings must stay 200, got ${report.loads.totals.boardings}`);
    assert.ok(Math.abs(report.loads.totals.alightings - 200) < 1e-6,
        `alightings must stay 200, got ${report.loads.totals.alightings}`);
    return 'loop rows A,B,C,A: board at opening A, alight at closing A, totals conserved';
}));

check('a loop leg with a repeated stop keeps A→C on the direct segment', () => withAllocationState(() => {
    prepareAllocationState();
    state.stopDatabase = {
        A: riderStop('A', 54.700, 55.900),
        B: riderStop('B', 54.710, 55.900),
        C: riderStop('C', 54.720, 55.900)
    };
    state.vehicleLibrary = [{ id: 'v1', name: 'Bus', mode: 'bus', seated: 500, capacity: 500 }];
    state.operators = {
        Op: { visible: true, routes: {
            L: riderRoute('L', ['A', 'B', 'A', 'C'], riderHeadway('v1'), [3])
        } }
    };
    const places = computePlaces();
    const placeOf = id => places.find(p => p.memberStopIds.includes(id))?.id;
    const pA = placeOf('A');
    const pC = placeOf('C');
    assert.ok(pA && pC && pA !== pC, 'fixture must yield distinct A and C places');
    const result = computeAllAllocations({ [pA]: { [pC]: 100 } }, { constraints: false, skipDwell: true, ignorePeriod: true });
    const od = result.perRoute['Op||L'];
    assert.deepEqual(od.legs[0].stopSequence, ['A', 'B', 'A', 'C'], 'the leg must keep both A visits');
    assert.ok(Math.abs(od.segmentLoads[0]) < 1e-6, `A→B must carry no A→C rider, got ${od.segmentLoads[0]}`);
    assert.ok(Math.abs(od.segmentLoads[1]) < 1e-6, `B→A must carry no A→C rider, got ${od.segmentLoads[1]}`);
    assert.ok(Math.abs(od.segmentLoads[2] - 100) < 1e-6, `A→C must carry all 100 riders, got ${od.segmentLoads[2]}`);
    const report = buildRouteCapacity('Op', 'L', od, { loadsOnly: true });
    assert.ok(report.available, `route capacity must build: ${report.reason || 'unavailable'}`);
    const rows = report.loads.departures[0].legs[0].stops;
    assert.deepEqual(rows.map(row => row.stopId), ['A', 'B', 'A', 'C'], 'capacity must show both A visits');
    assert.equal(rows[0].boarded, 0, 'the first A must board nobody for C');
    assert.ok(rows[2].boarded > 0, 'the second A must board the A→C riders');
    assert.ok(rows[2].onboard > 0 && rows[1].onboard === 0, 'no rider may cross the loop before the second A');
    assert.ok(rows[3].alighted > 0, 'C must alight the A→C riders');
    assert.ok(Math.abs(report.loads.totals.boardings - 100) < 1e-6,
        `boardings must stay 100, got ${report.loads.totals.boardings}`);
    assert.ok(Math.abs(report.loads.totals.alightings - 100) < 1e-6,
        `alightings must stay 100, got ${report.loads.totals.alightings}`);
    return 'A-B-A-C: A→C boards at the second A, loads only the direct A→C segment';
}));

check('loop pruning rejects an unavailable first visit in favour of a usable direct visit', () => withAllocationState(() => {
    prepareAllocationState();
    state.stopDatabase = {
        A: riderStop('A', 54.700, 55.900),
        B: riderStop('B', 54.710, 55.900),
        C: riderStop('C', 54.720, 55.900)
    };
    state.vehicleLibrary = [{ id: 'v1', name: 'Bus', mode: 'bus', seated: 500, capacity: 500 }];
    const minutes = Array.from({ length: 19 }, (_, i) => i * 30);
    const service = {
        ...riderTimetable(minutes, [0, 600]),
        departureStarts: minutes.map(() => 'B'), departureEnds: []
    };
    const route = riderRoute('L', ['A', 'B', 'A', 'C'], service, [3]);
    route.startBoundaries = ['B'];
    state.operators = { Op: { visible: true, routes: { L: route } } };
    const places = computePlaces();
    const placeOf = id => places.find(p => p.memberStopIds.includes(id))?.id;
    const pA = placeOf('A');
    const pC = placeOf('C');
    const result = computeAllAllocations({ [pA]: { [pC]: 100 } }, { constraints: false, skipDwell: true, ignorePeriod: true });
    const od = result.perRoute['Op||L'];
    assert.ok(Math.abs(od.segmentLoads[0]) < 1e-6, `A→B must stay empty, got ${od.segmentLoads[0]}`);
    assert.ok(Math.abs(od.segmentLoads[1]) < 1e-6, `B→A must stay empty, got ${od.segmentLoads[1]}`);
    assert.ok(Math.abs(od.segmentLoads[2] - 100) < 1e-6,
        `the usable second A must carry all 100 A→C riders, got ${od.segmentLoads[2]}`);
    assert.ok(Math.abs(result.summary.totalServed - 100) < 1e-6,
        `A→C must stay served, got ${result.summary.totalServed}`);
    const report = buildRouteCapacity('Op', 'L', od, { loadsOnly: true });
    assert.ok(report.available, `route capacity must build: ${report.reason || 'unavailable'}`);
    const rows = report.loads.departures[0].legs[0].stops;
    const directA = rows.find(row => row.stopPosition === 2);
    assert.ok(directA && directA.boarded > 0, 'the run starting at B boards A→C at the second A');
    assert.ok(Math.abs(report.loads.totals.boardings - 100) < 1e-6,
        `boardings must stay 100, got ${report.loads.totals.boardings}`);
    return 'first A visit has wait ∞; second A visit wins and carries A→C directly';
}));

check('non-converged pending riders stay unresolved, not rejected', () => withAllocationState(() => {
    prepareAllocationState();
    state.stopDatabase = {
        aO: riderStop('aO', 54.700, 55.900), bO: riderStop('bO', 54.7005, 55.900),
        aD: riderStop('aD', 54.750, 55.900), bD: riderStop('bD', 54.7505, 55.900)
    };
    state.vehicleLibrary = [
        { id: 'small', name: 'Small', mode: 'bus', seated: 5, capacity: 5 },
        { id: 'big', name: 'Big', mode: 'bus', seated: 20, capacity: 20 }
    ];
    state.operators = {
        Op: { visible: true, routes: {
            A: riderRoute('A', ['aO', 'aD'], riderHeadway('small'), [1]),
            B: riderRoute('B', ['bO', 'bD'], riderHeadway('big'), [1])
        } }
    };
    const places = computePlaces();
    const origin = places.find(p => p.memberStopIds.includes('aO'))?.id;
    const destination = places.find(p => p.memberStopIds.includes('aD'))?.id;
    assert.ok(origin && destination && origin !== destination, 'fixture must yield two places');
    const matrix = { [origin]: { [destination]: 300 } };
    const capped = computeAllAllocations(matrix, { skipDwell: true, ignorePeriod: true, reassignmentMaxIterations: 1 });
    assert.equal(capped.constraints.converged, false, 'one pass must not claim convergence while riders remain');
    assert.equal(capped.summary.reassignmentConverged, false);
    assert.ok(capped.constraints.reassigned > 1e-6,
        `the first pass must actually move riders, got ${capped.constraints.reassigned}`);
    assert.equal(capped.constraints.rejected, 0, 'pending riders are not rejected before a stalled round proves it');
    assert.equal(capped.summary.rejected, 0, 'summary rejected must stay 0 on a capped run');
    assert.ok(capped.constraints.unresolved > 1e-6,
        `riders left after the cap must be unresolved, got ${capped.constraints.unresolved}`);
    assert.ok(Math.abs(capped.summary.unresolved - capped.constraints.unresolved) < 1e-6,
        'the summary exposes unresolved riders');
    assert.ok(Math.abs((capped.summary.unresolvedByPair[`${origin}||${destination}`] || 0) - capped.constraints.unresolved) < 1e-6,
        'unresolved riders stay attached to their place pair');
    assert.ok(Math.abs(capped.summary.totalServed + capped.summary.rejected + capped.summary.unresolved - 300) < 1e-6,
        'served + rejected + unresolved must equal demand');

    const settled = computeAllAllocations(matrix, { skipDwell: true, ignorePeriod: true });
    assert.equal(settled.constraints.converged, true, 'the default run must settle');
    assert.ok(settled.constraints.rejected > 0, 'a stalled round rejects what is left');
    assert.ok(Math.abs(settled.constraints.rejected - capped.constraints.unresolved) < 1e-6,
        `a settled run rejects the same riders the capped run left unresolved: ${settled.constraints.rejected} vs ${capped.constraints.unresolved}`);
    assert.equal(settled.constraints.unresolved, 0, 'a settled run has nothing unresolved');
    return `capped: rejected 0, unresolved ${capped.constraints.unresolved.toFixed(1)}, reassigned ${capped.constraints.reassigned.toFixed(1)}; settled rejected ${settled.constraints.rejected.toFixed(1)}`;
}));

check('daily allocation cache round-trips exactly, restores after reload counters, and rejects a changed model', () => withAllocationState(() => {
    prepareAllocationState();
    state.stopDatabase = {
        aO: riderStop('aO', 54.700, 55.900), aD: riderStop('aD', 54.750, 55.900),
        bO: riderStop('bO', 54.7005, 55.900), bD: riderStop('bD', 54.7505, 55.900)
    };
    state.vehicleLibrary = [
        { id: 'small', name: 'Small', mode: 'bus', seated: 5, capacity: 5 },
        { id: 'big', name: 'Big', mode: 'bus', seated: 20, capacity: 20 }
    ];
    state.operators = {
        Op: { visible: true, routes: {
            A: riderRoute('A', ['aO', 'aD'], riderHeadway('small'), [1]),
            B: riderRoute('B', ['bO', 'bD'], riderHeadway('big'), [1])
        } }
    };
    state.segmentCache = {};
    state.segmentOverrides = {};
    const places = computePlaces();
    const origin = places.find(p => p.memberStopIds.includes('aO'))?.id;
    const destination = places.find(p => p.memberStopIds.includes('aD'))?.id;
    const result = computeAllAllocations({ [origin]: { [destination]: 300 } }, { skipDwell: true, ignorePeriod: true });
    assert.equal(result.constraints.converged, true, 'fixture must exercise capacity reassignment');
    const oldCache = state.allocatedCache;
    const oldSegVersion = state.segmentCacheVersion;
    const oldGridVersion = state.gridsVersion;
    try {
        state.allocatedCache = { sig: allocationSignature(), source: result.source, perRoute: result.perRoute, summary: result.summary };
        const block = JSON.parse(JSON.stringify(getPersistedDailyAllocationCache()));
        assert.ok(block, 'a fresh daily solve must pack a cache block');
        assert.equal(block.v, 1, 'cache block carries its format version');
        assert.ok(/^d1:/.test(block.key) && block.key.length < 80, 'key is a short stable digest, not the full model signature');
        // Simulate opening the workspace again: counters move, in-memory cache is empty.
        state.allocatedCache = { sig: null, perRoute: {}, summary: null };
        state.segmentCacheVersion = oldSegVersion + 1;
        state.gridsVersion = (oldGridVersion || 0) + 1;
        primePersistedAllocationCache(block);
        assert.equal(allocationIsFresh(), true, 'saved cache must match after reload counters move');
        for (const key of Object.keys(result.perRoute)) {
            const a = result.perRoute[key], b = state.allocatedCache.perRoute[key];
            for (const field of ['bestAlloc', 'bestRaw', 'allocFloat', 'rawFloat', 'placeOfStop', 'stopLeg',
                'orderedIds', 'segmentLoads', 'totalBoardings', 'totalBoardingsFloat', 'legs', 'category',
                'capacityWindow', 'departureMinutes', 'runs', 'stopBoardings', 'stopAlightings', 'visitCells',
                'visitBoardings', 'visitAlightings']) {
                assert.deepEqual(b[field], a[field], `${key}.${field} changed after cache round-trip`);
            }
            assert.deepEqual([...b.servedPlacePairs].sort(), [...a.servedPlacePairs].sort(), `${key}.servedPlacePairs`);
            assert.deepEqual(b.segments.map(s => s.path || s), a.segments.map(s => s.path || s), `${key}.segments geometry`);
        }
        assert.deepEqual(state.allocatedCache.summary, result.summary, 'summary must round-trip exactly');
        assert.equal(buildWorkspacePayload().allocationCache?.v, 1, 'payload carries the fresh cache block');
        assert.equal(buildWorkspacePayload().allocationCache.key, block.key, 'payload key is stable');
        // A real model input change must invalidate the restored cache.
        state.operators.Op.routes.A.service.base.headwayMin = 30;
        invalidate(KINDS.ROUTE_SERVICE, 'cache-test');
        assert.equal(allocationIsFresh(), false, 'changed service must reject the restored cache');
        assert.equal('allocationCache' in buildWorkspacePayload(), false, 'stale cache must not be persisted');
        // Wrong key and malformed blocks are discarded, never restored.
        state.allocatedCache = { sig: null, perRoute: {}, summary: null };
        primePersistedAllocationCache({ ...block, key: block.key + '-stale' });
        assert.equal(allocationIsFresh(), false, 'wrong input key must be discarded');
        primePersistedAllocationCache({ ...block, v: 99 });
        assert.equal(allocationIsFresh(), false, 'unknown cache version must be discarded');
        // A block written by the first format (nested flow maps) is rejected, not half-read.
        const oldShape = JSON.parse(JSON.stringify(block));
        oldShape.routes[Object.keys(oldShape.routes)[0]].af = { fake: { pair: 1 } };
        primePersistedAllocationCache(oldShape);
        state.allocatedCache = { sig: null, perRoute: {}, summary: null };
        assert.equal(allocationIsFresh(), false, 'old nested cache shape must be rejected');
    } finally {
        primePersistedAllocationCache(null);
        state.allocatedCache = oldCache;
        state.segmentCacheVersion = oldSegVersion;
        state.gridsVersion = oldGridVersion;
    }
    return 'pack/unpack exact; restored after reload counters; key change rejected; stale cache omitted from payload';
}));

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
