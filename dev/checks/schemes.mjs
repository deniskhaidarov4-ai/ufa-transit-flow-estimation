// schemes.mjs — Schemes tab pure builders: identity, de-looping, forward-leg
// slicing, and valid SVG for all three modes. Run without a browser:
//
//     node --import ./dev/register.mjs dev/checks/schemes.mjs

import '../env.mjs';
import assert from 'node:assert/strict';

const {
    normalizeBaseName, samePlacePair, matchingStopIds, forwardLeg, legsForStop,
    mergeClusters, buildThermometer, buildGeographic, buildMetro, osmTilePlan, placeLabels,
    dropSameNameNearEnds, METRO_MIN_STEP_PX, SEGMENT_CLEARANCE_PX,
} = await import('../../routeSchematic.js');
const { getMercatorY } = await import('../../geo.js');
const { snapMarkerDelta, schemeEditsKey, sanitizeMarkerEdits, stopsBetweenMarkers, moveMarkerSlot, applyEditsToSvg, buildEditorWork, parseEditorWork, syncCapsuleShapes } = await import('../../schemeEditor.js');
const {
    buildChainGraph, findChainPath, defaultChainBorders, chainKeyOf, chainRoutes,
    nodeBaseOrder, mergeNodeOrder, applyNodeOrdersToGeojson, migrateChainOrdersToNodeOrders,
} = await import('../../routeOrder.js');
const {
    emptyGeometryEdits, sanitizeGeometryEdits, buildEditorGeometry,
    addGeometryWaypoint, deleteGeometryVertex, canRemoveWaypoint, snapGeometryPoint,
    beginGeometryEdgeMove, updateGeometryEdgeMove, routeConnectivityIssues, pruneGeometryEdits,
    alignmentTargets, snapAxisAlignment, angleBetweenRays,
} = await import('../../schemeGeometry.js');
const {
    sanitizeLineStyleState, lineStyleFor, routeStyleFor, lineLayers, outlineWidths, segmentKey,
} = await import('../../schemeStyles.js');

let passed = 0;
function check(name, fn) {
    try {
        const note = fn();
        passed += 1;
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        console.log(`  FAIL  ${name}\n        ${e.message}`);
        process.exitCode = 1;
    }
}

// ~40 m apart at Ufa latitude: 0.00036 deg lat ≈ 40 m.
const stopsById = {
    gcA: { name: 'Госцирк (в центр)', lat: 54.7400, lon: 55.9600 },
    gcB: { name: 'Госцирк (из центра)', lat: 54.74036, lon: 55.9600 },
    gcFar: { name: 'Госцирк (в центр)', lat: 54.7480, lon: 55.9600 },
    alpha: { name: 'Альфа', lat: 54.7410, lon: 55.9610 },
    beta: { name: 'Бета (север)', lat: 54.7420, lon: 55.9620 },
    betaOpp: { name: 'Бета (юг)', lat: 54.74236, lon: 55.9620 },
    gamma: { name: 'Гамма', lat: 54.7430, lon: 55.9630 },
    delta: { name: 'Дельта', lat: 54.7440, lon: 55.9640 },
    eps: { name: 'Эпсилон', lat: 54.7450, lon: 55.9650 },
    term: { name: 'Терминал', lat: 54.7460, lon: 55.9660 },
    back1: { name: 'Обратно-1', lat: 54.7445, lon: 55.9645 },
    back2: { name: 'Обратно-2', lat: 54.7435, lon: 55.9635 },
    x1: { name: 'Ёлочка № 2', lat: 54.7500, lon: 55.9700 },
    x2: { name: 'ёлочка #2', lat: 54.75036, lon: 55.9700 },
    wpX: { name: 'Точка пути', lat: 54.7435, lon: 55.9635 },
    far1: { name: 'Дальняя', lat: 54.8000, lon: 56.1000 },
    far2: { name: 'Дальняя-2', lat: 54.8015, lon: 56.1015 },
    bendA: { name: 'Излом-1', lat: 54.7400, lon: 55.9600 },
    bendB: { name: 'Излом-2', lat: 54.7415, lon: 55.9615 },
    bendC: { name: 'Излом-3', lat: 54.7415, lon: 55.9630 },
    bendD: { name: 'Излом-4', lat: 54.7400, lon: 55.9645 },
    bendE: { name: 'Излом-5', lat: 54.7385, lon: 55.9660 },
    startA: { name: 'СтартА', lat: 54.7405, lon: 55.9580 },
    startB: { name: 'СтартБ', lat: 54.7395, lon: 55.9590 },
    endA: { name: 'КонецА', lat: 54.7470, lon: 55.9680 },
    dupEndA: { name: 'Дуплекс', lat: 54.7400, lon: 55.9550 },
    dupNearA: { name: 'Дуплекс (юг)', lat: 54.7410, lon: 55.9560 },
    dupMid: { name: 'Середина', lat: 54.7420, lon: 55.9570 },
    dupNearB: { name: 'Финал (север)', lat: 54.7430, lon: 55.9580 },
    dupEndB: { name: 'Финал', lat: 54.7440, lon: 55.9590 },
    zig1: { name: 'Зиг-1', lat: 54.7410, lon: 55.9700 },
    zig2: { name: 'Зиг-2', lat: 54.7412, lon: 55.9715 },
    zig3: { name: 'Зиг-3', lat: 54.7410, lon: 55.9730 },
    zig4: { name: 'Зиг-4', lat: 54.7412, lon: 55.9745 },
    zig5: { name: 'Зиг-5', lat: 54.7410, lon: 55.9760 },
    alt1: { name: 'Алт-1', lat: 54.740000, lon: 55.9600 },
    alt2: { name: 'Алт-2', lat: 54.740314, lon: 55.9615 },
    alt3: { name: 'Алт-3', lat: 54.740717, lon: 55.9630 },
    alt4: { name: 'Алт-4', lat: 54.741031, lon: 55.9645 },
    alt5: { name: 'Алт-5', lat: 54.741434, lon: 55.9660 },
    s28a: { name: 'С28-1', lat: 54.740000, lon: 55.9600 },
    s28b: { name: 'С28-2', lat: 54.740460, lon: 55.9615 },
    s28c: { name: 'С28-3', lat: 54.740920, lon: 55.9630 },
    s28d: { name: 'С28-4', lat: 54.741380, lon: 55.9645 },
    s40a: { name: 'С40-1', lat: 54.740000, lon: 55.9600 },
    s40b: { name: 'С40-2', lat: 54.740726, lon: 55.9615 },
    s40c: { name: 'С40-3', lat: 54.741452, lon: 55.9630 },
    s40d: { name: 'С40-4', lat: 54.742178, lon: 55.9645 },
    diaStart: { name: 'ДаймСтарт', lat: 54.7410, lon: 55.9600 },
    diaNorth: { name: 'ДаймСевер', lat: 54.7430, lon: 55.9600 },
    diaSouth: { name: 'ДаймЮг', lat: 54.7410, lon: 55.9630 },
    diaEnd: { name: 'ДаймФиниш', lat: 54.7430, lon: 55.9630 },
};
const placeOfStop = { gcA: 'p-gc', gcB: 'p-gc', beta: 'p-beta', betaOpp: 'p-beta' };
const ctx = { stopsById, placeOfStop };
const ref = (id, isEndStop = false) => ({ id, isEndStop });
const linksOf = (refs, base = 0) => refs.slice(1).map((r, i) => ({
    fromStopId: refs[i].id, toStopId: r.id, km: 0.6 + i * 0.1 + base, minutes: 3 + i, geom: null,
}));

// Route-74-like looped route: ... beta(focal) -> gamma -> term(END) -> back -> alpha -> betaOpp(same Place as focal)
const loopRefs = [
    ref('alpha'), ref('beta'), ref('gamma'), ref('delta'), ref('eps'), ref('term', true),
    ref('back1'), ref('back2'), ref('betaOpp'), ref('alpha'),
];
const loopEntry = {
    key: 'op||74', name: '74', color: '#e03131', refs: loopRefs, links: linksOf(loopRefs),
    startIds: new Set(['alpha']), endIds: new Set(['term']), reliefIds: new Set(['gamma']),
};

check('normalizeBaseName strips parentheses, ё and № forms', () => {
    assert.equal(normalizeBaseName('Госцирк (в центр)'), normalizeBaseName('Госцирк (из центра)'));
    assert.equal(normalizeBaseName('Ёлочка № 2'), normalizeBaseName('ёлочка #2'));
    assert.equal(normalizeBaseName('  Бета (север) '), 'бета');
});

check('de-loop guard: same base name within 300 m merges, 900 m apart does not', () => {
    assert.equal(samePlacePair('gcA', 'gcB', ctx), true);
    assert.equal(samePlacePair('x1', 'x2', ctx), true);
    assert.equal(samePlacePair('gcA', 'gcFar', ctx), false, 'far same-name stop must not merge');
});

check('places fallback merges differently-named stops in one Place', () => {
    assert.equal(samePlacePair('beta', 'betaOpp', ctx), true);
    const merged = mergeClusters(['beta', 'betaOpp', 'gamma'], ctx);
    assert.equal(merged.keyOf.get('beta'), merged.keyOf.get('betaOpp'));
    assert.notEqual(merged.keyOf.get('beta'), merged.keyOf.get('gamma'));
});

check('exact-stop matching keeps parenthesis siblings distinct by default', () => {
    assert.deepEqual(matchingStopIds('gcA', ctx), ['gcA']);
    const withOpp = matchingStopIds('gcA', ctx, { includeOpposite: true });
    assert.ok(withOpp.includes('gcA') && withOpp.includes('gcB'), `expected both platforms, got ${withOpp}`);
    assert.ok(!withOpp.includes('gcFar'), 'far same-name stop excluded');
});

check('forward leg stops at the next isEndStop, excluding the return half', () => {
    const leg = forwardLeg(loopEntry, 1, ctx);
    assert.ok(leg, 'leg from beta exists');
    assert.deepEqual(leg.refs.map((r) => r.id), ['beta', 'gamma', 'delta', 'eps', 'term']);
    assert.equal(leg.endReason, 'endStop');
    assert.equal(leg.destinationName, 'Терминал');
});

check('forward leg stops at return to the focal Place when no end stop intervenes', () => {
    const noEnd = { ...loopEntry, refs: loopRefs.map((r) => ref(r.id, false)) };
    // focal alpha at index 0: beta at 1, then betaOpp at 8 is a non-consecutive
    // return to the multi-stop Бета place — the loop closes there, before the
    // final alpha arrival.
    const leg2 = forwardLeg(noEnd, 0, ctx);
    assert.equal(leg2.refs[leg2.refs.length - 1].id, 'betaOpp');
    assert.equal(leg2.endReason, 'multiStopPlaceReturn');
    // focal beta: betaOpp IS the focal place, so the focal return wins.
    const leg3 = forwardLeg(noEnd, 1, ctx);
    assert.equal(leg3.refs[leg3.refs.length - 1].id, 'betaOpp');
    assert.equal(leg3.endReason, 'returnPlace');
    // consecutive platforms of one place do not close the loop
    const consec = {
        ...loopEntry,
        refs: [ref('alpha'), ref('beta'), ref('betaOpp'), ref('gamma'), ref('term', true)],
    };
    const leg4 = forwardLeg(consec, 0, ctx);
    assert.equal(leg4.refs[leg4.refs.length - 1].id, 'term');
    assert.equal(leg4.endReason, 'endStop');
});

check('a pure final arrival at the focal stop yields no leg', () => {
    assert.equal(forwardLeg(loopEntry, loopRefs.length - 1, ctx), null);
    assert.equal(forwardLeg(loopEntry, 9, ctx), null);
});

check('legsForStop slices every matching route and dedupes destinations', () => {
    const other = {
        key: 'op||5', name: '5', color: '#1971c2',
        refs: [ref('gcB'), ref('alpha'), ref('term', true)],
        links: linksOf([ref('gcB'), ref('alpha'), ref('term', true)]),
        startIds: new Set(), endIds: new Set(), reliefIds: new Set(),
    };
    const exact = legsForStop([loopEntry, other], 'gcA', ctx);
    assert.equal(exact.length, 0, 'gcA itself is not on these routes');
    const opp = legsForStop([loopEntry, other], 'gcA', ctx, { includeOpposite: true });
    assert.ok(opp.some((x) => x.entry.key === 'op||5' && x.leg.destinationName === 'Терминал'));
});

check('First N stops clips and names the unclipped destination', () => {
    const leg = forwardLeg(loopEntry, 1, ctx, { firstN: 2 });
    assert.deepEqual(leg.refs.map((r) => r.id), ['beta', 'gamma', 'delta']);
    assert.equal(leg.clipped, true);
    assert.equal(leg.destinationName, 'Терминал');
    const metro = buildMetro([{ ...loopEntry, slices: [leg] }], ctx, { hubStopId: 'beta' });
    assert.ok(metro.svg.includes('→ Терминал'), 'clipped branch carries destination label');
});

check('valid <svg> for all three modes, editable text, no NaN/undefined', () => {
    const entries = [loopEntry];
    const slices = legsForStop(entries, 'beta', ctx);
    const withSlices = [{ ...loopEntry, slices: slices.map((x) => x.leg) }];
    const outs = [
        buildThermometer(loopEntry, ctx, {}),
        buildGeographic(entries, ctx, {}),
        buildGeographic(withSlices, ctx, { hubStopId: 'beta' }),
        buildMetro(entries, ctx, { deLoop: true }),
        buildMetro(withSlices, ctx, { hubStopId: 'beta' }),
    ];
    for (const [i, o] of outs.entries()) {
        assert.ok(o.svg.startsWith('<svg'), `mode ${i} opens with <svg`);
        assert.ok(o.svg.trimEnd().endsWith('</svg>'), `mode ${i} closes`);
        assert.ok(o.svg.includes('<text'), `mode ${i} has editable text`);
        assert.ok(!/NaN|undefined|>null</.test(o.svg), `mode ${i} has no junk values`);
        assert.ok(o.bounds.width > 0 && o.bounds.height > 0);
    }
});

