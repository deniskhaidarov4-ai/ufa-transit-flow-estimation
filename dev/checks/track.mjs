// track.mjs — custom track geometry, curve rules and mode-keyed link timing.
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
    normalizeRouteLineSequence, normalizeRouteStopPositions,
    TRACK_MODES, RULE_MODES, trackDraftSnapshot, applyTrackDraftSnapshot,
    connectionSideRule, connectionWithSide
} from '../../trackModel.js';
import {
    buildTrackGeometry, routeCurveCapKmH, projectStopOnLine, projectPointOnAxis, pointAtChainage,
    validateDependentLines, moveNodeInLine, insertNodeOnLine, solveCurveRadiusForTangentPoint,
    defaultSpiralM, convertCornerLineToSegments, curveProfileRadiusM, MAX_CURVE_RADIUS_M,
    lineClosureProblems, lineIsClosedLoop, customRoutePathResolver,
    lineTrackPolylines, lineEndConnectorPolylines, lineCrossoverPolylines, offsetPolylineM, DOUBLE_TRACK_SPACING_M,
    lineEndLoopHandle, lineCrossoverHandle, dragEndLoopHandle, dragCrossoverHandle,
    DOUBLE_TRACK_LOOP_DEPTH_M, DOUBLE_TRACK_LOOP_FLARE_M, DOUBLE_TRACK_CROSSOVER_LENGTH_M,
    routeLineSequenceOf, routeStopPositionsOf, routeSwitchProblems, syncStopWithLine, syncRouteStopsWithLines
} from '../../trackCurves.js';
import { segmentMinutes, setSegmentTime, normalizeSegmentTimes, segmentKey } from '../../segmentTimes.js';
import { getValidSegments } from '../../allocation.js';
import { buildRouteProfile } from '../../routeProfile.js';
import { buildWorkspacePayload } from '../../workspacePayload.js';
import { applyHydratedWorkspace } from '../../hydration.js';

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
const node = (x, y, id) => ({ id, lat: LAT0 + y / M_PER_LAT, lon: LON0 + x / M_PER_LON });
const corner = (x, y, radiusM = null) => ({ lat: LAT0 + y / M_PER_LAT, lon: LON0 + x / M_PER_LON, radiusM });
const lineOfNodes = (nodes, segments, mode = 'tram') => ({ id: 'l1', name: 'Test line', mode, nodes, segments });
const straight = (from, to, id = 's') => ({ id, kind: 'straight', from, to });
const curve = (from, to, radiusM, turn = 'left', spiralM = 0, id = 'c') => ({ id, kind: 'curve', from, to, radiusM, turn, spiralM });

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
    const bad = validateCurveRule('tram', { minRadiusM: 100, transitionSeconds: 2, speedByRadius: [{ radiusM: 50, speedKmH: 30 }, { radiusM: 200, speedKmH: 60 }] });
    assert.equal(bad.ok, false);
    assert.match(bad.reason, /below the 100 m minimum/);
    const good = validateCurveRule('tram', { minRadiusM: 100, transitionSeconds: 2, speedByRadius: [{ radiusM: 200, speedKmH: 60 }, { radiusM: 100, speedKmH: 40 }] });
    assert.equal(good.ok, true);
    assert.deepEqual(good.rule.speedByRadius.map(r => r.radiusM), [100, 200]);
    const falling = validateCurveRule('tram', { minRadiusM: 100, transitionSeconds: 2, speedByRadius: [{ radiusM: 100, speedKmH: 60 }, { radiusM: 200, speedKmH: 40 }] });
    assert.equal(falling.ok, false);
    assert.equal(validateCurveRule('ferry', { minRadiusM: 1, transitionSeconds: 0, speedByRadius: [{ radiusM: 1, speedKmH: 1 }] }).ok, false);
    return 'minimum radius is a hard limit, not a speed row';
});

check('explicit segments: a straight, a quarter circle and a straight build with the right length', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const nodes = [node(0, 0, 'a'), node(900, 0, 'b'), node(1000, 100, 'c'), node(1000, 1000, 'd')];
    const segments = [straight('a', 'b', 's1'), curve('b', 'c', 100, 'left', 0, 's2'), straight('c', 'd', 's3')];
    const geometry = buildTrackGeometry(lineOfNodes(nodes, segments), rule, 50);
    assert.equal(geometry.ok, true, JSON.stringify(geometry.errors));
    assert.equal(geometry.arcs.length, 1);
    const arc = geometry.arcs[0];
    assert.equal(arc.radiusM, 100);
    assert.ok(Math.abs(arc.thetaRad - Math.PI / 2) < 1e-4, `theta=${arc.thetaRad}`);
    assert.ok(Math.abs(arc.arcLengthM - 100 * Math.PI / 2) < 0.01, `arc=${arc.arcLengthM}`);
    const expected = 900 + 100 * Math.PI / 2 + 900;
    assert.ok(Math.abs(geometry.lengthM - expected) < 0.5, `length ${geometry.lengthM} vs ${expected}`);
    assert.equal(geometry.curveCapKmH, 50);
    const poly = geometry.polyline;
    const first = poly[0], last = poly[poly.length - 1];
    assert.ok(Math.abs(first[0] - LAT0) < 1e-6 && Math.abs(first[1] - LON0) < 1e-6);
    assert.ok(Math.abs(last[0] - (LAT0 + 1000 / M_PER_LAT)) < 1e-6);
    return 'straight, R=100 arc, straight; cap 50 km/h';
});

check('curve math: per-segment radii, transitions and the lowest radius sets the line cap', () => {
    const rules = defaultCurveRules();
    const nodes = [node(0, 0, 'a'), node(900, 0, 'b'), node(1000, 100, 'c'), node(1000, 1000, 'd')];
    const noSpiral = buildTrackGeometry(lineOfNodes(nodes, [
        straight('a', 'b', 's1'), curve('b', 'c', 100, 'left', 0, 's2'), straight('c', 'd', 's3')
    ]), { ...rules.tram, transitionSeconds: 0 }, 50);
    assert.ok(noSpiral.arcs[0].spiralM === 0 && Math.abs(noSpiral.arcs[0].thetaRad - Math.PI / 2) < 1e-4);
    const withSpiral = buildTrackGeometry(lineOfNodes(nodes, [
        straight('a', 'b', 's1'), curve('b', 'c', 100, 'left', defaultSpiralM(rules.tram, 50), 's2'), straight('c', 'd', 's3')
    ]), rules.tram, 50);
    assert.equal(withSpiral.ok, false, 'a spiral changes the tangent points, so this old layout is refused');
    // A spiral curve with the correct tangent layout builds and keeps its stored transition.
    const Ls = defaultSpiralM(rules.tram, 50);
    const R = 100, theta = Math.PI / 2;
    const p = Ls * Ls / (24 * R);
    const q = Ls / 2 - Ls * Ls * Ls / (240 * R * R);
    const T = (R + p) * Math.tan(theta / 2) + q;
    const chord = Math.SQRT2 * T;
    const Cx = 1200 + chord / Math.SQRT2, Cy = chord / Math.SQRT2;
    const nodes2 = [node(0, 0, 'a'), node(1200, 0, 'b'), node(Cx, Cy, 'c'), node(Cx, Cy + 1000, 'd')];
    const spiral = buildTrackGeometry(lineOfNodes(nodes2, [
        straight('a', 'b', 's1'), curve('b', 'c', 100, 'left', Ls, 's2'), straight('c', 'd', 's3')
    ]), rules.tram, 50);
    assert.ok(spiral.ok, JSON.stringify(spiral.errors));
    assert.ok(spiral.arcs[0].spiralM > 0, 'the stored transition is used');
    assert.ok(Math.abs(spiral.arcs[0].thetaRad - Math.PI / 2) < 0.002, `theta=${spiral.arcs[0].thetaRad}`);
    // One R=30 curve above the 25 m minimum reads the 50 m speed row -> 35 km/h.
    const small30 = lineOfNodes([node(0, 0, 'a'), node(30, 30, 'b')], [curve('a', 'b', 30, 'left', 0, 'c')]);
    const g30 = buildTrackGeometry(small30, rules.tram, 50);
    assert.equal(g30.ok, true, JSON.stringify(g30.errors));
    assert.equal(g30.curveCapKmH, 35, 'R=30 reads the 50 m row');
    const ferryLine = lineOfNodes([node(0, 0, 'a'), node(100, 0, 'b'), node(100, 100, 'c')], [
        straight('a', 'b', 's1'), straight('b', 'c', 's2')
    ], 'ferry');
    const ferry = buildTrackGeometry(ferryLine, null, 30);
    assert.equal(ferry.ok, true, 'ferry allows sharp joints');
    assert.equal(ferry.curveCapKmH, null);
    return 'spiral stored; R=30 -> 35 km/h; ferry uncapped';
});

check('segment rules: radius below minimum, long chord, kink and self-cross are refused', () => {
    const rule = defaultCurveRules().tram;
    const small = buildTrackGeometry(lineOfNodes([node(0, 0, 'a'), node(50, 0, 'b')], [curve('a', 'b', 20, 'left', 0, 'c')]), rule, 50);
    assert.equal(small.ok, false);
    assert.equal(small.errors[0].code, 'radius-too-small');
    const long = buildTrackGeometry(lineOfNodes([node(0, 0, 'a'), node(500, 0, 'b')], [curve('a', 'b', 100, 'left', 0, 'c')]), rule, 50);
    assert.equal(long.ok, false);
    assert.ok(long.errors.some(e => e.code === 'curve-chord-too-long'), JSON.stringify(long.errors));
    const kink = buildTrackGeometry(lineOfNodes([node(0, 0, 'a'), node(200, 0, 'b'), node(200, 200, 'c')], [
        straight('a', 'b', 's1'), straight('b', 'c', 's2')
    ]), rule, 50);
    assert.equal(kink.ok, false);
    assert.ok(kink.errors.some(e => e.code === 'joint-kink'), JSON.stringify(kink.errors));
    const ferryKink = buildTrackGeometry(lineOfNodes([node(0, 0, 'a'), node(200, 0, 'b'), node(200, 200, 'c')], [
        straight('a', 'b', 's1'), straight('b', 'c', 's2')
    ], 'ferry'), null, 50);
    assert.equal(ferryKink.ok, true, 'ferry keeps its sharp schematic joints');
    const missing = buildTrackGeometry(lineOfNodes([node(0, 0, 'a'), node(100, 100, 'b')], [curve('a', 'b', null, 'left', 0, 'c')]), rule, 50);
    assert.equal(missing.ok, false);
    const crossLine = lineOfNodes([
        node(0, 0, 'a'), node(300, 300, 'b'), node(300, 0, 'c'), node(0, 300, 'd')
    ], [straight('a', 'b', 's1'), straight('b', 'c', 's2'), straight('c', 'd', 's3')], 'ferry');
    const cross = buildTrackGeometry(crossLine, null, 50);
    assert.equal(cross.ok, false);
    assert.ok(cross.errors.some(e => e.code === 'self-cross'));
    return 'minimum radius, curve length, joint kink, missing radius and self-cross refused';
});

check('old corner line migration keeps the radius, path, cap and stop chainage', () => {
    const rules = defaultCurveRules();
    const oldLine = {
        id: 'old', name: 'Old tram', mode: 'tram',
        corners: [corner(0, 0), corner(1200, 0, 100), corner(1200, 1200)]
    };
    const oldGeometry = convertCornerLineToSegments(cloneJson(oldLine), rules.tram, 50);
    assert.equal(oldGeometry.needsReview, undefined);
    assert.equal(oldGeometry.corners, undefined);
    assert.ok(Array.isArray(oldGeometry.nodes) && oldGeometry.nodes.length >= 4);
    assert.equal(oldGeometry.segments.filter(s => s.kind === 'curve').length, 1);
    const curveSeg = oldGeometry.segments.find(s => s.kind === 'curve');
    assert.equal(curveSeg.radiusM, 100);
    assert.equal(curveSeg.turn, 'left');
    assert.ok(curveSeg.spiralM > 0);
    const geometry = buildTrackGeometry(oldGeometry, rules.tram, 50);
    assert.equal(geometry.ok, true, JSON.stringify(geometry.errors));
    assert.equal(geometry.arcs.length, 1);
    assert.equal(geometry.curveCapKmH, 50);
    assert.ok(Math.abs(geometry.arcs[0].radiusM - 100) < 1e-6);
    assert.ok(Math.abs(geometry.arcs[0].thetaRad - Math.PI / 2) < 0.002, `theta=${geometry.arcs[0].thetaRad}`);
    // Old length: two 1200 m legs, tangent T with a spiral, plus the shortened circular arc.
    const Ls = (50 / 3.6) * 2;
    const p = Ls * Ls / (2400);
    const q = Ls / 2 - Ls * Ls * Ls / (240 * 100 * 100);
    const T = (100 + p) + q;
    const arcLen = 100 * (Math.PI / 2 - 2 * (Ls / 200));
    const expected = 2400 - 2 * T + 2 * Ls + arcLen;
    assert.ok(Math.abs(geometry.lengthM - expected) < 0.5, `migrated length ${geometry.lengthM} vs ${expected}`);
    // A stop's chainage still points at the same place on the line.
    const stopAt = pointAtChainage(oldGeometry, rules.tram, 600, 50);
    assert.equal(stopAt.ok, true);
    assert.ok(Math.abs(stopAt.lon - (LON0 + 600 / M_PER_LON)) < 1e-6);
    // An old line with a missing radius becomes a straight review chain and loses no points.
    const bad = convertCornerLineToSegments({
        id: 'bad', name: 'Bad', mode: 'tram',
        corners: [corner(0, 0), corner(500, 0), corner(500, 500)]
    }, rules.tram, 20);
    assert.equal(bad.needsReview, true);
    assert.equal(bad.nodes.length, 3);
    assert.equal(bad.segments.length, 2);
    assert.ok(bad.segments.every(s => s.kind === 'straight'));
    return `migrated ${oldGeometry.nodes.length} nodes, ${oldGeometry.segments.length} segments; length ${geometry.lengthM.toFixed(1)} m`;
});

check('tangent solver and node move keep an explicit straight-curve chain smooth', () => {
    const rule = { ...defaultCurveRules().tram, minRadiusM: 25, transitionSeconds: 0 };
    const solved = solveCurveRadiusForTangentPoint({ x: 0, y: 0 }, 0, { x: 100, y: 100 }, 0);
    assert.equal(solved.ok, true, solved.reason);
    assert.equal(solved.turn, 'left');
    assert.ok(Math.abs(solved.radiusM - 100) < 0.01, `R=${solved.radiusM}`);
    const nodes = [node(0, 0, 'a'), node(500, 0, 'b'), node(600, 100, 'c')];
    const segments = [straight('a', 'b', 's1'), curve('b', 'c', 100, 'left', 0, 's2')];
    const line = lineOfNodes(nodes, segments);
    assert.equal(buildTrackGeometry(line, rule, 50).ok, true);
    // Drag the curve end node 30 m north-east. The previous curve is re-solved tangent to the straight.
    const targetLat = LAT0 + 130 / M_PER_LAT;
    const targetLon = LON0 + 630 / M_PER_LON;
    const moved = moveNodeInLine(line, 2, targetLat, targetLon, rule, 50);
    assert.equal(moved.ok, true, moved.reason);
    assert.equal(moved.line.nodes[2].lat, targetLat);
    assert.equal(moved.line.nodes[2].lon, targetLon);
    assert.ok(Math.abs(moved.line.segments[1].radiusM - 100) > 0.001, 'radius changed to reach the moved point');
    assert.equal(buildTrackGeometry(moved.line, rule, 50).ok, true);
    // A curve too tight for the minimum is refused.
    const tight = moveNodeInLine(line, 2, LAT0 + 10 / M_PER_LAT, LON0 + 505 / M_PER_LON, rule, 50);
    assert.equal(tight.ok, false);
    // Clicking a turn in the editor uses this solver, so an explicit curve is built exactly tangent.
    const editCurve = solveCurveRadiusForTangentPoint({ x: 500, y: 0 }, 0, { x: 630, y: 130 }, 0);
    const clickLine = lineOfNodes([node(0, 0, 'a'), node(500, 0, 'b'), node(630, 130, 'c')], [
        straight('a', 'b', 's1'), curve('b', 'c', editCurve.radiusM, editCurve.turn, 0, 's2')
    ]);
    const g = buildTrackGeometry(clickLine, rule, 50);
    assert.equal(g.ok, true, JSON.stringify(g.errors));
    return `R=${editCurve.radiusM.toFixed(1)} m tangent curve from a map click`;
});

