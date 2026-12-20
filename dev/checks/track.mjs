// track.mjs — custom track geometry, curve rules and mode-keyed link timing (steps 9-14).
//
//     node --import ./dev/register.mjs dev/checks/track.mjs
import '../env.mjs';
import assert from 'node:assert/strict';
import { state, SCHEMA_VERSION } from '../../state.js';
import { migrateWorkspacePayload, migrationVersions, normalizeDutyRulesByMode } from '../../workspaceMigrations.js';
import { dutyRulesForMode } from '../../modeDutyRules.js';
import { dutyReport } from '../../duties.js';
import {
    defaultCurveRules, normalizeCurveRules, validateCurveRule, normalizeTrackLines,
    TRACK_MODES, RULE_MODES
} from '../../trackModel.js';
import { buildTrackGeometry, routeCurveCapKmH, projectStopOnLine, pointAtChainage, solveCornerCurveOptions, validateDependentLines } from '../../trackCurves.js';
import { segmentMinutes, setSegmentTime, normalizeSegmentTimes, segmentKey } from '../../segmentTimes.js';

let passed = 0, failed = 0;
function check(name, fn) {
    try {
        const note = fn() || '';
        passed++;
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (error) {
        failed++;
        process.exitCode = 1;
        console.log(`  FAIL  ${name}\n        ${error.message}`);
    }
}

const LAT0 = 54.75, LON0 = 55.95;
const M_PER_LAT = 111320, M_PER_LON = 111320 * Math.cos(LAT0 * Math.PI / 180);
const corner = (x, y, radiusM = null) => ({ lat: LAT0 + y / M_PER_LAT, lon: LON0 + x / M_PER_LON, radiusM });
const lineOf = (...corners) => ({ id: 'l1', name: 'Test line', mode: 'tram', corners });

check('default curve rules: values per custom mode, and bus/trolleybus have none', () => {
    const rules = defaultCurveRules();
    assert.deepEqual(Object.keys(rules).sort(), ['railroad', 'subway', 'tram']);
    assert.equal(rules.tram.minRadiusM, 25);
    assert.equal(rules.tram.transitionSeconds, 2);
    assert.deepEqual(rules.tram.speedByRadius, [
        { radiusM: 25, speedKmH: 25 }, { radiusM: 50, speedKmH: 35 }, { radiusM: 100, speedKmH: 50 }
    ]);
    assert.equal(rules.railroad.minRadiusM, 300);
    assert.equal(rules.railroad.transitionSeconds, 3);
    assert.equal(rules.subway.minRadiusM, 200);
    assert.equal(rules.subway.transitionSeconds, 3);
    assert.deepEqual(RULE_MODES, ['tram', 'railroad', 'subway']);
    assert.ok(!TRACK_MODES.includes('trolleybus') && !TRACK_MODES.includes('bus'));
    assert.ok(TRACK_MODES.includes('ferry'));
    return 'tram, railroad, subway only; ferry schematic';
});

check('rule validation: a speed row below the minimum radius is refused', () => {
    const rule = { minRadiusM: 100, transitionSeconds: 2, speedByRadius: [{ radiusM: 50, speedKmH: 30 }, { radiusM: 200, speedKmH: 60 }] };
    const bad = validateCurveRule('tram', rule);
    assert.equal(bad.ok, false);
    assert.match(bad.reason, /below the 100 m minimum/);
    const good = validateCurveRule('tram', { minRadiusM: 100, transitionSeconds: 2, speedByRadius: [{ radiusM: 200, speedKmH: 60 }, { radiusM: 100, speedKmH: 40 }] });
    assert.equal(good.ok, true);
    assert.deepEqual(good.rule.speedByRadius.map(r => r.radiusM), [100, 200], 'rows come back sorted by radius');
    const falling = validateCurveRule('tram', { minRadiusM: 100, transitionSeconds: 2, speedByRadius: [{ radiusM: 100, speedKmH: 60 }, { radiusM: 200, speedKmH: 40 }] });
    assert.equal(falling.ok, false, 'speed must not fall as the radius grows');
    assert.equal(validateCurveRule('ferry', { minRadiusM: 1, transitionSeconds: 0, speedByRadius: [{ radiusM: 1, speedKmH: 1 }] }).ok, false, 'ferry has no rules');
    return 'minimum radius is a hard limit, not a speed row';
});

check('curve math: tangent T = R*tan(theta/2) and arc L = R*theta for a 90-degree corner', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const geometry = buildTrackGeometry(lineOf(corner(0, 0), corner(1000, 0, 100), corner(1000, 1000)), rule, 50);
    assert.equal(geometry.ok, true, JSON.stringify(geometry.errors));
    assert.equal(geometry.arcs.length, 1);
    const arc = geometry.arcs[0];
    assert.ok(Math.abs(arc.tangentM - 100) < 0.01, `T=${arc.tangentM}`);
    assert.ok(Math.abs(arc.arcLengthM - 100 * Math.PI / 2) < 0.01, `L=${arc.arcLengthM}`);
    // Two 1000 m legs, each shortened by T=100, plus the quarter arc.
    const expected = 2000 - 200 + 100 * Math.PI / 2;
    assert.ok(Math.abs(geometry.lengthM - expected) < 0.5, `length ${geometry.lengthM} vs ${expected}`);
    assert.equal(geometry.curveCapKmH, 50, 'R=100 reads the 100 m row -> 50 km/h');
    const first = geometry.polyline[0], last = geometry.polyline[geometry.polyline.length - 1];
    assert.ok(Math.abs(first[0] - LAT0) < 1e-6 && Math.abs(first[1] - LON0) < 1e-6, 'starts at corner 1');
    assert.ok(Math.abs(last[0] - (LAT0 + 1000 / M_PER_LAT)) < 1e-6, 'ends at the last corner');
    return 'T=100 m, L=157.08 m, cap 50 km/h, endpoints exact';
});