check('thermometer shows segment minutes/km and S/E/R badges only when set', () => {
    const out = buildThermometer(loopEntry, ctx, {});
    assert.ok(out.svg.includes('4′'), 'second link minutes');
    assert.ok(out.svg.includes('>S<') && out.svg.includes('>E<') && out.svg.includes('>R<'));
    const noBadges = buildThermometer(loopEntry, ctx, { showBadges: { se: false, relief: false } });
    assert.ok(!noBadges.svg.includes('>S<'));
});

check('geographic bundles shared links with different offsets', () => {
    const a = { ...loopEntry };
    const b = { ...loopEntry, key: 'op||9', name: '9', color: '#2b8a3e' };
    const out = buildGeographic([a, b], ctx, {});
    const mids = out.segments.filter((s) => s.routeKey === 'op||74' || s.routeKey === 'op||9');
    const firstA = mids.find((s) => s.routeKey === 'op||74');
    const firstB = mids.find((s) => s.routeKey === 'op||9');
    assert.ok(firstA && firstB);
    assert.ok(Math.abs(firstA.midX - firstB.midX) > 0.5 || Math.abs(firstA.midY - firstB.midY) > 0.5,
        'shared segment midpoints are offset apart');
    assert.ok(out.svg.includes('км'), 'scale bar labelled');
});

