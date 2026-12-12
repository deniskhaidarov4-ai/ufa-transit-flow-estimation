// schemes.mjs — Schemes tab pure builders: identity, de-looping, forward-leg
// slicing, and valid SVG for all three modes. Run without a browser:
//
//     node --import ./dev/register.mjs dev/checks/schemes.mjs

import '../env.mjs';
import assert from 'node:assert/strict';

const {
    normalizeBaseName, samePlacePair, matchingStopIds, forwardLeg, legsForStop,
    mergeClusters, buildThermometer, buildGeographic, buildMetro, osmTilePlan, placeLabels,
} = await import('../../routeSchematic.js');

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
    // focal alpha at index 0: passes beta, betaOpp(same place as beta not alpha) ... alpha again at end
    const leg = forwardLeg(noEnd, 8, ctx); // betaOpp focal, next alpha is not its place; route ends
    assert.equal(leg.endReason, 'routeEnd');
    const leg2 = forwardLeg(noEnd, 0, ctx);
    assert.equal(leg2.refs[leg2.refs.length - 1].id, 'alpha');
    assert.equal(leg2.endReason, 'returnPlace');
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

console.log(`\nschemes: ${passed} checks passed${process.exitCode ? ' (with failures above)' : ''}`);