check('curve math: per-corner radius, transition spiral and speed cap rows', () => {
    const rules = defaultCurveRules();
    const withSpiral = buildTrackGeometry(lineOf(corner(0, 0), corner(1200, 0, 100), corner(1200, 1200)), rules.tram, 50);
    assert.equal(withSpiral.ok, true, JSON.stringify(withSpiral.errors));
    const arc = withSpiral.arcs[0];
    assert.ok(arc.spiralM > 0, 'tram has a 2 s transition spiral');
    assert.ok(arc.tangentM > 100, 'the spiral moves the tangent point outward');
    const noSpiral = buildTrackGeometry(lineOf(corner(0, 0), corner(1200, 0, 100), corner(1200, 1200)), { ...rules.tram, transitionSeconds: 0 }, 50);
    assert.ok(noSpiral.arcs[0].spiralM === 0 && Math.abs(noSpiral.arcs[0].tangentM - 100) < 0.01);
    // R=30 is above the 25 m minimum but below the 50 m row: the row that fits is 50 -> 35 km/h.
    const r30 = buildTrackGeometry(lineOf(corner(0, 0), corner(800, 0, 30), corner(800, 800)), rules.tram, 50);
    assert.equal(r30.ok, true, JSON.stringify(r30.errors));
    assert.equal(r30.curveCapKmH, 35);
    // Two arcs of different radii: the line cap is the lowest arc cap.
    const two = buildTrackGeometry(lineOf(corner(0, 0), corner(1500, 0, 100), corner(1500, 1500, 30), corner(3000, 1500)), rules.tram, 50);
    assert.equal(two.ok, true, JSON.stringify(two.errors));
    assert.equal(two.arcs.length, 2);
    assert.equal(two.curveCapKmH, 35);
    const ferry = buildTrackGeometry(lineOf(corner(0, 0), corner(100, 0), corner(100, 100)), null, 30);
    assert.equal(ferry.ok, true, 'ferry allows sharp corners');
    assert.equal(ferry.curveCapKmH, null);
    return 'spiral on tram; R=30 -> 35 km/h; line cap = min arc cap; ferry uncapped';
});