check('metro segments are octilinear (multiples of 45°) and stops keep min spacing', () => {
    const refs = [ref('alpha'), ref('beta'), ref('gamma'), ref('delta')];
    const e = { key: 'op||1', name: '1', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const out = buildMetro([e], ctx, { deLoop: false });
    assert.ok(out.segments.length >= 3);
    for (const s of out.segments) {
        if (s.x1 === s.x2 && s.y1 === s.y2) continue;
        const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI;
        const snapped = Math.round(ang / 45) * 45;
        assert.ok(Math.abs(ang - snapped) < 1e-6, `segment angle ${ang} not multiple of 45`);
    }
});

check('metro full mode de-loops; hub mode keeps directional branches at (0,0)', () => {
    const full = buildMetro([loopEntry], ctx, { deLoop: true });
    const betaNodes = full.nodes.filter((n) => n.stopIds && n.stopIds.includes('beta'));
    assert.ok(betaNodes.length <= 1, 'beta/betaOpp collapsed to one node in full mode');
    const slices = legsForStop([loopEntry], 'beta', ctx);
    const hub = buildMetro([{ ...loopEntry, slices: slices.map((x) => x.leg) }], ctx, { hubStopId: 'beta' });
    assert.ok(hub.hubRaw && hub.hubRaw.x === 0 && hub.hubRaw.y === 0);
    assert.ok(hub.nodes.some((n) => n.isHub), 'hub node marked');
    assert.ok(!hub.nodes.some((n) => n.stopId === 'back1'), 'no return-leg stops in hub mode');
});

check('manual marks: hidden label drops text, tag and forced side apply', () => {
    const placements = placeLabels(
        [{ key: 'alpha', stopId: 'alpha', label: 'Альфа', x: 100, y: 100, radius: 5 }],
        { fontSize: 13, manual: { alpha: { tag: 'Ж/Д', side: 'left', hiddenLabel: false } } },
    );
    assert.equal(placements[0].text, 'Альфа · Ж/Д');
    assert.equal(placements[0].resolvedSide, 'left');
    assert.equal(placements[0].anchor, 'end');
    const out = buildGeographic([loopEntry], ctx, { manual: { alpha: { hiddenLabel: true, highlight: true } } });
    assert.ok(!out.svg.includes('>Альфа<'), 'hidden label not rendered');
    assert.ok(out.svg.includes('data-node-key="alpha"'), 'dot still present and clickable');
});

check('osmTilePlan covers the bbox with a bounded tile count', () => {
    const plan = osmTilePlan({ north: 54.75, south: 54.73, west: 55.95, east: 55.98 }, 1100, 660);
    assert.ok(plan && plan.tiles.length >= 1 && plan.tiles.length <= 36);
    assert.ok(plan.canvasW > 0 && plan.canvasH > 0);
    assert.ok(plan.tiles.every((t) => t.url.includes('tile.openstreetmap.org')));
});

check('no tag carries a duplicate attribute (strict XML parsers reject them)', () => {
    const opts = { bold: true, fontSize: 20, fontFamily: 'PT Sans', manual: { alpha: { highlight: true } } };
    const svgs = [
        buildThermometer(loopEntry, ctx, opts).svg,
        buildGeographic([loopEntry], ctx, opts).svg,
        buildMetro([loopEntry], ctx, { ...opts, deLoop: true }).svg,
    ];
    for (const svg of svgs) {
        for (const tag of svg.match(/<[a-zA-Z][^>]*>/g) || []) {
            const names = [...tag.matchAll(/([\w-]+)="/g)].map((m) => m[1]);
            assert.equal(names.length, new Set(names).size, `duplicate attribute in ${tag.slice(0, 120)}`);
        }
    }
});

check('thermometer is always straight, even for a loop route; waypoints carry no node', () => {
    const out = buildThermometer(loopEntry, ctx, {});
    assert.ok(out.nodes.length >= 2);
    assert.equal(new Set(out.nodes.map((n) => n.y)).size, 1, 'every node on one straight line');
    const wpRefs = [ref('alpha'), ref('gamma'), { id: 'wpX', isWaypoint: true }, ref('delta'), ref('term', true)];
    const wpEntry = {
        key: 'op||7', name: '7', color: '#111', refs: wpRefs, links: linksOf(wpRefs),
        startIds: new Set(), endIds: new Set(), reliefIds: new Set(),
    };
    const th = buildThermometer(wpEntry, ctx, {});
    assert.deepEqual(th.nodes.map((n) => n.stopId), ['alpha', 'gamma', 'delta', 'term']);
    assert.ok(th.svg.includes('9′'), `minutes summed across the waypoint (4+5), got: ${th.svg.match(/9′ · [^<]+/)?.[0] || 'none'}`);
    const geo = buildGeographic([wpEntry], ctx, {});
    assert.ok(!geo.nodes.some((n) => n.stopId === 'wpX'), 'geographic waypoint gets no node');
    assert.ok(!geo.svg.includes('Точка пути'), 'geographic waypoint gets no label');
    const metro = buildMetro([wpEntry], ctx, { deLoop: false });
    assert.ok(!metro.nodes.some((n) => n.stopId === 'wpX'), 'metro waypoint dropped entirely');
});

check('glyphs: end stops are squares, direction-only stops triangles, paired stops circles', () => {
    const th = buildThermometer(loopEntry, ctx, {});
    const byId = (id) => th.nodes.find((n) => n.stopId === id);
    assert.equal(byId('gamma').oneWay, true, 'gamma served once in the loop sequence');
    assert.equal(byId('beta').oneWay, false, 'beta place also served on the return half (betaOpp)');
    assert.equal(byId('alpha').oneWay, false, 'alpha is both first and last stop');
    assert.ok(th.svg.includes('class="stop-end"'), 'end-stop square glyph present (term)');
    assert.ok(th.svg.includes('class="stop-oneway"'), 'one-way triangle glyph present (gamma)');
    const metro = buildMetro([loopEntry], ctx, { deLoop: true });
    const mBeta = metro.nodes.find((n) => (n.stopIds || []).includes('beta'));
    assert.ok(mBeta && !mBeta.oneWay, 'de-looped beta serves both directions -> circle');
    const mTerm = metro.nodes.find((n) => n.stopId === 'term');
    assert.ok(mTerm && mTerm.isEnd, 'far terminus keeps its end flag through de-looping');
    assert.ok(metro.svg.includes('class="stop-end"'), 'metro end-stop square present');
});

check('label rotation: global default, manual override; stripParen drops (text)', () => {
    const pls = placeLabels(
        [{ key: 'beta', stopId: 'beta', label: 'Бета (север)', x: 100, y: 100, radius: 5 }],
        { fontSize: 13, labelRotation: 60 },
    );
    assert.equal(pls[0].rotation, 60);
    assert.equal(pls[0].text, 'Бета (север)');
    const pls2 = placeLabels(
        [{ key: 'beta', stopId: 'beta', label: 'Бета (север)', x: 100, y: 100, radius: 5 }],
        { fontSize: 13, labelRotation: 60, stripParen: true, manual: { beta: { rotation: 15 } } },
    );
    assert.equal(pls2[0].rotation, 15, 'manual rotation wins');
    assert.equal(pls2[0].text, 'Бета');
    const th = buildThermometer(loopEntry, ctx, { labelRotation: 60 });
    assert.ok(th.svg.includes('rotate(60 '), 'rotated label transform in thermometer svg');
    const nx = buildGeographic([loopEntry], ctx, { stripParen: true });
    assert.ok(nx.svg.includes('>Бета<') && !nx.svg.includes('(север)'), 'parenthesis stripped in geographic labels');
});

check('manual label side is forced, even where scoring would prefer another side', () => {
    const pls = placeLabels([
        { key: 'alpha', stopId: 'alpha', label: 'Альфа', x: 100, y: 100, radius: 5 },
        { key: 'beta', stopId: 'beta', label: 'Бета', x: 150, y: 100, radius: 5 },
    ], { fontSize: 13, manual: { beta: { side: 'left' } } });
    const b = pls.find((p) => p.key === 'beta');
    assert.equal(b.resolvedSide, 'left', 'forced left wins over the overlap-free right side');
    assert.equal(b.anchor, 'end');
    assert.ok(b.x < 150, 'label sits left of its node');
});

check('geographic collapses paired platforms into one node, like metro', () => {
    const refs = [ref('alpha'), ref('beta'), ref('betaOpp'), ref('gamma')];
    const e = { key: 'op||3', name: '3', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const out = buildGeographic([e], ctx, {});
    assert.equal(out.nodes.filter((n) => (n.stopIds || []).includes('beta')).length, 1, 'beta/betaOpp collapsed');
    const bn = out.nodes.find((n) => (n.stopIds || []).includes('beta'));
    assert.ok(bn.stopIds.includes('betaOpp'), 'cluster carries both member stops');
    assert.ok((out.svg.match(/scheme-label/g) || []).length === 3, 'one label per collapsed node');
});

const corridorRefsA = [ref('startA'), ref('alpha'), ref('beta'), ref('gamma'), ref('delta'), ref('eps'), ref('endA', true)];
const corridorRefsB = [ref('startB'), ref('alpha'), ref('beta'), ref('gamma'), ref('delta'), ref('eps'), ref('term', true)];
const corridorA = { key: 'op||A', name: 'A', color: '#e03131', refs: corridorRefsA, links: linksOf(corridorRefsA), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
const corridorB = { key: 'op||B', name: 'B', color: '#2b8a3e', refs: corridorRefsB, links: linksOf(corridorRefsB), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
const ekey = (a, b) => [a, b].sort().join('\u0000');

check('geographic: no candy stripes; shared segments stay parallel offset lines', () => {
    const out = buildGeographic([corridorA, corridorB], ctx, {});
    assert.deepEqual(out.candyEdges, [], 'geographic has no candy edges');
    assert.ok(!out.svg.includes('class="candy-segment"'), 'no alternating stripe paths');
    assert.ok(!out.svg.includes('stroke-dasharray'), 'no stripe dashes');
    const nAlpha = out.nodes.find((n) => (n.stopIds || []).includes('alpha'));
    const nBeta = out.nodes.find((n) => (n.stopIds || []).includes('beta'));
    const nearSeg = (rk, aNode, bNode) => out.segments.find((s) => s.routeKey === rk
        && Math.hypot(s.x1 - aNode.x, s.y1 - aNode.y) < 5
        && Math.hypot(s.x2 - bNode.x, s.y2 - bNode.y) < 12);
    for (const [aId, bId] of [['alpha', 'beta'], ['beta', 'gamma'], ['gamma', 'delta'], ['delta', 'eps']]) {
        const na = out.nodes.find((n) => (n.stopIds || []).includes(aId));
        const nb = out.nodes.find((n) => (n.stopIds || []).includes(bId));
        const segA = nearSeg('op||A', na, nb), segB = nearSeg('op||B', na, nb);
        assert.ok(segA && segB, `${aId}–${bId} segments present for both routes`);
        assert.ok(Math.abs(segA.midX - segB.midX) > 0.5 || Math.abs(segA.midY - segB.midY) > 0.5,
            `parallel ${aId}–${bId} lines are offset apart`);
    }
});

check('metro: a shared segment is drawn once, striped, with no per-route fork beside it', () => {
    const out = buildMetro([corridorA, corridorB], ctx, { deLoop: true });
    assert.ok(out.candyEdges.includes(ekey('beta', 'gamma')), 'beta–gamma shared in metro');
    assert.ok(out.candyEdges.includes(ekey('alpha', 'beta')), 'alpha–beta shared: the corridor starts at the divergence node, no parallel spur');
    assert.ok(out.candyEdges.includes(ekey('delta', 'eps')), 'delta–eps shared');
    assert.ok(out.svg.includes('class="candy-segment"'), 'metro candy stripes drawn');
    const nAlpha = out.nodes.find((n) => n.stopId === 'alpha');
    const nBeta = out.nodes.find((n) => n.stopId === 'beta');
    const near = (x, y, n) => Math.hypot(x - n.x, y - n.y) < 12;
    const spurs = out.segments.filter((s) =>
        (near(s.x1, s.y1, nAlpha) && near(s.x2, s.y2, nBeta))
        || (near(s.x1, s.y1, nBeta) && near(s.x2, s.y2, nAlpha)));
    assert.equal(spurs.length, 0, 'no route keeps its own line beside the corridor: the fork is the node');
    const marks = out.svg.slice(out.svg.indexOf('<g id="marks">'), out.svg.indexOf('<g id="labels">'));
    assert.ok(!marks.includes('<circle'), 'no concentric interchange ring around shared stops');
    const shared = out.nodes.filter((n) => n.routeKeys && n.routeKeys.length >= 2);
    assert.ok(shared.length >= 5, 'shared corridor stops are single nodes carrying both routes');
});

check('metro walk: one direction for a path that only wobbles, octilinear throughout', () => {
    // The bearings drift a few degrees either side of east. Quantised one run
    // at a time that flip-flops 0°/45°, which is the zigzag a scheme must not
    // show: a run keeps its heading unless the real turn is worth it.
    const zigStops = ['zig1', 'zig2', 'zig3', 'zig4', 'zig5'];
    const refs = zigStops.map((id) => ref(id));
    const e = { key: 'op||zig', name: 'Zig', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const out = buildMetro([e], ctx, { deLoop: false });
    assert.ok(out.segments.length >= 4);
    const angles = new Set();
    for (const s of out.segments) {
        if (s.x1 === s.x2 && s.y1 === s.y2) continue;
        const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI;
        const snapped = Math.round(ang / 45) * 45;
        assert.ok(Math.abs(ang - snapped) < 1e-6, `segment angle ${ang} not multiple of 45`);
        angles.add(((Math.round(ang / 45) * 45) % 360 + 360) % 360);
    }
    assert.deepEqual([...angles], [0], `a path that only wobbles must not turn, angles: ${[...angles]}`);
});

check('metro: shared trunk runs as one direction and placement ignores route order', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const trunk = [ref('alpha'), ref('beta'), ref('gamma'), ref('delta')];
    const x = mk('X', 'op||X', [ref('startA'), ...trunk, ref('eps')]);
    const y = mk('Y', 'op||Y', [ref('startB'), ...trunk, ref('term', true)]);
    const z = mk('Z', 'op||Z', [ref('beta'), ref('gamma'), ref('delta')]);
    const out = buildMetro([x, y, z], ctx, { deLoop: true });
    const posOf = (id) => out.nodes.find((n) => (n.stopIds || []).includes(id));
    const P = ['alpha', 'beta', 'gamma', 'delta'].map(posOf);
    assert.ok(P.every(Boolean), 'every trunk stop has a node');
    const dirs = P.slice(1).map((p, i) => ((Math.round((Math.atan2(p.y - P[i].y, p.x - P[i].x) * 180 / Math.PI) / 45) * 45) % 360 + 360) % 360);
    assert.equal(new Set(dirs).size, 1, `the shared trunk runs as ONE direction, got ${dirs}`);
    // Placement is canonical (route-key order), so the drawing does not
    // depend on the order the routes were checked in.
    const flipped = buildMetro([z, y, x], ctx, { deLoop: true });
    for (const n of out.nodes) {
        const m = flipped.nodes.find((q) => q.stopId === n.stopId && q.stopIds.length === n.stopIds.length);
        assert.ok(m, `node ${n.stopId} missing from the flipped build`);
        assert.ok(Math.abs(m.x - n.x) < 0.01 && Math.abs(m.y - n.y) < 0.01,
            `node ${n.stopId} moved when the routes were listed in another order`);
    }
});

check('metro: a gradually bending route bends in 45° steps instead of marching straight', () => {
    const bendRefs = [ref('bendA'), ref('bendB'), ref('bendC'), ref('bendD'), ref('bendE', true)];
    const bend = { key: 'op||bend', name: 'Bend', color: '#111', refs: bendRefs, links: linksOf(bendRefs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const out = buildMetro([bend], ctx, { deLoop: false });
    const posOf = (id) => out.nodes.find((n) => n.stopId === id);
    const A = posOf('bendA'), E = posOf('bendE');
    assert.ok(A && E, 'end nodes present');
    const headings = new Set(out.segments.map((s) => {
        const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI;
        return ((Math.round(ang / 45) * 45) % 360 + 360) % 360;
    }));
    assert.ok(headings.size >= 2, `route must not collapse onto one heading, got ${[...headings]}`);
    assert.ok(E.x > A.x && E.y > A.y, `final stop sits southeast of the first (${A.x},${A.y}) -> (${E.x},${E.y})`);
    for (let i = 0; i < out.nodes.length; i++) for (let j = i + 1; j < out.nodes.length; j++) {
        const p = out.nodes[i], q = out.nodes[j];
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        assert.ok(d >= METRO_MIN_STEP_PX - 1e-9, `nodes ${p.stopId}/${q.stopId} only ${d.toFixed(1)}px apart`);
    }
});

// Step 4: Every rendered node (including terminal stubs) must have at least one
// drawn segment endpoint matching its node position.
check('metro: all nodes have a drawn segment endpoint', () => {
    const out = buildMetro([ref('alpha'), ref('beta'), ref('gamma'), ref('delta'), ref('eps', true)], ctx, { deLoop: false });
    const posOf = (id) => out.nodes.find((n) => n.stopId === id);
    const segEndpoints = out.segments.map((s) => ({ x: s.x1, y: s.y1, id: s.routeKey })).concat(
        out.segments.map((s) => ({ x: s.x2, y: s.y2, id: s.routeKey }))
    );
    for (const n of out.nodes) {
        const p = posOf(n.stopId);
        assert.ok(p, `node ${n.stopId} has no position`);
        const matching = segEndpoints.find((e) => Math.abs(e.x - p.x) < 0.01 && Math.abs(e.y - p.y) < 0.01);
        assert.ok(matching, `node ${n.stopId} has no segment endpoint at its position`);
    }
});

check('metro: routes sharing a segment share its node positions (one candy run)', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const trunk = [ref('alpha'), ref('beta'), ref('gamma'), ref('delta')];
    const x = mk('X', 'op||X', [ref('startA'), ...trunk, ref('eps')]);
    const y = mk('Y', 'op||Y', [ref('startB'), ...trunk, ref('term', true)]);
    const out = buildMetro([x, y], ctx, { deLoop: true });
    for (const id of ['alpha', 'beta', 'gamma', 'delta']) {
        assert.equal(out.nodes.filter((n) => (n.stopIds || []).includes(id)).length, 1, `${id} has exactly one node`);
    }
    assert.ok(out.candyEdges.includes('beta\u0000gamma'), `shared beta-gamma is candy, got ${JSON.stringify(out.candyEdges)}`);
    assert.ok(out.candyEdges.includes('delta\u0000gamma'), 'shared gamma-delta is candy');
});

check('metro: a disconnected route keeps its geographic offset from the main component', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const bendRefs = [ref('bendA'), ref('bendB'), ref('bendC'), ref('bendD'), ref('bendE', true)];
    const bend = mk('Bend', 'op||bend', bendRefs);
    const far = mk('Far', 'op||far', [ref('far1'), ref('far2', true)]);
    const out = buildMetro([bend, far], ctx, { deLoop: false });
    const posOf = (id) => out.nodes.find((n) => n.stopId === id);
    const f1 = posOf('far1'), f2 = posOf('far2'), a = posOf('bendA');
    assert.ok(f1 && f2 && a, 'nodes present');
    // Strict cardinal: a NE geographic edge becomes E or N, never diagonal.
    // The second node stays on the same geographic side (east or north),
    // and the component keeps its far geographic offset from the main one.
    assert.ok(f2.x > f1.x || f2.y < f1.y, 'far route keeps its east/north offset (cardinal)');
    assert.ok(!(f2.x < f1.x || f2.y > f1.y), 'far route does not flip to the opposite quadrant');
    const sep = Math.hypot(f1.x - a.x, f1.y - a.y);
    assert.ok(sep > 400, `components stay far apart, only ${sep.toFixed(0)}px between bendA and far1`);
});

check('rotated label textbox clears its glyph (above and below, 60°)', () => {
    const hitsGlyph = (p) => p.rect.x1 < p.nodeX + 7 && p.rect.x2 > p.nodeX - 7 && p.rect.y1 < p.nodeY + 7 && p.rect.y2 > p.nodeY - 7;
    for (const side of ['above', 'below', 'right', 'left']) {
        const pls = placeLabels(
            [{ key: 'alpha', stopId: 'alpha', label: 'Очень длинное название остановки', x: 100, y: 100, radius: 5 }],
            { fontSize: 13, labelRotation: 60, manual: { alpha: { side } } },
        );
        assert.equal(pls[0].resolvedSide, side);
        assert.ok(pls[0].rect, 'rotated AABB returned');
        assert.ok(!hitsGlyph(pls[0]), `${side} label AABB overlaps glyph: ${JSON.stringify(pls[0].rect)}`);
    }
});

check('thermometer collapse: cropped to end stops, clusters merged, segment labels off', () => {
    const refs = [ref('alpha', true), ref('beta'), ref('betaOpp'), ref('gamma'), ref('delta', true)];
    const e = { key: 'op||C', name: 'C', color: '#111', refs, links: linksOf(refs), startIds: new Set(['alpha']), endIds: new Set(['delta']), reliefIds: new Set() };
    const plain = buildThermometer(e, ctx, {});
    assert.ok(plain.svg.includes('class="segment-label"'), 'uncollapsed shows segment labels');
    assert.ok(plain.svg.includes('Альфа - Дельта'), 'title uses End1 - End2 format');
    assert.equal(plain.nodes.filter((n) => n.stopId === 'beta' || n.stopId === 'betaOpp').length, 2, 'uncollapsed keeps both platforms');
    const out = buildThermometer(e, ctx, { collapse: true });
    assert.ok(!out.svg.includes('class="segment-label"'), 'collapsed hides segment length/duration');
    assert.equal(out.nodes.filter((n) => (n.stopIds || []).includes('beta')).length, 1, 'beta platforms collapse to one node');
    const bn = out.nodes.find((n) => (n.stopIds || []).includes('beta'));
    assert.equal(bn.oneWay, false, 'twice-served cluster is a circle, not a triangle');
    const gn = out.nodes.find((n) => n.stopId === 'gamma');
    assert.equal(gn.oneWay, true, 'once-served cluster gets the one-way triangle');
    assert.ok(out.svg.includes('Альфа - Дельта'), 'collapsed title still End1 - End2');
    assert.equal(out.nodes[0].stopId, 'alpha');
    assert.equal(out.nodes[out.nodes.length - 1].stopId, 'delta');
});

check('same stripped name next to an end stop drops the neighbour (all builders)', () => {
    const refs = [ref('dupEndA', true), ref('dupNearA'), ref('dupMid'), ref('dupNearB'), ref('dupEndB', true)];
    const e = { key: 'op||D', name: 'D', color: '#111', refs, links: linksOf(refs), startIds: new Set(['dupEndA']), endIds: new Set(['dupEndB']), reliefIds: new Set() };
    const dropped = dropSameNameNearEnds(refs, ctx);
    assert.equal(dropped[1].isWaypoint, true, 'neighbour of first end-stop marked waypoint-like');
    assert.equal(dropped[3].isWaypoint, true, 'neighbour of last end-stop marked waypoint-like');
    assert.ok(!refs[1].isWaypoint, 'caller refs not mutated');
    const th = buildThermometer(e, ctx, {});
    assert.deepEqual(th.nodes.map((n) => n.stopId), ['dupEndA', 'dupMid', 'dupEndB']);
    const geo = buildGeographic([e], ctx, {});
    assert.ok(!geo.nodes.some((n) => (n.stopIds || []).includes('dupNearA') || (n.stopIds || []).includes('dupNearB')), 'geographic drops both neighbours');
    assert.ok(geo.nodes.some((n) => (n.stopIds || []).includes('dupEndA')), 'end stop itself kept');
    const metro = buildMetro([e], ctx, { deLoop: false });
    assert.ok(!metro.nodes.some((n) => n.stopId === 'dupNearA' || n.stopId === 'dupNearB'), 'metro drops both neighbours');
});

check('route pills carry full route names (258п, 57а ≠ 57)', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const r1 = [ref('alpha'), ref('beta'), ref('gamma')];
    const out = buildGeographic([mk('258п', 'op||258п', r1), mk('57а', 'op||57а', r1), mk('57', 'op||57', r1)], ctx, {});
    assert.ok(out.svg.includes('>258п<'), 'geographic pill keeps the suffix letter');
    assert.ok(out.svg.includes('>57а<') && out.svg.includes('>57<'), '57 and 57а both spelled out in geographic');
    const metro = buildMetro([mk('258п', 'op||258п', r1), mk('57', 'op||57', r1)], ctx, { deLoop: false });
    assert.ok(metro.svg.includes('>258п<'), 'metro pill keeps the suffix letter');
});

check('multi-route end stops carry route pills beside the name, not a number in it', () => {
    const geo = buildGeographic([corridorA, corridorB], ctx, {});
    const endNode = geo.nodes.find((n) => (n.stopIds || []).includes('endA'));
    assert.ok(endNode && endNode.label === 'КонецА', `geographic end label is just the name, got ${endNode && endNode.label}`);
    const gPl = geo.placements.find((p) => p.key === endNode.key);
    assert.ok(gPl && gPl.pillSvg && gPl.pillSvg.includes('>A<'), 'geographic end stop draws the route pill');
    assert.ok(geo.svg.includes('class="route-pills"'), 'pill group in the geographic svg');
    const metro = buildMetro([corridorA, corridorB], ctx, { deLoop: true });
    const mEnd = metro.nodes.find((n) => n.stopId === 'endA');
    assert.ok(mEnd && mEnd.label === 'КонецА', `metro end label is just the name, got ${mEnd && mEnd.label}`);
    const mPl = metro.placements.find((p) => p.key === mEnd.key);
    assert.ok(mPl && mPl.pillSvg && mPl.pillSvg.includes('>A<'), 'metro end stop draws the route pill');
    const single = buildGeographic([corridorA], ctx, {});
    const sEnd = single.nodes.find((n) => (n.stopIds || []).includes('endA'));
    assert.ok(sEnd && sEnd.label === 'КонецА' && !sEnd.endRoutes, 'single-route end keeps a plain name, no pill');
});

check('geographic: one Place with different stop names keeps a marking per stop', () => {
    const extra = {
        q1: { name: 'Универмаг', lat: 54.7410, lon: 55.9600 },
        q2: { name: 'Рынок', lat: 54.7410, lon: 55.9600 },
    };
    const ctx3 = { stopsById: { ...stopsById, ...extra }, placeOfStop: { ...placeOfStop, q1: 'p-mix', q2: 'p-mix' } };
    const refs = [ref('alpha'), ref('q1'), ref('q2'), ref('gamma')];
    const e = { key: 'op||M', name: 'M', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const out = buildGeographic([e], ctx3, {});
    const qNodes = out.nodes.filter((n) => (n.stopIds || []).some((id) => id === 'q1' || id === 'q2'));
    assert.equal(qNodes.length, 2, `two stops of one Place with different names need two markings, got ${qNodes.map((n) => n.label)}`);
    assert.ok(qNodes.some((n) => n.label === 'Универмаг') && qNodes.some((n) => n.label === 'Рынок'), 'both names kept');
});

check('geographic OSM background anchors to the Mercator data rect', () => {
    const out = buildGeographic([loopEntry], ctx, { backgroundImage: { href: 'data:image/png;base64,x', x: 0, y: 0, width: 10, height: 10 } });
    assert.ok(out.dataRect && out.dataRect.width > 0 && out.dataRect.height > 0, 'dataRect returned');
    assert.ok(out.dataRect.x >= out.plotRect.x && out.dataRect.y >= out.plotRect.y
        && out.dataRect.x + out.dataRect.width <= out.plotRect.x + out.plotRect.width + 0.01
        && out.dataRect.y + out.dataRect.height <= out.plotRect.y + out.plotRect.height + 0.01, 'dataRect inside plot rect');
    const img = out.svg.match(/<image[^>]*x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/);
    assert.ok(img, 'background image present');
    assert.ok(Math.abs(Number(img[1]) - out.dataRect.x) < 0.2 && Math.abs(Number(img[3]) - out.dataRect.width) < 0.2, 'image anchored to dataRect, not the plot rect');
    const b = out.boundsLatLon;
    const expectAspect = ((getMercatorY(b.north) - getMercatorY(b.south)) / (2 * Math.PI)) / ((b.east - b.west) / 360);
    const gotAspect = out.dataRect.height / out.dataRect.width;
    assert.ok(Math.abs(gotAspect - expectAspect) / expectAspect < 0.01, `Mercator aspect ${gotAspect} vs tile aspect ${expectAspect}`);
});

check('metro corridor segments stay octilinear after corridor drawing', () => {
    const out = buildMetro([corridorA, corridorB], ctx, { deLoop: true });
    assert.ok(out.segments.length >= 4);
    for (const s of out.segments) {
        if (s.x1 === s.x2 && s.y1 === s.y2) continue;
        const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI;
        const snapped = Math.round(ang / 45) * 45;
        assert.ok(Math.abs(ang - snapped) < 1e-6, `segment angle ${ang} not multiple of 45`);
    }
});

check('interchange ring only when the shared node has no shared segment', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const a = mk('1', 'op||x1', [ref('alpha'), ref('beta'), ref('gamma')]);
    const b = mk('2', 'op||x2', [ref('delta'), ref('beta'), ref('eps')]);
    const metro = buildMetro([a, b], ctx, { deLoop: false });
    const marks = metro.svg.slice(metro.svg.indexOf('<g id="marks">'), metro.svg.indexOf('<g id="labels">'));
    assert.ok(marks.includes('<circle'), 'crossing-only interchange keeps its ring');
    assert.ok(marks.includes('>1<') && marks.includes('>2<'), 'pills still drawn');
    assert.ok(!metro.candyEdges.length, 'no shared edges in the crossing fixture');
    const geo = buildGeographic([a, b], ctx, {});
    const gmarks = geo.svg.slice(geo.svg.indexOf('<g id="marks">'), geo.svg.indexOf('<g id="labels">'));
    assert.ok(gmarks.includes('<circle'), 'geographic crossing keeps its ring');
});

check('ring routes close under their glyph (metro and geographic)', () => {
    const refs = [ref('alpha'), ref('beta'), ref('gamma'), ref('alpha')];
    const e = { key: 'op||R', name: 'R', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const firstPathEnds = (svg) => {
        const m = svg.match(/<path d="([^"]+)"/);
        assert.ok(m, 'route path present');
        const coords = [...m[1].matchAll(/([\d.]+),([\d.]+)/g)].map((x) => `${x[1]},${x[2]}`);
        return coords[0] === coords[coords.length - 1];
    };
    assert.ok(firstPathEnds(buildMetro([e], ctx, { deLoop: false }).svg), 'metro ring path starts and ends at the same point');
    assert.ok(firstPathEnds(buildGeographic([e], ctx, {}).svg), 'geographic ring path starts and ends at the same point');
});

check('one-way triangles point at the NEXT stop, not across the bend', () => {
    // East, then north, then east again: a chord through the corner would point
    // north-east and sit off the line.
    const bend = {
        bA: { name: 'Поворот-А', lat: 54.7400, lon: 55.9600 },
        bB: { name: 'Поворот-Б', lat: 54.7400, lon: 55.9640 },
        bC: { name: 'Поворот-В', lat: 54.7440, lon: 55.9640 },
        bD: { name: 'Поворот-Г', lat: 54.7440, lon: 55.9680 },
    };
    const ctx2 = { stopsById: { ...stopsById, ...bend }, placeOfStop };
    const refs = ['bA', 'bB', 'bC', 'bD'].map((id) => ref(id));
    const e = { key: 'op||B', name: 'B', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const geo = buildGeographic([e], ctx2, {});
    const gB = geo.nodes.find((n) => (n.stopIds || []).includes('bB'));
    const gC = geo.nodes.find((n) => (n.stopIds || []).includes('bC'));
    assert.ok(gB && gC && gB.oneWay, 'corner stop is a one-way stop');
    const gWant = Math.atan2(gC.y - gB.y, gC.x - gB.x);
    assert.ok(Math.abs(gB.travelAngle - gWant) < 1e-6,
        `geographic corner glyph at ${(gB.travelAngle * 180 / Math.PI).toFixed(1)}°, next stop at ${(gWant * 180 / Math.PI).toFixed(1)}°`);
    assert.ok(geo.svg.includes('class="stop-oneway"'), 'geographic triangle drawn');
    const metro = buildMetro([e], ctx2, { deLoop: false });
    const mB = metro.nodes.find((n) => n.stopId === 'bB');
    const mC = metro.nodes.find((n) => n.stopId === 'bC');
    assert.ok(mB && mC && mB.oneWay, 'metro corner stop is a one-way stop');
    const mWant = Math.atan2(mC.y - mB.y, mC.x - mB.x);
    assert.ok(Math.abs(mB.travelAngle - mWant) < 1e-6,
        `metro corner glyph at ${(mB.travelAngle * 180 / Math.PI).toFixed(1)}°, next stop at ${(mWant * 180 / Math.PI).toFixed(1)}°`);
});

check('thermometer steps are equal and short, not scaled by the link length', () => {
    const refs = [ref('alpha'), ref('beta'), ref('gamma'), ref('delta'), ref('term', true)];
    const links = [
        { fromStopId: 'alpha', toStopId: 'beta', km: 0.2, minutes: 1 },
        { fromStopId: 'beta', toStopId: 'gamma', km: 6.0, minutes: 25 },
        { fromStopId: 'gamma', toStopId: 'delta', km: 0.3, minutes: 2 },
        { fromStopId: 'delta', toStopId: 'term', km: 3.0, minutes: 11 },
    ];
    const e = { key: 'op||T', name: 'T', color: '#111', refs, links, startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const gapsOf = (out) => out.nodes.slice(1).map((n, i) => Math.round((n.x - out.nodes[i].x) * 100) / 100);
    const out = buildThermometer(e, ctx, {});
    const gaps = gapsOf(out);
    assert.equal(new Set(gaps).size, 1, `equal steps expected, got ${gaps}`);
    // Cropped to the end stops (beta..delta): one short hop and one long hop
    // still get the same step.
    const croppedRefs = refs.map((r, i) => ref(r.id, i === 1 || i === 3));
    const cropped = buildThermometer({ ...e, refs: croppedRefs }, ctx, { collapse: true });
    const cg = gapsOf(cropped);
    assert.equal(cg.length, 2, 'beta, gamma, delta after the crop');
    assert.equal(new Set(cg).size, 1, `equal steps after the crop, got ${cg}`);
    assert.ok(cg[0] <= 100, `short steps, got ${cg[0]} px`);
});

check('metro runs: a bearing alternating across the 22.5° octant boundary keeps one heading', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const refs = ['alt1', 'alt2', 'alt3', 'alt4', 'alt5'].map((id) => ref(id));
    const out = buildMetro([mk('Alt', 'op||alt', refs)], ctx, { deLoop: false });
    assert.ok(out.segments.length >= 4, 'run drawn');
    for (const s of out.segments) {
        const ang = ((Math.round(Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI / 45) * 45) % 360 + 360) % 360;
        assert.equal(ang, 0, `every run segment heads east, got ${ang}°`);
    }
});

check('metro runs: strict 90° headings (28° and 40° off east both snap horizontal)', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const anglesOf = (ids, key) => {
        const refs = ids.map((id) => ref(id));
        const out = buildMetro([mk(key, `op||${key}`, refs)], ctx, { deLoop: false });
        assert.ok(out.segments.length >= 3, `${key} drawn`);
        return out.segments.map((s) => {
            const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI;
            const rounded = ((Math.round(ang / 45) * 45) % 360 + 360) % 360;
            assert.ok(rounded % 90 === 0, `strict 90°: segment at ${rounded}°, expected multiple of 90°`);
            return rounded;
        });
    };
    assert.deepEqual(anglesOf(['s28a', 's28b', 's28c', 's28d'], 's28'), [0, 0, 0], 'a 28° run snaps to horizontal');
    assert.deepEqual(anglesOf(['s40a', 's40b', 's40c', 's40d'], 's40'), [0, 0, 0], 'a 40° run snaps to horizontal (strict cardinal)');
});

check('metro diamond: closing edge lands on its heading, nothing crosses, clearance holds', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const da = mk('DA', 'op||DA', [ref('diaStart'), ref('diaNorth'), ref('diaEnd', true)]);
    const db = mk('DB', 'op||DB', [ref('diaStart'), ref('diaSouth'), ref('diaEnd', true)]);
    const out = buildMetro([da, db], ctx, { deLoop: true });
    assert.equal(out.segments.length, 4, `diamond has four edges, got ${out.segments.length}`);
    const posOf = (id) => out.nodes.find((n) => (n.stopIds || []).includes(id));
    const north = posOf('diaNorth'), south = posOf('diaSouth');
    assert.ok(north && south, 'diamond side stops present');
    assert.ok(north.y < south.y, 'diamond keeps its north and south sides apart');
    const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const properCross = (s, t) => {
        const d1 = cross(t.x1, t.y1, t.x2, t.y2, s.x1, s.y1);
        const d2 = cross(t.x1, t.y1, t.x2, t.y2, s.x2, s.y2);
        const d3 = cross(s.x1, s.y1, s.x2, s.y2, t.x1, t.y1);
        const d4 = cross(s.x1, s.y1, s.x2, s.y2, t.x2, t.y2);
        return d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0 && ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
    };
    for (let i = 0; i < out.segments.length; i++) {
        for (let j = i + 1; j < out.segments.length; j++) {
            assert.ok(!properCross(out.segments[i], out.segments[j]), `segments ${i} and ${j} cross`);
        }
    }
    const ptSeg = (px, py, s) => {
        const dx = s.x2 - s.x1, dy = s.y2 - s.y1;
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((px - s.x1) * dx + (py - s.y1) * dy) / len2)) : 0;
        return Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
    };
    for (const s of out.segments) {
        const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI;
        const dev90 = Math.abs(ang - Math.round(ang / 90) * 90);
        assert.ok(dev90 <= 1e-9, `closing edges sit on a cardinal heading, off by ${dev90.toFixed(2)}°`);
        for (const n of out.nodes) {
            const incident = (Math.abs(s.x1 - n.x) < 1e-6 && Math.abs(s.y1 - n.y) < 1e-6)
                || (Math.abs(s.x2 - n.x) < 1e-6 && Math.abs(s.y2 - n.y) < 1e-6);
            if (incident) continue;
            assert.ok(ptSeg(n.x, n.y, s) >= SEGMENT_CLEARANCE_PX - 1e-9,
                `node ${n.stopId} only ${ptSeg(n.x, n.y, s).toFixed(1)}px from a foreign segment`);
        }
    }
});

check('gated label layout: no label-label overlap, no foreign segment crossed, manual marks win', () => {
    const nodes = [
        { key: 'P', stopId: 'P', label: 'Длинное название остановки', x: 100, y: 100, radius: 5.5, routeKeys: ['r1'] },
        { key: 'Q', stopId: 'Q', label: 'Средняя остановка', x: 100, y: 146, radius: 5.5, routeKeys: ['r1', 'r2'] },
        { key: 'R', stopId: 'R', label: 'Скрытая остановка', x: 100, y: 192, radius: 5.5, routeKeys: ['r1'] },
    ];
    const labelSegments = [
        { x1: 100, y1: 100, x2: 100, y2: 146, k1: 'P', k2: 'Q' },
        { x1: 100, y1: 146, x2: 100, y2: 192, k1: 'Q', k2: 'R' },
        { x1: 60, y1: 123, x2: 320, y2: 123, k1: 'ext1', k2: 'ext2' },
    ];
    const pls = placeLabels(nodes, {
        fontSize: 13, labelRotation: 0, labelLayout: true, labelSegments, labelObstacles: [],
        manual: { Q: { side: 'left' }, R: { hiddenLabel: true } },
    });
    assert.deepEqual(pls.map((p) => p.key), ['P', 'Q', 'R'], 'output keeps input order');
    assert.equal(pls.find((p) => p.key === 'Q').resolvedSide, 'left', 'manual side forced in gated layout');
    assert.equal(pls.find((p) => p.key === 'R').hiddenLabel, true, 'manual hide respected');
    const area = (a, b) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const visible = pls.filter((p) => p.rect && !p.hiddenLabel);
    for (let i = 0; i < visible.length; i++) {
        for (let j = i + 1; j < visible.length; j++) {
            assert.equal(area(visible[i].rect, visible[j].rect), 0, `labels ${visible[i].key}/${visible[j].key} overlap`);
        }
        const r = visible[i].rect;
        assert.ok(!(r.x1 < 320 && r.x2 > 60 && r.y1 < 123 && r.y2 > 123),
            `label ${visible[i].key} is crossed by the foreign segment`);
    }
});

check('scheme editor: snapping aligns a stop center to the 8 px grid', () => {
    const a = snapMarkerDelta(13, 7, 4, 5);
    assert.deepEqual(a, { dx: 3, dy: 9 });
    assert.equal((13 + a.dx) % 8, 0);
    assert.equal((7 + a.dy) % 8, 0);
    const b = snapMarkerDelta(16, 8, 5, -3);
    assert.deepEqual(b, { dx: 8, dy: 0 });
});

check('scheme editor: edit identity is per scheme and sanitises stored values', () => {
    const base = { mode: 'geographic', selMode: 'routes', checked: new Set(['op||1', 'op||2']) };
    const k1 = schemeEditsKey(base);
    const k2 = schemeEditsKey({ ...base, checked: new Set(['op||2', 'op||1']) });
    const k3 = schemeEditsKey({ ...base, checked: new Set(['op||1']) });
    assert.equal(k1, k2, 'route order in the set does not change identity');
    assert.notEqual(k1, k3, 'checking another route is another scheme');
    assert.notEqual(schemeEditsKey({ mode: 'thermometer', thermoKey: 'op||1', collapse: true }),
        schemeEditsKey({ mode: 'thermometer', thermoKey: 'op||1', collapse: false }), 'thermometer identity includes collapse');
    const clean = sanitizeMarkerEdits({
        a: { dx: 8, dy: -4, shape: 'square', rotation: 405 },
        b: { shape: 'nonsense', rotation: 'x' },
        c: null,
        d: { rotation: 0 },
        e: { markerSlots: { R1: 2.4, R2: 'bad', '': 3 }, markerRotations: { R1: 405, R2: 'bad', R3: 0, R4: -90, '': 30 }, markerShapes: { R1: 'triangle', R2: 'nonsense', R3: 'dot', '': 'square' } },
    });
    assert.deepEqual(clean.a, { dx: 8, dy: -4, shape: 'square', rotation: 45 });
    assert.equal(clean.b, undefined, 'invalid-only entries are dropped');
    assert.equal(clean.c, undefined);
    assert.deepEqual(clean.d, { rotation: 0 }, 'an explicit zero rotation override is kept');
    assert.deepEqual(clean.e, { markerSlots: { R1: 2 }, markerRotations: { R1: 45, R4: 270 }, markerShapes: { R1: 'triangle', R3: 'dot' } }, 'marker slots keep finite integer routes only, route rotations normalise and route shapes keep valid shapes');
    assert.deepEqual(moveMarkerSlot({ R1: 0, R2: 1, R3: 2 }, 'R1', 2), { R1: 2, R2: 1, R3: 0 }, 'dropping on an occupied slot swaps the markers');
    assert.deepEqual(moveMarkerSlot({ R1: 0, R2: 1 }, 'R1', 3), { R1: 3, R2: 1 }, 'dropping on an empty slot leaves a gap');
});

check('scheme editor: exported work carries all edits and parses back safely', () => {
    const payload = buildEditorWork({
        schemeKey: 'metro|routes|||rev:0',
        mode: 'metro',
        label: 'Metro: Route 1',
        markers: { A: { dx: 8, dy: -8, markerSlots: { R1: 2 }, markerRotations: { R2: 90 } } },
        anchorStopId: 'A',
        geometryEdits: { edges: { seg_A__B: { coords: [[0, 0], [4, 2], [8, 0]], ids: ['', 'gw:1', ''] } }, removedWaypoints: ['gw:old'] },
        nodeOrders: { A: ['R2', 'R1', 'R2', ''], B: 'bad' },
        chainBorders: { start: 'A', end: 'B' },
        manual: { A: { side: 'left', rotation: 405, hiddenLabel: true, junk: 'x' } },
    });
    assert.equal(payload.format, 'scheme-editor-work');
    assert.equal(payload.version, 1);
    assert.equal(payload.scheme.key, 'metro|routes|||rev:0');
    const parsed = parseEditorWork(JSON.parse(JSON.stringify(payload)));
    assert.equal(parsed.schemeKey, 'metro|routes|||rev:0');
    assert.equal(parsed.schemeMode, 'metro');
    assert.equal(parsed.schemeLabel, 'Metro: Route 1');
    assert.deepEqual(parsed.edits.markers, { A: { dx: 8, dy: -8, markerSlots: { R1: 2 }, markerRotations: { R2: 90 } } });
    assert.equal(parsed.edits.anchorStopId, 'A');
    assert.deepEqual(parsed.edits.geometryEdits.edges.seg_A__B, { coords: [[0, 0], [4, 2], [8, 0]], ids: ['', 'gw:1', ''] });
    assert.deepEqual(parsed.edits.geometryEdits.removedWaypoints, ['gw:old']);
    assert.deepEqual(parsed.edits.nodeOrders, { A: ['R2', 'R1'] });
    assert.deepEqual(parsed.edits.chainBorders, { start: 'A', end: 'B' });
    assert.deepEqual(parsed.edits.manual, { A: { side: 'left', rotation: 45, hiddenLabel: true } });
    assert.throws(() => parseEditorWork(null), /Not an editor work file/);
    assert.throws(() => parseEditorWork({ format: 'workspace', version: 1 }), /Not an editor work file/);
    assert.throws(() => parseEditorWork({ format: 'scheme-editor-work', version: 99, edits: {} }), /Unsupported editor work version/);
});

check('route order: chain borders are capsules around a parallel corridor', () => {
    const lines = (...ids) => ids.map((id) => ({ id, label: id, color: '#0d6efd' }));
    const pt = (id, extra = {}) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] },
        properties: { station_id: id, station_label: id, ...extra },
    });
    const edge = (from, to, ids) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        properties: { id: `seg_${from}__${to}`, from, to, lines: lines(...ids) },
    });
    const geojson = {
        type: 'FeatureCollection',
        features: [
            pt('C1', { routeIds: ['r1', 'r2'], terminal: true }),
            pt('P1', { routeIds: ['r1', 'r2'] }),
            pt('C2', { routeIds: ['r1', 'r2'] }),
            pt('C3', { routeIds: ['r1'], terminal: true }),
            pt('C4', { routeIds: ['r2'], terminal: true }),
            pt('X1', { routeIds: ['r1', 'r2'], terminal: true }),
            pt('X2', { routeIds: ['r1', 'r2'], terminal: true }),
            edge('C1', 'P1', ['r1', 'r2']),
            edge('P1', 'C2', ['r1', 'r2']),
            edge('C2', 'C3', ['r1']),
            edge('C2', 'C4', ['r2']),
            edge('X1', 'X2', ['r1', 'r2']),
        ],
    };
    const graph = buildChainGraph(geojson);
    assert.deepEqual([...graph.capsuleIds].sort(), ['C1', 'C2', 'X1', 'X2'], 'plain P1 is not a capsule border');
    const borders = defaultChainBorders(graph);
    assert.deepEqual(borders, { start: 'C1', end: 'C2' });
    const forward = findChainPath(graph, 'C1', 'C2');
    const reverse = findChainPath(graph, 'C2', 'C1');
    assert.deepEqual(forward.edgeIds, ['seg_C1__P1', 'seg_P1__C2']);
    assert.deepEqual(reverse.edgeIds.slice().reverse(), forward.edgeIds);
    assert.equal(chainKeyOf('C1', 'C2', forward.edgeIds), chainKeyOf('C2', 'C1', reverse.edgeIds), 'chain key is stable when reversed');
    assert.deepEqual(chainRoutes(graph, forward.edgeIds, ['r2', 'r1']), ['r2', 'r1']);
});

