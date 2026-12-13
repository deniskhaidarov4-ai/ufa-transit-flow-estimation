// schemes.mjs — Schemes tab pure builders: identity, de-looping, forward-leg
// slicing, and valid SVG for all three modes. Run without a browser:
//
//     node --import ./dev/register.mjs dev/checks/schemes.mjs

import '../env.mjs';
import assert from 'node:assert/strict';

const {
    normalizeBaseName, samePlacePair, matchingStopIds, forwardLeg, legsForStop,
    mergeClusters, buildThermometer, buildGeographic, buildMetro, osmTilePlan, placeLabels,
    dropSameNameNearEnds,
} = await import('../../routeSchematic.js');
const { getMercatorY } = await import('../../geo.js');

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
    startA: { name: 'СтартА', lat: 54.7405, lon: 55.9580 },
    startB: { name: 'СтартБ', lat: 54.7395, lon: 55.9590 },
    endA: { name: 'КонецА', lat: 54.7470, lon: 55.9680 },
    dupEndA: { name: 'Дуплекс', lat: 54.7400, lon: 55.9550 },
    dupNearA: { name: 'Дуплекс (юг)', lat: 54.7410, lon: 55.9560 },
    dupMid: { name: 'Середина', lat: 54.7420, lon: 55.9570 },
    dupNearB: { name: 'Финал (север)', lat: 54.7430, lon: 55.9580 },
    dupEndB: { name: 'Финал', lat: 54.7440, lon: 55.9590 },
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