check('add point on line: straight splits into two straights and a curve into two tangent curves', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const straightLine = lineOfNodes([node(0, 0, 'a'), node(500, 0, 'b')], [straight('a', 'b', 's1')]);
    const mid = pointAtChainage(straightLine, rule, 250, 50);
    assert.equal(mid.ok, true);
    const splitStraight = insertNodeOnLine(straightLine, 0, mid.lat, mid.lon, rule, 50);
    assert.equal(splitStraight.ok, true, splitStraight.reason);
    assert.equal(splitStraight.line.nodes.length, 3);
    assert.equal(splitStraight.line.segments.length, 2);
    assert.ok(splitStraight.line.segments.every(s => s.kind === 'straight'));
    assert.ok(Math.abs(buildTrackGeometry(splitStraight.line, rule, 50).lengthM - 500) < 0.5);
    const curveLine = lineOfNodes([node(0, 0, 'a'), node(100, 100, 'b')], [curve('a', 'b', 100, 'left', 0, 'c')]);
    assert.equal(buildTrackGeometry(curveLine, rule, 50).ok, true);
    const arcMid = pointAtChainage(curveLine, rule, buildTrackGeometry(curveLine, rule, 50).lengthM / 2, 50);
    const splitCurve = insertNodeOnLine(curveLine, 0, arcMid.lat, arcMid.lon, rule, 50);
    assert.equal(splitCurve.ok, true, splitCurve.reason);
    assert.equal(splitCurve.line.nodes.length, 3);
    assert.ok(splitCurve.line.segments.every(s => s.kind === 'curve'));
    const beforeLen = buildTrackGeometry(curveLine, rule, 50).lengthM;
    const afterLen = buildTrackGeometry(splitCurve.line, rule, 50).lengthM;
    assert.ok(Math.abs(beforeLen - afterLen) < 0.5, 'splitting a curve keeps its length');
    return 'straight split keeps length 500 m; curve split keeps tangent and arc length';
});

check('track line connections: stored references survive normalisation and broken links are dropped', () => {
    const lines = normalizeTrackLines([
        { id: 'host', name: 'Host', mode: 'tram', nodes: [node(0, 0, 'h1'), node(0, 200, 'h2')], segments: [straight('h1', 'h2', 'hs')] },
        { id: 'dep', name: 'Dep', mode: 'tram', nodes: [
            { ...node(0, 0, 'd1'), connection: { lineId: 'host', at: 'start', chainageM: 0 } },
            { ...node(100, 0, 'd2'), connection: { lineId: 'missing', at: 'end', chainageM: 10 } }
        ], segments: [straight('d1', 'd2', 'ds')] },
        { id: 'self', name: 'Self', mode: 'tram', nodes: [
            { ...node(0, 0, 's1'), connection: { lineId: 'self', at: 'start', chainageM: 0 } },
            node(100, 0, 's2')
        ], segments: [straight('s1', 's2', 'ss')] },
        { id: 'ferry', name: 'Ferry', mode: 'ferry', nodes: [
            { ...node(0, 0, 'f1'), connection: { lineId: 'host', at: 'start', chainageM: 0 } },
            node(100, 0, 'f2')
        ], segments: [straight('f1', 'f2', 'fs')] }
    ]);
    const host = lines.find(l => l.id === 'host');
    const dep = lines.find(l => l.id === 'dep');
    assert.ok(!('connection' in host.nodes[0]), 'a plain point gains no connection key');
    assert.deepEqual(dep.nodes[0].connection, { lineId: 'host', at: 'start', chainageM: 0 },
        'a valid same-mode connection survives normalisation');
    assert.ok(!('connection' in dep.nodes[1]), 'a connection to a missing line is dropped');
    assert.ok(!('connection' in lines.find(l => l.id === 'self').nodes[0]), 'a self connection is dropped');
    assert.ok(!('connection' in lines.find(l => l.id === 'ferry').nodes[0]),
        'a connection to a line of another mode is dropped');
    const twice = JSON.stringify(normalizeTrackLines(lines));
    assert.equal(twice, JSON.stringify(lines), 'a second normalisation pass changes nothing');
    return 'connection reference kept; missing/self/wrong-mode dropped; idempotent';
});

check('dependent geometry validation catches a connected line that no longer obeys the rules', () => {
    const rule = defaultCurveRules().tram;
    const host = { ...lineOfNodes([node(0, 0, 'h1'), node(0, 200, 'h2')], [straight('h1', 'h2', 'hs')]), id: 'host' };
    const connection = { lineId: 'host', at: 'start', chainageM: 0 };
    const dep = { ...lineOfNodes([
        { ...node(0, 0, 'd1'), connection },
        node(100, 0, 'd2'), node(200, 0, 'd3')
    ], [straight('d1', 'd2', 's1'), straight('d2', 'd3', 's2')]), id: 'dep', name: 'Dep' };
    const lines = [host, dep];
    assert.equal(buildTrackGeometry(dep, rule, 20).ok, true, 'the dependent line starts valid');
    assert.deepEqual(validateDependentLines(host, lines, rule, 20), [], 'a valid host line reports no problems');
    // Move the connected first point, then bend the dependent's next segment: a kink appears.
    dep.nodes[0] = { ...node(95, 0, 'd1'), connection };
    dep.nodes[1] = node(195, 10, 'd2');
    assert.equal(buildTrackGeometry(dep, rule, 20).ok, false);
    const problems = validateDependentLines(host, lines, rule, 20);
    assert.equal(problems.length, 1, 'the broken dependent line is reported');
    assert.equal(problems[0].lineId, 'dep', 'the report names the dependent line');
    assert.ok(problems[0].errors.some(e => e.code === 'joint-kink' || e.code === 'radius-too-small'),
        'the broken dependent line is reported with its error; got ' + JSON.stringify(problems[0].errors));
    return 'a broken dependent is reported and blocks the host save';
});

check('split a migrated curve at 25%, 50% and 75% at 50 km/h, including inside its transitions', () => {
    const rules = defaultCurveRules();
    const oldLine = {
        id: 'old50', name: 'Old 50 km/h tram', mode: 'tram',
        corners: [corner(0, 0), corner(1200, 0, 50), corner(1200, 1200)]
    };
    const line = convertCornerLineToSegments(oldLine, rules.tram, 50);
    const before = buildTrackGeometry(line, rules.tram, 50);
    assert.equal(before.ok, true, JSON.stringify(before.errors));
    const curveIndex = before.segments.findIndex(s => s.kind === 'curve');
    const curveInfo = before.segments[curveIndex];
    assert.equal(curveInfo.radiusM, 50);
    assert.equal(before.curveCapKmH, 35);
    assert.ok(curveInfo.spiralM > 0, 'the migrated curve has transition spirals');
    const arcLengthM = curveInfo.radiusM * curveInfo.arcSweepRad;
    const localAt = frac => (curveInfo.endChainageM - curveInfo.startChainageM) * frac;
    // 25% is inside the entry spiral; 75% is inside the exit spiral at this speed.
    assert.ok(localAt(0.25) < curveInfo.spiralM, '25% lies in the entry spiral');
    assert.ok(localAt(0.75) > curveInfo.spiralM + arcLengthM, '75% lies in the exit spiral');
    const details = [];
    for (const frac of [0.25, 0.5, 0.75]) {
        const chainageM = curveInfo.startChainageM + localAt(frac);
        const clicked = pointAtChainage(line, rules.tram, chainageM, 50);
        assert.equal(clicked.ok, true);
        const result = insertNodeOnLine(line, curveIndex, clicked.lat, clicked.lon, rules.tram, 50);
        assert.equal(result.ok, true, `${Math.round(frac * 100)}%: ${result.reason}`);
        assert.equal(result.line.nodes.length, line.nodes.length + 1);
        assert.equal(result.line.segments.length, line.segments.length + 1);
        const left = result.line.segments[curveIndex];
        const right = result.line.segments[curveIndex + 1];
        assert.equal(left.kind, 'curve');
        assert.equal(right.kind, 'curve');
        const leftRadiusM = curveProfileRadiusM(left.profile);
        const rightRadiusM = curveProfileRadiusM(right.profile);
        assert.ok(Math.abs(left.radiusM - leftRadiusM) < 1e-9, `left radius ${left.radiusM} is its geometric value ${leftRadiusM}`);
        assert.ok(Math.abs(right.radiusM - rightRadiusM) < 1e-9, `right radius ${right.radiusM} is its geometric value ${rightRadiusM}`);
        assert.ok(Math.abs(result.geometry.segments[curveIndex].radiusM - leftRadiusM) < 1e-9, 'geometry reports the left geometric radius');
        assert.ok(Math.abs(result.geometry.segments[curveIndex + 1].radiusM - rightRadiusM) < 1e-9, 'geometry reports the right geometric radius');
        if (frac === 0.25) {
            assert.ok(left.radiusM > 50.5, `25% left piece inside the entry spiral has radius ${left.radiusM}`);
            assert.ok(Math.abs(right.radiusM - 50) < 1e-9, 'the 25% right piece still reaches R=50');
        } else if (frac === 0.5) {
            assert.ok(Math.abs(left.radiusM - 50) < 1e-9 && Math.abs(right.radiusM - 50) < 1e-9, 'the 50% pieces both reach R=50');
        } else {
            assert.ok(Math.abs(left.radiusM - 50) < 1e-9, 'the 75% left piece still reaches R=50');
            assert.ok(right.radiusM > 50.5, `75% right piece inside the exit spiral has radius ${right.radiusM}`);
        }
        assert.ok(Array.isArray(left.profile) && left.profile.length > 0, 'the left curve has a curvature profile');
        assert.ok(Array.isArray(right.profile) && right.profile.length > 0, 'the right curve has a curvature profile');
        assert.equal(buildTrackGeometry(result.line, rules.tram, 50).ok, true, `${Math.round(frac * 100)}% split builds`);
        assert.ok(Math.abs(result.geometry.lengthM - before.lengthM) < 0.5,
            `${Math.round(frac * 100)}% split keeps the length (${result.geometry.lengthM} vs ${before.lengthM})`);
        assert.equal(result.geometry.curveCapKmH, 35, 'the split keeps the same curve speed cap');
        const node = result.line.nodes[curveIndex + 1];
        const onOld = projectStopOnLine(line, rules.tram, node.lat, node.lon, 50);
        assert.equal(onOld.ok, true);
        assert.ok(onOld.distanceM < 0.1, `${Math.round(frac * 100)}% node stays on the old path (${onOld.distanceM} m)`);
        assert.ok(Math.abs(onOld.chainageM - chainageM) < 0.5, 'the new node keeps the clicked chainage');
        // Save and reload: normalisation keeps the profile and fills its geometric radius.
        const stale = cloneJson(result.line);
        stale.segments[curveIndex].radiusM = 50;
        const normalized = normalizeTrackLines([stale]);
        assert.equal(normalized.length, 1);
        assert.equal(normalized[0].segments[curveIndex].profile?.length > 0, true, 'normalisation keeps the profile');
        assert.ok(Math.abs(normalized[0].segments[curveIndex].radiusM - leftRadiusM) < 1e-9,
            'normalisation replaces an old shared radius with the geometric one');
        const rebuilt = buildTrackGeometry(normalized[0], rules.tram, 50);
        assert.equal(rebuilt.ok, true, 'the normalized split line builds');
        assert.ok(Math.abs(rebuilt.lengthM - before.lengthM) < 0.5);
        details.push(`${Math.round(frac * 100)}%`);
    }
    return `${details.join(', ')} split; 25% and 75% inside transitions; path, length, cap kept`;
});

check('split an already-split curve again inside a transition spiral at 50 km/h', () => {
    const rules = defaultCurveRules();
    const oldLine = {
        id: 'old50', name: 'Old 50 km/h tram', mode: 'tram',
        corners: [corner(0, 0), corner(1200, 0, 50), corner(1200, 1200)]
    };
    const line = convertCornerLineToSegments(oldLine, rules.tram, 50);
    const original = buildTrackGeometry(line, rules.tram, 50);
    assert.equal(original.ok, true, JSON.stringify(original.errors));
    const curveIndex = original.segments.findIndex(s => s.kind === 'curve');
    const curveInfo = original.segments[curveIndex];
    assert.equal(original.curveCapKmH, 35);
    const firstChainageM = curveInfo.startChainageM + curveInfo.lengthM * 0.25;
    const firstPoint = pointAtChainage(line, rules.tram, firstChainageM, 50);
    const first = insertNodeOnLine(line, curveIndex, firstPoint.lat, firstPoint.lon, rules.tram, 50);
    assert.equal(first.ok, true, first.reason);
    assert.ok(Math.abs(first.geometry.lengthM - original.lengthM) < 0.5, 'the first split keeps the length');
    assert.equal(first.geometry.curveCapKmH, 35, 'the first split keeps the curve cap');

    // The right piece is already split. Split it again at 75% of the old curve, inside its exit spiral.
    const rightIndex = curveIndex + 1;
    const rightSeg = first.line.segments[rightIndex];
    const rightInfo = first.geometry.segments[rightIndex];
    assert.equal(rightSeg.kind, 'curve');
    assert.ok(Array.isArray(rightSeg.profile) && rightSeg.profile.length >= 2, 'the right piece has a profile');
    const exitElement = rightSeg.profile[rightSeg.profile.length - 1];
    assert.ok(exitElement.fromCurvature > 0 && Math.abs(exitElement.toCurvature) < 1e-12, 'the last profile element is the exit spiral');
    const exitStartM = rightSeg.profile.slice(0, -1).reduce((sum, el) => sum + el.lengthM, 0);
    const secondChainageM = curveInfo.startChainageM + curveInfo.lengthM * 0.75;
    const secondLocalM = secondChainageM - rightInfo.startChainageM;
    assert.ok(secondLocalM > exitStartM && secondLocalM < rightInfo.lengthM, 'the second split lies inside the exit spiral');
    const secondPoint = pointAtChainage(first.line, rules.tram, secondChainageM, 50);
    assert.equal(secondPoint.ok, true);
    const second = insertNodeOnLine(first.line, rightIndex, secondPoint.lat, secondPoint.lon, rules.tram, 50);
    assert.equal(second.ok, true, second.reason);
    assert.equal(second.line.nodes.length, line.nodes.length + 2);
    assert.equal(second.line.segments.length, line.segments.length + 2);
    const curveSegs = second.line.segments.filter(s => s.kind === 'curve');
    assert.equal(curveSegs.length, 3, 'three curve segments after two splits');
    assert.ok(curveSegs.every(s => Array.isArray(s.profile) && s.profile.length > 0), 'each curve piece has a profile');
    assert.ok(curveSegs.every(s => Math.abs(s.radiusM - curveProfileRadiusM(s.profile)) < 1e-9),
        'each curve piece stores its own geometric radius');
    for (let i = 0; i < second.line.segments.length; i++) {
        const seg = second.line.segments[i];
        if (seg.kind === 'curve') assert.ok(Math.abs(second.geometry.segments[i].radiusM - seg.radiusM) < 1e-9);
    }

    const built = second.geometry;
    assert.equal(built.ok, true, JSON.stringify(built.errors));
    assert.ok(Math.abs(built.lengthM - original.lengthM) < 0.5,
        `the second split keeps the length (${built.lengthM} vs ${original.lengthM})`);
    assert.equal(built.curveCapKmH, 35, 'the second split keeps the curve cap');
    for (let i = 1; i < built.segments.length; i++) {
        const diff = Math.atan2(
            Math.sin(built.segments[i - 1].endHeadingRad - built.segments[i].startHeadingRad),
            Math.cos(built.segments[i - 1].endHeadingRad - built.segments[i].startHeadingRad)
        );
        assert.ok(Math.abs(diff) < 0.002, `joint ${i} stays tangent (${diff} rad)`);
    }
    const secondNode = second.line.nodes[rightIndex + 1];
    const onOld = projectStopOnLine(line, rules.tram, secondNode.lat, secondNode.lon, 50);
    assert.equal(onOld.ok, true);
    assert.ok(onOld.distanceM < 0.1, `the second node stays on the old path (${onOld.distanceM} m)`);
    assert.ok(Math.abs(onOld.chainageM - secondChainageM) < 0.5, 'the second node keeps the clicked chainage');
    const normalized = normalizeTrackLines([cloneJson(second.line)]);
    assert.equal(normalized.length, 1);
    const rebuilt = buildTrackGeometry(normalized[0], rules.tram, 50);
    assert.equal(rebuilt.ok, true, 'the normalized double-split line builds');
    assert.equal(normalized[0].segments.filter(s => s.kind === 'curve' && s.profile?.length > 0).length, 3);
    assert.ok(Math.abs(rebuilt.lengthM - original.lengthM) < 0.5);
    assert.equal(rebuilt.curveCapKmH, 35);
    return `25% then 75% (exit spiral) split; 3 tangent curves; length, path, cap 35 kept`;
});