check('node marker order: reorder is stored on stop nodes and persists to a neighboring chain', () => {
    const lines = (...ids) => ids.map((id) => ({ id, label: id, color: '#0d6efd' }));
    const pt = (id) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] },
        properties: { station_id: id, station_label: id, routeIds: ['r1', 'r2'] },
    });
    const edge = (from, to) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        properties: { id: `seg_${from}__${to}`, from, to, lines: lines('r1', 'r2') },
    });
    const geojson = {
        type: 'FeatureCollection',
        features: [
            pt('C1'), pt('P1'), pt('C2'), pt('P2'), pt('C3'),
            edge('C1', 'P1'), edge('P1', 'C2'), edge('C2', 'P2'), edge('P2', 'C3'),
        ],
    };
    const graph = buildChainGraph(geojson);
    const base = ['r1', 'r2'];
    const left = findChainPath(graph, 'C1', 'C2');
    const right = findChainPath(graph, 'C2', 'C3');
    const nodeOrders = {};
    for (const nid of left.nodeIds) {
        nodeOrders[nid] = mergeNodeOrder(nodeBaseOrder(graph, nid, base), ['r2', 'r1']);
    }
    assert.deepEqual(nodeOrders.C2, ['r2', 'r1'], 'the shared capsule stores the new marker order');
    assert.deepEqual(nodeOrders.P1, ['r2', 'r1'], 'an inner stop stores the new marker order');
    const savedOnNeighbor = right.nodeIds.map((nid) => nodeOrders[nid]).find(Boolean);
    assert.deepEqual(savedOnNeighbor, ['r2', 'r1'], 'selecting the neighbor chain finds the saved marker order');

    const ordered = applyNodeOrdersToGeojson(geojson, base, nodeOrders);
    const pointOrder = (id) => ordered.features.find((f) => f.geometry.type === 'Point' && f.properties.station_id === id).properties.markerOrder;
    assert.deepEqual(pointOrder('C1'), ['r2', 'r1']);
    assert.deepEqual(pointOrder('P1'), ['r2', 'r1']);
    assert.deepEqual(pointOrder('C2'), ['r2', 'r1']);
    assert.deepEqual(pointOrder('C3'), ['r1', 'r2'], 'a stop outside the chain keeps the base order');
    const firstEdge = ordered.features.find((f) => f.geometry.type === 'LineString' && f.properties.id === 'seg_C1__P1');
    assert.deepEqual(firstEdge.properties.lines.map((l) => l.id), ['r1', 'r2'], 'edges are not reordered or given a lane order');
    assert.equal(firstEdge.properties.laneOrder, undefined, 'no per-segment order is stored');
    assert.equal(geojson.features[0].properties.markerOrder, undefined, 'input geojson is not changed');
    assert.deepEqual(mergeNodeOrder(['r1', 'r2', 'r3'], ['r2', 'r3', 'r1']), ['r2', 'r3', 'r1'], 'a branch route keeps its slot when chain routes move');
});