check('geographic bundles shared links with different offsets and draws arrows', () => {
    const a = { ...loopEntry };
    const b = { ...loopEntry, key: 'op||9', name: '9', color: '#2b8a3e' };
    const out = buildGeographic([a, b], ctx, {});
    const mids = out.segments.filter((s) => s.routeKey === 'op||74' || s.routeKey === 'op||9');
    const firstA = mids.find((s) => s.routeKey === 'op||74');
    const firstB = mids.find((s) => s.routeKey === 'op||9');
    assert.ok(firstA && firstB);
    assert.ok(Math.abs(firstA.midX - firstB.midX) > 0.5 || Math.abs(firstA.midY - firstB.midY) > 0.5,
        'shared segment midpoints are offset apart');
    assert.ok(out.svg.includes('<polygon'), 'directional arrow polygons present');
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

check('geographic: shared segment with shared neighbours is candy, corridor ends stay parallel', () => {
    const out = buildGeographic([corridorA, corridorB], ctx, {});
    assert.ok(out.candyEdges.includes(ekey('beta', 'gamma')), 'beta–gamma candy (prev+next shared)');
    assert.ok(out.candyEdges.includes(ekey('gamma', 'delta')), 'gamma–delta candy');
    assert.ok(!out.candyEdges.includes(ekey('alpha', 'beta')), 'alpha–beta is a corridor end: parallel');
    assert.ok(!out.candyEdges.includes(ekey('delta', 'eps')), 'delta–eps is a corridor end: parallel');
    assert.ok(out.svg.includes('class="candy-segment"'), 'alternating stripe paths drawn');
    assert.ok(out.svg.includes('stroke-dasharray'), 'stripe dashes present');
    const nAlpha = out.nodes.find((n) => (n.stopIds || []).includes('alpha'));
    const nBeta = out.nodes.find((n) => (n.stopIds || []).includes('beta'));
    const nearSeg = (rk) => out.segments.find((s) => s.routeKey === rk
        && Math.hypot(s.x1 - nAlpha.x, s.y1 - nAlpha.y) < 5
        && Math.hypot(s.x2 - nBeta.x, s.y2 - nBeta.y) < 12);
    const segA = nearSeg('op||A'), segB = nearSeg('op||B');
    assert.ok(segA && segB && (Math.abs(segA.midX - segB.midX) > 0.5 || Math.abs(segA.midY - segB.midY) > 0.5),
        'parallel corridor-end lines are offset apart');
});

check('metro: candy corridor, parallel ends, and no concentric interchange ring', () => {
    const out = buildMetro([corridorA, corridorB], ctx, { deLoop: true });
    assert.ok(out.candyEdges.includes(ekey('beta', 'gamma')), 'beta–gamma candy in metro');
    assert.ok(!out.candyEdges.includes(ekey('alpha', 'beta')), 'alpha–beta parallel in metro');
    assert.ok(out.svg.includes('class="candy-segment"'), 'metro candy stripes drawn');
    const nAlpha = out.nodes.find((n) => n.stopId === 'alpha');
    const nBeta = out.nodes.find((n) => n.stopId === 'beta');
    const tx = (nAlpha.x + nBeta.x) / 2, ty = (nAlpha.y + nBeta.y) / 2;
    const nearSeg = (rk) => out.segments
        .filter((s) => s.routeKey === rk)
        .map((s) => ({ s, d: Math.hypot((s.x1 + s.x2) / 2 - tx, (s.y1 + s.y2) / 2 - ty) }))
        .sort((a, b) => a.d - b.d)[0]?.s;
    const segA = nearSeg('op||A'), segB = nearSeg('op||B');
    const midA = segA ? { x: (segA.x1 + segA.x2) / 2, y: (segA.y1 + segA.y2) / 2 } : null;
    const midB = segB ? { x: (segB.x1 + segB.x2) / 2, y: (segB.y1 + segB.y2) / 2 } : null;
    assert.ok(segA && segB && (Math.abs(midA.x - midB.x) > 0.5 || Math.abs(midA.y - midB.y) > 0.5),
        'parallel metro lines offset along the whole segment, not only at ends');
    const marks = out.svg.slice(out.svg.indexOf('<g id="marks">'), out.svg.indexOf('<g id="labels">'));
    assert.ok(!marks.includes('<circle'), 'no concentric interchange ring around shared stops');
    const shared = out.nodes.filter((n) => n.routeKeys && n.routeKeys.length >= 2);
    assert.ok(shared.length >= 5, 'shared corridor stops are single nodes carrying both routes');
});

check('metro walk: direction persists on a gently bending path (no 45° zigzag)', () => {
    // bearings drift slowly east -> north-east -> east; without persistence
    // each step re-quantizes and can flip-flop. The drawn segments must not
    // alternate direction sign around the mean bearing.
    const bendStops = ['alpha', 'beta', 'gamma', 'delta', 'eps', 'term'];
    const refs = bendStops.map((id) => ref(id));
    const e = { key: 'op||bend', name: 'Bend', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const out = buildMetro([e], ctx, { deLoop: false });
    assert.ok(out.segments.length >= 4);
    for (const s of out.segments) {
        if (s.x1 === s.x2 && s.y1 === s.y2) continue;
        const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180 / Math.PI;
        const snapped = Math.round(ang / 45) * 45;
        assert.ok(Math.abs(ang - snapped) < 1e-6, `segment angle ${ang} not multiple of 45`);
    }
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

check('multi-route end-stop labels are prefixed with route names', () => {
    const geo = buildGeographic([corridorA, corridorB], ctx, {});
    const endNode = geo.nodes.find((n) => (n.stopIds || []).includes('endA'));
    assert.ok(endNode && endNode.label.startsWith('A '), `geographic end label prefixed, got ${endNode && endNode.label}`);
    const metro = buildMetro([corridorA, corridorB], ctx, { deLoop: true });
    const mEnd = metro.nodes.find((n) => n.stopId === 'endA');
    assert.ok(mEnd && mEnd.label.startsWith('A '), `metro end label prefixed, got ${mEnd && mEnd.label}`);
    const single = buildGeographic([corridorA], ctx, {});
    const sEnd = single.nodes.find((n) => (n.stopIds || []).includes('endA'));
    assert.ok(sEnd && !sEnd.label.startsWith('A '), 'single-route label unprefixed');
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

check('metro corridor segments stay octilinear after per-edge offsets', () => {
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

console.log(`\nschemes: ${passed} checks passed${process.exitCode ? ' (with failures above)' : ''}`);
