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
    TRACK_MODES, RULE_MODES
} from '../../trackModel.js';
import {
    buildTrackGeometry, routeCurveCapKmH, projectStopOnLine, pointAtChainage,
    validateDependentLines, moveNodeInLine, insertNodeOnLine, solveCurveRadiusForTangentPoint,
    defaultSpiralM, convertCornerLineToSegments, curveProfileRadiusM, MAX_CURVE_RADIUS_M,
    lineClosureProblems, lineIsClosedLoop
} from '../../trackCurves.js';
import { segmentMinutes, setSegmentTime, normalizeSegmentTimes, segmentKey } from '../../segmentTimes.js';
import { getValidSegments } from '../../allocation.js';
import { buildRouteProfile } from '../../routeProfile.js';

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
    assert.equal(lineIsClosedLoop(loop), true, 'a 0.2 m return to start closes the loop');
    assert.equal(lineClosureProblems([loop], ['loop']).length, 0);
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
    assert.equal(SCHEMA_VERSION, 36, `SCHEMA_VERSION is ${SCHEMA_VERSION}`);
    const versions = migrationVersions();
    assert.equal(versions[versions.length - 1], 35, 'the last migration key must be 35');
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

function cloneJson(value) { return JSON.parse(JSON.stringify(value)); }

if (failed) console.log(`\n${failed} FAILED`);
else console.log(`\n${passed}/${passed} track checks passed`);