check('legacy chain orders migrate to the same per-node marker order', () => {
    const lines = (...ids) => ids.map((id) => ({ id, label: id, color: '#0d6efd' }));
    const pt = (id, routeIds = ['r1', 'r2']) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] },
        properties: { station_id: id, station_label: id, routeIds },
    });
    const edge = (from, to, ids = ['r1', 'r2']) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        properties: { id: `seg_${from}__${to}`, from, to, lines: lines(...ids) },
    });
    const geojson = {
        type: 'FeatureCollection',
        features: [
            pt('C1'), pt('P1'), pt('C2', ['r1', 'r2', 'r3']), pt('C3'),
            edge('C1', 'P1'), edge('P1', 'C2'), edge('C2', 'C3', ['r1', 'r3']),
        ],
    };
    const graph = buildChainGraph(geojson);
    const chains = {
        'C1~C2|seg_C1__P1,seg_P1__C2': {
            start: 'C1', end: 'C2',
            edgeIds: ['seg_C1__P1', 'seg_P1__C2'], order: ['r2', 'r1'],
        },
    };
    const orders = migrateChainOrdersToNodeOrders(chains, graph, ['r1', 'r2', 'r3']);
    assert.deepEqual(orders.C1, ['r2', 'r1'], 'the chain start stores the new marker order');
    assert.deepEqual(orders.P1, ['r2', 'r1'], 'an inner stop stores the new marker order');
    assert.deepEqual(orders.C2, ['r2', 'r1', 'r3'], 'a branch route keeps its slot');
    assert.equal(orders.C3, undefined, 'a stop outside the chain is not written');
    const ordered = applyNodeOrdersToGeojson(geojson, ['r1', 'r2', 'r3'], orders);
    const pointOrder = (id) => ordered.features.find((f) => f.geometry.type === 'Point' && f.properties.station_id === id).properties.markerOrder;
    assert.deepEqual(pointOrder('P1'), ['r2', 'r1'], 'migrated order reaches the rendered stop nodes');
    assert.deepEqual(migrateChainOrdersToNodeOrders(null, graph, []), {}, 'missing legacy data migrates to nothing');
});