check('split pieces above the huge radius limit become straights', () => {
    const rules = defaultCurveRules();
    const hugeM = MAX_CURVE_RADIUS_M + 100000;
    const line = lineOfNodes([node(0, 0, 'a'), node(0, 600, 'b')], [curve('a', 'b', hugeM, 'left', 0, 'c')]);
    const before = buildTrackGeometry(line, rules.tram, 50);
    assert.equal(before.ok, true, JSON.stringify(before.errors));
    const mid = pointAtChainage(line, rules.tram, before.lengthM / 2, 50);
    assert.equal(mid.ok, true);
    const result = insertNodeOnLine(line, 0, mid.lat, mid.lon, rules.tram, 50);
    assert.equal(result.ok, true, result.reason);
    assert.ok(result.line.segments.every(s => s.kind === 'straight'), 'both nearly straight pieces become straights');
    assert.equal(result.geometry.curveCapKmH, null, 'straights have no curve speed cap');
    assert.ok(Math.abs(result.geometry.lengthM - before.lengthM) < 0.01, 'the path length barely changes');
    const splitNode = result.line.nodes[1];
    const onOld = projectStopOnLine(line, rules.tram, splitNode.lat, splitNode.lon, 50);
    assert.equal(onOld.ok, true);
    assert.ok(onOld.distanceM < 0.01, `the split point stays on the old path (${onOld.distanceM} m)`);
    return `R=${hugeM} m split; two straights; cap removed; path kept`;
});

check('custom mode route paths follow the drawn line, not OSRM', () => {
    const rules = defaultCurveRules();
    const line = convertCornerLineToSegments({
        id: 'old50', name: 'Old 50 km/h tram', mode: 'tram',
        corners: [corner(0, 0), corner(1200, 0, 50), corner(1200, 1200)]
    }, rules.tram, 50);
    const geometry = buildTrackGeometry(line, rules.tram, 50);
    assert.equal(geometry.ok, true, JSON.stringify(geometry.errors));
    const curveInfo = geometry.segments.find(s => s.kind === 'curve');
    const chainages = [curveInfo.startChainageM, (curveInfo.startChainageM + curveInfo.endChainageM) / 2, curveInfo.endChainageM];
    const ids = ['cs1', 'cs2', 'cs3'];
    const stopDatabase = {};
    const stopChainage = {};
    chainages.forEach((chainageM, i) => {
        const p = pointAtChainage(line, rules.tram, chainageM, 50);
        assert.equal(p.ok, true);
        stopDatabase[ids[i]] = { id: ids[i], name: ids[i], lat: p.lat, lon: p.lon, stopType: 'tram' };
        stopChainage[ids[i]] = chainageM;
    });
    const fakeOsrm = [[LAT0 + 5, LON0 + 5], [LAT0 + 5.1, LON0 + 5.1]];
    const saved = {
        stopDatabase: state.stopDatabase, trackLines: state.trackLines, curveRules: state.curveRules,
        segmentCache: state.segmentCache, segmentTimes: state.segmentTimes
    };
    try {
        state.stopDatabase = stopDatabase;
        state.trackLines = [line];
        state.curveRules = { ...defaultCurveRules(), tram: rules.tram };
        state.segmentCache = {
            [`${ids[0]}||${ids[1]}`]: fakeOsrm,
            [`${ids[1]}||${ids[2]}`]: fakeOsrm
        };
        state.segmentTimes = {};
        const route = {
            mode: 'tram', lineId: line.id, stopRefs: ids.map(id => ({ id, isEndStop: false })),
            stopChainage, speedKmH: 50
        };
        const segments = getValidSegments(route.stopRefs, route);
        assert.equal(segments.length, 2, `expected two route segments, got ${segments.length}`);
        const halfSpan = (curveInfo.endChainageM - curveInfo.startChainageM) / 2;
        for (const seg of segments) {
            assert.ok(Math.abs(seg.dist * 1000 - halfSpan) < 1, `segment follows the curve (${seg.dist * 1000} vs ${halfSpan})`);
            assert.ok(seg.path.length > 3, 'segment path is sampled along the curve');
        }
        const profile = buildRouteProfile(route);
        assert.ok(Math.abs(profile.path.totalKm * 1000 - (curveInfo.endChainageM - curveInfo.startChainageM)) < 2,
            `route profile length follows the curve (${profile.path.totalKm * 1000} m)`);
        assert.ok(profile.path.points.length > 3, 'route profile path follows the curve');
        assert.ok(profile.links.every(l => !l.straight), 'custom route links are not marked as straight');
        const reverse = { ...route, stopRefs: ids.slice().reverse().map(id => ({ id, isEndStop: false })) };
        const reverseSegments = getValidSegments(reverse.stopRefs, reverse);
        assert.equal(reverseSegments.length, 2);
        const reverseStart = stopDatabase[ids[2]];
        assert.ok(Math.abs(reverseSegments[0].path[0][0] - reverseStart.lat) < 1e-6
            && Math.abs(reverseSegments[0].path[0][1] - reverseStart.lon) < 1e-6,
            'a reversed route follows the line backwards');
        const noLineSegments = getValidSegments(route.stopRefs, { ...route, lineId: '' });
        assert.equal(noLineSegments[0].path.length, 2, 'a custom route without a line uses a straight, not OSRM');
    } finally {
        Object.assign(state, saved);
    }
    return 'route segments, profile and reverse order follow the line; cached OSRM path ignored';
});

check('closed geometry: a line must loop back or connect both ends to another line', () => {
    const conn = (lineId, at, chainageM = 0) => ({ lineId, at, chainageM });
    const open = { id: 'open', name: 'Open line', mode: 'tram', nodes: [node(0, 0, 'o1'), node(100, 0, 'o2')], segments: [straight('o1', 'o2')] };
    const openProblem = lineClosureProblems([open], ['open']);
    assert.equal(openProblem.length, 1);
    assert.deepEqual(openProblem[0].openEnds, ['start', 'end']);
    assert.equal(lineClosureProblems([open], null).length, 1, 'all lines are checked when no seed is given');

    const loop = { ...open, id: 'loop', name: 'Loop line', nodes: [node(0, 0, 'l1'), node(100, 0, 'l2'), node(0, 0.2, 'l3')] };
    assert.equal(lineIsClosedLoop(loop), true, 'an older saved loop with the last point on point 1 is still closed');
    assert.equal(lineClosureProblems([loop], ['loop']).length, 0);
    const ring = {
        id: 'ring', name: 'Ring line', mode: 'ferry',
        nodes: [node(0, 0, 'r1'), node(100, 0, 'r2'), node(100, 100, 'r3'), node(0, 100, 'r4')],
        segments: [straight('r1', 'r2'), straight('r2', 'r3'), straight('r3', 'r4'), straight('r4', 'r1')]
    };
    assert.equal(lineIsClosedLoop(ring), true, 'a closing segment back to point 1 closes the loop with no duplicate point');
    assert.equal(lineClosureProblems([ring], ['ring']).length, 0, 'the closed loop passes the closure check');
    assert.equal(buildTrackGeometry(ring, null, 20).ok, true, 'the closed loop geometry builds');
    const normalizedRing = normalizeTrackLines([ring]);
    assert.equal(normalizedRing.length, 1, 'the normaliser keeps a closed loop');
    assert.equal(normalizedRing[0].nodes.length, 4, 'the closed loop keeps its 4 unique points');
    assert.equal(normalizedRing[0].segments.length, 4, 'the closed loop keeps 4 segments, including the closing segment');
    const ringOpen = { ...ring, segments: ring.segments.slice(0, 3) };
    assert.equal(lineIsClosedLoop(ringOpen), false, 'a ring without the closing segment is open');
    assert.deepEqual(lineClosureProblems([ringOpen], ['ring'])[0].openEnds, ['start', 'end']);
    const movedTarget = node(-50, 100, 'r4m');
    const movedRing = moveNodeInLine(ring, 3, movedTarget.lat, movedTarget.lon, null, 20);
    assert.equal(movedRing.ok, true, `dragging a closed-loop point must keep a valid shape: ${movedRing.reason || ''}`);
    assert.equal(movedRing.line.nodes.length, 4, 'dragging keeps the 4 unique points');
    assert.equal(movedRing.line.segments.length, 4, 'dragging keeps the closing segment');
    const movedClosing = movedRing.line.segments[movedRing.line.segments.length - 1];
    assert.equal(movedClosing.from, movedRing.line.nodes[3].id, 'the closing segment starts at the moved last point');
    assert.equal(movedClosing.to, movedRing.line.nodes[0].id, 'the closing segment still ends at point 1');
    const gap = { ...open, id: 'gap', name: 'Gap line', nodes: [node(0, 0, 'g1'), node(100, 0, 'g2'), node(0, 2, 'g3')] };
    assert.equal(lineIsClosedLoop(gap), false, 'a 2 m gap is not closed');
    assert.deepEqual(lineClosureProblems([gap], ['gap'])[0].openEnds, ['start', 'end']);

    const lineA = {
        id: 'A', name: 'Line A', mode: 'tram', segments: [straight('a1', 'a2')],
        nodes: [
            { ...node(0, 0, 'a1'), connection: conn('B', 'start') },
            { ...node(100, 0, 'a2'), connection: conn('B', 'end') }
        ]
    };
    const lineB = {
        id: 'B', name: 'Line B', mode: 'tram', segments: [straight('b1', 'b2')],
        nodes: [
            { ...node(0, 0, 'b1'), connection: conn('A', 'start') },
            { ...node(100, 0, 'b2'), connection: conn('A', 'end') }
        ]
    };
    assert.equal(lineClosureProblems([lineA, lineB], ['A']).length, 0, 'two lines joined at both ends close the network');
    const lineBBroken = { ...lineB, nodes: [lineB.nodes[0], { ...lineB.nodes[1] }] };
    delete lineBBroken.nodes[1].connection;
    const networkProblem = lineClosureProblems([lineA, lineBBroken], ['A']);
    assert.equal(networkProblem.length, 1, 'the connected component includes the second line');
    assert.equal(networkProblem[0].lineId, 'B');
    assert.deepEqual(networkProblem[0].openEnds, ['end']);
    assert.equal(lineClosureProblems([lineA, lineBBroken, open], ['A']).length, 1, 'unconnected open lines do not block this network');
    assert.equal(lineClosureProblems([lineA, lineBBroken, open], null).length, 2, 'checking all lines finds the unrelated open line too');

    const wrongMode = { ...open, id: 'C', name: 'Ferry line', mode: 'ferry', nodes: [
        { ...node(0, 0, 'c1'), connection: conn('B', 'start') }, node(100, 0, 'c2')
    ] };
    assert.deepEqual(lineClosureProblems([lineA, lineB, wrongMode], ['C'])[0].openEnds, ['start', 'end'],
        'a connection to another mode does not close an end');
    const selfRef = { ...open, id: 'D', name: 'Self line', nodes: [
        { ...node(0, 0, 'd1'), connection: conn('D', 'start') }, node(100, 0, 'd2')
    ] };
    assert.deepEqual(lineClosureProblems([selfRef], ['D'])[0].openEnds, ['start', 'end'],
        'a self reference does not close an end');
    return 'loops close within 0.5 m; connected lines need both ends; connected component checked';
});

check('closed loop route path uses the closing segment when it is shorter', () => {
    const ring = {
        id: 'ring', name: 'Ring line', mode: 'ferry',
        nodes: [node(0, 0, 'r1'), node(1000, 0, 'r2'), node(1000, 1000, 'r3'), node(0, 1000, 'r4')],
        segments: [straight('r1', 'r2'), straight('r2', 'r3'), straight('r3', 'r4'), straight('r4', 'r1')]
    };
    const stopDb = {
        sStart: { id: 'sStart', ...node(0, 0) },
        sAfter: { id: 'sAfter', ...node(100, 0) },
        sBefore: { id: 'sBefore', ...node(0, 100) }
    };
    const route = {
        mode: 'ferry', lines: [{ lineId: 'ring' }], stopRefs: [{ id: 'sStart' }, { id: 'sAfter' }, { id: 'sBefore' }],
        stopPositions: {
            sStart: { lineId: 'ring', chainageM: 0 },
            sAfter: { lineId: 'ring', chainageM: 100 },
            sBefore: { lineId: 'ring', chainageM: 3900 }
        }
    };
    const pathLengthM = (points) => {
        let total = 0;
        for (let i = 1; i < points.length; i++) {
            total += Math.hypot(
                (points[i][0] - points[i - 1][0]) * M_PER_LAT,
                (points[i][1] - points[i - 1][1]) * M_PER_LON
            );
        }
        return total;
    };
    const resolver = customRoutePathResolver(route, stopDb, [ring], {}, 20);
    assert.ok(resolver, 'the loop route resolves');
    const direct = resolver.pathBetween('sStart', 'sAfter');
    assert.ok(Math.abs(pathLengthM(direct) - 100) < 2, `direct loop leg keeps 100 m, got ${pathLengthM(direct)}`);
    const closing = resolver.pathBetween('sBefore', 'sStart');
    assert.ok(Array.isArray(closing) && closing.length >= 2, 'the closing leg exists');
    assert.ok(Math.abs(pathLengthM(closing) - 100) < 2, `closing leg uses the closing segment, got ${pathLengthM(closing)} m`);
    const closingReverse = resolver.pathBetween('sStart', 'sBefore');
    assert.ok(Math.abs(pathLengthM(closingReverse) - 100) < 2, `reverse closing leg is also short, got ${pathLengthM(closingReverse)} m`);
    const across = resolver.pathBetween('sBefore', 'sAfter');
    assert.ok(Math.abs(pathLengthM(across) - 200) < 2, `leg across point 1 is 200 m, got ${pathLengthM(across)} m`);
    return 'loop legs across point 1 use the closing segment, not the long way back';
});

check('a line closed by connection points needs no closing segment back to point 1', () => {
    const conn = (lineId, at) => ({ lineId, at, chainageM: 0 });
    const host = {
        id: 'host', name: 'Host loop', mode: 'ferry',
        nodes: [node(0, 0, 'h1'), node(100, 0, 'h2'), node(100, 100, 'h3'), node(0, 100, 'h4')],
        segments: [straight('h1', 'h2'), straight('h2', 'h3'), straight('h3', 'h4'), straight('h4', 'h1')]
    };
    const spur = {
        id: 'spur', name: 'Connection-closed line', mode: 'ferry',
        nodes: [
            { ...node(200, 20, 's1'), connection: conn('host', 'start') },
            { ...node(320, 80, 's2'), connection: conn('host', 'end') }
        ],
        segments: [straight('s1', 's2')]
    };
    assert.notDeepEqual([spur.nodes[0].lat, spur.nodes[0].lon], [spur.nodes[1].lat, spur.nodes[1].lon],
        'the line starts and ends at different places');
    assert.equal(lineIsClosedLoop(spur), false, 'the line is not a self-loop');
    assert.equal(lineClosureProblems([host, spur], ['spur']).length, 0,
        'both ends connected to a same-mode line closes it without a closing segment');
    const normalized = normalizeTrackLines([host, spur]);
    const savedSpur = normalized.find(line => line.id === 'spur');
    assert.ok(savedSpur, 'the normaliser keeps the connection-closed line');
    assert.equal(savedSpur.nodes.length, 2, 'the line keeps its 2 points');
    assert.equal(savedSpur.segments.length, 1, 'the line keeps its 1 open segment, with no closing segment');
    assert.ok(savedSpur.nodes[0].connection && savedSpur.nodes[1].connection, 'both end connections survive normalization');
    const spurBroken = { ...spur, nodes: [spur.nodes[0], { ...spur.nodes[1] }] };
    delete spurBroken.nodes[1].connection;
    const problem = lineClosureProblems([host, spurBroken], ['spur']);
    assert.equal(problem.length, 1, 'a free end still fails the closure check');
    assert.deepEqual(problem[0].openEnds, ['end'], 'the free end is named');
    return 'both ends connected to another line close it; start and end stay different points';
});

check('blueprint lines: saved open, skipped by the closure check, usable in a route path', () => {
    const openBlueprint = normalizeTrackLines([{
        id: 'bp', name: 'Open blueprint', mode: 'tram', blueprint: true,
        nodes: [node(0, 0, 'b1'), node(100, 0, 'b2')], segments: [straight('b1', 'b2')]
    }]);
    assert.equal(openBlueprint.length, 1, 'blueprint line must normalize');
    assert.equal(openBlueprint[0].blueprint, true, 'blueprint flag must survive normalization');
    const plain = normalizeTrackLines([{ ...openBlueprint[0], blueprint: false }]);
    assert.equal(plain[0].blueprint, undefined, 'a normal line must not carry the blueprint flag');
    assert.equal(lineClosureProblems(openBlueprint, ['bp']).length, 0, 'a blueprint line is exempt from the closure rule');
    const normalOpen = { ...openBlueprint[0] };
    delete normalOpen.blueprint;
    assert.equal(lineClosureProblems([normalOpen], ['bp']).length, 1, 'the same open line without the flag is refused');

    const resolver = customRoutePathResolver(
        {
            mode: 'tram', lines: [{ lineId: 'bp' }], stopRefs: [{ id: 's1' }, { id: 's2' }],
            stopPositions: { s1: { lineId: 'bp', chainageM: 10 }, s2: { lineId: 'bp', chainageM: 90 } }
        },
        { s1: { lat: 0, lon: 0.0001 }, s2: { lat: 0, lon: 0.0008 } },
        openBlueprint, {}, 20
    );
    assert(resolver, 'resolver must exist for a route with a blueprint line');
    const path = resolver.pathBetween('s1', 's2');
    assert(path && path.length >= 2, 'a route on a blueprint line must get a path');
    return 'blueprint flag persists; closure skipped; route path resolves';
});