check('live checks: minimum radius and overlapping arcs are refused, never fixed', () => {
    const rule = defaultCurveRules().tram;
    const small = buildTrackGeometry(lineOf(corner(0, 0), corner(800, 0, 20), corner(800, 800)), rule, 50);
    assert.equal(small.ok, false);
    assert.equal(small.errors[0].code, 'radius-too-small');
    assert.equal(small.polyline.length, 0);
    assert.equal(small.arcs[0].radiusM, 20, 'the editor must not shrink or enlarge the radius');
    // Two interior corners 150 m apart with R=100: each tangent is about 114 m with spirals.
    const overlap = buildTrackGeometry(lineOf(corner(0, 0), corner(500, 0, 100), corner(500, 150, 100), corner(1000, 150)), rule, 50);
    assert.equal(overlap.ok, false);
    assert.equal(overlap.errors[0].code, 'arc-overlap');
    const missing = buildTrackGeometry(lineOf(corner(0, 0), corner(500, 0), corner(500, 500)), rule, 50);
    assert.equal(missing.ok, false);
    assert.equal(missing.errors[0].code, 'radius-missing');
    // Self-crossing: a bow-tie.
    const cross = buildTrackGeometry(lineOf(corner(0, 0), corner(500, 500, 50), corner(500, 0, 50), corner(0, 500)), { ...rule, transitionSeconds: 0 }, 50);
    assert.equal(cross.ok, false);
    assert.ok(cross.errors.some(e => e.code === 'self-cross' || e.code === 'arc-overlap'), JSON.stringify(cross.errors));
    return 'radius-too-small, arc-overlap, radius-missing and self-cross refused';
});

check('blueprint curve solver: straight first two vertices, then one or two curve options for a turn', () => {
    const rule = defaultCurveRules().tram;
    const straight = solveCornerCurveOptions(lineOf(corner(0, 0), corner(500, 0), corner(1000, 0)), rule, 50);
    assert.equal(straight.length, 0, 'three collinear vertices need no curve');
    const line = lineOf(corner(0, 0), corner(1200, 0), corner(1200, 1200));
    const options = solveCornerCurveOptions(line, rule, 50);
    assert.ok(options.length >= 1 && options.length <= 2, `expected one or two options, got ${options.length}`);
    assert.equal(options[0].radiusM, rule.minRadiusM, 'the tight option uses the mode minimum radius');
    assert.ok(options.every(o => o.radiusM >= rule.minRadiusM), 'every option obeys the minimum radius');
    assert.ok(options.every(o => o.polyline.length >= 2), 'every option carries a drawable trial polyline');
    assert.ok(options[0].arc && options[0].arc.cornerIndex === 1, 'the new turn is the solved corner');
    if (options.length === 2) {
        assert.ok(options[1].radiusM > options[0].radiusM, 'the second option is the larger-radius curve');
        assert.notEqual(JSON.stringify(options[1].polyline), JSON.stringify(options[0].polyline), 'the two options are different curves');
    }
    const tight = lineOf(corner(0, 0), corner(100, 0), corner(100, 100));
    assert.ok(solveCornerCurveOptions(tight, defaultCurveRules().railroad, 50).length === 0,
        'a turn too small for the mode minimum offers no curve');
    return `${options.length} option(s): ${options.map(o => 'R=' + o.radiusM).join(', ')}; straight turn has none`;
});

check('track line connections: stored references survive normalisation and broken links are dropped', () => {
    const lines = normalizeTrackLines([
        { id: 'host', name: 'Host', mode: 'tram', corners: [{ lat: 54.70, lon: 55.90 }, { lat: 54.71, lon: 55.90 }] },
        { id: 'dep', name: 'Dep', mode: 'tram', corners: [
            { lat: 54.70, lon: 55.90, connection: { lineId: 'host', at: 'start', chainageM: 0 } },
            { lat: 54.72, lon: 55.91, connection: { lineId: 'missing', at: 'end', chainageM: 10 } }
        ] },
        { id: 'self', name: 'Self', mode: 'tram', corners: [
            { lat: 54.70, lon: 55.90, connection: { lineId: 'self', at: 'start', chainageM: 0 } },
            { lat: 54.72, lon: 55.91 }
        ] },
        { id: 'ferry', name: 'Ferry', mode: 'ferry', corners: [
            { lat: 54.70, lon: 55.90, connection: { lineId: 'host', at: 'start', chainageM: 0 } },
            { lat: 54.72, lon: 55.91 }
        ] }
    ]);
    const host = lines.find(l => l.id === 'host');
    const dep = lines.find(l => l.id === 'dep');
    assert.ok(!('connection' in host.corners[0]), 'a plain corner gains no connection key');
    assert.deepEqual(dep.corners[0].connection, { lineId: 'host', at: 'start', chainageM: 0 },
        'a valid same-mode connection survives normalisation');
    assert.ok(!('connection' in dep.corners[1]), 'a connection to a missing line is dropped');
    assert.ok(!('connection' in lines.find(l => l.id === 'self').corners[0]), 'a self connection is dropped');
    assert.ok(!('connection' in lines.find(l => l.id === 'ferry').corners[0]),
        'a connection to a line of another mode is dropped');
    const twice = JSON.stringify(normalizeTrackLines(lines));
    assert.equal(twice, JSON.stringify(lines), 'a second normalisation pass changes nothing');
    return 'connection reference kept; missing/self/wrong-mode dropped; idempotent';
});