check('anchor drag: only stops between the anchor and the dragged stop move', () => {
    const marker = (id, x, y) => ({
        tagName: 'circle',
        attrs: { 'data-stop-id': id, cx: String(x), cy: String(y) },
        classList: { contains: (name) => name === 'metro-stop' },
        getAttribute(key) { return this.attrs[key] ?? null; },
    });
    const edge = (from, to) => ({
        tagName: 'polyline',
        attrs: { 'data-from': from, 'data-to': to },
        getAttribute(key) { return this.attrs[key] ?? null; },
    });
    const root = (markers, edges) => ({
        querySelectorAll(selector) {
            if (selector.includes('.scheme-stop, .metro-stop')) return markers;
            if (selector === 'polyline.metro-edge') return edges;
            return [];
        },
        querySelector() { return null; },
    });
    const markers = [marker('C1', 0, 0), marker('P1', 80, 0), marker('C2', 160, 0), marker('C3', 240, 0)];
    const edges = [edge('C1', 'P1'), edge('P1', 'C2'), edge('C2', 'C3')];
    const chain = root(markers, edges);
    assert.deepEqual(stopsBetweenMarkers(chain, 'C1', 'C2'), ['P1', 'C2'], 'anchor at the start moves the stops up to the dragged stop');
    assert.deepEqual(stopsBetweenMarkers(chain, 'C2', 'C1'), ['P1', 'C1'], 'anchor at the far end moves the stops back to the dragged stop');
    assert.deepEqual(stopsBetweenMarkers(chain, 'C2', 'C3'), ['C3'], 'a stop next to the anchor moves alone');
    assert.deepEqual(stopsBetweenMarkers(root(markers, []), 'C1', 'C2'), ['P1', 'C2'], 'marker order is the fallback without usable lines');

    const branched = root(
        [marker('C1', 0, 0), marker('B', 80, 0), marker('C2', 160, 0), marker('D', 80, 80)],
        [edge('C1', 'B'), edge('B', 'C2'), edge('B', 'D')],
    );
    assert.deepEqual(stopsBetweenMarkers(branched, 'D', 'C1'), ['B', 'C1'], 'a branch off the path stays put');
    assert.deepEqual(stopsBetweenMarkers(branched, 'C1', 'D'), ['B', 'D'], 'the path to a branch stop includes only that branch');
});

check('scheme editor: moving a waypoint moves its marker and connected edges', () => {
    const fakeNode = (tag, attrs = {}, classes = []) => ({
        tagName: tag,
        attrs: { ...attrs },
        classList: { contains: (name) => classes.includes(name) },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
    });
    const waypoint = fakeNode('circle', { 'data-stop-id': 'W', cx: '10', cy: '20', r: '4' }, ['metro-stop', 'metro-waypoint']);
    const edgeA = fakeNode('polyline', { points: '0,0 10,20', 'data-from': 'A', 'data-to': 'W' }, ['metro-edge']);
    const edgeB = fakeNode('polyline', { points: '10,20 30,20', 'data-from': 'W', 'data-to': 'B' }, ['metro-edge']);
    const root = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [waypoint];
            if (sel === 'polyline.metro-edge') return [edgeA, edgeB];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(root, { W: { dx: 8, dy: -8 } });
    assert.equal(waypoint.getAttribute('cx'), '18', 'waypoint marker moves by dx');
    assert.equal(waypoint.getAttribute('cy'), '12', 'waypoint marker moves by dy');
    assert.equal(edgeA.getAttribute('points'), '0,0 18,12', 'edge ending at the waypoint follows it');
    assert.equal(edgeB.getAttribute('points'), '18,12 30,20', 'edge starting at the waypoint follows it');
});

check('scheme editor: rotating a metro marker group turns its edge connection points', () => {
    const fakeNode = (tag, attrs = {}, classes = []) => ({
        tagName: tag,
        attrs: { ...attrs },
        classList: { contains: (name) => classes.includes(name) },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
    });
    const makeRoot = () => {
        const group = fakeNode('g', { 'data-stop-id': 'S', transform: 'translate(100 100) rotate(0)' }, ['metro-stop']);
        const edgeA = fakeNode('polyline', { points: '100,96 200,100', 'data-from': 'S', 'data-to': 'T' }, ['metro-edge']);
        const edgeB = fakeNode('polyline', { points: '20,100 100,96', 'data-from': 'U', 'data-to': 'S' }, ['metro-edge']);
        const root = {
            querySelectorAll(sel) {
                if (sel === '.scheme-stop, .metro-stop') return [group];
                if (sel === 'polyline.metro-edge') return [edgeA, edgeB];
                return [];
            },
            querySelector() { return null; },
        };
        return { root, group, edgeA, edgeB };
    };
    const rotated = makeRoot();
    applyEditsToSvg(rotated.root, { S: { rotation: 90 } });
    assert.ok(rotated.group.getAttribute('transform').includes('rotate(90)'), 'marker group rotates');
    assert.equal(rotated.edgeA.getAttribute('points'), '104,100 200,100', 'edge start at the rotated stop follows the turn');
    assert.equal(rotated.edgeB.getAttribute('points'), '20,100 104,100', 'edge end at the rotated stop follows the turn');

    const shifted = makeRoot();
    applyEditsToSvg(shifted.root, { S: { dx: 8, dy: -8, rotation: 90 } });
    assert.equal(shifted.edgeA.getAttribute('points'), '112,92 200,100', 'edge start also follows the stop shift');
    assert.equal(shifted.edgeB.getAttribute('points'), '20,100 112,92', 'edge end also follows the stop shift');
});

check('scheme editor: one route triangle or square marker rotates around its own center', () => {
    const fakeNode = (tag, attrs = {}, classes = []) => ({
        tagName: tag,
        attrs: { ...attrs },
        classList: { contains: (name) => classes.includes(name) },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
    });
    const tri = fakeNode('path', { 'data-route-id': 'R1', transform: 'translate(12 0) rotate(45)' }, ['metro-stop-triangle']);
    const sq = fakeNode('rect', { 'data-route-id': 'R2', x: '4', y: '-3.7', width: '7.4', height: '7.4' }, ['metro-stop-square']);
    const dot = fakeNode('circle', { 'data-route-id': 'R3', cx: '0', cy: '0', r: '2.3' }, ['metro-stop-dot']);
    const group = fakeNode('g', { 'data-stop-id': 'S', transform: 'translate(100 100) rotate(0)' }, ['metro-stop']);
    group.querySelectorAll = (sel) => (sel === '[data-route-id]' ? [tri, sq, dot] : []);
    const root = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [group];
            if (sel === 'polyline.metro-edge') return [];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(root, { S: { markerRotations: { R1: 90, R2: 30, R3: 45 } } });
    assert.equal(tri.getAttribute('transform'), 'translate(12 0) rotate(45) rotate(90)', 'triangle keeps its direction and turns by 90 degrees in place');
    assert.equal(sq.getAttribute('transform'), 'rotate(30 7.7 0)', 'square turns 30 degrees around its own center');
    assert.equal(dot.getAttribute('transform'), null, 'dot marker is not rotated');
    applyEditsToSvg(root, { S: { markerRotations: { R1: 90, R2: 30 } } });
    assert.equal(tri.getAttribute('transform'), 'translate(12 0) rotate(45) rotate(90)', 'applying the same edit again does not stack rotation');
    applyEditsToSvg(root, { S: { markerRotations: {} } });
    assert.equal(tri.getAttribute('transform'), 'translate(12 0) rotate(45)', 'clearing the rotation restores the default triangle direction');
    assert.equal(sq.getAttribute('transform'), null, 'clearing the rotation removes the square turn');
});

check('scheme editor: metro marker shape switches between circle, square and triangle', () => {
    const fakeNode = (tag, attrs = {}, classes = [], parent = null) => {
        const node = {
            tagName: tag,
            attrs: { ...attrs },
            classes: [...classes],
            children: [],
            parentNode: parent,
            classList: {
                contains: (name) => node.classes.includes(name),
                add: (name) => { if (!node.classes.includes(name)) node.classes.push(name); },
            },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        };
        return node;
    };
    const makeRoot = () => {
        const group = fakeNode('g', { 'data-stop-id': 'S', transform: 'translate(100 100) rotate(0)' }, ['metro-stop']);
        group.ownerDocument = { createElementNS: (_ns, tag) => fakeNode(tag) };
        const dot = fakeNode('circle', { 'data-route-id': 'R1', 'data-slot-index': '0', cx: '-4', cy: '0', r: '2.3', fill: '#ff0000', stroke: '#ffffff', 'stroke-width': '0.6' }, ['metro-stop-small-shape'], group);
        const sq = fakeNode('rect', { 'data-route-id': 'R2', 'data-slot-index': '1', x: '1.9', y: '-2.1', width: '4.2', height: '4.2', fill: '#0000ff' }, ['metro-stop-square'], group);
        group.children.push(dot, sq);
        group.querySelectorAll = (sel) => (sel === '[data-route-id]' ? group.children.filter((c) => c.getAttribute('data-route-id')) : []);
        const root = {
            querySelectorAll(sel) {
                if (sel === '.scheme-stop, .metro-stop') return [group];
                if (sel === 'polyline.metro-edge') return [];
                return [];
            },
            querySelector() { return null; },
        };
        return { root, group };
    };
    const triCase = makeRoot();
    applyEditsToSvg(triCase.root, { S: { shape: 'triangle', markerRotations: { R1: 90 } } });
    const tri = triCase.group.children.find((c) => c.tagName === 'path' && c.getAttribute('data-route-id') === 'R1');
    assert.ok(tri, 'dot becomes a triangle');
    assert.ok(tri.classes.includes('metro-stop-triangle'), 'override carries the triangle class');
    assert.equal(tri.getAttribute('data-slot-index'), '0', 'override keeps its slot');
    assert.equal(tri.getAttribute('fill'), '#ff0000', 'override keeps its route colour');
    assert.ok(tri.getAttribute('transform').includes('rotate(90)'), 'override follows individual route rotation');
    const hiddenDot = triCase.group.children.find((c) => c.tagName === 'circle');
    assert.equal(hiddenDot.getAttribute('display'), 'none', 'old dot is hidden');
    assert.equal(hiddenDot.getAttribute('data-route-id'), null, 'old dot leaves the route marker query');

    const sqCase = makeRoot();
    applyEditsToSvg(sqCase.root, { S: { shape: 'square' } });
    assert.ok(sqCase.group.children.some((c) => c.tagName === 'rect' && c.getAttribute('data-route-id') === 'R1' && c.getAttribute('data-edit-shape') === 'square'), 'dot becomes a square');

    const circleCase = makeRoot();
    applyEditsToSvg(circleCase.root, { S: { shape: 'dot' } });
    assert.ok(circleCase.group.children.some((c) => c.tagName === 'circle' && c.getAttribute('data-route-id') === 'R2' && c.getAttribute('data-edit-shape') === 'dot'), 'square becomes a circle');
    assert.equal(circleCase.group.children.filter((c) => c.tagName === 'circle' && c.getAttribute('data-route-id') === 'R1').length, 1, 'a circle marker stays a single circle');

    // Per-route shape changes only the chosen route marker.
    const perRoute = makeRoot();
    applyEditsToSvg(perRoute.root, { S: { markerShapes: { R1: 'triangle' }, markerRotations: { R1: 90 } } });
    const r1Tri = perRoute.group.children.find((c) => c.getAttribute('data-route-id') === 'R1');
    const r2Sq = perRoute.group.children.find((c) => c.getAttribute('data-route-id') === 'R2');
    assert.equal(r1Tri.tagName, 'path', 'per-route shape turns only route R1 into a triangle');
    assert.ok(r1Tri.classes.includes('metro-stop-triangle'), 'per-route triangle carries the triangle class');
    assert.ok(r1Tri.getAttribute('transform').includes('rotate(90)'), 'per-route shape follows route rotation');
    assert.equal(r1Tri.getAttribute('data-slot-index'), '0', 'per-route shape keeps its slot');
    assert.equal(r1Tri.getAttribute('fill'), '#ff0000', 'per-route shape keeps its colour');
    assert.equal(r2Sq.tagName, 'rect', 'route R2 keeps its original square');
    assert.equal(r2Sq.getAttribute('display'), null, 'route R2 stays visible');

    // A per-route shape overrides the stop-level shape for that route only.
    const mixed = makeRoot();
    applyEditsToSvg(mixed.root, { S: { shape: 'square', markerShapes: { R2: 'dot' } } });
    const mixedR1 = mixed.group.children.find((c) => c.getAttribute('data-route-id') === 'R1');
    const mixedR2 = mixed.group.children.find((c) => c.getAttribute('data-route-id') === 'R2');
    assert.equal(mixedR1.tagName, 'rect', 'stop-level square applies to route R1');
    assert.equal(mixedR2.tagName, 'circle', 'per-route circle overrides the stop-level square for route R2');
});