check('adding a segment at the end keeps every earlier segment geometry unchanged', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 1 };
    const oldLine = {
        id: 'long', name: 'Long tram line', mode: 'tram',
        corners: [
            corner(0, 0), corner(1200, 0, 80), corner(1500, 700, 100),
            corner(900, 1500, 90), corner(-200, 1700, 120), corner(-600, 2300)
        ]
    };
    const line = convertCornerLineToSegments(oldLine, rule, 50);
    const before = buildTrackGeometry(line, rule, 50);
    assert.equal(before.ok, true, JSON.stringify(before.errors));
    const last = line.nodes[line.nodes.length - 1];
    const lastInfo = before.segments[before.segments.length - 1];
    const h = { x: Math.cos(lastInfo.endHeadingRad), y: Math.sin(lastInfo.endHeadingRad) };
    const nextNode = {
        id: 'end2',
        lat: last.lat + (h.y * 400) / M_PER_LAT,
        lon: last.lon + (h.x * 400) / M_PER_LON
    };
    const extended = {
        ...line,
        nodes: line.nodes.concat([nextNode]),
        segments: line.segments.concat([straight(last.id, nextNode.id, 's_end')])
    };
    const after = buildTrackGeometry(extended, rule, 50);
    assert.equal(after.ok, true, JSON.stringify(after.errors));
    for (let i = 0; i < line.segments.length; i++) {
        const a = before.segments[i];
        const b = after.segments[i];
        assert.ok(Math.abs(a.lengthM - b.lengthM) < 1e-9, `segment ${i + 1} keeps its length`);
        assert.ok(Math.abs(a.startHeadingRad - b.startHeadingRad) < 1e-9, `segment ${i + 1} keeps its start heading`);
        assert.ok(Math.abs(a.endHeadingRad - b.endHeadingRad) < 1e-9, `segment ${i + 1} keeps its end heading`);
        assert.equal(a.startChainageM, b.startChainageM, `segment ${i + 1} keeps its chainage`);
    }
    for (let i = 0; i < line.nodes.length; i++) {
        assert.equal(line.nodes[i].lat, extended.nodes[i].lat);
        assert.equal(line.nodes[i].lon, extended.nodes[i].lon);
    }
    for (let i = 0; i < before.polyline.length; i++) {
        const p = before.polyline[i];
        const q = after.polyline[i];
        assert.ok(Math.abs(p[0] - q[0]) < 1e-12 && Math.abs(p[1] - q[1]) < 1e-12, `path point ${i} stays the same`);
    }
    const newStraight = after.segments[after.segments.length - 1];
    assert.ok(Math.abs(newStraight.startHeadingRad - lastInfo.endHeadingRad) < 1e-9,
        'the new straight starts along the previous end heading');

    // A curved new segment uses the previous end heading for its start tangent. All existing
    // geometry, including the previous segment, must stay exactly the same.
    const spiralM = defaultSpiralM(rule, 50);
    const targetM = { x: h.x * 300 - h.y * 150, y: h.y * 300 + h.x * 150 };
    const solved = solveCurveRadiusForTangentPoint({ x: 0, y: 0 }, lastInfo.endHeadingRad, targetM, spiralM);
    assert.equal(solved.ok, true, solved.reason);
    const curveNode = {
        id: 'end3',
        lat: last.lat + targetM.y / M_PER_LAT,
        lon: last.lon + targetM.x / M_PER_LON
    };
    const curved = {
        ...line,
        nodes: line.nodes.concat([curveNode]),
        segments: line.segments.concat([
            curve(last.id, curveNode.id, solved.radiusM, solved.turn, spiralM, 's_curve_end')
        ])
    };
    const withCurve = buildTrackGeometry(curved, rule, 50);
    assert.equal(withCurve.ok, true, JSON.stringify(withCurve.errors));
    for (let i = 0; i < line.segments.length; i++) {
        const a = before.segments[i];
        const b = withCurve.segments[i];
        assert.ok(Math.abs(a.lengthM - b.lengthM) < 1e-9, `curved append keeps segment ${i + 1} length`);
        assert.ok(Math.abs(a.startHeadingRad - b.startHeadingRad) < 1e-9, `curved append keeps segment ${i + 1} start heading`);
        assert.ok(Math.abs(a.endHeadingRad - b.endHeadingRad) < 1e-9, `curved append keeps segment ${i + 1} end heading`);
    }
    for (let i = 0; i < before.polyline.length; i++) {
        const p = before.polyline[i];
        const q = withCurve.polyline[i];
        assert.ok(Math.abs(p[0] - q[0]) < 1e-12 && Math.abs(p[1] - q[1]) < 1e-12,
            `curved append keeps path point ${i}`);
    }
    const newCurve = withCurve.segments[withCurve.segments.length - 1];
    assert.ok(Math.abs(newCurve.startHeadingRad - lastInfo.endHeadingRad) < 1e-9,
        'the new curve starts smoothly from the previous end heading');
    const joint = Math.atan2(
        Math.sin(lastInfo.endHeadingRad - newCurve.startHeadingRad),
        Math.cos(lastInfo.endHeadingRad - newCurve.startHeadingRad)
    );
    assert.ok(Math.abs(joint) < 0.002, `the new curve joint is smooth (${joint} rad)`);
    return 'straight and curve appends connect smoothly; all earlier segments stay identical';
});

check('schema v36: old corner lines migrate to explicit nodes and segments, absent stays absent', () => {
    assert.equal(SCHEMA_VERSION, 43, `SCHEMA_VERSION is ${SCHEMA_VERSION}`);
    const versions = migrationVersions();
    assert.equal(versions[versions.length - 1], 42, 'the last migration key must be 42');
    const before = {
        schemaVersion: 35,
        modelConstants: { speedKmH: 20 },
        operators: { op: { routes: { r: { stopRefs: [] } } } },
        vehicleLibrary: [],
        trackLines: [
            { id: 'host', name: 'Host', mode: 'tram',
              corners: [{ lat: 54.70, lon: 55.90 }, { lat: 54.71, lon: 55.90 }] },
            { id: 'l1', name: 'Tram 1', mode: 'tram',
              corners: [corner(0, 0), corner(1000, 0, 50), corner(1000, 1000)] },
            { id: 'bad', name: 'Bad', mode: 'tram',
              corners: [corner(0, 0), corner(500, 0), corner(500, 500)] }
        ]
    };
    const after = migrateWorkspacePayload(cloneJson(before));
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    const host = after.trackLines.find(l => l.id === 'host');
    assert.equal(host.corners, undefined);
    assert.ok(Array.isArray(host.nodes) && host.nodes.length === 2);
    assert.equal(host.segments.length, 1);
    assert.equal(host.segments[0].kind, 'straight');
    const l1 = after.trackLines.find(l => l.id === 'l1');
    assert.ok(Array.isArray(l1.nodes) && l1.nodes.length === 4, `l1 nodes ${l1.nodes && l1.nodes.length}`);
    assert.equal(l1.segments.length, 3);
    assert.deepEqual(l1.segments.map(s => s.kind), ['straight', 'curve', 'straight']);
    assert.equal(l1.segments[1].radiusM, 50);
    const g1 = buildTrackGeometry(l1, after.curveRules.tram, 20);
    assert.equal(g1.ok, true, JSON.stringify(g1.errors));
    assert.equal(g1.curveCapKmH, 35);
    const bad = after.trackLines.find(l => l.id === 'bad');
    assert.equal(bad.needsReview, true);
    assert.equal(bad.nodes.length, 3);
    const twice = migrateWorkspacePayload(cloneJson(after));
    assert.equal(JSON.stringify(twice), JSON.stringify(after), 'a second pass changes nothing');
    const absent = migrateWorkspacePayload({ schemaVersion: 35, operators: {}, vehicleLibrary: [] });
    assert.ok(!('trackLines' in absent), 'a workspace with no lines gains no trackLines key');
    const badMode = normalizeTrackLines([{ id: 'x', name: 'Road line', mode: 'bus', nodes: [node(0, 0, 'a'), node(10, 0, 'b')], segments: [straight('a', 'b', 's')] }]);
    assert.equal(badMode.length, 0, 'bus and trolleybus lines are not accepted');
    return 'corner lines become explicit segments; bad line marked needsReview; idempotent';
});

check('curve cap on a route and link time: min(route speed, curve cap)', () => {
    const rules = defaultCurveRules();
    const line = lineOfNodes([node(0, 0, 'a'), node(950, 0, 'b'), node(1000, 50, 'c'), node(1000, 1000, 'd')], [
        straight('a', 'b', 's1'), curve('b', 'c', 50, 'left', 0, 's2'), straight('c', 'd', 's3')
    ]);
    assert.equal(routeCurveCapKmH({ lineId: 'l1', mode: 'tram', speedKmH: 60 }, rules, [line], 60), 35);
    assert.equal(routeCurveCapKmH({ lineId: 'l1', mode: 'bus', speedKmH: 60 }, rules, [line], 60), null);
    assert.equal(routeCurveCapKmH({ lineId: 'missing', mode: 'tram', speedKmH: 60 }, rules, [line], 60), null);
    const ferryLine = lineOfNodes([node(0, 0, 'a'), node(100, 100, 'b')], [straight('a', 'b', 's')], 'ferry');
    assert.equal(routeCurveCapKmH({ lineId: 'f1', mode: 'ferry', speedKmH: 30 }, rules, [{ ...ferryLine, id: 'f1' }], 30), null);
    const effective = 35, km = 2;
    const minutes = Math.round((km / effective) * 60);
    assert.equal(minutes, Math.round((2 / 35) * 60));
    assert.ok(minutes > Math.round((km / 60) * 60));
    return 'R=50 -> 35 km/h cap; wrong-mode/missing line gives no cap';
});

check('stops on a line: nearest-point chainage and a shape change move the stop with the line', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const nodes = [node(0, 0, 'a'), node(900, 0, 'b'), node(1000, 100, 'c'), node(1000, 1000, 'd')];
    const line = lineOfNodes(nodes, [straight('a', 'b', 's1'), curve('b', 'c', 100, 'left', 0, 's2'), straight('c', 'd', 's3')]);
    const stop = { lat: LAT0 + 30 / M_PER_LAT, lon: LON0 + 500 / M_PER_LON };
    const projected = projectStopOnLine(line, rule, stop.lat, stop.lon, 50);
    assert.equal(projected.ok, true, projected.reason);
    assert.ok(Math.abs(projected.chainageM - 500) < 0.5, `chainage ${projected.chainageM}`);
    assert.ok(projected.distanceM > 20 && projected.distanceM < 40, `off-line distance ${projected.distanceM}`);
    const moved = pointAtChainage(line, rule, 500, 50);
    assert.ok(Math.abs(moved.lat - LAT0) < 1e-6);
    assert.ok(Math.abs(moved.lon - (LON0 + 500 / M_PER_LON)) < 1e-6);
    // Change the curve radius in the stored segment: the point at 500 m stays on the straight,
    // and the stop after the arc keeps its chainage on the new shape.
    const wider = lineOfNodes([node(0, 0, 'a'), node(860, 0, 'b'), node(1000, 140, 'c'), node(1000, 1000, 'd')], [
        straight('a', 'b', 's1'), curve('b', 'c', 140, 'left', 0, 's2'), straight('c', 'd', 's3')
    ]);
    assert.equal(buildTrackGeometry(wider, rule, 50).ok, true);
    const atArc = projectStopOnLine(line, rule, LAT0 + 20 / M_PER_LAT, LON0 + 915 / M_PER_LON, 50);
    const newPoint = pointAtChainage(wider, rule, atArc.chainageM, 50);
    assert.equal(newPoint.ok, true, newPoint.reason);
    const onWider = projectStopOnLine(wider, rule, newPoint.lat, newPoint.lon, 50);
    assert.ok(onWider.distanceM < 0.5, 'after a radius change the stop with that chainage is on the new line');
    return 'stop snaps to nearest point, chainage kept, radius change moves it with the line';
});

check('mode-keyed link times: trolleybus never reads a bus time', () => {
    const overrides = {};
    setSegmentTime(overrides, 'a', 'b', 9, 'bus');
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'bus').minutes, 9);
    assert.equal(segmentMinutes(overrides, 'a', 'b', 4, 'trolleybus').minutes, 4);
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
        const busReport = dutyReport({ ...routeBase, mode: 'bus' }, service, busRules, { dayTypeId: null });
        const tbReport = dutyReport({ ...routeBase, mode: 'trolleybus' }, service, tbRules, { dayTypeId: null });
        assert.equal(busReport.rules.maxShiftMin, 480);
        assert.equal(tbReport.rules.maxShiftMin, 600);
        state.dutyRules.maxShiftMin = 300;
        assert.equal(dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, 'trolleybus').maxShiftMin, 600);
        assert.equal(dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, 'tram'), null);
        const clean = normalizeDutyRulesByMode({ bus: { maxShiftMin: 400 }, trolleybus: { maxShiftMin: 720, allow12hUrban: true }, junk: { maxShiftMin: 1 } }, null);
        assert.deepEqual(Object.keys(clean), ['trolleybus']);
        assert.equal(clean.trolleybus.maxShiftMin, 720);
        const before = { schemaVersion: 34, dutyRules: { maxShiftMin: 480 }, operators: { op: { routes: { r: { stopRefs: [] } } } }, vehicleLibrary: [] };
        const after = migrateWorkspacePayload(cloneJson(before));
        assert.equal(after.schemaVersion, SCHEMA_VERSION);
        assert.ok(!('dutyRulesByMode' in after));
        const withTb = migrateWorkspacePayload({ schemaVersion: 34, dutyRulesByMode: { trolleybus: { maxShiftMin: 600 }, bus: { maxShiftMin: 1 } }, operators: { op: { routes: { r: { stopRefs: [] } } } }, vehicleLibrary: [] });
        assert.equal(withTb.dutyRulesByMode.trolleybus.maxShiftMin, 600);
        assert.ok(!('bus' in withTb.dutyRulesByMode));
    } finally {
        state.stopDatabase = oldStops;
        state.segmentTimes = oldTimes;
        state.dutyRules = oldBus;
        state.dutyRulesByMode = oldByMode;
    }
    const busRoute = { mode: 'bus', fareCollection: 'exit', stopRefs: [] };
    const tbRoute = { mode: 'trolleybus', fareCollection: 'flat', stopRefs: [] };
    assert.notEqual(busRoute.fareCollection, tbRoute.fareCollection);
    return 'bus 480 vs trolleybus 600; bus edits do not leak; v35 stores by-mode blocks';
});

check('schema v37: single-line route data becomes a line sequence and stop positions', () => {
    assert.equal(SCHEMA_VERSION, 43, `SCHEMA_VERSION is ${SCHEMA_VERSION}`);
    const before = {
        schemaVersion: 36,
        modelConstants: { speedKmH: 20 },
        vehicleLibrary: [],
        stopDatabase: {},
        operators: { op: { routes: {
            tram1: {
                mode: 'tram', lineId: 'L1', stopRefs: [{ id: 's1' }, { id: 's2' }],
                stopChainage: { s1: 100.5, s2: 900 }
            },
            plain: { mode: 'bus', stopRefs: [{ id: 's1' }] },
            junk: { mode: 'tram', lineId: '  ', stopChainage: { s1: 10 } }
        } } }
    };
    const after = migrateWorkspacePayload(cloneJson(before));
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    const tram1 = after.operators.op.routes.tram1;
    assert.deepEqual(tram1.lines, [{ lineId: 'L1' }], 'the old line becomes a one-line sequence');
    assert.deepEqual(tram1.stopPositions, {
        s1: { lineId: 'L1', chainageM: 100.5 },
        s2: { lineId: 'L1', chainageM: 900 }
    }, 'stop chainages become stop positions on that line');
    assert.ok(!('lineId' in tram1), 'the old line field is removed');
    assert.ok(!('stopChainage' in tram1), 'the old stop chainage map is removed');
    const plain = after.operators.op.routes.plain;
    assert.ok(!('lines' in plain) && !('stopPositions' in plain), 'a route with no line gains no line keys');
    const junk = after.operators.op.routes.junk;
    assert.ok(!('lines' in junk) && !('stopPositions' in junk) && !('lineId' in junk) && !('stopChainage' in junk),
        'a blank line reference leaves no empty sequence or position map');
    const twice = migrateWorkspacePayload(cloneJson(after));
    assert.equal(JSON.stringify(twice), JSON.stringify(after), 'a second pass changes nothing');
    const seq = normalizeRouteLineSequence([
        null, { lineId: '' }, { lineId: '  A  ', enterNodeId: ' n1 ', exitNodeId: 'n2' }
    ]);
    assert.deepEqual(seq, [{ lineId: 'A', enterNodeId: 'n1', exitNodeId: 'n2' }]);
    const positions = normalizeRouteStopPositions({
        s1: { lineId: 'A', chainageM: 4 }, s2: { lineId: '', chainageM: 4 },
        s3: { lineId: 'A', chainageM: -1 }, s4: { lineId: 'A', chainageM: 'x' }
    });
    assert.deepEqual(positions, { s1: { lineId: 'A', chainageM: 4 } });
    return 'lineId -> lines, stopChainage -> stopPositions; absent stays absent; idempotent';
});