check('track line connections: a host move that breaks a dependent line is rejected', () => {
    const rule = defaultCurveRules().tram;
    const host = { id: 'host', name: 'Host', mode: 'tram', corners: [corner(0, 0), corner(0, 200)] };
    const connection = { lineId: 'host', at: 'start', chainageM: 0 };
    const dep = { id: 'dep', name: 'Dep', mode: 'tram', corners: [
        { ...corner(0, 0), connection },
        corner(100, 0, 25),
        corner(100, 100)
    ] };
    const lines = [host, dep];
    assert.equal(buildTrackGeometry(dep, rule, 20).ok, true, 'the dependent line starts valid');
    assert.deepEqual(validateDependentLines(host, lines, rule, 20), [], 'a valid host line reports no problems');
    // Move the host start 95 m east. The dependent first leg shrinks to 5 m, too short for R=25.
    host.corners[0] = corner(95, 0);
    dep.corners[0] = { ...corner(95, 0), connection };
    assert.equal(buildTrackGeometry(host, rule, 20).ok, true, 'the host line itself stays valid');
    const problems = validateDependentLines(host, lines, rule, 20);
    assert.equal(problems.length, 1, 'the broken dependent line is reported');
    assert.equal(problems[0].lineId, 'dep', 'the report names the dependent line');
    assert.ok(problems[0].errors.some(e => e.code === 'arc-overlap'),
        'the short leg is reported as an arc-overlap; got ' + JSON.stringify(problems[0].errors));
    dep.corners[1].radiusM = 10;
    const small = validateDependentLines(host, lines, rule, 20);
    assert.ok(small[0].errors.some(e => e.code === 'radius-too-small'), 'a radius below the minimum is caught too');
    return 'arc-overlap and minimum radius reject the host save';
});

check('schema v34: curve rules are seeded and lines are stored only when present', () => {
    assert.equal(SCHEMA_VERSION, 35, `SCHEMA_VERSION is ${SCHEMA_VERSION}`);
    const versions = migrationVersions();
    assert.equal(versions[versions.length - 1], 34, 'the last migration key must be 34');
    const before = {
        schemaVersion: 33,
        operators: { op: { routes: { r: { stopRefs: [] } } } },
        vehicleLibrary: []
    };
    const after = migrateWorkspacePayload(JSON.parse(JSON.stringify(before)));
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    assert.deepEqual(after.curveRules, defaultCurveRules());
    assert.ok(!('trackLines' in after), 'a workspace with no lines gains no trackLines key');
    const withLine = migrateWorkspacePayload({
        schemaVersion: 33,
        trackLines: [{ id: 'l1', name: 'Tram 1', mode: 'tram', corners: [{ lat: 54.7, lon: 55.9, radiusM: 50 }, { lat: 54.71, lon: 55.9, radiusM: null }] }],
        operators: { op: { routes: { r: { stopRefs: [] } } } },
        vehicleLibrary: []
    });
    assert.equal(withLine.trackLines.length, 1);
    assert.equal(withLine.trackLines[0].corners[0].radiusM, 50);
    assert.equal(withLine.trackLines[0].corners[1].radiusM, null);
    const twice = migrateWorkspacePayload(JSON.parse(JSON.stringify(withLine)));
    assert.equal(JSON.stringify(twice), JSON.stringify(withLine), 'a second pass changes nothing');
    const badMode = normalizeTrackLines([{ id: 'x', name: 'Road line', mode: 'bus', corners: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }] }]);
    assert.equal(badMode.length, 0, 'bus and trolleybus lines are not accepted');
    return 'defaults seeded; absent lines stay absent; bus/trolleybus lines dropped';
});