check('scheme editor: capsule shape follows the square end-stop markers inside it', () => {
    const fakeNode = (tag, attrs = {}, classes = [], parent = null) => {
        const node = {
            tagName: tag,
            attrs: { ...attrs },
            classes: [...classes],
            children: [],
            parentNode: parent,
            classList: {
                contains: (name) => node.classes.includes(name),
                add: (name) => { if (!node.classes.includes(name)) node.classes.push(name); },
                remove: (name) => { node.classes = node.classes.filter((c) => c !== name); },
            },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        };
        return node;
    };
    const makeRoot = (withSquare = true) => {
        const group = fakeNode('g', { 'data-stop-id': 'S', 'class': 'metro-stop' }, ['metro-stop']);
        group.ownerDocument = { createElementNS: (_ns, tag) => fakeNode(tag) };
        const pill = fakeNode('rect', { 'height': '10.2', 'rx': '5.10' }, ['metro-stop-pill'], group);
        const dot = fakeNode('circle', { 'data-route-id': 'R1', 'data-slot-index': '0', cx: '-4', cy: '0', r: '2.3', fill: '#ff0000' }, ['metro-stop-dot'], group);
        const sq = fakeNode('rect', { 'data-route-id': 'R2', 'data-slot-index': '1', x: '1.9', y: '-2.1', width: '4.2', height: '4.2', fill: '#0000ff' }, ['metro-stop-square'], group);
        group.children.push(pill, dot);
        if (withSquare) group.children.push(sq);
        group.querySelectorAll = (sel) => (sel === '[data-route-id]' ? group.children.filter((c) => c.getAttribute('data-route-id')) : []);
        const root = {
            querySelectorAll(sel) {
                if (sel === '.scheme-stop, .metro-stop') return [group];
                if (sel === 'polyline.metro-edge') return [];
                if (sel === 'rect.metro-stop-pill') return [pill];
                return [];
            },
            querySelector() { return null; },
        };
        return { root, group, pill };
    };

    // A square end-stop marker keeps the capsule square-ended.
    const withSquare = makeRoot();
    syncCapsuleShapes(withSquare.root);
    assert.equal(withSquare.pill.getAttribute('rx'), '2.20', 'capsule with an end square has square corners');
    assert.ok(withSquare.group.classes.includes('stop-end'), 'capsule group carries the end-stop class');

    // Changing the only square marker to a dot makes the capsule regular.
    applyEditsToSvg(withSquare.root, { S: { markerShapes: { R2: 'dot' } } });
    assert.equal(withSquare.pill.getAttribute('rx'), '5.10', 'capsule becomes rounded when no square marker remains');
    assert.ok(!withSquare.group.classes.includes('stop-end'), 'end-stop class is removed from the regular capsule');

    // Changing a dot marker to a square makes the capsule square-ended again.
    const toSquare = makeRoot(false);
    syncCapsuleShapes(toSquare.root);
    assert.equal(toSquare.pill.getAttribute('rx'), '5.10', 'capsule with only dot markers is regular');
    applyEditsToSvg(toSquare.root, { S: { markerShapes: { R1: 'square' } } });
    assert.equal(toSquare.pill.getAttribute('rx'), '2.20', 'capsule becomes square-ended when a route marker turns into a square');
    assert.ok(toSquare.group.classes.includes('stop-end'), 'end-stop class appears when a route marker turns into a square');
});

check('scheme geometry: edge vertices become shared waypoint handles and can be deleted or added', () => {
    const lines = (...ids) => ids.map((id) => ({ id, label: id, color: '#0d6efd' }));
    const pt = (id, x, y, extra = {}) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [x, y] },
        properties: { id, station_id: id, station_label: id, routeIds: ['R1', 'R2'], ...extra },
    });
    const edge = (id, from, to, coords, ids) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: coords },
        properties: { id, from, to, lines: lines(...ids) },
    });
    const spurEdge = edge('seg_A__B', 'A', 'B', [[0, 0], [5, -5], [10, 0]], ['R1', 'R2']);
    const gj = { type: 'FeatureCollection', features: [pt('A', 0, 0), pt('B', 10, 0), spurEdge] };
    const edits = emptyGeometryEdits();
    const built = buildEditorGeometry(gj, edits);
    const wpId = 'gw:seg_A__B:v1';
    const wp = built.geojson.features.find((f) => f.geometry.type === 'Point' && f.properties.id === wpId);
    assert.ok(wp && wp.properties.waypoint, 'intermediate edge vertex becomes an editor waypoint');
    assert.deepEqual(wp.geometry.coordinates, [5, -5], 'waypoint keeps the spur position');
    const pieces = built.geojson.features.filter((f) => f.geometry.type === 'LineString');
    assert.equal(pieces.length, 2, 'an edge with one spur vertex splits into two line pieces');
    assert.deepEqual(pieces[0].properties.lines.map((l) => l.id), ['R1', 'R2'], 'all routes on the edge share the first piece');
    assert.deepEqual(pieces[1].properties.lines.map((l) => l.id), ['R1', 'R2'], 'all routes on the edge share the second piece');
    assert.equal(built.waypointMeta[wpId].type, 'vertex');
    assert.equal(built.edgeMeta.seg_A__B.coords.length, 3);

    // Delete the spur vertex: both routes return to a straight line.
    const deleted = emptyGeometryEdits();
    assert.ok(deleteGeometryVertex(deleted, built.edgeMeta.seg_A__B, 'seg_A__B', 1, wpId), 'spur vertex is removed');
    const afterDelete = buildEditorGeometry(gj, deleted);
    assert.ok(!afterDelete.geojson.features.some((f) => f.properties && f.properties.id === wpId), 'deleted spur handle is gone');
    const straight = afterDelete.geojson.features.filter((f) => f.geometry.type === 'LineString');
    assert.equal(straight.length, 1, 'one straight line remains after deleting the spur');
    assert.deepEqual(straight[0].geometry.coordinates, [[0, 0], [10, 0]], 'line joins the remaining stops directly');
    assert.deepEqual(straight[0].properties.lines.map((l) => l.id), ['R1', 'R2'], 'all routes stay on the joined line');

    // Add a shared vertex on the straight segment.
    const addedEdits = emptyGeometryEdits();
    const flat = { type: 'FeatureCollection', features: [pt('A', 0, 0), pt('B', 10, 0), edge('seg_AB', 'A', 'B', [[0, 0], [10, 0]], ['R1', 'R2'])] };
    const flatBuilt = buildEditorGeometry(flat, addedEdits);
    assert.ok(addGeometryWaypoint(addedEdits, flatBuilt.edgeMeta.seg_AB, 'seg_AB', 0, [4, 2], 'gw:add:1'), 'waypoint is inserted on the segment');
    const withAdded = buildEditorGeometry(flat, addedEdits);
    const added = withAdded.geojson.features.find((f) => f.geometry.type === 'Point' && f.properties.id === 'gw:add:1');
    assert.ok(added && added.properties.waypoint, 'added waypoint appears as an editor handle');
    assert.deepEqual(added.geometry.coordinates, [4, 2], 'added waypoint keeps the clicked position');
    const addedPieces = withAdded.geojson.features.filter((f) => f.geometry.type === 'LineString');
    assert.equal(addedPieces.length, 2, 'adding a waypoint splits the segment');
    for (const piece of addedPieces) {
        assert.deepEqual(piece.properties.lines.map((l) => l.id), ['R1', 'R2'], 'each new piece carries all routes of the original segment');
    }

    // Removing an original Point waypoint joins its two edges.
    const wpPoint = pt('W', 5, -5, { waypoint: true });
    const viaWp = { type: 'FeatureCollection', features: [
        pt('A', 0, 0), pt('B', 10, 0), wpPoint,
        edge('e1', 'A', 'W', [[0, 0], [5, -5]], ['R1', 'R2']),
        edge('e2', 'W', 'B', [[5, -5], [10, 0]], ['R1', 'R2']),
    ] };
    assert.equal(canRemoveWaypoint(viaWp, 'W'), true, 'a waypoint between two segments can be removed');
    const removeEdits = sanitizeGeometryEdits({ removedWaypoints: ['W'] });
    const merged = buildEditorGeometry(viaWp, removeEdits);
    assert.ok(!merged.geojson.features.some((f) => f.geometry.type === 'Point' && f.properties.id === 'W'), 'removed waypoint point is gone');
    const joined = merged.geojson.features.filter((f) => f.geometry.type === 'LineString');
    assert.equal(joined.length, 1, 'the two edges join into one');
    assert.deepEqual(joined[0].geometry.coordinates, [[0, 0], [10, 0]], 'the joined edge drops the waypoint bend');
    assert.deepEqual(joined[0].properties.lines.map((l) => l.id), ['R1', 'R2'], 'all routes follow the joined edge');
});

check('scheme geometry: alignment axes use markers, line points and midpoints, and angles read in degrees', () => {
    const targets = alignmentTargets([{ x: 100, y: 50 }], [[{ x: 0, y: 0 }, { x: 40, y: 20 }]]);
    for (const point of [{ x: 100, y: 50 }, { x: 0, y: 0 }, { x: 40, y: 20 }, { x: 20, y: 10 }]) {
        assert.ok(targets.some((t) => t.x === point.x && t.y === point.y), `alignment target ${point.x},${point.y} exists`);
    }
    const xOnly = snapAxisAlignment({ x: 103, y: 77 }, { targets, threshold: 6 });
    assert.equal(xOnly.snappedX, true, 'X snaps to a nearby vertical axis');
    assert.equal(xOnly.snappedY, false, 'Y stays free without a nearby horizontal axis');
    assert.equal(xOnly.x, 100, 'snapped X is the target axis');
    assert.equal(xOnly.y, 77, 'free Y keeps its value');
    assert.equal(xOnly.targetX, 100, 'vertical guide position is reported');
    const yOnly = snapAxisAlignment({ x: 33, y: 13 }, { targets, threshold: 6 });
    assert.equal(yOnly.snappedX, false, 'X stays free when no vertical axis is close');
    assert.equal(yOnly.snappedY, true, 'Y snaps to the segment midpoint height');
    assert.equal(yOnly.y, 10, 'snapped Y is the midpoint row');
    const offX = snapAxisAlignment({ x: 103, y: 52 }, { targets: [{ x: 100, y: 50 }], threshold: 6, alignX: false, alignY: true });
    assert.equal(offX.snappedX, false, 'vertical axis snapping can be turned off');
    assert.equal(offX.snappedY, true, 'horizontal axis snapping still works');
    assert.equal(offX.x, 103, 'X is untouched when vertical snapping is off');
    const far = snapAxisAlignment({ x: 107, y: 50 }, { targets: [{ x: 100, y: 50 }], threshold: 6 });
    assert.equal(far.snappedX, false, 'targets beyond the threshold do not snap');
    assert.ok(Math.abs(angleBetweenRays({ x: 1, y: 0 }, { x: 1, y: 1 }) - 45) < 1e-6, '45 degree angle');
    assert.ok(Math.abs(angleBetweenRays({ x: 1, y: 0 }, { x: 0, y: 1 }) - 90) < 1e-6, '90 degree angle');
    assert.ok(Math.abs(angleBetweenRays({ x: 1, y: 0 }, { x: -1, y: 0 }) - 180) < 1e-6, 'straight reversal is 180 degrees');
    assert.equal(angleBetweenRays({ x: 0, y: 0 }, { x: 1, y: 1 }), 0, 'zero vector has no angle');
});

check('scheme geometry: waypoint snapping prefers points, then lines, then grid', () => {
    const p = snapGeometryPoint({ x: 102, y: 101 }, {
        gridStep: 8,
        points: [{ x: 100, y: 100 }],
        segments: [[{ x: 0, y: 0 }, { x: 0, y: 200 }]],
        threshold: 12,
    });
    assert.deepEqual([p.x, p.y, p.snap], [100, 100, 'point'], 'nearby stop wins over line and grid');
    const l = snapGeometryPoint({ x: 1, y: 201 }, {
        gridStep: 8,
        points: [{ x: 100, y: 100 }],
        segments: [[{ x: 0, y: 0 }, { x: 0, y: 200 }]],
        threshold: 12,
    });
    assert.deepEqual([l.x, l.y, l.snap], [0, 200, 'line'], 'nearby line wins over grid');
    const g = snapGeometryPoint({ x: 11, y: -5 }, { gridStep: 8, points: [], segments: [] });
    assert.deepEqual([g.x, g.y, g.snap], [8, -8, 'grid'], 'no nearby target falls back to the 8 px grid');
});

check('scheme geometry: a move-segment drag shifts every interior waypoint and keeps stops fixed', () => {
    const pt = (id, x, y) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [x, y] },
        properties: { id, station_id: id, station_label: id },
    });
    const lines = [{ id: 'R1', label: 'R1', color: '#0d6efd' }];
    const edge = (id, from, to, coords) => ({
        type: 'Feature', geometry: { type: 'LineString', coordinates: coords },
        properties: { id, from, to, lines },
    });
    const flat = { type: 'FeatureCollection', features: [pt('A', 0, 0), pt('B', 10, 0), edge('seg_AB', 'A', 'B', [[0, 0], [10, 0]])] };
    const built = buildEditorGeometry(flat, emptyGeometryEdits());
    const edits = emptyGeometryEdits();
    const snap = beginGeometryEdgeMove(edits, built.edgeMeta.seg_AB, 'seg_AB', [4, 2], 'gw:seg:1');
    assert.ok(snap, 'a straight edge gets one bend at the grabbed point');
    assert.deepEqual(edits.edges.seg_AB.coords, [[0, 0], [4, 2], [10, 0]], 'bend starts at the click position');
    assert.ok(updateGeometryEdgeMove(edits, snap, 8, -8), 'the move updates the edge override');
    assert.deepEqual(edits.edges.seg_AB.coords, [[0, 0], [12, -6], [10, 0]], 'interior vertex moves; stops stay fixed');
    const moved = buildEditorGeometry(flat, edits);
    const wp = moved.geojson.features.find((f) => f.properties && f.properties.id === 'gw:seg:1');
    assert.deepEqual(wp.geometry.coordinates, [12, -6], 'moved bend is rendered at the dragged position');
    assert.ok(pruneGeometryEdits(flat, edits).edges.seg_AB, 'a moved line override is kept');
    const restored = sanitizeGeometryEdits(JSON.parse(JSON.stringify(edits)));
    restored.edges.seg_AB.coords = [[0, 0], [10, 0]];
    restored.edges.seg_AB.ids = ['A', 'B'];
    assert.deepEqual(pruneGeometryEdits(flat, restored).edges, {}, 'an override equal to the base edge is removed');
    const keptIds = sanitizeGeometryEdits(JSON.parse(JSON.stringify(edits)));
    keptIds.edges.seg_AB.coords = [[0, 0], [10, 0]];
    keptIds.edges.seg_AB.ids = ['A', 'gw:add:1'];
    assert.ok(pruneGeometryEdits(flat, keptIds).edges.seg_AB, 'same coords with different vertex ids is kept');
    assert.ok(snap, 'snapshot is returned for the drag');

    const chain = { type: 'FeatureCollection', features: [pt('A', 0, 0), pt('B', 10, 0), edge('seg_AB', 'A', 'B', [[0, 0], [3, 3], [7, 3], [10, 0]])] };
    const chainBuilt = buildEditorGeometry(chain, emptyGeometryEdits());
    const chainEdits = emptyGeometryEdits();
    const chainSnap = beginGeometryEdgeMove(chainEdits, chainBuilt.edgeMeta.seg_AB, 'seg_AB', [2, 1], 'unused');
    assert.equal(chainEdits.edges.seg_AB.coords.length, 4, 'an edge with waypoints gets no extra bend');
    updateGeometryEdgeMove(chainEdits, chainSnap, 0, 4);
    assert.deepEqual(chainEdits.edges.seg_AB.coords, [[0, 0], [3, 7], [7, 7], [10, 0]], 'all interior waypoints move together');
    assert.deepEqual(routeConnectivityIssues(chain, chainEdits), [], 'moving a segment keeps the route connected');
});