check('multi-line route: a sequence joins lines at a connected switch and removes the shared point', () => {
    const rules = defaultCurveRules();
    const lineA = {
        id: 'A', name: 'Line A', mode: 'tram',
        nodes: [node(0, 0, 'a1'), node(1000, 0, 'a2')],
        segments: [straight('a1', 'a2', 'as')]
    };
    const connection = { lineId: 'A', at: 'end', chainageM: 1000 };
    const lineB = {
        id: 'B', name: 'Line B', mode: 'tram',
        nodes: [{ ...node(1000, 0, 'b1'), connection }, node(1000, 1000, 'b2')],
        segments: [straight('b1', 'b2', 'bs')]
    };
    const p1 = node(200, 0), p2 = node(1000, 300), p3 = node(1000, 800), cornerPoint = node(1000, 0);
    const stopDb = {
        s1: { id: 's1', ...p1 }, s2: { id: 's2', ...p2 }, s3: { id: 's3', ...p3 }
    };
    const route = {
        mode: 'tram',
        lines: [
            { lineId: 'A', exitNodeId: 'a2' },
            { lineId: 'B', enterNodeId: 'b1' }
        ],
        stopPositions: {
            s1: { lineId: 'A', chainageM: 200 },
            s2: { lineId: 'B', chainageM: 300 },
            s3: { lineId: 'B', chainageM: 800 }
        }
    };
    const pathLengthM = (points) => {
        let total = 0;
        for (let i = 1; i < points.length; i++) {
            total += Math.hypot(
                (points[i][0] - points[i - 1][0]) * M_PER_LAT,
                (points[i][1] - points[i - 1][1]) * M_PER_LON
            );
        }
        return total;
    };
    const cornerCount = (points) => points.filter(([lat, lon]) =>
        Math.hypot((lat - cornerPoint.lat) * M_PER_LAT, (lon - cornerPoint.lon) * M_PER_LON) < 1).length;
    const resolver = customRoutePathResolver(route, stopDb, [lineA, lineB], { tram: rules }, 50);
    assert.ok(resolver, 'the two-line sequence resolves');
    assert.deepEqual(resolver.warnings, [], `no warnings: ${JSON.stringify(resolver.warnings)}`);
    const p12 = resolver.pathBetween('s1', 's2');
    assert.ok(Array.isArray(p12) && p12.length > 2, 'the path crosses the switch');
    assert.ok(Math.abs(p12[0][0] - p1.lat) < 1e-6 && Math.abs(p12[0][1] - p1.lon) < 1e-6, 'path starts at s1');
    assert.ok(Math.abs(p12[p12.length - 1][0] - p2.lat) < 1e-6
        && Math.abs(p12[p12.length - 1][1] - p2.lon) < 1e-6, 'path ends at s2');
    assert.ok(Math.abs(pathLengthM(p12) - 1100) < 2, `joined length ${pathLengthM(p12)} m`);
    assert.equal(cornerCount(p12), 1, 'the shared switch point appears once');
    const p21 = resolver.pathBetween('s2', 's1');
    assert.ok(Array.isArray(p21) && p21.length > 2, 'the reverse path crosses the switch back');
    assert.ok(Math.abs(p21[0][0] - p2.lat) < 1e-6 && Math.abs(p21[0][1] - p2.lon) < 1e-6, 'reverse starts at s2');
    assert.ok(Math.abs(pathLengthM(p21) - 1100) < 2, `reverse joined length ${pathLengthM(p21)} m`);
    assert.equal(cornerCount(p21), 1, 'the shared point appears once in reverse');
    const p23 = resolver.pathBetween('s2', 's3');
    assert.ok(Math.abs(pathLengthM(p23) - 500) < 2, `same-line length ${pathLengthM(p23)} m`);

    const unlinked = cloneJson([lineA, lineB]);
    delete unlinked[1].nodes[0].connection;
    const bad = customRoutePathResolver(route, stopDb, unlinked, { tram: rules }, 50);
    assert.ok(bad.warnings.some(w => w.code === 'switch-not-connected'), 'an unlinked switch is named');
    assert.equal(bad.pathBetween('s1', 's2'), null, 'a path across an unlinked switch falls back');
    assert.ok(bad.pathBetween('s2', 's3'), 'stops on one line still follow that line');

    const noSwitch = customRoutePathResolver({ ...route, lines: [{ lineId: 'A' }, { lineId: 'B' }] },
        stopDb, [lineA, lineB], { tram: rules }, 50);
    assert.ok(noSwitch.warnings.some(w => w.code === 'switch-node-missing'), 'a switch without node IDs is named');
    assert.equal(noSwitch.pathBetween('s1', 's2'), null, 'a path across an unnamed switch falls back');

    const gapped = cloneJson([lineA, lineB]);
    gapped[1].nodes[0] = { ...node(1002, 0, 'b1'), connection };
    const gap = customRoutePathResolver(route, stopDb, gapped, { tram: rules }, 50);
    assert.ok(gap.warnings.some(w => w.code === 'switch-gap'), 'a switch with separated points is named');
    assert.equal(gap.pathBetween('s1', 's2'), null, 'a path across a gapped switch falls back');

    const missing = customRoutePathResolver(route, stopDb, [lineA], { tram: rules }, 50);
    assert.ok(missing.warnings.some(w => w.code === 'line-missing'), 'a missing sequence line is named');
    assert.equal(missing.pathBetween('s1', 's2'), null, 'a path through a missing line falls back');
    const wrongLine = customRoutePathResolver({
        ...route, stopPositions: { s1: { lineId: 'C', chainageM: 100 }, s2: route.stopPositions.s2 }
    }, stopDb, [lineA, lineB], { tram: rules }, 50);
    assert.equal(wrongLine.pathBetween('s1', 's2'), null, 'a stop on a line outside the sequence falls back');
    return 'joined 1100 m both ways; one switch point; missing connection/node/line falls back';
});

check('multi-line route cap and migration keep the single-line path identical', () => {
    const rules = defaultCurveRules().tram;
    const lineA = {
        id: 'A', name: 'Line A', mode: 'tram',
        nodes: [node(0, 0, 'a1'), node(900, 0, 'a2'), node(1000, 100, 'a3')],
        segments: [straight('a1', 'a2', 'as'), curve('a2', 'a3', 100, 'left', 0, 'ac')]
    };
    const lineB = {
        id: 'B', name: 'Line B', mode: 'tram',
        nodes: [{ ...node(1000, 100, 'b1'), connection: { lineId: 'A', at: 'end', chainageM: 0 } },
            node(1030, 130, 'b2')],
        segments: [curve('b1', 'b2', 30, 'left', 0, 'bc')]
    };
    const gA = buildTrackGeometry(lineA, rules, 50);
    const gB = buildTrackGeometry(lineB, rules, 50);
    assert.equal(gA.ok, true, JSON.stringify(gA.errors));
    assert.equal(gB.ok, true, JSON.stringify(gB.errors));
    assert.equal(gA.curveCapKmH, 50);
    assert.equal(gB.curveCapKmH, 35);
    const route = { mode: 'tram', speedKmH: 60, lines: [{ lineId: 'A' }, { lineId: 'B' }] };
    assert.equal(routeCurveCapKmH(route, { tram: rules }, [lineA, lineB], 50), 35,
        'the lowest curve cap of the sequence limits the route');
    assert.equal(routeCurveCapKmH({ ...route, lines: [{ lineId: 'B' }, { lineId: 'A' }] }, { tram: rules }, [lineA, lineB], 50), 35,
        'sequence order does not change the cap');
    assert.equal(routeCurveCapKmH({ lineId: 'A', mode: 'tram', speedKmH: 60 }, { tram: rules }, [lineA, lineB], 50), 50,
        'a legacy single-line route keeps its own cap');

    const single = {
        id: 'S', name: 'Single', mode: 'tram',
        nodes: [node(0, 0, 'n1'), node(900, 0, 'n2'), node(1000, 100, 'n3')],
        segments: [straight('n1', 'n2', 's1'), curve('n2', 'n3', 100, 'left', 0, 's2')]
    };
    const stopDb = {
        q1: { id: 'q1', ...node(100, 0) }, q2: { id: 'q2', ...node(950, 50) }
    };
    const legacy = {
        mode: 'tram', lineId: 'S', speedKmH: 50,
        stopRefs: [{ id: 'q1' }, { id: 'q2' }], stopChainage: { q1: 100, q2: 950 }
    };
    const payload = {
        schemaVersion: 36, modelConstants: { speedKmH: 20 }, vehicleLibrary: [], stopDatabase: stopDb,
        trackLines: [single], operators: { op: { routes: { r: legacy } } }
    };
    const migrated = migrateWorkspacePayload(cloneJson(payload));
    const migratedRoute = migrated.operators.op.routes.r;
    assert.deepEqual(migratedRoute.lines, [{ lineId: 'S' }]);
    assert.deepEqual(migratedRoute.stopPositions, {
        q1: { lineId: 'S', chainageM: 100 }, q2: { lineId: 'S', chainageM: 950 }
    });
    const oldResolver = customRoutePathResolver(legacy, stopDb, [single], { tram: rules }, 50);
    const newResolver = customRoutePathResolver(migratedRoute, stopDb, [single], { tram: rules }, 50);
    const oldPath = oldResolver.pathBetween('q1', 'q2');
    const newPath = newResolver.pathBetween('q1', 'q2');
    assert.ok(Array.isArray(oldPath) && Array.isArray(newPath));
    assert.equal(newPath.length, oldPath.length, 'the migrated route uses the same path points');
    for (let i = 0; i < oldPath.length; i++) {
        assert.ok(Math.abs(oldPath[i][0] - newPath[i][0]) < 1e-12 && Math.abs(oldPath[i][1] - newPath[i][1]) < 1e-12,
            `path point ${i} stays the same`);
    }
    assert.equal(routeCurveCapKmH(legacy, { tram: rules }, [single], 50),
        routeCurveCapKmH(migratedRoute, { tram: rules }, [single], 50), 'the cap stays the same');
    return 'cap min(50,35)=35; old single-line path and cap unchanged after migration';
});

check('route line sync writes stop positions and promotes old single-line fields', () => {
    const rules = defaultCurveRules().tram;
    const lineA = {
        id: 'A', name: 'Line A', mode: 'tram',
        nodes: [node(0, 0, 'a1'), node(1000, 0, 'a2')],
        segments: [straight('a1', 'a2', 'as')]
    };
    const lineB = {
        id: 'B', name: 'Line B', mode: 'tram',
        nodes: [{ ...node(1000, 0, 'b1'), connection: { lineId: 'A', at: 'end', chainageM: 1000 } },
            node(1000, 1000, 'b2')],
        segments: [straight('b1', 'b2', 'bs')]
    };
    const route = { mode: 'tram', lines: [{ lineId: 'A' }, { lineId: 'B' }], stopPositions: {} };
    const stop = { ...node(1005, 400), id: 's1' };
    const result = syncStopWithLine(route, stop, { tram: rules }, [lineA, lineB], 50);
    assert.equal(result.snapped, true);
    assert.equal(result.lineId, 'B', 'the nearest route line takes the stop');
    assert.ok(Math.abs(route.stopPositions.s1.chainageM - 400) < 1, `chainage ${route.stopPositions.s1.chainageM}`);
    assert.equal(route.stopPositions.s1.lineId, 'B');
    assert.ok(Math.abs(stop.lat - node(1000, 400).lat) < 1e-6, 'the stop moves to the line');
    assert.deepEqual(route.lines, [{ lineId: 'A' }, { lineId: 'B' }], 'the sequence stays in order');

    const legacy = { mode: 'tram', lineId: 'A', stopChainage: { old: 123 } };
    const oldStop = { ...node(50, 2), id: 'old' };
    const promoted = syncStopWithLine(legacy, oldStop, { tram: rules }, [lineA], 50);
    assert.equal(promoted.snapped, true);
    assert.deepEqual(legacy.lines, [{ lineId: 'A' }], 'the old line becomes a one-line sequence');
    assert.equal(legacy.stopPositions.old.lineId, 'A');
    assert.ok(Math.abs(legacy.stopPositions.old.chainageM - 50) < 1);
    assert.ok(!('lineId' in legacy) && !('stopChainage' in legacy), 'the old keys are removed');

    const awayRoute = { mode: 'tram', lines: [{ lineId: 'A' }], stopPositions: {} };
    const awayStop = { ...node(500, 100), id: 'far' };
    const far = syncStopWithLine(awayRoute, awayStop, { tram: rules }, [lineA], 50);
    assert.equal(far.offLine, true, 'a stop more than 40 m away stays off the line');
    assert.deepEqual(awayRoute.stopPositions, {}, 'no position is stored for an off-line stop');

    assert.deepEqual(routeStopPositionsOf({ lineId: 'A', stopChainage: { q1: 25 } }),
        { q1: { lineId: 'A', chainageM: 25 } }, 'legacy chainages map to the one line');
    assert.deepEqual(routeStopPositionsOf({ lines: [{ lineId: 'A' }], stopPositions: { q1: { lineId: 'A', chainageM: 12 } } }),
        { q1: { lineId: 'A', chainageM: 12 } }, 'saved stop positions win');
    assert.deepEqual(routeStopPositionsOf({ mode: 'bus' }), {}, 'a plain route has no positions');

    const bulkRoute = {
        mode: 'tram', lines: [{ lineId: 'A' }, { lineId: 'B' }], stopPositions: { kept: { lineId: 'A', chainageM: 321 } }, stopRefs: []
    };
    const bulkStops = {
        kept: { ...node(500, 500), id: 'kept' },
        nearB: { ...node(1000, 500), id: 'nearB' },
        nearA: { ...node(250, 2), id: 'nearA' },
        far: { ...node(500, 5000), id: 'far' },
        way: { ...node(300, 0), id: 'way', isWaypoint: true }
    };
    bulkRoute.stopRefs = ['kept', 'nearB', 'nearA', 'far', 'way'].map(id => ({ id }));
    const bulk = syncRouteStopsWithLines(bulkRoute, bulkStops, { tram: rules }, [lineA, lineB], 50);
    assert.equal(bulk.attached, 2, `expected 2 newly attached stops, got ${bulk.attached}`);
    assert.equal(bulkRoute.stopPositions.kept.chainageM, 321, 'an existing attached stop keeps its chainage');
    assert.equal(bulkRoute.stopPositions.nearB.lineId, 'B', 'the stop near B attaches to B');
    assert.equal(bulkRoute.stopPositions.nearA.lineId, 'A', 'the stop near A attaches to A');
    assert.ok(!bulkRoute.stopPositions.far, 'a far stop stays unattached');
    assert.ok(!bulkRoute.stopPositions.way, 'a waypoint stays unattached');
    assert.ok(Math.abs(bulkStops.nearA.lat - node(250, 0).lat) < 1e-6, 'the attached stop moves onto the line');
    return 'nearest line position; legacy keys promoted; far stop off-line; bulk attach skips kept/far/waypoint; position reader';
});