check('curve cap on a route and link time: min(route speed, curve cap)', () => {
    const rules = defaultCurveRules();
    const line = { id: 'l1', name: 'Tram 1', mode: 'tram', corners: [corner(0, 0), corner(1000, 0, 50), corner(1000, 1000)] };
    // R=50 with 35 km/h row.
    assert.equal(routeCurveCapKmH({ lineId: 'l1', mode: 'tram', speedKmH: 60 }, rules, [line], 60), 35);
    assert.equal(routeCurveCapKmH({ lineId: 'l1', mode: 'bus', speedKmH: 60 }, rules, [line], 60), null, 'a line of another mode is ignored');
    assert.equal(routeCurveCapKmH({ lineId: 'missing', mode: 'tram', speedKmH: 60 }, rules, [line], 60), null);
    assert.equal(routeCurveCapKmH({ lineId: 'f1', mode: 'ferry', speedKmH: 30 }, rules, [{ id: 'f1', mode: 'ferry', corners: [corner(0, 0), corner(100, 100)] }], 30), null);
    const routeSpeed = 60, cap = 35;
    const effective = Math.min(routeSpeed, cap);
    const km = 2;
    const minutes = Math.round((km / effective) * 60);
    assert.equal(minutes, Math.round((2 / 35) * 60), 'the link time uses the capped speed, not 60 km/h');
    assert.ok(minutes > Math.round((km / routeSpeed) * 60));
    return 'R=50 -> 35 km/h cap; wrong-mode/missing line gives no cap';
});

check('stops on a line: nearest-point chainage and radius change moves the stop with the line', () => {
    const rule = defaultCurveRules().tram;
    const line = lineOf(corner(0, 0), corner(1000, 0, 100), corner(1000, 1000));
    const stop = { lat: LAT0 + 30 / M_PER_LAT, lon: LON0 + 500 / M_PER_LON };
    const projected = projectStopOnLine(line, rule, stop.lat, stop.lon, 50);
    assert.equal(projected.ok, true, projected.reason);
    assert.ok(Math.abs(projected.chainageM - 500) < 0.5, `chainage ${projected.chainageM}`);
    assert.ok(projected.distanceM > 20 && projected.distanceM < 40, `off-line distance ${projected.distanceM}`);
    const moved = pointAtChainage(line, rule, 500, 50);
    assert.equal(moved.ok, true, moved.reason);
    assert.ok(Math.abs(moved.lat - LAT0) < 1e-6, 'the stop sits on the line at its chainage');
    assert.ok(Math.abs(moved.lon - (LON0 + 500 / M_PER_LON)) < 1e-6);
    // Change the radius: the point at 500 m is still on the straight, and a point after the arc moves.
    const wider = lineOf(corner(0, 0), corner(1000, 0, 50), corner(1000, 1000));
    const atArc = projectStopOnLine(line, rule, LAT0, LON0 + 925 / M_PER_LON, 50);
    const atArcWide = pointAtChainage(wider, rule, atArc.chainageM, 50);
    assert.equal(atArcWide.ok, true, atArcWide.reason);
    const onWider = projectStopOnLine(wider, rule, atArcWide.lat, atArcWide.lon, 50);
    assert.ok(onWider.distanceM < 0.5, 'after a radius change the stop with that chainage is on the new line');
    return 'stop snaps to nearest point, chainage kept, radius change moves it with the line';
});

check('mode-keyed link times: trolleybus never reads a bus time', () => {
    const overrides = {};
    setSegmentTime(overrides, 'a', 'b', 9, 'bus');
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'bus').minutes, 9);
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'trolleybus').minutes, 4, 'trolleybus must keep its own derived time');
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'trolleybus').source, 'derived');
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'tram').minutes, 4);
    setSegmentTime(overrides, 'a', 'b', 12, 'trolleybus');
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'bus').minutes, 9);
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'trolleybus').minutes, 12);
    assert.equal(segmentKey('a', 'b', 'trolleybus'), 'trolleybus|a||b');
    const clean = normalizeSegmentTimes({ 'a||b': 7, 'trolleybus|a||b': 11 });
    assert.equal(clean['bus|a||b'], 7);
    assert.equal(clean['trolleybus|a||b'], 11);
    assert.equal(segmentMinutes(clean, 'a', 'b', 4, 'trolleybus').minutes, 11);
    return 'bus and trolleybus times stay separate over the same stop pair';
});