check('scheme geometry: deleting one vertex rebuilds the line between the remaining vertices', () => {
    const pt = (id, x, y) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [x, y] },
        properties: { id, station_id: id, station_label: id },
    });
    const edge = {
        type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [2, 3], [8, 3], [10, 0]] },
        properties: { id: 'seg_AB', from: 'A', to: 'B', lines: [{ id: 'R1', label: 'R1', color: '#0d6efd' }] },
    };
    const gj = { type: 'FeatureCollection', features: [pt('A', 0, 0), pt('B', 10, 0), edge] };
    const built = buildEditorGeometry(gj, emptyGeometryEdits());
    const edits = emptyGeometryEdits();
    const middle = 'gw:seg_AB:v2';
    assert.ok(deleteGeometryVertex(edits, built.edgeMeta.seg_AB, 'seg_AB', 2, middle), 'middle vertex is removed');
    const after = buildEditorGeometry(gj, edits);
    assert.deepEqual(edits.edges.seg_AB.coords, [[0, 0], [2, 3], [10, 0]], 'remaining vertex and stops join directly');
    const line = after.geojson.features.find((f) => f.geometry.type === 'LineString' && f.properties.editorSegmentIndex === 1);
    assert.deepEqual(line.geometry.coordinates, [[2, 3], [10, 0]], 'second segment rebuilds from the remaining waypoint to the stop');
    assert.deepEqual(routeConnectivityIssues(gj, edits), [], 'route stays connected after the rebuild');

    assert.ok(edits.edges.seg_AB.coords.length === 3, 'removing original vertices keeps a real override, not an empty one');
    const flatGj = { type: 'FeatureCollection', features: [pt('A', 0, 0), pt('B', 10, 0), { ...edge, geometry: { type: 'LineString', coordinates: [[0, 0], [10, 0]] } }] };
    const flatBuilt = buildEditorGeometry(flatGj, emptyGeometryEdits());
    const flatEdits = emptyGeometryEdits();
    assert.ok(addGeometryWaypoint(flatEdits, flatBuilt.edgeMeta.seg_AB, 'seg_AB', 0, [5, 2], 'gw:add:end'), 'waypoint is added on the straight edge');
    assert.ok(deleteGeometryVertex(flatEdits, built.edgeMeta.seg_AB, 'seg_AB', 1, 'gw:add:end'), 'the added waypoint is deleted');
    assert.deepEqual(pruneGeometryEdits(flatGj, flatEdits).edges, {}, 'deleting an added waypoint leaves no empty line override');
});

check('scheme editor: label nudge offsets are sanitized and applied to labels only', () => {
    const clean = sanitizeMarkerEdits({ A: { dx: 8, labelDx: 10, labelDy: -6 } });
    assert.equal(clean.A.labelDx, 10, 'labelDx survives sanitizing');
    assert.equal(clean.A.labelDy, -6, 'labelDy survives sanitizing');
    const fakeNode = (tag, attrs = {}, classes = []) => ({
        tagName: tag,
        attrs: { ...attrs },
        classList: { contains: (name) => classes.includes(name) },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
    });
    const marker = fakeNode('circle', { 'data-stop-id': 'A', cx: '10', cy: '20' }, ['metro-stop']);
    const label = fakeNode('text', { 'data-stop-id': 'A', transform: 'rotate(30 10 20)' }, ['metro-label']);
    const root = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [marker];
            if (sel === 'text.scheme-label, text.metro-label') return [label];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(root, { A: { dx: 8, dy: 8, labelDx: 10, labelDy: -6 } });
    assert.equal(marker.getAttribute('cx'), '18', 'marker keeps its own offset');
    assert.equal(label.getAttribute('transform'), 'translate(18 2) rotate(30 10 20)', 'label gets stop offset plus its own nudge');
});

check('line styles: route and segment resolution, sanitizing, and outline layers', () => {
    const state = sanitizeLineStyleState({
        routeStyles: { r1: 'outline', r2: 'dashed', r3: 'bad', r4: 'full' },
        perSegment: { r1: true, r2: 'yes' },
        segmentStyles: { r1: { seg1: 'dashed', seg2: 'full', bad: 'nope' }, r2: { seg1: 'bad' }, '': { seg1: 'dashed' } },
        options: { outlineWidth: 99, markerOutlineWidth: 0, dashLength: -4, dashGap: 1000 },
    });
    assert.deepEqual(state.routeStyles, { r1: 'outline', r2: 'dashed' }, 'only dashed and outline route styles are kept');
    assert.deepEqual(state.perSegment, { r1: true }, 'only true per-segment toggles are kept');
    assert.deepEqual(state.segmentStyles, { r1: { seg1: 'dashed', seg2: 'full' } }, 'invalid segment styles and empty route maps are dropped');
    assert.deepEqual(state.options, { outlineWidth: 3, markerOutlineWidth: 0.2, dashLength: 2, dashGap: 24 }, 'style options clamp to safe ranges');
    assert.equal(lineStyleFor(state, 'r1', 'seg1'), 'dashed', 'a segment override wins when per-segment is on');
    assert.equal(lineStyleFor(state, 'r1', 'other'), 'outline', 'other segments keep the route style');
    assert.equal(lineStyleFor({ ...state, perSegment: {} }, 'r1', 'seg1'), 'outline', 'turning per-segment off restores the route style');
    assert.equal(routeStyleFor(state, 'r1'), 'outline', 'markers read the route-level style');
    assert.equal(routeStyleFor(state, 'r2'), 'dashed');
    const outline = lineLayers('outline', '#e03131', 4, { outlineWidth: 1.5, markerOutlineWidth: 0.8, dashLength: 8, dashGap: 6 });
    assert.equal(outline.length, 2, 'outline draws two layers');
    assert.equal(outline[0].width, 4, 'outer colored layer keeps the route width');
    assert.equal(outline[0].color, '#e03131');
    assert.equal(outline[1].color, '#ffffff');
    assert.equal(outline[1].width, 1, 'white inner layer is narrowed by the outline width on both sides');
    assert.equal(outline[1].inner, true);
    const dashed = lineLayers('dashed', '#1971c2', 4, { dashLength: 7, dashGap: 3 });
    assert.equal(dashed.length, 1, 'dashed draws one line');
    assert.equal(dashed[0].dashArray, '7 3');
    assert.equal(dashed[0].linecap, 'butt');
    assert.deepEqual(outlineWidths(7, 1.5), { outer: 7, inner: 4 }, 'active route outline scales with its wider line');
    assert.equal(segmentKey('B', 'A'), segmentKey('A', 'B'), 'segment keys are undirected');
});

check('geographic: route styles draw dashed and outline lines and per-segment overrides split paths', () => {
    const ctx = {
        stopsById: {
            A: { name: 'Alpha', lat: 54.7400, lon: 55.9600 },
            B: { name: 'Beta', lat: 54.7410, lon: 55.9610 },
            C: { name: 'Gamma', lat: 54.7420, lon: 55.9620 },
        },
        placeOfStop: {},
    };
    const entry = {
        key: 'op||r1', name: 'r1', color: '#e03131', refs: [{ id: 'A' }, { id: 'B' }, { id: 'C' }], links: [],
        startIds: new Set(), endIds: new Set(), reliefIds: new Set(), restIds: new Set(),
    };
    const routesOf = (svg) => (svg.match(/<g id="routes">([\s\S]*?)<\/g>/) || [])[1] || '';
    const dashed = buildGeographic([entry], ctx, { routeStyles: { 'op||r1': 'dashed' }, dashLength: 10, dashGap: 4 });
    const dRoutes = routesOf(dashed.svg);
    assert.equal((dRoutes.match(/<path /g) || []).length, 1, 'dashed route keeps one path');
    assert.ok(dRoutes.includes('stroke-dasharray="10 4"'), 'dashed path carries dash length and gap');

    const outline = buildGeographic([entry], ctx, { routeStyles: { 'op||r1': 'outline' }, outlineWidth: 1.5 });
    const oRoutes = routesOf(outline.svg);
    assert.equal((oRoutes.match(/<path /g) || []).length, 2, 'outline route draws two paths');
    assert.ok(oRoutes.includes('stroke="#e03131"'), 'outer path is route color');
    assert.ok(oRoutes.includes('stroke="#ffffff"'), 'inner path is white');
    assert.ok(oRoutes.includes('stroke-width="3.2"'), 'outer path keeps the geographic line width');
    assert.ok(oRoutes.includes('stroke-width="0.4"'), 'inner path keeps a visible minimum width');
    const legend = (outline.svg.match(/<g id="legend">([\s\S]*?)<\/g>/) || [])[1] || '';
    assert.equal((legend.match(/<line /g) || []).length, 2, 'legend swatch shows both outline layers');

    const perSegOptions = {
        routeStyles: { 'op||r1': 'outline' }, perSegment: { 'op||r1': true },
        segmentStyles: { 'op||r1': { [segmentKey('A', 'B')]: 'dashed' } },
        dashLength: 6, dashGap: 3,
    };
    const split = routesOf(buildGeographic([entry], ctx, perSegOptions).svg);
    assert.equal((split.match(/<path /g) || []).length, 3, 'per-segment split draws one dashed path and two outline paths');
    assert.ok(split.includes('stroke-dasharray="6 3"'), 'the overridden segment is dashed');
    const off = routesOf(buildGeographic([entry], ctx, { ...perSegOptions, perSegment: {} }).svg);
    assert.equal((off.match(/<path /g) || []).length, 2, 'turning per-segment off draws the route style only');
    assert.ok(!off.includes('stroke-dasharray'), 'segment overrides are ignored while per-segment is off');
});

check('scheme editor: outline line moves its colored and white layers together with the stop', () => {
    const fakeNode = (tag, attrs = {}, classes = []) => ({
        tagName: tag,
        attrs: { ...attrs },
        classList: { contains: (name) => classes.includes(name) },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
    });
    const marker = fakeNode('circle', { 'data-stop-id': 'S', cx: '100', cy: '100', r: '2' }, ['metro-stop']);
    const outer = fakeNode('polyline', { points: '100,100 200,100', 'data-from': 'S', 'data-to': 'T' }, ['metro-edge']);
    const inner = fakeNode('polyline', { points: '100,100 200,100', 'data-from': 'S', 'data-to': 'T' }, ['metro-edge', 'metro-edge-inner']);
    const root = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [marker];
            if (sel === 'polyline.metro-edge') return [outer, inner];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(root, { S: { dx: 8, dy: -8 } });
    assert.equal(outer.getAttribute('points'), '108,92 200,100', 'outer colored line follows the moved stop');
    assert.equal(inner.getAttribute('points'), '108,92 200,100', 'white inner line follows the moved stop too');
});

check('line styles: editor work carries styles and options and sanitises them', () => {
    const payload = buildEditorWork({
        schemeKey: 'metro|routes', mode: 'metro', label: 'Metro',
        lineStyles: {
            routeStyles: { R1: 'outline', R2: 'bad' },
            perSegment: { R1: true },
            segmentStyles: { R1: { seg_A__B: 'dashed', seg_B__C: 'nope' } },
            options: { outlineWidth: 2, markerOutlineWidth: 0.5, dashLength: 12, dashGap: 7 },
        },
    });
    const parsed = parseEditorWork(JSON.parse(JSON.stringify(payload)));
    assert.deepEqual(parsed.edits.lineStyles.routeStyles, { R1: 'outline' }, 'route styles survive export and import');
    assert.deepEqual(parsed.edits.lineStyles.perSegment, { R1: true });
    assert.deepEqual(parsed.edits.lineStyles.segmentStyles, { R1: { seg_A__B: 'dashed' } });
    assert.deepEqual(parsed.edits.lineStyles.options, { outlineWidth: 2, markerOutlineWidth: 0.5, dashLength: 12, dashGap: 7 });
    const bad = parseEditorWork({
        format: 'scheme-editor-work', version: 1,
        edits: { lineStyles: { routeStyles: { R1: 'nope' }, options: { markerOutlineWidth: 5, dashLength: -1 } } },
    });
    assert.deepEqual(bad.edits.lineStyles.routeStyles, {}, 'unknown route styles are dropped on import');
    assert.equal(bad.edits.lineStyles.options.markerOutlineWidth, 1, 'import clamps marker outline to 1 px');
    assert.equal(bad.edits.lineStyles.options.dashLength, 2, 'import clamps dash length');
});

console.log(`\nschemes: ${passed} checks passed${process.exitCode ? ' (with failures above)' : ''}`);