check('route switch problems name the broken switch for the UI and save validation', () => {
    const lineA = {
        id: 'A', name: 'Line A', mode: 'tram',
        nodes: [node(0, 0, 'a1'), node(1000, 0, 'a2')],
        segments: [straight('a1', 'a2', 'as')]
    };
    const lineB = {
        id: 'B', name: 'Line B', mode: 'tram',
        nodes: [{ ...node(1000, 0, 'b1'), connection: { lineId: 'A', at: 'end', chainageM: 1000 } },
            node(1000, 1000, 'b2')],
        segments: [straight('b1', 'b2', 'bs')]
    };
    const route = {
        mode: 'tram',
        lines: [{ lineId: 'A', exitNodeId: 'a2' }, { lineId: 'B', enterNodeId: 'b1' }]
    };
    assert.deepEqual(routeSwitchProblems(route, [lineA, lineB]), [], 'a connected switch has no problem');
    assert.deepEqual(routeSwitchProblems({ ...route, lines: [{ lineId: 'A' }] }, [lineA, lineB]), [], 'one line has no switch');
    assert.equal(routeSwitchProblems({ mode: 'tram', lines: [{ lineId: 'A' }, { lineId: 'B' }] }, [lineA, lineB])[0].code,
        'switch-node-missing', 'a switch without node names is named');
    const unlinked = cloneJson([lineA, lineB]);
    delete unlinked[1].nodes[0].connection;
    assert.equal(routeSwitchProblems(route, unlinked)[0].code, 'switch-not-connected', 'an unlinked switch is named');
    const gapped = cloneJson([lineA, lineB]);
    gapped[1].nodes[0] = { ...node(1002, 0, 'b1'), connection: { lineId: 'A', at: 'end', chainageM: 1000 } };
    assert.equal(routeSwitchProblems(route, gapped)[0].code, 'switch-gap', 'a separated switch is named');
    const missing = routeSwitchProblems(route, [lineA]);
    assert.equal(missing[0].code, 'switch-line-unusable', 'a missing line is named');
    assert.equal(missing[0].boundary, 0);
    assert.equal(missing[0].fromLineId, 'A');
    assert.equal(missing[0].toLineId, 'B');
    assert.equal(routeLineSequenceOf({ lineId: 'A' })[0].lineId, 'A', 'the sequence reader keeps legacy routes');
    return 'valid switch silent; missing node/connection/gap/line named with boundary';
});

check('double track: a line connection joins the host axis between its two tracks', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const host = {
        id: 'host_d', name: 'Host double', mode: 'tram', doubleTrack: true,
        nodes: [node(0, 0, 'h1'), node(1000, 0, 'h2')],
        segments: [straight('h1', 'h2', 'hs')]
    };
    const geometry = buildTrackGeometry(host, rule, 20);
    assert.equal(geometry.ok, true, 'the host line must build');
    const tracks = lineTrackPolylines(host, geometry);
    const trackFirst = tracks[1][0], trackLast = tracks[1][tracks[1].length - 1];
    const clickLatLon = [(trackFirst[0] + trackLast[0]) / 2, (trackFirst[1] + trackLast[1]) / 2];
    const onTrack = projectStopOnLine(host, rule, clickLatLon[0], clickLatLon[1], 20);
    assert.equal(onTrack.ok, true, 'a stop still snaps to a track');
    assert.ok(Math.abs((onTrack.lat - node(500, 0).lat) * M_PER_LAT) > 1, 'a stop sits on one of the tracks');
    const axis = projectPointOnAxis(host, rule, clickLatLon[0], clickLatLon[1], 20);
    assert.equal(axis.ok, true, 'the connection snaps to the axis');
    assert.ok(Math.abs((axis.lat - node(500, 0).lat) * M_PER_LAT) < 0.01,
        `the connection point must be on the centreline between the tracks, got ${(axis.lat - node(500, 0).lat) * M_PER_LAT} m`);
    assert.ok(Math.abs(axis.chainageM - 500) < 1, `chainage stays centreline 500 m, got ${axis.chainageM}`);
    assert.ok(Math.abs(axis.distanceM - DOUBLE_TRACK_SPACING_M / 2) < 0.05,
        `the axis is half the track spacing from the clicked track, got ${axis.distanceM} m`);
    const dependent = {
        id: 'dep_d', name: 'Connected double', mode: 'tram', doubleTrack: true,
        nodes: [{ ...node(500, 0, 'd1'), connection: { lineId: host.id, at: 'interior', chainageM: axis.chainageM } },
            node(500, 500, 'd2')],
        segments: [straight('d1', 'd2', 'ds')]
    };
    const dependentGeometry = buildTrackGeometry(dependent, rule, 20);
    assert.equal(dependentGeometry.ok, true, 'the connected double line must build');
    const depTracks = lineTrackPolylines(dependent, dependentGeometry);
    const shared = node(500, 0);
    assert.ok(Math.abs((depTracks[0][0][1] - shared.lon) * M_PER_LON) > 1
        && Math.abs((depTracks[1][0][1] - shared.lon) * M_PER_LON) > 1,
        'the connected line tracks sit either side of the shared axis point at the joint');
    assert.ok(Math.abs((depTracks[0][0][1] + depTracks[1][0][1]) / 2 - shared.lon) * M_PER_LON < 0.05,
        'the joint lies midway between the tracks of the connected line');
    const depAxis = projectPointOnAxis(dependent, rule, shared.lat, shared.lon, 20);
    assert.ok(depAxis.ok && depAxis.distanceM < 0.05 && Math.abs(depAxis.chainageM) < 0.05,
        'the shared point is on the axis of the connected line too');
    return 'connection on the host centreline, midway between the tracks of both lines; stops still use a track';
});

check('double track: join is axis to axis only when both lines are double track', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const host = {
        id: 'host_d2', name: 'Host double two', mode: 'tram', doubleTrack: true,
        nodes: [node(0, 0, 'h1'), node(1000, 0, 'h2')],
        segments: [straight('h1', 'h2', 'hs')]
    };
    const mid = node(500, 0);
    const axis = projectPointOnAxis(host, rule, mid.lat, mid.lon, 20);
    const track = projectStopOnLine(host, rule, mid.lat, mid.lon, 20);
    assert.ok(axis.ok && axis.distanceM < 0.05, 'the axis point lies on the centreline');
    assert.ok(track.ok && Math.abs(track.distanceM - DOUBLE_TRACK_SPACING_M / 2) < 0.05,
        'the track point lies on one host track');
    assert.ok(track.side === 1 || track.side === -1, 'the track snap names its side');
    const sidePoint = pointAtChainage(host, rule, 500, 20, track.side);
    assert.ok(Math.abs((sidePoint.lat - track.lat) * M_PER_LAT) < 0.05
        && Math.abs((sidePoint.lon - track.lon) * M_PER_LON) < 0.05,
        'the stored track side gives the same point on the host track');
    const split = insertNodeOnLine(host, 0, axis.lat, axis.lon, rule, 20, { axisOnly: true });
    assert.equal(split.ok, true, split.reason);
    const junction = split.line.nodes[1];
    assert.ok(Math.abs((junction.lat - mid.lat) * M_PER_LAT) < 0.01, 'the host junction node stays on the axis');
    const after = buildTrackGeometry(split.line, rule, 20);
    assert.ok(after.ok && Math.abs(after.lengthM - 1000) < 0.5, 'the host line keeps its length, so it has no kink');
    const dep = {
        id: 'dep_s2', name: 'Dep single', mode: 'tram',
        nodes: [
            { ...node(500, 500, 'd1'), lat: track.lat, lon: track.lon,
                connection: { lineId: host.id, at: 'interior', chainageM: 500, side: track.side } },
            node(500, 1000, 'd2')
        ],
        segments: [straight('d1', 'd2', 'ds')]
    };
    const normalized = normalizeTrackLines([host, dep]);
    assert.equal(normalized.length, 2, 'both lines stay valid');
    assert.equal(normalized[1].nodes[0].connection.side, track.side, 'normalisation keeps the track side');
    assert.deepEqual(normalizeTrackLines(normalized), normalized, 'a second normalisation pass keeps the side');
    return 'both double track: axis point; one single track: host track point with side kept';
});

check('double track: open ends are allowed and the two tracks share the centreline chainage', () => {
    const id = 'double_open', stopA = 'stop_a', stopB = 'stop_b';
    const line = {
        id, name: 'Double line', mode: 'tram', doubleTrack: true,
        nodes: [node(0, 0, 'a'), node(1000, 0, 'b')],
        segments: [straight('a', 'b', 's1')]
    };
    assert.deepEqual(lineClosureProblems([line], [id]), [], 'a double track line skips the closure check');
    const normalized = normalizeTrackLines([line]);
    assert.equal(normalized.length, 1, 'the normaliser keeps the double track line');
    assert.equal(normalized[0].doubleTrack, true, 'the normaliser keeps the double track flag');
    assert.equal(normalizeTrackLines([{ ...line, doubleTrack: false }])[0].doubleTrack, undefined,
        'a single track line does not store the flag');
    const geometry = buildTrackGeometry(line, defaultCurveRules().tram, 20);
    assert.equal(geometry.ok, true, 'an open double track line builds');
    const tracks = lineTrackPolylines(line, geometry);
    assert.equal(tracks.length, 2, 'a double track line draws two parallel tracks');
    assert.equal(tracks[0].length, geometry.polyline.length);
    assert.equal(tracks[1].length, geometry.polyline.length);
    const mid = (pts) => {
        const p = pts[0], q = pts[pts.length - 1];
        return { lat: (p[0] + q[0]) / 2, lon: (p[1] + q[1]) / 2 };
    };
    const a = mid(tracks[0]), b = mid(tracks[1]), centre = mid(geometry.polyline);
    const sep = Math.abs((a.lat - b.lat) * M_PER_LAT);
    assert(Math.abs(sep - DOUBLE_TRACK_SPACING_M) < 0.05, `track spacing must be ${DOUBLE_TRACK_SPACING_M} m, got ${sep}`);
    assert(Math.abs((a.lon - b.lon) * M_PER_LON) < 0.05, 'the midpoints must be level across the track');
    assert(Math.abs(a.lat - centre.lat) * M_PER_LAT > 1, 'the tracks sit either side of the centreline');
    assert(Math.abs(b.lat - centre.lat) * M_PER_LAT > 1, 'the tracks sit either side of the centreline');
    const offset = offsetPolylineM([[54.75, 55.95], [54.75, 55.96]], 10);
    assert(offset.length === 2, 'offset keeps both points');
    // A route uses one track each way. Chainage stays metres on the centreline.
    const stopDb = {
        [stopA]: { id: stopA, name: stopA, lat: node(0, 0, 'a').lat, lon: node(0, 0, 'a').lon, stopType: 'tram' },
        [stopB]: { id: stopB, name: stopB, lat: node(1000, 0, 'b').lat, lon: node(1000, 0, 'b').lon, stopType: 'tram' }
    };
    const route = {
        number: 'D1', name: 'Double route', mode: 'tram',
        stopRefs: [{ id: stopA }, { id: stopB }], lines: [{ lineId: id }],
        stopPositions: { [stopA]: { lineId: id, chainageM: 0 }, [stopB]: { lineId: id, chainageM: 1000 } }
    };
    const saved = { stopDatabase: state.stopDatabase, trackLines: state.trackLines, curveRules: state.curveRules };
    try {
        state.stopDatabase = stopDb;
        state.trackLines = [line];
        state.curveRules = defaultCurveRules();
        const resolver = customRoutePathResolver(route, stopDb, [line], state.curveRules, 20);
        assert.equal(resolver.chainageOf(stopB), 1000, 'the stop chainage stays the centreline value');
        const forward = resolver.pathBetween(stopA, stopB);
        const backward = resolver.pathBetween(stopB, stopA);
        assert(forward && backward && forward.length >= 2 && backward.length >= 2, 'both directions resolve a path');
        const fMid = mid(forward), bMid = mid(backward);
        const lateral = Math.abs((fMid.lat - bMid.lat) * M_PER_LAT);
        assert(Math.abs(lateral - DOUBLE_TRACK_SPACING_M) < 0.05,
            `opposite directions must run on the two parallel tracks, got ${lateral} m apart`);
        assert(forward.length >= 2 && Math.abs((forward[0][1] - node(0, 0, 'a').lon) * M_PER_LON) < DOUBLE_TRACK_SPACING_M,
            'the path stays within the track spacing of the stop');
    } finally {
        state.stopDatabase = saved.stopDatabase;
        state.trackLines = saved.trackLines;
        state.curveRules = saved.curveRules;
    }
    return 'open ends allowed, two tracks 4.1 m centre to centre, chainage unchanged, opposite directions on opposite tracks';
});

check('double track end loops join the two tracks and follow the set depth and flare', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const id = 'loop_shape';
    const nodes = [node(0, 0, 'a'), node(1000, 0, 'b')];
    const line = {
        id, name: 'Loop shape', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
        endLoops: { start: { depthM: 15, flareM: 0 }, end: { depthM: 25, flareM: 10 } }
    };
    const geometry = buildTrackGeometry(line, rule, 20);
    assert.ok(geometry.ok, 'the line must build');
    const tracks = lineTrackPolylines(line, geometry);
    assert.equal(tracks.length, 2, 'two tracks');
    const connectors = lineEndConnectorPolylines(line, geometry);
    assert.equal(connectors.length, 2, 'a loop at each end');
    const startLoop = connectors.find(c => c.end === 'start');
    const endLoop = connectors.find(c => c.end === 'end');
    const dist = (a, b) => Math.hypot((a[1] - b[1]) * M_PER_LON, (a[0] - b[0]) * M_PER_LAT);
    assert.ok(dist(startLoop.points[0], tracks[0][0]) < 0.05, 'start loop starts at the left track start');
    assert.ok(dist(startLoop.points[startLoop.points.length - 1], tracks[1][0]) < 0.05, 'start loop ends at the right track start');
    assert.ok(dist(endLoop.points[0], tracks[1][tracks[1].length - 1]) < 0.05, 'end loop starts at the right track end');
    assert.ok(dist(endLoop.points[endLoop.points.length - 1], tracks[0][tracks[0].length - 1]) < 0.05, 'end loop ends at the left track end');
    const westM = (Math.min(...startLoop.points.map(p => p[1])) - node(0, 0).lon) * M_PER_LON;
    assert.ok(Math.abs(westM + 15) < 0.8, `start loop must reach 15 m back, got ${westM} m`);
    const eastM = (Math.max(...endLoop.points.map(p => p[1])) - node(1000, 0).lon) * M_PER_LON;
    assert.ok(Math.abs(eastM - 25) < 1.5, `end loop must reach 25 m past the end, got ${eastM} m`);
    const narrow = lineEndConnectorPolylines({ ...line, endLoops: { end: { depthM: 25, flareM: 0 } } }, geometry)[0].points;
    const spread = (pts) => (Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0]))) * M_PER_LAT;
    assert.ok(spread(narrow) >= DOUBLE_TRACK_SPACING_M - 0.05, 'the basic loop is at least as wide as the tracks');
    assert.ok(spread(endLoop.points) > spread(narrow) + 1, `flare must widen the loop, got ${spread(endLoop.points)} vs ${spread(narrow)}`);
    const bigRadius = lineEndConnectorPolylines({ ...line, endLoops: { end: { depthM: 12, flareM: 40 } } }, geometry)[0].points;
    assert.ok(spread(bigRadius) > 15, `a loop radius larger than its depth must not be clamped, got width ${spread(bigRadius)}`);
    assert.ok(dist(bigRadius[0], tracks[1][tracks[1].length - 1]) < 0.05, 'a wide loop still joins the right track end');
    assert.ok(dist(bigRadius[bigRadius.length - 1], tracks[0][tracks[0].length - 1]) < 0.05, 'a wide loop still joins the left track end');
    const widest = endLoop.points.reduce((best, p) =>
        (Math.abs(p[0] - node(0, 0).lat) > Math.abs(best[0] - node(0, 0).lat) ? p : best), endLoop.points[0]);
    const widestS = Math.abs((widest[1] - node(1000, 0).lon) * M_PER_LON);
    assert.ok(widestS > 25 * 0.35 && widestS < 25 * 0.65,
        `the flare must be widest around half the depth, got ${widestS} m from the line end`);
    const shifted = lineEndConnectorPolylines({ ...line, endLoops: { end: { depthM: 25, flareM: 10, offsetM: 8 } } }, geometry)[0].points;
    const loopSteps = (shifted.length - 1) / 2;
    const shiftedNose = shifted[loopSteps];
    const noseLateralM = (shiftedNose[0] - node(1000, 0).lat) * M_PER_LAT;
    const noseEastM = (shiftedNose[1] - node(1000, 0).lon) * M_PER_LON;
    assert.ok(Math.abs(noseLateralM + 8) < 0.05, `offsetM must move the turning point 8 m to the right of outward, got ${noseLateralM} m`);
    assert.ok(Math.abs(noseEastM - 25) < 0.05, `the turning point must stay 25 m past the end, got ${noseEastM} m`);
    assert.ok(dist(shifted[0], tracks[1][tracks[1].length - 1]) < 0.05, 'an offset loop still joins the right track end');
    assert.ok(dist(shifted[shifted.length - 1], tracks[0][tracks[0].length - 1]) < 0.05, 'an offset loop still joins the left track end');
    const chordX = (shiftedNose[1] - node(1000, 0).lon) * M_PER_LON;
    const chordY = (shiftedNose[0] - node(1000, 0).lat) * M_PER_LAT;
    const chordLen = Math.hypot(chordX, chordY);
    const rightPts = shifted.slice(0, loopSteps + 1);
    const leftPts = shifted.slice(loopSteps + 1).reverse();
    let wideX = 0, wideY = 0, wideLen = 0;
    for (let i = 0; i < leftPts.length; i++) {
        const dx = (rightPts[i][1] - leftPts[i][1]) * M_PER_LON;
        const dy = (rightPts[i][0] - leftPts[i][0]) * M_PER_LAT;
        const width = Math.hypot(dx, dy);
        if (width > wideLen) { wideX = dx; wideY = dy; wideLen = width; }
    }
    const flareCos = Math.abs(wideX * chordX + wideY * chordY) / (wideLen * chordLen);
    assert.ok(flareCos < 0.01, `the flare must grow at a right angle to the handle line, got cosine ${flareCos}`);
    assert.ok(Math.abs(wideLen - (DOUBLE_TRACK_SPACING_M + 20)) < 0.25, `an offset loop must keep its flare width, got ${wideLen} m`);
    // Both loops with offsets still join the four track ends into one closed circuit.
    const circuitLine = {
        ...line,
        endLoops: {
            start: { depthM: 18, flareM: 6, offsetM: 5 },
            end: { depthM: 22, flareM: 8, offsetM: 7 }
        }
    };
    const circuitGeometry = buildTrackGeometry(circuitLine, rule, 20);
    assert.ok(circuitGeometry.ok, 'the circuit line must build');
    const circuitTracks = lineTrackPolylines(circuitLine, circuitGeometry);
    const circuitLoops = lineEndConnectorPolylines(circuitLine, circuitGeometry);
    const circStart = circuitLoops.find(c => c.end === 'start').points;
    const circEnd = circuitLoops.find(c => c.end === 'end').points;
    const joints = [
        dist(circuitTracks[1][circuitTracks[1].length - 1], circEnd[0]),
        dist(circEnd[circEnd.length - 1], circuitTracks[0][circuitTracks[0].length - 1]),
        dist(circuitTracks[0][0], circStart[0]),
        dist(circStart[circStart.length - 1], circuitTracks[1][0])
    ];
    assert.ok(joints.every(gap => gap < 0.05), `both offset loops must join the track ends, gaps ${joints.map(g => g.toFixed(3))}`);
    const startNose = circStart[(circStart.length - 1) / 2];
    const endNose = circEnd[(circEnd.length - 1) / 2];
    assert.ok(Math.abs((startNose[0] - node(0, 0).lat) * M_PER_LAT - 5) < 0.05, 'the start loop turns 5 m off the axis');
    assert.ok(Math.abs((endNose[0] - node(1000, 0).lat) * M_PER_LAT + 7) < 0.05, 'the end loop turns 7 m off the axis');
    const single = normalizeTrackLines([{ ...line, doubleTrack: false }]);
    assert.equal(single[0].endLoops, undefined, 'a single track line drops end loops');
    const cleaned = normalizeTrackLines([{ ...line, endLoops: { start: { depthM: 20, flareM: 5 }, end: {} } }]);
    assert.deepEqual(cleaned[0].endLoops, {
        start: { depthM: 20, flareM: 5, offsetM: 0 },
        end: { depthM: DOUBLE_TRACK_LOOP_DEPTH_M, flareM: DOUBLE_TRACK_LOOP_FLARE_M, offsetM: 0 }
    }, 'end loops are kept and missing size fields use defaults');
    return 'joins the track ends exactly, reaches the set depth, flare is widest halfway along the handle line and is square to it, offset keeps a closed circuit; normalizer keeps endLoops';
});