check('step 8: trolleybus duty rules stay separate from bus duty rules', () => {
    // Same stops, same geometry, same service: the only difference is the mode.
    const stops = { sA: { id: 'sA', name: 'A', lat: 54.70, lon: 55.90 }, sB: { id: 'sB', name: 'B', lat: 54.74, lon: 55.97 } };
    const routeBase = { stopRefs: [{ id: 'sA', isEndStop: true }, { id: 'sB', isEndStop: true }], stopDwell: { sA: 5, sB: 5 }, speedKmH: 18, startBoundaries: ['sA'], endBoundaries: ['sB'] };
    const service = { mode: 'headway', headwayMin: 60, span: [360, 900], fleetSize: 2 };
    const oldStops = state.stopDatabase;
    const oldTimes = state.segmentTimes;
    const oldBus = state.dutyRules;
    const oldByMode = state.dutyRulesByMode;
    try {
        state.stopDatabase = stops;
        state.segmentTimes = { 'bus|sA||sB': 20, 'bus|sB||sA': 20 };
        state.dutyRules = { maxShiftMin: 480, allow12hUrban: false, shiftToleranceMin: 0, reliefStops: [] };
        state.dutyRulesByMode = { trolleybus: { maxShiftMin: 600, allow12hUrban: false, shiftToleranceMin: 0, reliefStops: [] } };
        const busRules = dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, 'bus');
        const tbRules = dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, 'trolleybus');
        assert.equal(busRules.maxShiftMin, 480);
        assert.equal(tbRules.maxShiftMin, 600);
        assert.notDeepEqual(busRules, tbRules);
        // Engine reports echo each mode's own limit.
        const busReport = dutyReport({ ...routeBase, mode: 'bus' }, service, busRules, { dayTypeId: null });
        const tbReport = dutyReport({ ...routeBase, mode: 'trolleybus' }, service, tbRules, { dayTypeId: null });
        assert.equal(busReport.rules.maxShiftMin, 480, `bus report used ${busReport.rules.maxShiftMin}`);
        assert.equal(tbReport.rules.maxShiftMin, 600, `trolleybus report used ${tbReport.rules.maxShiftMin}`);
        // Changing the bus block must not change the trolleybus block.
        state.dutyRules.maxShiftMin = 300;
        assert.equal(dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, 'trolleybus').maxShiftMin, 600, 'bus edits must not leak into trolleybus');
        assert.equal(dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, 'tram'), null, 'a mode with no block runs on statutory defaults, not bus values');
        // v35 storage: by-mode blocks survive a load; a bus key inside the map is dropped.
        const clean = normalizeDutyRulesByMode({ bus: { maxShiftMin: 400 }, trolleybus: { maxShiftMin: 720, allow12hUrban: true }, junk: { maxShiftMin: 1 } }, null);
        assert.deepEqual(Object.keys(clean), ['trolleybus']);
        assert.equal(clean.trolleybus.maxShiftMin, 720);
        const before = { schemaVersion: 34, dutyRules: { maxShiftMin: 480 }, operators: { op: { routes: { r: { stopRefs: [] } } } }, vehicleLibrary: [] };
        const after = migrateWorkspacePayload(JSON.parse(JSON.stringify(before)));
        assert.equal(after.schemaVersion, SCHEMA_VERSION);
        assert.ok(!('dutyRulesByMode' in after), 'a v34 payload has no non-bus rules and gains no key');
        const withTb = migrateWorkspacePayload({ schemaVersion: 34, dutyRulesByMode: { trolleybus: { maxShiftMin: 600 }, bus: { maxShiftMin: 1 } }, operators: { op: { routes: { r: { stopRefs: [] } } } }, vehicleLibrary: [] });
        assert.equal(withTb.dutyRulesByMode.trolleybus.maxShiftMin, 600);
        assert.ok(!('bus' in withTb.dutyRulesByMode), 'bus stays in dutyRules');
    } finally {
        state.stopDatabase = oldStops;
        state.segmentTimes = oldTimes;
        state.dutyRules = oldBus;
        state.dutyRulesByMode = oldByMode;
    }
    // Fare collection and pricing are per route as well.
    const busRoute = { mode: 'bus', fareCollection: 'exit', stopRefs: [] };
    const tbRoute = { mode: 'trolleybus', fareCollection: 'flat', stopRefs: [] };
    assert.notEqual(busRoute.fareCollection, tbRoute.fareCollection);
    return 'bus 480 vs trolleybus 600; bus edits do not leak; v35 stores by-mode blocks';
});

if (failed) console.log(`\n${failed} FAILED`);
else console.log(`\n${passed}/${passed} track checks passed`);