check('double track crossovers join the two tracks at a chosen chainage and keep chainage unchanged', () => {
    const id = 'cross_shape';
    const nodes = [node(0, 0, 'a'), node(1000, 0, 'b')];
    const line = {
        id, name: 'Crossover shape', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
        crossovers: [{ chainageM: 500, lengthM: 40 }]
    };
    const geometry = buildTrackGeometry(line, defaultCurveRules().tram, 20);
    assert.ok(geometry.ok, 'the line must build');
    const cross = lineCrossoverPolylines(line, geometry);
    assert.equal(cross.length, 1, 'one crossover is drawn');
    assert.equal(cross[0].chainageM, 500, 'the crossover keeps its chosen chainage');
    const pts = cross[0].points;
    const dist = (a, b) => Math.hypot((a[1] - b[1]) * M_PER_LON, (a[0] - b[0]) * M_PER_LAT);
    const at = (chainageM, sideM) => {
        const p = node(chainageM, sideM, 'x');
        return [p.lat, p.lon];
    };
    assert.ok(dist(pts[0], at(480, -DOUBLE_TRACK_SPACING_M / 2)) < 0.05, 'the crossover starts on the right track at chainage 480');
    assert.ok(dist(pts[pts.length - 1], at(520, DOUBLE_TRACK_SPACING_M / 2)) < 0.05, 'the crossover ends on the left track at chainage 520');
    assert.ok(dist(pts[10], at(500, 0)) < 0.5, 'the crossover crosses the centreline at the chosen chainage');
    assert.ok(Math.abs((pts[0][1] - pts[1][1]) * M_PER_LON) > 0.1 && Math.abs((pts[0][0] - pts[1][0]) * M_PER_LAT) < 0.05,
        'the crossover leaves the track along the line direction');
    const longer = lineCrossoverPolylines({ ...line, crossovers: [{ chainageM: 500, lengthM: 80 }] }, geometry)[0].points;
    assert.ok(Math.abs((longer[0][1] - pts[0][1]) * M_PER_LON) > 10, 'a longer crossover spans more chainage');
    const late = lineCrossoverPolylines({ ...line, crossovers: [{ chainageM: 990, lengthM: 40 }] }, geometry);
    assert.equal(late.length, 0, 'a crossover that does not fit the line is not drawn');
    const single = normalizeTrackLines([{ ...line, doubleTrack: false }]);
    assert.equal(single[0].crossovers, undefined, 'a single track line drops crossovers');
    const cleaned = normalizeTrackLines([{ ...line, crossovers: [{ chainageM: 700, lengthM: 20 }, { chainageM: 200 }, { chainageM: -5, lengthM: 10 }, null] }]);
    assert.deepEqual(cleaned[0].crossovers, [{ chainageM: 200, lengthM: DOUBLE_TRACK_CROSSOVER_LENGTH_M }, { chainageM: 700, lengthM: 20 }],
        'crossovers are sorted by chainage, bad rows are dropped and missing length uses the default');
    const pt = pointAtChainage(line, defaultCurveRules().tram, 500, 20);
    assert.ok(Math.abs(pt.lat - node(0, 0).lat) < 1e-9 && Math.abs((pt.lon - node(0, 0).lon) * M_PER_LON - 500) < 0.01,
        'chainage stays metres on the centreline');
    return 'joins the two tracks symmetrically around the chosen chainage; normalizer keeps, sorts and cleans crossovers';
});

check('double track end loops: a route runs out on one track, turns at the end loop and comes back on the other', () => {
    const id = 'loop_route';
    const nodes = [node(0, 0, 'a'), node(1000, 0, 'b')];
    const line = {
        id, name: 'Loop route', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
        endLoops: { start: { depthM: 15, flareM: 0 }, end: { depthM: 20, flareM: 0 } }
    };
    const stops = {
        la: { ...node(0, 0, 'la'), name: 'A' }, lb: { ...node(1000, 0, 'lb'), name: 'B' },
        lc: { ...node(300, 0, 'lc'), name: 'C' }, ld: { ...node(800, 0, 'ld'), name: 'D' }
    };
    const positions = {
        la: { lineId: id, chainageM: 0 }, lb: { lineId: id, chainageM: 1000 },
        lc: { lineId: id, chainageM: 300 }, ld: { lineId: id, chainageM: 800 }
    };
    const lineFor = (route) => ({ mode: 'tram', stopRefs: route.map(stopId => ({ id: stopId })), lines: [{ lineId: id }], stopPositions: positions });
    const saved = { stopDatabase: state.stopDatabase, trackLines: state.trackLines, curveRules: state.curveRules };
    const dist = (a, b) => Math.hypot((a[1] - b[1]) * M_PER_LON, (a[0] - b[0]) * M_PER_LAT);
    try {
        state.stopDatabase = stops;
        state.trackLines = [line];
        state.curveRules = defaultCurveRules();
        const outBack = customRoutePathResolver(lineFor(['la', 'lb', 'la']), stops, [line], state.curveRules, 20);
        const out = outBack.pathBetween('la', 'lb');
        const back = outBack.pathBetween('lb', 'la');
        assert.ok(out && back && out.length >= 2 && back.length >= 2, 'both legs resolve');
        assert.ok(dist(out[out.length - 1], back[0]) < 0.05, 'the return leg continues from the right track end');
        const endReachM = (Math.max(...back.map(p => p[1])) - node(1000, 0).lon) * M_PER_LON;
        assert.ok(Math.abs(endReachM - 20) < 1.5, `the return leg must go through the 20 m end loop, got ${endReachM} m`);
        assert.ok(Math.abs(Math.abs(out[0][0] - back[back.length - 1][0]) * M_PER_LAT - DOUBLE_TRACK_SPACING_M) < 0.1,
            'the outbound and return legs end on opposite tracks');
        assert.ok(Math.abs((out[0][0] - back[0][0]) * M_PER_LAT) < 0.1, 'the outbound leg and the return leg leave the same right-hand track end');
        const startRoute = customRoutePathResolver(lineFor(['ld', 'lc', 'ld']), stops, [line], state.curveRules, 20);
        const down = startRoute.pathBetween('ld', 'lc');
        const up = startRoute.pathBetween('lc', 'ld');
        assert.ok(down && up && up.length >= 2, 'the reverse leg resolves');
        const startReachM = (node(0, 0).lon - Math.min(...up.map(p => p[1]))) * M_PER_LON;
        assert.ok(Math.abs(startReachM - 15) < 1.5, `the turnaround leg must go through the 15 m start loop, got ${startReachM} m`);
        assert.ok(Math.abs((up[0][0] - down[0][0]) * M_PER_LAT) < 0.1, 'the turnaround leg starts on the track of the incoming leg');
        const plain = { ...line };
        delete plain.endLoops;
        const plainRoute = customRoutePathResolver(lineFor(['la', 'lb', 'la']), stops, [plain], state.curveRules, 20);
        const plainBack = plainRoute.pathBetween('lb', 'la');
        const plainReachM = (Math.max(...plainBack.map(p => p[1])) - node(1000, 0).lon) * M_PER_LON;
        assert.ok(plainReachM < 1e-6, 'without an end loop the return leg does not go past the end');
    } finally {
        state.stopDatabase = saved.stopDatabase;
        state.trackLines = saved.trackLines;
        state.curveRules = saved.curveRules;
    }
    return 'out on the right track, round the end loop, back on the other track; start loop works the same way';
});

check('double track: stops attach to the closest track, route follows that track and turns through the end loop', () => {
    const id = 'side_route';
    const nodes = [node(0, 0, 'a'), node(1000, 0, 'b')];
    const line = {
        id, name: 'Side route', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
        endLoops: { end: { depthM: 20, flareM: 4, offsetM: 0 } }
    };
    const half = DOUBLE_TRACK_SPACING_M / 2;
    const at = (x, y) => ({ lat: node(x, y, 'p').lat, lon: node(x, y, 'p').lon });
    const stops = {
        outA: { id: 'outA', name: 'outA', ...at(100, half + 1.5) },
        outT: { id: 'outT', name: 'outT', ...at(800, half + 1.5) },
        inT: { id: 'inT', name: 'inT', ...at(800, -half - 1.5) },
        inA: { id: 'inA', name: 'inA', ...at(100, -half - 1.5) }
    };
    const snap = projectStopOnLine(line, defaultCurveRules().tram, stops.outA.lat, stops.outA.lon, 20);
    assert.ok(snap.ok && snap.side === -1, 'a stop on the left (north) side must attach to the left track');
    assert.ok(Math.abs((snap.lat - node(100, half, 'p').lat) * M_PER_LAT) < 0.05, 'the snap sits on the left track');
    assert.ok(Math.abs(snap.chainageM - 100) < 0.2, 'the stop chainage stays on the centreline');
    const snapRight = projectStopOnLine(line, defaultCurveRules().tram, stops.inT.lat, stops.inT.lon, 20);
    assert.ok(snapRight.ok && snapRight.side === 1, 'a stop on the right (south) side must attach to the right track');
    const route = {
        mode: 'tram', lines: [{ lineId: id }],
        stopRefs: [{ id: 'outA' }, { id: 'outT' }, { id: 'inT' }, { id: 'inA' }],
        stopPositions: {
            outA: { lineId: id, chainageM: 100 }, outT: { lineId: id, chainageM: 800 },
            inT: { lineId: id, chainageM: 800 }, inA: { lineId: id, chainageM: 100 }
        }
    };
    const saved = { stopDatabase: state.stopDatabase, trackLines: state.trackLines, curveRules: state.curveRules };
    const mid = (pts) => {
        const p = pts[Math.floor(pts.length / 2)];
        return (p[0] - node(0, 0).lat) * M_PER_LAT;
    };
    try {
        state.stopDatabase = stops;
        state.trackLines = [line];
        state.curveRules = defaultCurveRules();
        const resolver = customRoutePathResolver(route, stops, [line], state.curveRules, 20);
        const out = resolver.pathBetween('outA', 'outT');
        const turn = resolver.pathBetween('outT', 'inT');
        const back = resolver.pathBetween('inT', 'inA');
        assert.ok(out && Math.abs(mid(out) - half) < 0.1, `the outbound leg must run on the north track, got ${out && mid(out)} m`);
        assert.ok(back && Math.abs(mid(back) + half) < 0.1, `the return leg must run on the south track, got ${back && mid(back)} m`);
        assert.ok(turn && turn.length >= 2, 'the turn between the two tracks resolves');
        assert.ok(Math.abs((turn[0][0] - node(800, half, 'p').lat) * M_PER_LAT) < 0.05, 'the turn starts on the outbound track');
        assert.ok(Math.abs((turn[turn.length - 1][0] - node(800, -half, 'p').lat) * M_PER_LAT) < 0.05, 'the turn ends on the return track');
        const reach = (Math.max(...turn.map(p => p[1])) - node(1000, 0).lon) * M_PER_LON;
        assert.ok(Math.abs(reach - 20) < 1.5, `the turn must go through the 20 m end loop, got ${reach} m`);
    } finally {
        state.stopDatabase = saved.stopDatabase;
        state.trackLines = saved.trackLines;
        state.curveRules = saved.curveRules;
    }
    return 'stops snap to nearest track, legs follow the stop side, side change turns through the end loop';
});

check('double track: first leg and missing preferred loop still build the return trip through an end loop', () => {
    const id = 'side_loop_fallback';
    const nodes = [node(0, 0, 'a'), node(1000, 0, 'b')];
    const half = DOUBLE_TRACK_SPACING_M / 2;
    const at = (x, y) => ({ lat: node(x, y, 'p').lat, lon: node(x, y, 'p').lon });
    const stops = {
        outA: { id: 'outA', name: 'outA', ...at(100, half + 1.5) },
        inB: { id: 'inB', name: 'inB', ...at(300, -half - 1.5) },
        inA: { id: 'inA', name: 'inA', ...at(50, -half - 1.5) },
        outB: { id: 'outB', name: 'outB', ...at(500, half + 1.5) }
    };
    const saved = { stopDatabase: state.stopDatabase, trackLines: state.trackLines, curveRules: state.curveRules };
    try {
        state.stopDatabase = stops;
        state.curveRules = defaultCurveRules();
        const endOnly = {
            id, name: 'End loop only', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
            endLoops: { end: { depthM: 20, flareM: 4, offsetM: 0 } }
        };
        state.trackLines = [endOnly];
        // The first leg changes sides. The next stop runs backward on the return track, so the
        // turn belongs at the end loop even though the first stop is nearer the start.
        const firstLeg = customRoutePathResolver({
            mode: 'tram', lines: [{ lineId: id }],
            stopRefs: [{ id: 'outA' }, { id: 'inB' }, { id: 'inA' }],
            stopPositions: {
                outA: { lineId: id, chainageM: 100 }, inB: { lineId: id, chainageM: 300 }, inA: { lineId: id, chainageM: 50 }
            }
        }, stops, [endOnly], state.curveRules, 20);
        const firstTurn = firstLeg.pathBetween('outA', 'inB');
        assert.ok(firstTurn && firstTurn.length >= 2, 'the first side-change leg resolves');
        const firstReach = (Math.max(...firstTurn.map(p => p[1])) - node(1000, 0).lon) * M_PER_LON;
        assert.ok(Math.abs(firstReach - 20) < 1.5, `first side-change must use the end loop, got ${firstReach} m`);
        assert.ok(Math.abs((firstTurn[0][0] - node(100, half, 'p').lat) * M_PER_LAT) < 0.05, 'the turn starts on the outbound track');
        assert.ok(Math.abs((firstTurn[firstTurn.length - 1][0] - node(300, -half, 'p').lat) * M_PER_LAT) < 0.05, 'the turn ends on the return track');

        // The route arrived forward, so the end loop is preferred, but only the start loop exists.
        // Fall back to the available end loop instead of dropping the return leg.
        const startOnly = {
            id, name: 'Start loop only', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
            endLoops: { start: { depthM: 15, flareM: 0 } }
        };
        state.trackLines = [startOnly];
        const fallback = customRoutePathResolver({
            mode: 'tram', lines: [{ lineId: id }],
            stopRefs: [{ id: 'outA' }, { id: 'outB' }, { id: 'inB' }, { id: 'inA' }],
            stopPositions: {
                outA: { lineId: id, chainageM: 100 }, outB: { lineId: id, chainageM: 500 },
                inB: { lineId: id, chainageM: 500 }, inA: { lineId: id, chainageM: 100 }
            }
        }, stops, [startOnly], state.curveRules, 20);
        const fallbackTurn = fallback.pathBetween('outB', 'inB');
        assert.ok(fallbackTurn && fallbackTurn.length >= 2, 'the turn resolves through the available loop');
        const fallbackReach = (node(0, 0).lon - Math.min(...fallbackTurn.map(p => p[1]))) * M_PER_LON;
        assert.ok(Math.abs(fallbackReach - 15) < 1.5, `missing end loop must fall back to the start loop, got ${fallbackReach} m`);
    } finally {
        state.stopDatabase = saved.stopDatabase;
        state.trackLines = saved.trackLines;
        state.curveRules = saved.curveRules;
    }
    return 'first side-change follows the next stop, and a missing preferred loop falls back to the other end loop';
});

check('a saved custom line and its route positions survive a workspace save and load', () => {
    const id = 'saved_ring', stopA = 'stop_a', stopB = 'stop_b';
    const line = {
        id, name: 'Saved ring', mode: 'ferry',
        nodes: [node(0, 0, 'a'), node(1000, 0, 'b'), node(1000, 1000, 'c')],
        segments: [straight('a', 'b', 's1'), straight('b', 'c', 's2'), straight('c', 'a', 's3')]
    };
    const stopDb = {
        [stopA]: { id: stopA, name: stopA, lat: node(0, 0, 'a').lat, lon: node(0, 0, 'a').lon, stopType: 'ferry' },
        [stopB]: { id: stopB, name: stopB, lat: node(1000, 0, 'b').lat, lon: node(1000, 0, 'b').lon, stopType: 'ferry' }
    };
    const operators = {
        op: { visible: true, routes: {
            ring: { number: 'ring', name: 'Ring', mode: 'ferry', visible: true, category: 'current', color: '0ca678',
                stopRefs: [{ id: stopA }, { id: stopB }], lines: [{ lineId: id }],
                stopPositions: { [stopA]: { lineId: id, chainageM: 0 }, [stopB]: { lineId: id, chainageM: 1000 } } }
        } }
    };
    const saved = { stopDatabase: state.stopDatabase, operators: state.operators, trackLines: state.trackLines, curveRules: state.curveRules };
    try {
        state.stopDatabase = stopDb;
        state.operators = operators;
        state.trackLines = [line];
        state.curveRules = defaultCurveRules();
        const payload = JSON.parse(JSON.stringify(buildWorkspacePayload()));
        assert.equal(payload.trackLines && payload.trackLines.length, 1, 'the workspace payload must carry the line');
        assert.equal(payload.trackLines[0].id, id);
        assert.equal(payload.trackLines[0].segments.length, 3, 'the closing segment must be saved');
        state.trackLines = [];
        state.operators = {};
        state.stopDatabase = {};
        applyHydratedWorkspace(payload);
        assert.equal(state.trackLines.length, 1, 'loading the workspace must bring the line back');
        assert.equal(state.trackLines[0].id, id);
        assert.equal(state.trackLines[0].nodes.length, 3);
        assert.equal(state.trackLines[0].segments.length, 3);
        const route = state.operators.op.routes.ring;
        assert.deepEqual(route.lines, [{ lineId: id }], 'the route line choice must survive too');
        assert.equal(route.stopPositions[stopB].chainageM, 1000, 'the stop position must survive too');
    } finally {
        state.stopDatabase = saved.stopDatabase;
        state.operators = saved.operators;
        state.trackLines = saved.trackLines;
        state.curveRules = saved.curveRules;
    }
    return 'closed line, segment chain, route line choice and stop position round-trip';
});

check('track undo: a draft snapshot covers name, speed, double track, loops, crossovers, rules and geometry', () => {
    const draft = {
        mode: 'tram', name: 'Line 1', speedKmH: 20,
        nodes: [node(0, 0, 'a'), node(100, 0, 'b')], segments: [straight('a', 'b')],
        selectedNode: 1, selectedSegment: null,
        doubleTrack: false, endLoops: { start: null, end: null }, crossovers: [],
        rules: cloneJson(defaultCurveRules().tram), undo: [], baseline: 'x'
    };
    const snap = trackDraftSnapshot(draft);
    // Edit every field the Undo step must restore.
    draft.name = 'Line 2';
    draft.speedKmH = 40;
    draft.doubleTrack = true;
    draft.endLoops.start = { depthM: 30, flareM: 12, offsetM: 4 };
    draft.crossovers = [{ chainageM: 200, lengthM: 30 }];
    draft.rules.minRadiusM = 40;
    draft.nodes = [];
    draft.segments = [];
    draft.selectedNode = null;
    assert.equal(applyTrackDraftSnapshot(draft, snap), true);
    assert.equal(draft.name, 'Line 1', 'name restores');
    assert.equal(draft.speedKmH, 20, 'speed restores');
    assert.equal(draft.doubleTrack, false, 'double track restores');
    assert.equal(draft.endLoops.start, null, 'end loops restore');
    assert.deepEqual(draft.crossovers, [], 'crossovers restore');
    assert.equal(draft.rules.minRadiusM, 25, 'curve rules restore');
    assert.equal(draft.nodes.length, 2, 'nodes restore');
    assert.equal(draft.segments.length, 1, 'segments restore');
    assert.equal(draft.selectedNode, 1, 'selection restores');
    // The snapshot is a copy: editing after restore does not change it.
    draft.name = 'Changed';
    assert.equal(snap.name, 'Line 1', 'snapshot stays intact');
    // Null-safe.
    assert.equal(trackDraftSnapshot(null), null);
    assert.equal(applyTrackDraftSnapshot(null, snap), false);
    return 'every draft field restores from one snapshot';
});

check('connection side rule: side only on a double-track host, axis join for two double-track lines', () => {
    assert.equal(connectionSideRule(false, true), 'side', 'single-track line on a double-track host picks a side');
    assert.equal(connectionSideRule(true, true), 'axis', 'two double-track lines join axis to axis');
    assert.equal(connectionSideRule(false, false), 'none', 'single-track host has no side');
    assert.equal(connectionSideRule(true, false), 'none', 'double-track line on a single-track host has no side');
    const base = { lineId: 'host', at: 'interior', chainageM: 500 };
    const right = connectionWithSide({ ...base, side: -1 }, 1, false, true);
    assert.deepEqual(right, { ...base, side: 1 }, 'side mode stores the chosen right track');
    assert.deepEqual(connectionWithSide(base, -1, false, true), { ...base, side: -1 }, 'side mode stores the chosen left track');
    const axis = connectionWithSide({ ...base, side: 1 }, -1, true, true);
    assert.deepEqual(axis, base, 'axis join drops a side even when one is passed');
    assert.equal('side' in axis, false, 'axis join stores no side');
    assert.deepEqual(connectionWithSide({ ...base, side: 1 }, 1, true, false), base, 'single-track host drops the side');
    assert.deepEqual(connectionWithSide({ ...base, side: 1 }, 1, false, false), base, 'no host side on a single-track line');
    assert.deepEqual(connectionWithSide({ ...base, side: 1 }, 0, false, true), base, 'a non-side value clears the side');
    const original = { ...base, side: 1 };
    connectionWithSide(original, -1, false, true);
    assert.equal(original.side, 1, 'helper does not change the input connection');
    return 'side for single to double host; axis drops side for two double lines; no side on single host';
});

check('connector handles: end-loop nose, crossover centre and single-track has no loop handle', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const nodes = [node(0, 0, 'a'), node(1000, 0, 'b')];
    const line = {
        id: 'handles', name: 'Handle line', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
        endLoops: {
            start: { depthM: 15, flareM: 0, offsetM: 0 },
            end: { depthM: 25, flareM: 10, offsetM: 8 }
        },
        crossovers: [{ chainageM: 600, lengthM: 30 }]
    };
    const geometry = buildTrackGeometry(line, rule, 20);
    assert.ok(geometry.ok, JSON.stringify(geometry.errors));
    const dist = (a, b) => Math.hypot((a.lon - b.lon) * M_PER_LON, (a.lat - b.lat) * M_PER_LAT);
    const start = lineEndLoopHandle(line, 'start', rule, 20, geometry);
    assert.ok(start, 'start loop handle must exist');
    assert.ok(dist(start, node(-15, 0)) < 0.1, 'start loop handle sits at its nose');
    assert.equal(start.depthM, 15);
    assert.equal(start.offsetM, 0);
    const end = lineEndLoopHandle(line, 'end', rule, 20, geometry);
    assert.ok(end, 'end loop handle must exist');
    assert.ok(dist(end, node(1025, -8)) < 0.1, 'end loop handle sits at depth 25 and offset 8 to the right of outward');
    const cross = lineCrossoverHandle(line, { chainageM: 600, lengthM: 30 }, rule, 20, geometry);
    assert.ok(cross, 'crossover handle must exist');
    assert.ok(dist(cross, node(600, 0)) < 0.3, 'crossover handle sits on the centreline at its chainage');
    assert.equal(cross.chainageM, 600);
    assert.equal(cross.lengthM, 30);
    const single = { ...line, id: 'single', doubleTrack: false };
    assert.equal(lineEndLoopHandle(single, 'start', rule, 20, geometry), null, 'a single-track line has no end-loop handle');
    assert.equal(lineCrossoverHandle(single, { chainageM: 600, lengthM: 30 }, rule, 20, geometry), null, 'a single-track line has no crossover handle');
    const ringNodes = [node(0, 0, 'r1'), node(400, 0, 'r2'), node(400, 300, 'r3')];
    const ring = {
        id: 'ring', name: 'Ring', mode: 'tram', doubleTrack: true, nodes: ringNodes,
        segments: [straight('r1', 'r2', 'rs1'), straight('r2', 'r3', 'rs2'), straight('r3', 'r1', 'rs3')],
        endLoops: { start: { depthM: 12, flareM: 0, offsetM: 0 } }
    };
    assert.equal(lineEndLoopHandle(ring, 'start', rule, 20), null, 'a closed line has no free end loop, so no handle');
    assert.equal(lineCrossoverHandle(line, { chainageM: 600, lengthM: 5000 }, rule, 20, geometry), null,
        'a crossover longer than the line draws no handle');
    return 'loop handles at the nose with offset; crossover at centreline; none on single-track, closed or too-long cases';
});

check('dragging connector handles writes depth/offset or chainage and keeps the limits', () => {
    const rule = { ...defaultCurveRules().tram, transitionSeconds: 0 };
    const nodes = [node(0, 0, 'a'), node(1000, 0, 'b')];
    const line = {
        id: 'drag_handles', name: 'Drag handles', mode: 'tram', nodes, segments: [straight('a', 'b', 's')], doubleTrack: true,
        endLoops: {
            start: { depthM: 15, flareM: 7, offsetM: 0 },
            end: { depthM: 25, flareM: 10, offsetM: 8 }
        },
        crossovers: [{ chainageM: 600, lengthM: 30 }]
    };
    const geometry = buildTrackGeometry(line, rule, 20);
    assert.ok(geometry.ok, JSON.stringify(geometry.errors));
    const dist = (a, b) => Math.hypot((a.lon - b.lon) * M_PER_LON, (a.lat - b.lat) * M_PER_LAT);
    const loopTarget = node(-40, 6);
    const loopDrag = dragEndLoopHandle(line, 'start', loopTarget.lat, loopTarget.lon, rule, 20, geometry);
    assert.equal(loopDrag.ok, true);
    assert.equal(loopDrag.depthM, 40, 'loop drag writes depthM');
    assert.equal(loopDrag.offsetM, 6, 'loop drag writes offsetM');
    assert.equal(loopDrag.flareM, 7, 'flareM stays as typed');
    assert.ok(dist(loopDrag, loopTarget) < 0.1, 'the loop handle sits at the dragged nose');
    const inner = dragEndLoopHandle(line, 'start', node(10, 5).lat, node(10, 5).lon, rule, 20, geometry);
    assert.equal(inner.ok, true);
    assert.equal(inner.depthM, 1, 'loop depth clamps to the 1 m input minimum');
    assert.equal(inner.offsetM, 5);
    assert.ok(dist(inner, node(-1, 5)) < 0.1, 'the clamped loop handle stays 1 m from the end');
    const single = { ...line, doubleTrack: false, endLoops: { start: { depthM: 15, flareM: 7, offsetM: 0 } } };
    assert.equal(dragEndLoopHandle(single, 'start', loopTarget.lat, loopTarget.lon, rule, 20).ok, false,
        'a single-track line refuses a loop handle drag');
    const crossDrag = dragCrossoverHandle(line, { chainageM: 600, lengthM: 30 }, node(700, 50).lat, node(700, 50).lon, rule, 20, geometry);
    assert.equal(crossDrag.ok, true);
    assert.equal(crossDrag.chainageM, 700, 'crossover drag writes chainageM');
    assert.equal(crossDrag.lengthM, 30, 'crossover lengthM stays as typed');
    assert.ok(dist(crossDrag, node(700, 0)) < 0.3, 'the crossover handle stays on the centreline');
    const nearStart = dragCrossoverHandle(line, { chainageM: 600, lengthM: 30 }, node(0, 0).lat, node(0, 0).lon, rule, 20, geometry);
    assert.equal(nearStart.chainageM, 15, 'crossover chainage clamps to half its length from the line start');
    const nearEnd = dragCrossoverHandle(line, { chainageM: 600, lengthM: 30 }, node(1000, 0).lat, node(1000, 0).lon, rule, 20, geometry);
    assert.equal(nearEnd.chainageM, 985, 'crossover chainage clamps to half its length from the line end');
    const tooLong = dragCrossoverHandle(line, { chainageM: 600, lengthM: 1200 }, node(700, 0).lat, node(700, 0).lon, rule, 20, geometry);
    assert.equal(tooLong.ok, false, 'a crossover longer than the line refuses the drag');
    return 'loop drag writes depth/offset with 1 m minimum; crossover drag writes clamped chainage; flare and length stay';
});

check('a failing allocation cache block cannot block saving the track lines', () => {
    const id = 'cache_fail_line';
    const line = {
        id, name: 'Cache fault line', mode: 'ferry',
        nodes: [node(0, 0, 'a'), node(500, 0, 'b')],
        segments: [straight('a', 'b', 's1')]
    };
    const saved = {
        trackLines: state.trackLines, curveRules: state.curveRules, operators: state.operators,
        stopDatabase: state.stopDatabase, period: state.period, allocatedCache: state.allocatedCache
    };
    try {
        state.trackLines = [line];
        state.curveRules = defaultCurveRules();
        state.stopDatabase = {};
        state.period = 'daily';
        // A route without stopRefs makes the allocation signature throw. The save payload must
        // still carry the geometry instead of aborting the whole workspace save.
        state.operators = { op: { visible: true, routes: { broken: { mode: 'bus', number: 'broken' } } } };
        state.allocatedCache = { sig: 'stale', perRoute: {}, summary: null };
        const payload = JSON.parse(JSON.stringify(buildWorkspacePayload()));
        assert.equal(payload.trackLines && payload.trackLines.length, 1, 'the line must still be in the payload');
        assert.equal(payload.trackLines[0].id, id);
        assert.equal('allocationCache' in payload, false, 'no cache block is written when packing fails');
        assert.equal(payload.operators.op.routes.broken.number, 'broken', 'the rest of the workspace is still written');
    } finally {
        state.trackLines = saved.trackLines;
        state.curveRules = saved.curveRules;
        state.operators = saved.operators;
        state.stopDatabase = saved.stopDatabase;
        state.period = saved.period;
        state.allocatedCache = saved.allocatedCache;
    }
    return 'cache fault omitted; track lines and the rest of the payload still saved';
});

function cloneJson(value) { return JSON.parse(JSON.stringify(value)); }

if (failed) console.log(`\n${failed} FAILED`);
else console.log(`\n${passed}/${passed} track checks passed`);
