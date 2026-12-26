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
const { colorContrastRatio, readableTextColor } = await import('../../schemeStyles.js');
const { snapMarkerDelta, schemeEditsKey, sanitizeMarkerEdits, sanitizeEditorWorkEdits, stopsBetweenMarkers, moveMarkerSlot, applyEditsToSvg, buildEditorWork, parseEditorWork, syncCapsuleShapes, capsuleRotationSnap, sanitizeTransferLinks, transferLinkKey, transferLinkClickAction, transferLinkLayers, renderTransferLinks, sanitizeDirectionArrows, directionArrowKey, renderDirectionArrows, sanitizeRoutePills, routePillShapeForMode, routePillOutline, routePillSize, routePillPointAtFraction, routePillFractionFromNearest, routePillFromEdgeHit, renderRoutePills, sanitizeEndStopPills, sanitizeEndStopLists, renderEndStopLists, endStopRouteIds, sanitizeSheetExtras, sheetExtrasState, renderSheetExtras, sheetOverflowElements, editorOctilinearPlan, installEditorGrid, captureDragGuides, updateDragGuideAngles, shiftStopLive, stampChangesNewestFirst, normalizeRouteColor, routeColorEditsAfter, metroRoutesKeyFor, recolorMetroGeojson, sheetWidthOf, offsetPxFromShare, offsetShareFromPx } = await import('../../schemeEditor.js');
const { capsuleMarkerGrid, capsuleConnectedCells } = await import('../../routeOrder.js');
const {
    buildChainGraph, findChainPath, defaultChainBorders, chainKeyOf, chainRoutes,
    nodeBaseOrder, mergeNodeOrder, applyNodeOrdersToGeojson, migrateChainOrdersToNodeOrders,
} = await import('../../routeOrder.js');
const {
    emptyGeometryEdits, sanitizeGeometryEdits, buildEditorGeometry,
    addGeometryWaypoint, deleteGeometryVertex, canRemoveWaypoint, snapGeometryPoint, waypointIdsBetweenStops,
    beginGeometryEdgeMove, updateGeometryEdgeMove, routeConnectivityIssues, pruneGeometryEdits,
    alignmentTargets, snapAxisAlignment, snapLineAlignment, snapRelativeAngle, angleBetweenRays,
    equalizeStopsAlongLine,
    segmentAngleFromHorizontalDeg,
    snapOctilinearPositions, graphOctilinearDeviation, capsuleSpacingFactor, roundedRectUnionPath,
    autoPlaceRouteStops,
} = await import('../../schemeGeometry.js');
const {
    sanitizeLineStyleState, lineStyleFor, routeStyleFor, lineLayers, outlineWidths, haloWidths, segmentKey, usesOutlineMarkerStyle, DEFAULT_LINE_STYLE_OPTIONS,
} = await import('../../schemeStyles.js');
const { hashString } = await import('../../hash.js');
const {
    routeUidOf, newRouteUid, normalizeRouteUids, normalizeSchemeLibrary, mergeEditorWorkEdits, editorWorkOverride, newSchemeId,
    routeRefFor, addSchemeRouteRef, refreshSchemeRouteRefs,
    anchorFromMetroGeojson, anchorAddRoute, anchorRemoveRoute, anchorPlaceStop, metroGeojsonFromAnchor,
} = await import('../../schemeLibrary.js');
const { state } = await import('../../state.js');
await import('../../routes.js');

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
    gcFar: { name: 'Госцирк (в центр)', lat: 54.7520, lon: 55.9600 },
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

check('de-loop guard: same base name within 300 m merges, over 1 km apart does not', () => {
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
});

check('valid <svg> for thermometer and geographic modes, editable text, no NaN/undefined', () => {
    const entries = [loopEntry];
    const slices = legsForStop(entries, 'beta', ctx);
    const withSlices = [{ ...loopEntry, slices: slices.map((x) => x.leg) }];
    const outs = [
        buildThermometer(loopEntry, ctx, {}),
        buildGeographic(entries, ctx, {}),
        buildGeographic(withSlices, ctx, { hubStopId: 'beta' }),
    ];
    for (const [i, o] of outs.entries()) {
        assert.ok(o.svg.startsWith('<svg'), `mode ${i} opens with <svg`);
        assert.ok(o.svg.trimEnd().endsWith('</svg>'), `mode ${i} closes`);
        assert.ok(o.svg.includes('<text'), `mode ${i} has editable text`);
        assert.ok(!/NaN|undefined|>null</.test(o.svg), `mode ${i} has no junk values`);
        assert.ok(o.bounds.width > 0 && o.bounds.height > 0);
    }
});

check('buildMetro returns a safe placeholder for the Schemes tab fallback', () => {
    const slices = legsForStop([loopEntry], 'beta', ctx);
    const withSlices = [{ ...loopEntry, slices: slices.map((x) => x.leg) }];
    for (const out of [
        buildMetro([loopEntry], ctx, { deLoop: true }),
        buildMetro(withSlices, ctx, { hubStopId: 'beta' }),
    ]) {
        assert.ok(out.svg.startsWith('<svg') && out.svg.trimEnd().endsWith('</svg>'));
        assert.ok(!/NaN|undefined|>null</.test(out.svg));
        assert.ok(out.bounds.width > 0 && out.bounds.height > 0);
        assert.deepEqual(out.nodes, []);
        assert.deepEqual(out.segments, []);
        assert.deepEqual(out.candyEdges, []);
        assert.deepEqual(out.placements, []);
        assert.equal(out.hub, null);
        assert.equal(out.hubRaw, null);
    }
});

check('thermometer shows segment minutes/km and S/E/R badges only when set', () => {
    const out = buildThermometer(loopEntry, ctx, {});
    assert.ok(out.svg.includes('4′'), 'second link minutes');
    assert.ok(out.svg.includes('>S<') && out.svg.includes('>E<') && out.svg.includes('>R<'));
    const noBadges = buildThermometer(loopEntry, ctx, { showBadges: { se: false, relief: false } });
    assert.ok(!noBadges.svg.includes('>S<'));
    const noSegLabels = buildThermometer(loopEntry, ctx, { showSegmentLabels: false });
    assert.ok(!noSegLabels.svg.includes('class="segment-label"'), 'switching segment labels off hides duration and length');
    assert.ok(!noSegLabels.svg.includes('4′'), 'duration text is gone when segment labels are off');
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
});

check('glyphs: end stops are squares, direction-only stops triangles, paired stops circles', () => {
    const th = buildThermometer(loopEntry, ctx, {});
    const byId = (id) => th.nodes.find((n) => n.stopId === id);
    assert.equal(byId('gamma').oneWay, true, 'gamma served once in the loop sequence');
    assert.equal(byId('beta').oneWay, false, 'beta place also served on the return half (betaOpp)');
    assert.equal(byId('alpha').oneWay, false, 'alpha is both first and last stop');
    assert.ok(th.svg.includes('class="stop-end"'), 'end-stop square glyph present (term)');
    assert.ok(th.svg.includes('class="stop-oneway"'), 'one-way triangle glyph present (gamma)');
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
    // Global label controls (Build tab): angle around marker and nudge apply to every stop.
    const basePos = placeLabels(
        [{ key: 'beta', stopId: 'beta', label: 'Бета', x: 100, y: 100, radius: 5 }],
        { fontSize: 13, labelRotation: 0 },
    )[0];
    const nudged = placeLabels(
        [{ key: 'beta', stopId: 'beta', label: 'Бета', x: 100, y: 100, radius: 5 }],
        { fontSize: 13, labelRotation: 0, labelDx: 12, labelDy: -8 },
    )[0];
    assert.equal(nudged.x, basePos.x + 12, 'global label nudge X moves labels for all stops');
    assert.equal(nudged.y, basePos.y - 8, 'global label nudge Y moves labels for all stops');
    const angled = placeLabels(
        [{ key: 'beta', stopId: 'beta', label: 'Бета', x: 100, y: 100, radius: 5 }],
        { fontSize: 13, labelRotation: 0, labelAngle: 90 },
    )[0];
    assert.equal(angled.labelRotation, 90, 'global label angle is recorded');
    assert.ok(angled.y > basePos.y + 10, '90° places the label below the marker');
    assert.ok(Math.abs(angled.x - 100) < 1e-6, '90° keeps the label centred under the marker');
});

check('label rotation: marker angle and text rotation are independent', () => {
    const node = { key: 'alpha', stopId: 'alpha', label: 'Альфа', x: 100, y: 100, radius: 5 };
    const right = placeLabels([node], {
        fontSize: 13, labelRotation: 0,
        manual: { alpha: { labelRotation: 0, rotation: 45 } },
    })[0];
    assert.equal(right.rotation, 45, 'text rotation stays 45°');
    assert.equal(right.labelRotation, 0, 'label angle is recorded separately');
    assert.ok(right.x > 110, '0° puts the label to the right of the marker');
    assert.ok(Math.abs(right.y - (100 + 13 * 0.35)) < 1e-6, 'right-side label keeps its vertical baseline');

    const below = placeLabels([node], {
        fontSize: 13, labelRotation: 0,
        manual: { alpha: { labelRotation: 90, rotation: 45 } },
    })[0];
    assert.equal(below.rotation, 45, 'changing the marker angle does not change text rotation');
    assert.ok(Math.abs(below.x - 100) < 1e-6, '90° puts the label centered below the marker');
    assert.ok(below.y > 115, '90° moves the label below the marker');

    const left = placeLabels([node], { fontSize: 13, manual: { alpha: { labelRotation: 180 } } })[0];
    assert.ok(left.x < 90, '180° puts the label to the left of the marker');
    const above = placeLabels([node], { fontSize: 13, manual: { alpha: { labelRotation: 270 } } })[0];
    assert.ok(above.y < 90, '270° puts the label above the marker');

    const geo = buildGeographic([loopEntry], ctx, { labelRotation: 0, manual: { alpha: { labelRotation: 90, rotation: 45 } } });
    assert.ok(geo.svg.includes('rotate(45 '), 'SVG text uses the text rotation');
    assert.ok(!geo.svg.includes('rotate(90 '), 'SVG text does not use the marker angle');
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

check('same stripped name next to an end stop drops the neighbour (thermometer and geographic)', () => {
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
});

check('route pills carry full route names (258п, 57а ≠ 57)', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const r1 = [ref('alpha'), ref('beta'), ref('gamma')];
    const out = buildGeographic([mk('258п', 'op||258п', r1), mk('57а', 'op||57а', r1), mk('57', 'op||57', r1)], ctx, {});
    assert.ok(out.svg.includes('>258п<'), 'geographic pill keeps the suffix letter');
    assert.ok(out.svg.includes('>57а<') && out.svg.includes('>57<'), '57 and 57а both spelled out in geographic');
});

check('multi-route end stops carry route pills beside the name, not a number in it', () => {
    const geo = buildGeographic([corridorA, corridorB], ctx, {});
    const endNode = geo.nodes.find((n) => (n.stopIds || []).includes('endA'));
    assert.ok(endNode && endNode.label === 'КонецА', `geographic end label is just the name, got ${endNode && endNode.label}`);
    const gPl = geo.placements.find((p) => p.key === endNode.key);
    assert.ok(gPl && gPl.pillSvg && gPl.pillSvg.includes('>A<'), 'geographic end stop draws the route pill');
    assert.ok(geo.svg.includes('class="route-pills"'), 'pill group in the geographic svg');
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

check('interchange ring only when the shared node has no shared segment', () => {
    const mk = (name, key, refs) => ({ key, name, color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() });
    const a = mk('1', 'op||x1', [ref('alpha'), ref('beta'), ref('gamma')]);
    const b = mk('2', 'op||x2', [ref('delta'), ref('beta'), ref('eps')]);
    const geo = buildGeographic([a, b], ctx, {});
    const gmarks = geo.svg.slice(geo.svg.indexOf('<g id="marks">'), geo.svg.indexOf('<g id="labels">'));
    assert.ok(gmarks.includes('<circle'), 'geographic crossing keeps its ring');
});

check('ring routes close under their glyph (geographic)', () => {
    const refs = [ref('alpha'), ref('beta'), ref('gamma'), ref('alpha')];
    const e = { key: 'op||R', name: 'R', color: '#111', refs, links: linksOf(refs), startIds: new Set(), endIds: new Set(), reliefIds: new Set() };
    const firstPathEnds = (svg) => {
        const m = svg.match(/<path d="([^"]+)"/);
        assert.ok(m, 'route path present');
        const coords = [...m[1].matchAll(/([\d.]+),([\d.]+)/g)].map((x) => `${x[1]},${x[2]}`);
        return coords[0] === coords[coords.length - 1];
    };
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

check('scheme editor: marker offsets are a share of the sheet width and scale with the sheet', () => {
    const a2 = buildGeographic([loopEntry], ctx, { sheetSize: 'A2', sheetOrientation: 'landscape' });
    const a4 = buildGeographic([loopEntry], ctx, { sheetSize: 'A4', sheetOrientation: 'landscape' });
    assert.ok(a2.bounds.width > a4.bounds.width, 'A2 is wider than A4');
    assert.ok(Math.abs(a2.bounds.width / a4.bounds.width - 2) < 0.01,
        `A2 and A4 widths must be in a 2:1 ratio, got ${a2.bounds.width} and ${a4.bounds.width}`);
    const makeRoot = (width, height) => {
        const marker = {
            tagName: 'circle',
            attrs: { 'data-stop-id': 'S', cx: '100', cy: '100', r: '2' },
            classList: { contains: (name) => name === 'metro-stop' },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); },
        };
        const root = {
            getAttribute(k) {
                if (k === 'viewBox') return `0 0 ${width} ${height}`;
                if (k === 'width') return String(width);
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.scheme-stop, .metro-stop') return [marker];
                if (sel === 'polyline.metro-edge') return [];
                return [];
            },
            querySelector() { return null; },
        };
        return { root, marker };
    };
    const rootA2 = makeRoot(a2.bounds.width, a2.bounds.height);
    const rootA4 = makeRoot(a4.bounds.width, a4.bounds.height);
    assert.equal(sheetWidthOf(rootA2.root), a2.bounds.width, 'sheet width comes from the A2 root');
    assert.equal(sheetWidthOf(rootA4.root), a4.bounds.width, 'sheet width comes from the A4 root');
    const share = 0.01;
    assert.ok(Math.abs(offsetPxFromShare(share, a2.bounds.width) - 0.01 * a2.bounds.width) < 1e-9);
    assert.ok(Math.abs(offsetPxFromShare(share, a4.bounds.width) - 0.01 * a4.bounds.width) < 1e-9);
    assert.ok(Math.abs(offsetShareFromPx(offsetPxFromShare(share, a2.bounds.width), a2.bounds.width) - share) < 1e-6,
        'px and share convert back to the same value');
    const edits = { S: { dx: share, dy: -0.02 } };
    applyEditsToSvg(rootA2.root, edits);
    applyEditsToSvg(rootA4.root, edits);
    const dxA2 = Number(rootA2.marker.getAttribute('cx')) - 100;
    const dyA2 = Number(rootA2.marker.getAttribute('cy')) - 100;
    const dxA4 = Number(rootA4.marker.getAttribute('cx')) - 100;
    const dyA4 = Number(rootA4.marker.getAttribute('cy')) - 100;
    assert.ok(Math.abs(dxA2 - 0.01 * a2.bounds.width) < 0.01, `A2 x offset ${dxA2}`);
    assert.ok(Math.abs(dxA4 - 0.01 * a4.bounds.width) < 0.01, `A4 x offset ${dxA4}`);
    assert.ok(Math.abs(dyA2 + 0.02 * a2.bounds.width) < 0.01, `A2 y offset ${dyA2}`);
    assert.ok(Math.abs(dyA4 + 0.02 * a4.bounds.width) < 0.01, `A4 y offset ${dyA4}`);
    assert.ok(Math.abs(dxA4 / dxA2 - 0.5) < 0.01, 'the same share gives half the offset at A4');
    assert.ok(Math.abs(dyA4 / dyA2 - 0.5) < 0.01, 'the y offset uses the same sheet width ratio');
    // A zoomed editor can change viewBox without changing the sheet. The
    // data-sheet-width attribute and the explicit option keep the share exact.
    const zoomed = makeRoot(a2.bounds.width, a2.bounds.height);
    const zoomedRoot = {
        getAttribute(k) {
            if (k === 'data-sheet-width') return String(a4.bounds.width);
            return zoomed.root.getAttribute(k);
        },
        querySelectorAll: zoomed.root.querySelectorAll,
        querySelector: zoomed.root.querySelector,
    };
    assert.equal(sheetWidthOf(zoomedRoot), a4.bounds.width, 'data-sheet-width wins over a zoomed viewBox');
    applyEditsToSvg(zoomedRoot, edits);
    assert.ok(Math.abs(Number(zoomed.marker.getAttribute('cx')) - 100 - 0.01 * a4.bounds.width) < 0.01,
        'render uses data-sheet-width when viewBox is zoomed');
    const explicit = makeRoot(a2.bounds.width, a2.bounds.height);
    applyEditsToSvg(explicit.root, edits, { sheetWidth: a4.bounds.width });
    assert.ok(Math.abs(Number(explicit.marker.getAttribute('cx')) - 100 - 0.01 * a4.bounds.width) < 0.01,
        'explicit sheetWidth option overrides the root dimensions');
    return 'stored share times sheet width: A2 and A4 offsets are 2:1';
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
        f: { markerRows: 2.6 },
        g: { markerRows: 1 },
        h: { markerRows: 99 },
    });
    assert.deepEqual(clean.a, { dx: 8, dy: -4, shape: 'square', rotation: 45 });
    assert.equal(clean.b, undefined, 'invalid-only entries are dropped');
    assert.equal(clean.c, undefined);
    assert.deepEqual(clean.d, { rotation: 0 }, 'an explicit zero rotation override is kept');
    assert.deepEqual(clean.e, { markerSlots: { R1: 2 }, markerRotations: { R1: 45, R4: 270 }, markerShapes: { R1: 'triangle', R3: 'dot' } }, 'marker slots keep finite integer routes only, route rotations normalise and route shapes keep valid shapes');
    assert.deepEqual(clean.f, { markerRows: 3 }, 'capsule marker rows round and keep values above one');
    assert.equal(clean.g, undefined, 'one row is the default and is not stored');
    assert.deepEqual(clean.h, { markerRows: 8 }, 'capsule marker rows clamp to 8');
    const oneRow = capsuleMarkerGrid(5, 1);
    assert.equal(oneRow.rows, 1, 'five markers in one row');
    assert.equal(oneRow.cols, 5, 'one column per marker');
    assert.deepEqual(oneRow.rowCounts, [5], 'one row of five slots');
    assert.equal(oneRow.positions.length, 5, 'one row has one cell per marker');
    assert.deepEqual(oneRow.positions.map((p) => [p.x, p.y]), [[-2, 0], [-1, 0], [0, 0], [1, 0], [2, 0]], 'one row is centred on the stop axis');
    const twoRows = capsuleMarkerGrid(5, 2);
    assert.equal(twoRows.rows, 2, 'five markers in two rows');
    assert.equal(twoRows.cols, 5, 'columns stay one per marker');
    assert.equal(twoRows.capacity, 10, 'two rows of five make a 2x5 grid');
    assert.deepEqual(twoRows.rowCounts, [5, 5], 'both rows keep all five columns');
    assert.equal(twoRows.positions.length, 10, 'a 2x5 grid has ten cells');
    assert.deepEqual(twoRows.positions.slice(0, 5).map((p) => [p.x, p.y]), [[-2, 0], [-1, 0], [0, 0], [1, 0], [2, 0]], 'the first five slots stay on row 0');
    assert.deepEqual(twoRows.positions.slice(5).map((p) => [p.x, p.y]), [[-2, 1], [-1, 1], [0, 1], [1, 1], [2, 1]], 'extra rows add empty cells below');
    assert.deepEqual(capsuleMarkerGrid(4, 4).rowCounts, [4, 4, 4, 4], 'four markers in four rows make a 4x4 grid');
    assert.equal(capsuleMarkerGrid(1, 3).rows, 3, 'the row setting still defines the grid rows');
    const componentsOf = (cells) => {
        const keys = new Set(cells.map((c) => `${c.row},${c.col}`));
        const seen = new Set();
        let count = 0;
        for (const key of keys) {
            if (seen.has(key)) continue;
            count++;
            const stack = [key];
            seen.add(key);
            while (stack.length) {
                const [r, c] = stack.pop().split(',').map(Number);
                for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                    const next = `${r + dr},${c + dc}`;
                    if (keys.has(next) && !seen.has(next)) { seen.add(next); stack.push(next); }
                }
            }
        }
        return count;
    };
    const hBars = capsuleConnectedCells([
        { row: 0, col: 0 }, { row: 1, col: 0 }, { row: 2, col: 0 },
        { row: 0, col: 2 }, { row: 1, col: 2 }, { row: 2, col: 2 },
    ]);
    assert.equal(componentsOf(hBars), 1, 'H-like marker bars join into one capsule body');
    assert.equal(hBars.length, 7, 'one empty middle cell bridges the H bars');
    assert.ok(hBars.some((c) => c.row === 1 && c.col === 1), 'the bridge sits on the middle row between the bars');
    assert.ok(hBars.some((c) => c.row === 0 && c.col === 0) && hBars.some((c) => c.row === 2 && c.col === 2), 'placed marker cells stay in the body');
    const diagonal = capsuleConnectedCells([{ row: 0, col: 0 }, { row: 2, col: 2 }]);
    assert.equal(componentsOf(diagonal), 1, 'diagonally separated markers join into one body');
    assert.equal(diagonal.length, 5, 'a two-step diagonal gets three white bridge cells');
    assert.deepEqual(capsuleConnectedCells([]), [], 'an empty grid has no body cells');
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
        manual: { A: { side: 'left', rotation: 405, labelRotation: 450, hiddenLabel: true, junk: 'x' } },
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
    assert.deepEqual(parsed.edits.manual, { A: { side: 'left', rotation: 45, labelRotation: 90, hiddenLabel: true } });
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

check('scheme editor: multi-row capsule outline keeps inter-row steps straight', () => {
    const rects = [
        { x: 0, y: 0, width: 30, height: 10 },
        { x: 20, y: 9, width: 10, height: 10 },
    ];
    const d = roundedRectUnionPath(rects, 5);
    const arcs = d.match(/A/g) || [];
    assert.equal(arcs.length, 5, `expected 5 outer rounded corners, got ${arcs.length}`);
    assert.ok(d.startsWith('M0 5A5 5 0 0 1 5 0'), 'top-left outer corner is rounded');
    assert.ok(d.includes('L25 0A5 5 0 0 1 30 5'), 'top edge stays straight into the rounded right corner');
    assert.ok(d.includes('L20 10L5 10'), 'inner step between rows stays straight into a sharp concave corner');
    assert.ok(!d.includes('A5 5 0 0 1 20 10'), 'concave inter-row corner must not be rounded');
    const square = roundedRectUnionPath(rects, 2.2);
    assert.equal((square.match(/A/g) || []).length, 5, 'square-ended capsule keeps all outer corners with the small radius');
    assert.ok(square.includes('A2.2 2.2'), 'small corner radius is applied');

    // Near-equal float edges must not open a hairline slit that splits H-like
    // row runs into separate loops, and every outer corner keeps one circular
    // radius so the capsule ends do not turn into ellipses.
    const nearRects = [
        { x: -32.813, y: -5.1, width: 10.2, height: 10.2 },
        { x: -14.338, y: -5.1, width: 10.2, height: 10.2 },
        { x: -32.813, y: 4.138, width: 28.675, height: 10.2 },
        { x: -32.813, y: 13.375, width: 10.2, height: 10.2 },
        { x: -14.338, y: 13.375, width: 10.2, height: 10.2 },
    ];
    const joined = roundedRectUnionPath(nearRects, 20);
    assert.equal((joined.match(/M/g) || []).length, 1, 'near-equal row edges stay one connected outline');
    const joinedArcs = [...joined.matchAll(/A([\d.]+) ([\d.]+)/g)].map((m) => [m[1], m[2]]);
    assert.ok(joinedArcs.length >= 8, 'H-like body keeps an arc on every outer corner');
    assert.ok(joinedArcs.every(([rx, ry]) => rx === ry), 'every capsule corner arc is circular');
    assert.equal(new Set(joinedArcs.map(([rx]) => rx)).size, 1, 'all outer corners share one radius');

    // A ring of markers encloses empty cells. The capsule draws one outer
    // outline only; the enclosed cells stay white with no inner black lines.
    const ring = roundedRectUnionPath([
        { x: -5.1, y: -5.1, width: 26.2, height: 10.2 },
        { x: -5.1, y: 2.9, width: 10.2, height: 10.2 },
        { x: 10.9, y: 2.9, width: 10.2, height: 10.2 },
        { x: -5.1, y: 10.9, width: 26.2, height: 10.2 },
    ], 5.1);
    assert.equal((ring.match(/M/g) || []).length, 1, 'enclosed empty cells add no inner outline');
    assert.ok(!ring.includes('M10.9'), 'the hole outline is left out of the capsule path');
    assert.ok((ring.match(/A5.1 5.1/g) || []).length === 4, 'the ring keeps its four circular outer corners');
});

check('scheme editor: tilted capsules spread their markers and pill by the trig factor', () => {
    assert.equal(capsuleSpacingFactor(0), 1, 'horizontal axis keeps spacing');
    assert.equal(capsuleSpacingFactor(90), 1, 'vertical axis keeps spacing');
    assert.ok(Math.abs(capsuleSpacingFactor(45) - Math.SQRT2) < 1e-9, '45° axis grows spacing by sqrt(2)');
    assert.ok(Math.abs(capsuleSpacingFactor(135) - Math.SQRT2) < 1e-9, '135° axis grows spacing by sqrt(2)');

    const fakeNode = (tag, attrs = {}, classes = []) => ({
        tagName: tag,
        attrs: { ...attrs },
        classList: { contains: (name) => classes.includes(name) },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
    });
    const group = fakeNode('g', { 'data-stop-id': 'S', transform: 'translate(100 100) rotate(90)', 'data-slot-axis': '90', 'data-slot-spacing': '8', 'data-slot-base-spacing': '8' }, ['metro-stop']);
    const pill = fakeNode('rect', { x: '-5.1', y: '-5.1', width: '10.2', height: '10.2' }, ['metro-stop-pill']);
    const dotA = fakeNode('circle', { 'data-route-id': 'R1', 'data-slot-index': '0', cx: '-4', cy: '0', r: '2.3' }, ['metro-stop-dot']);
    const dotB = fakeNode('circle', { 'data-route-id': 'R2', 'data-slot-index': '1', cx: '4', cy: '0', r: '2.3' }, ['metro-stop-dot']);
    group.children = [pill, dotA, dotB];
    group.querySelectorAll = (sel) => (sel === '[data-route-id]' ? group.children.filter((c) => c.getAttribute('data-route-id')) : []);
    group.querySelector = (sel) => (sel === 'rect.metro-stop-pill' ? pill : null);
    const edge = fakeNode('polyline', { points: '100,104 200,100', 'data-from': 'S', 'data-to': 'T' }, ['metro-edge']);
    const root = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [group];
            if (sel === 'polyline.metro-edge') return [edge];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(root, { S: { rotation: 45 } });
    const spacing = Number(group.getAttribute('data-slot-spacing'));
    assert.ok(Math.abs(spacing - 8 * Math.SQRT2) < 0.01, `spacing follows the 45° tilt (${spacing})`);
    assert.ok(Math.abs(Number(dotA.getAttribute('cx')) + 4 * Math.SQRT2) < 0.05, 'first marker spreads to the left');
    assert.ok(Math.abs(Number(dotB.getAttribute('cx')) - 4 * Math.SQRT2) < 0.05, 'second marker spreads to the right');
    const pillWidth = Number(pill.getAttribute('width'));
    assert.ok(Math.abs(pillWidth - (10.2 + 8 * Math.SQRT2)) < 0.05, 'pill grows to hold the spread markers');
    assert.ok(Math.abs(Number(pill.getAttribute('x')) + pillWidth / 2) < 0.05, 'pill stays centred on the markers');
    assert.equal(edge.getAttribute('points'), '96,104 200,100', 'edge endpoint moves to the spread marker');

    // A generated diagonal (45°) capsule plus a 45° slider edit sits vertical
    // to the grid (90°). Its spacing returns to 8, not the slider's 45° value.
    const baseSpacing = 8 * Math.SQRT2;
    const group2 = fakeNode('g', { 'data-stop-id': 'D', transform: 'translate(100 100) rotate(45)', 'data-slot-axis': '45', 'data-slot-spacing': String(baseSpacing), 'data-slot-base-spacing': '8' }, ['metro-stop']);
    const pill2 = fakeNode('rect', { x: '-5.1', y: '-5.1', width: String(10.2 + baseSpacing), height: '10.2' }, ['metro-stop-pill']);
    const dotA2 = fakeNode('circle', { 'data-route-id': 'R1', 'data-slot-index': '0', cx: String(-baseSpacing / 2), cy: '0', r: '2.3' }, ['metro-stop-dot']);
    const dotB2 = fakeNode('circle', { 'data-route-id': 'R2', 'data-slot-index': '1', cx: String(baseSpacing / 2), cy: '0', r: '2.3' }, ['metro-stop-dot']);
    group2.children = [pill2, dotA2, dotB2];
    group2.querySelectorAll = (sel) => (sel === '[data-route-id]' ? group2.children.filter((c) => c.getAttribute('data-route-id')) : []);
    group2.querySelector = (sel) => (sel === 'rect.metro-stop-pill' ? pill2 : null);
    const root2 = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [group2];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(root2, { D: { rotation: 45 } });
    assert.ok(Math.abs(Number(group2.getAttribute('data-slot-spacing')) - 8) < 0.01, 'spacing uses the 90° angle to the grid, not the 45° slider value');
    assert.ok(Math.abs(Number(dotA2.getAttribute('cx')) + 4) < 0.05, 'first marker returns to the vertical spacing');
    assert.ok(Math.abs(Number(dotB2.getAttribute('cx')) - 4) < 0.05, 'second marker returns to the vertical spacing');

    // A waypoint group gets the same spacing on rotation, and its edges stay
    // attached to the spread route markers.
    const wpGroup = fakeNode('g', { 'data-stop-id': 'W', transform: 'translate(50 50) rotate(90)', 'data-slot-axis': '90', 'data-slot-spacing': '8', 'data-slot-base-spacing': '8' }, ['metro-stop', 'metro-waypoint']);
    const wpDotA = fakeNode('circle', { 'data-route-id': 'R1', 'data-slot-index': '0', cx: '-4', cy: '0', r: '2.3' }, ['metro-stop-dot']);
    const wpDotB = fakeNode('circle', { 'data-route-id': 'R2', 'data-slot-index': '1', cx: '4', cy: '0', r: '2.3' }, ['metro-stop-dot']);
    wpGroup.children = [wpDotA, wpDotB];
    wpGroup.querySelectorAll = (sel) => (sel === '[data-route-id]' ? wpGroup.children.filter((c) => c.getAttribute('data-route-id')) : []);
    wpGroup.querySelector = () => null;
    const wpEdge = fakeNode('polyline', { points: '50,54 150,50', 'data-from': 'W', 'data-to': 'T' }, ['metro-edge']);
    const wpRoot = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [wpGroup];
            if (sel === 'polyline.metro-edge') return [wpEdge];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(wpRoot, { W: { rotation: 45 } });
    const wpSpacing = Number(wpGroup.getAttribute('data-slot-spacing'));
    assert.ok(Math.abs(wpSpacing - 8 * Math.SQRT2) < 0.01, `waypoint spacing follows the 45° tilt (${wpSpacing})`);
    assert.ok(Math.abs(Number(wpDotA.getAttribute('cx')) + 4 * Math.SQRT2) < 0.05, 'first waypoint marker spreads to the left');
    assert.ok(Math.abs(Number(wpDotB.getAttribute('cx')) - 4 * Math.SQRT2) < 0.05, 'second waypoint marker spreads to the right');
    assert.equal(wpEdge.getAttribute('points'), '46,54 150,50', 'waypoint edge endpoint moves to the spread marker');
});

check('scheme editor: tilted multi-row capsule body stays fused with circular corners', () => {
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
    const group = fakeNode('g', {
        'data-stop-id': 'S',
        'transform': 'translate(100 100) rotate(90)',
        'data-slot-axis': '90',
        'data-slot-spacing': '8',
        'data-slot-base-spacing': '8',
    }, ['metro-stop']);
    const pill = fakeNode('path', {
        'class': 'metro-stop-pill-group',
        'data-pill-radius': '5.10',
        'data-pill-rects': '-25.1,-5.1,26.2,10.2;-25.1,2.9,26.2,10.2',
    }, ['metro-stop-pill-group'], group);
    const dotA = fakeNode('circle', { 'data-route-id': 'R1', 'data-slot-index': '0', cx: '-4', cy: '0', r: '2.3' }, ['metro-stop-dot'], group);
    const dotB = fakeNode('circle', { 'data-route-id': 'R2', 'data-slot-index': '1', cx: '4', cy: '8', r: '2.3' }, ['metro-stop-dot'], group);
    group.children = [pill, dotA, dotB];
    group.querySelectorAll = (sel) => (sel === '[data-route-id]' ? group.children.filter((c) => c.getAttribute('data-route-id')) : []);
    group.querySelector = (sel) => (sel === '.metro-stop-pill-group' ? pill : null);
    const root = {
        querySelectorAll(sel) {
            if (sel === '.scheme-stop, .metro-stop') return [group];
            if (sel === '.metro-stop-pill-group') return [pill];
            return [];
        },
        querySelector() { return null; },
    };
    applyEditsToSvg(root, { S: { rotation: 30 } });
    const rects = pill.getAttribute('data-pill-rects').split(';')
        .map((part) => part.split(',').map(Number))
        .map(([x, y, width, height]) => ({ x, y, width, height }));
    assert.equal(rects.length, 2, 'both capsule rows stay in the body');
    assert.ok(rects[0].y + rects[0].height > rects[1].y + 0.5, 'rotated capsule rows overlap instead of splitting apart');
    assert.ok(rects[0].height > 10.2, 'capsule row thickness grows with the tilted marker spacing');
    const d = pill.getAttribute('d');
    assert.equal((d.match(/M/g) || []).length, 1, 'rotated capsule outline is one loop');
    const pillArcs = [...d.matchAll(/A([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    assert.ok(pillArcs.length >= 4, 'rotated capsule keeps its end arcs');
    assert.ok(pillArcs.every(([rx, ry]) => rx === ry), 'rotated capsule arcs stay circular');
    assert.equal(new Set(pillArcs.map(([rx]) => rx)).size, 1, 'rotated capsule corners share one radius');
});

check('scheme editor: capsule rotation reset snaps the total angle to 15° steps', () => {
    const tilted = capsuleRotationSnap(90, 7);
    assert.equal(tilted.snappedDeg, 90, 'a 7° tilt returns to 90°');
    assert.equal(tilted.editDeg, null, 'no manual rotation remains when the base already sits on the step');
    assert.equal(tilted.changed, true, 'a tilted capsule reports that reset changes it');

    const aligned = capsuleRotationSnap(90, 15);
    assert.equal(aligned.snappedDeg, 105, '90° plus a 15° edit stays at 105°');
    assert.equal(aligned.editDeg, 15, 'the manual edit is kept on the step');
    assert.equal(aligned.changed, false, 'an already aligned capsule needs no reset');

    const offBase = capsuleRotationSnap(82, 0);
    assert.equal(offBase.snappedDeg, 75, 'an off-grid base rounds to the nearest 15° step');
    assert.equal(offBase.editDeg, 353, 'the edit offsets the base onto 75°');
    assert.equal((offBase.baseDeg + offBase.editDeg) % 360, 75, 'base plus edit lands on the snapped step');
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

    // A self-loop edge still exposes every bend as a waypoint and splits into
    // editable pieces that start and end at the stop marker.
    const loopEdge = edge('seg_loop', 'A', 'A', [[0, 0], [5, 5], [10, 0]], ['R1']);
    const loopBuilt = buildEditorGeometry({ type: 'FeatureCollection', features: [pt('A', 0, 0), loopEdge] });
    const loopWps = loopBuilt.geojson.features.filter((f) => f.geometry.type === 'Point' && f.properties.waypoint);
    assert.equal(loopWps.length, 1, 'a self-loop bend becomes a waypoint');
    const loopPieces = loopBuilt.geojson.features.filter((f) => f.geometry.type === 'LineString');
    assert.equal(loopPieces.length, 2, 'a self-loop splits into editable pieces');
    assert.equal(loopPieces[0].properties.from, 'A');
    assert.equal(loopPieces[loopPieces.length - 1].properties.to, 'A', 'the loop ends back on its stop marker');
});

check('scheme geometry: waypoints between two stops follow the connecting path and skip branches', () => {
    const edgeMeta = {
        e1: { baseEdgeId: 'e1', from: 'A', to: 'B', coords: [[0, 0], [1, 1], [2, 0], [3, 1], [4, 0]], ids: ['A', 'w1', 'w2', 'w3', 'B'] },
        e2: { baseEdgeId: 'e2', from: 'B', to: 'C', coords: [[4, 0], [5, 1], [6, 0]], ids: ['B', 'w4', 'C'] },
        e3: { baseEdgeId: 'e3', from: 'B', to: 'D', coords: [[4, 0], [5, -1], [6, 0]], ids: ['B', 'wd', 'D'] },
    };
    const waypointMeta = {
        w1: { type: 'vertex' }, w2: { type: 'vertex' }, w3: { type: 'vertex' },
        w4: { type: 'vertex' }, wd: { type: 'vertex' },
    };
    assert.deepEqual(waypointIdsBetweenStops(edgeMeta, waypointMeta, 'A', 'B'), ['w1', 'w2', 'w3'], 'all waypoints on the edge between two stops are found');
    assert.deepEqual(waypointIdsBetweenStops(edgeMeta, waypointMeta, 'A', 'C'), ['w1', 'w2', 'w3', 'w4'], 'a path through another stop keeps waypoints on both edges');
    assert.deepEqual(waypointIdsBetweenStops(edgeMeta, waypointMeta, 'B', 'A'), ['w1', 'w2', 'w3'], 'the path works in both directions');
    assert.deepEqual(waypointIdsBetweenStops(edgeMeta, waypointMeta, 'A', 'D'), ['w1', 'w2', 'w3', 'wd'], 'a branch to the target keeps its own waypoints');
    assert.deepEqual(waypointIdsBetweenStops(edgeMeta, waypointMeta, 'C', 'A'), ['w4', 'w1', 'w2', 'w3'], 'waypoints come back in path order');
    assert.deepEqual(waypointIdsBetweenStops(edgeMeta, waypointMeta, 'A', 'A'), [], 'the same stop has no range');
    assert.deepEqual(waypointIdsBetweenStops(edgeMeta, waypointMeta, 'A', 'Z'), [], 'an unconnected stop has no range');

    const pointMeta = {
        eA: { baseEdgeId: 'eA', from: 'A', to: 'W', coords: [[0, 0], [2, 2]], ids: ['A', 'W'] },
        eB: { baseEdgeId: 'eB', from: 'W', to: 'B', coords: [[2, 2], [4, 0]], ids: ['W', 'B'] },
    };
    assert.deepEqual(waypointIdsBetweenStops(pointMeta, { W: { type: 'point' } }, 'A', 'B'), ['W'], 'an original waypoint point between two edges is included');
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

check('scheme geometry: a dragged point snaps onto the line position of another segment', () => {
    const horizontal = [{ x: 0, y: 100 }, { x: 200, y: 100 }];
    const snap = snapLineAlignment({ x: 50, y: 104 }, { segments: [horizontal], threshold: 8 });
    assert.ok(snap && snap.snapped, 'a point near the line snaps onto it');
    assert.ok(Math.abs(snap.x - 50) < 1e-6 && Math.abs(snap.y - 100) < 1e-6, 'horizontal line snap keeps X and fixes Y');
    assert.ok(Math.abs(snap.distance - 4) < 1e-6, 'snap reports the perpendicular distance');
    assert.ok(Math.abs(snap.line.unit.x - 1) < 1e-6 && Math.abs(snap.line.unit.y) < 1e-6, 'snap reports the unit direction');
    const beyond = snapLineAlignment({ x: 320, y: 97 }, { segments: [horizontal], threshold: 8 });
    assert.ok(beyond && Math.abs(beyond.y - 100) < 1e-6, 'a point past the segment end still snaps onto its line');
    const diagonal = snapLineAlignment({ x: 13, y: 12 }, { segments: [[{ x: 0, y: 0 }, { x: 100, y: 100 }]], threshold: 6 });
    assert.ok(diagonal && Math.abs(diagonal.x - 12.5) < 1e-6 && Math.abs(diagonal.y - 12.5) < 1e-6, 'diagonal snap projects onto the line');
    const far = snapLineAlignment({ x: 50, y: 120 }, { segments: [horizontal], threshold: 8 });
    assert.equal(far, null, 'a line beyond the threshold does not snap');
    const degenerate = snapLineAlignment({ x: 1, y: 1 }, { segments: [[{ x: 0, y: 0 }, { x: 0, y: 0 }]], threshold: 8 });
    assert.equal(degenerate, null, 'a zero-length piece is ignored');
});

check('scheme geometry: equalize lengths places the stops between two ends at equal distances', () => {
    const plan = equalizeStopsAlongLine({ x: 0, y: 0 }, { x: 300, y: 0 }, ['B', 'C']);
    assert.ok(plan, 'equalize returns a plan');
    assert.equal(plan.segments, 3, 'two middle stops split the line into three segments');
    assert.ok(Math.abs(plan.length - 100) < 1e-6, 'each segment is one third of the span');
    assert.ok(Math.abs(plan.positions.B.x - 100) < 1e-6 && Math.abs(plan.positions.B.y) < 1e-6, 'first middle stop sits one third along');
    assert.ok(Math.abs(plan.positions.C.x - 200) < 1e-6, 'second middle stop sits two thirds along');
    const diagonal = equalizeStopsAlongLine({ x: 0, y: 0 }, { x: 300, y: 300 }, ['B', 'C']);
    assert.ok(Math.abs(diagonal.positions.B.x - 100) < 1e-6 && Math.abs(diagonal.positions.B.y - 100) < 1e-6, 'diagonal equalize keeps the line direction');
    const inner = equalizeStopsAlongLine({ x: 10, y: 20 }, { x: 130, y: 20 }, ['B']);
    assert.ok(Math.abs(inner.positions.B.x - 70) < 1e-6 && Math.abs(inner.positions.B.y - 20) < 1e-6, 'one middle stop lands at the midpoint');
    const none = equalizeStopsAlongLine({ x: 0, y: 0 }, { x: 80, y: 0 }, []);
    assert.deepEqual(none.positions, {}, 'no middle stops means no positions');
    assert.equal(none.segments, 1, 'no middle stops is one segment');
    const dup = equalizeStopsAlongLine({ x: 0, y: 0 }, { x: 90, y: 0 }, ['B', 'B', 'C', '']);
    assert.deepEqual(Object.keys(dup.positions).sort(), ['B', 'C'], 'empty and repeated keys are dropped');
    assert.ok(Math.abs(dup.positions.C.x - 60) < 1e-6, 'two unique middle stops still make three segments');
    assert.equal(equalizeStopsAlongLine(null, { x: 1, y: 1 }, ['B']), null, 'missing endpoints give no plan');
});

check('scheme geometry: relative angle snap sets a line at 45-degree steps to an example line', () => {
    const pivot = { x: 100, y: 100 };
    const r = 80;
    const ref = 20 * Math.PI / 180;
    const at = (deg) => ({ x: pivot.x + Math.cos(deg * Math.PI / 180) * r, y: pivot.y + Math.sin(deg * Math.PI / 180) * r });
    const snapped = snapRelativeAngle(at(20 + 45 + 5), { pivot, referenceAngle: ref, stepDeg: 45, thresholdDeg: 10 });
    assert.ok(snapped, 'a line near the next 45-degree step snaps');
    assert.ok(Math.abs(snapped.deltaDeg - 45) < 1e-6, 'snapped step is 45 degrees from the example');
    assert.ok(Math.abs(snapped.angle - (ref + Math.PI / 4)) < 1e-6, 'snapped angle is example angle plus 45 degrees');
    assert.ok(Math.abs(snapped.distance - r) < 1e-6, 'snap keeps the dragged point distance from the pivot');
    const flipped = snapRelativeAngle(at(20 + 180 + 45), { pivot, referenceAngle: ref, stepDeg: 45, thresholdDeg: 10 });
    assert.ok(flipped && Math.abs(flipped.deltaDeg - 45) < 1e-6, 'dragging the opposite direction keeps the same line step');
    const parallel = snapRelativeAngle(at(20 + 3), { pivot, referenceAngle: ref, stepDeg: 45, thresholdDeg: 10 });
    assert.ok(parallel && parallel.deltaDeg < 1e-6, 'a line near the example line snaps parallel at 0 degrees');
    const far = snapRelativeAngle(at(20 + 20), { pivot, referenceAngle: ref, stepDeg: 45, thresholdDeg: 10 });
    assert.equal(far, null, 'a line far from every 45-degree step stays free');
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

    // Several selected edges move by one delta, so their internal layout is unchanged.
    const twoEdges = { type: 'FeatureCollection', features: [
        pt('A', 0, 0), pt('B', 10, 0), pt('C', 10, 10),
        edge('seg_AB', 'A', 'B', [[0, 0], [4, 2], [10, 0]]),
        edge('seg_BC', 'B', 'C', [[10, 0], [8, 5], [10, 10]]),
    ] };
    const twoBuilt = buildEditorGeometry(twoEdges, emptyGeometryEdits());
    const twoEdits = emptyGeometryEdits();
    const first = beginGeometryEdgeMove(twoEdits, twoBuilt.edgeMeta.seg_AB, 'seg_AB', [4, 2], 'gw:seg:m1');
    const second = beginGeometryEdgeMove(twoEdits, twoBuilt.edgeMeta.seg_BC, 'seg_BC', [8, 5], 'gw:seg:m2');
    assert.ok(first && second, 'both selected edges get a snapshot');
    updateGeometryEdgeMove(twoEdits, first, 8, -8);
    updateGeometryEdgeMove(twoEdits, second, 8, -8);
    assert.deepEqual(twoEdits.edges.seg_AB.coords, [[0, 0], [12, -6], [10, 0]], 'first selected edge moves');
    assert.deepEqual(twoEdits.edges.seg_BC.coords, [[10, 0], [16, -3], [10, 10]], 'second selected edge moves by the same delta');
    const gapBefore = { x: 4 - 8, y: 2 - 5 };
    const gapAfter = { x: twoEdits.edges.seg_AB.coords[1][0] - twoEdits.edges.seg_BC.coords[1][0], y: twoEdits.edges.seg_AB.coords[1][1] - twoEdits.edges.seg_BC.coords[1][1] };
    assert.ok(Math.abs(gapBefore.x - gapAfter.x) < 1e-9 && Math.abs(gapBefore.y - gapAfter.y) < 1e-9, 'the relative offset between selected edges stays untouched');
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
        routeStyles: { r1: 'outline', r2: 'dashed', r3: 'track', r4: 'halo', r5: 'bad', r6: 'full' },
        perSegment: { r1: true, r2: 'yes' },
        segmentStyles: { r1: { seg1: 'dashed', seg2: 'full', seg3: 'track', seg4: 'halo', bad: 'nope' }, r2: { seg1: 'bad' }, '': { seg1: 'dashed' } },
        options: { outlineWidth: 99, haloWidth: 0.1, markerOutlineWidth: 0, dashLength: -4, dashGap: 1000 },
    });
    assert.deepEqual(state.routeStyles, { r1: 'outline', r2: 'dashed', r3: 'track', r4: 'halo' }, 'only supported route styles are kept');
    assert.deepEqual(state.perSegment, { r1: true }, 'only true per-segment toggles are kept');
    assert.deepEqual(state.segmentStyles, { r1: { seg1: 'dashed', seg2: 'full', seg3: 'track', seg4: 'halo' } }, 'invalid segment styles and empty route maps are dropped');
    assert.deepEqual(state.options, { outlineWidth: 3, haloWidth: 0.5, markerOutlineWidth: 0.2, dashLength: 2, dashGap: 24 }, 'style options clamp to safe ranges and keep outline and halo widths separate');
    assert.equal(lineStyleFor(state, 'r1', 'seg1'), 'dashed', 'a segment override wins when per-segment is on');
    assert.equal(lineStyleFor(state, 'r1', 'other'), 'outline', 'other segments keep the route style');
    assert.equal(lineStyleFor({ ...state, perSegment: {} }, 'r1', 'seg1'), 'outline', 'turning per-segment off restores the route style');
    assert.equal(routeStyleFor(state, 'r1'), 'outline', 'markers read the route-level style');
    assert.equal(routeStyleFor(state, 'r2'), 'dashed');
    assert.equal(lineStyleFor(state, 'r3', null), 'track');
    assert.equal(lineStyleFor(state, 'r4', null), 'halo');
    assert.equal(usesOutlineMarkerStyle('outline'), true, 'outline route markers are white with a colored outline');
    assert.equal(usesOutlineMarkerStyle('track'), true, 'track route markers are white with a colored outline');
    assert.equal(usesOutlineMarkerStyle('halo'), false, 'halo route markers keep colored fill');
    const outline = lineLayers('outline', '#e03131', 4, { outlineWidth: 1.5, haloWidth: 2, markerOutlineWidth: 0.8, dashLength: 8, dashGap: 6 });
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
    const track = lineLayers('track', '#e03131', 4, { outlineWidth: 1.5, haloWidth: 2, markerOutlineWidth: 0.8, dashLength: 8, dashGap: 6 });
    assert.equal(track.length, 3, 'track draws colored outline, white inside, and center dash layers');
    assert.equal(track[0].color, '#e03131');
    assert.equal(track[0].width, 4, 'track outer keeps the route width');
    assert.equal(track[1].color, '#ffffff');
    assert.equal(track[1].width, 1, 'track white inside narrows by the outline width on both sides');
    assert.equal(track[2].color, '#e03131', 'track center dashes use the route color');
    assert.equal(track[2].width, 0.6, 'track center dashes stay inside the white core');
    assert.equal(track[2].dashArray, '8 6');
    assert.equal(track[2].linecap, 'butt');
    const halo = lineLayers('halo', '#1971c2', 4, { outlineWidth: 0.5, haloWidth: 2, markerOutlineWidth: 0.8, dashLength: 8, dashGap: 6 });
    assert.equal(halo.length, 2, 'halo draws a solid outer casing and a translucent core');
    assert.equal(halo[0].color, '#1971c2', 'halo outer casing uses the route color');
    assert.equal(halo[0].width, 8, 'halo outer width follows haloWidth, not outlineWidth');
    assert.equal(halo[0].opacity, 1, 'halo outer casing is solid');
    assert.equal(halo[0].role, 'casing', 'solid outer casing is painted first');
    assert.equal(halo[1].color, '#ffffff', 'white overlay lightens the inner core');
    assert.equal(halo[1].width, 4, 'halo inner core keeps the base width');
    assert.equal(halo[1].opacity, 0.72, 'halo inner core is translucent');
    assert.equal(halo[1].role, 'halo', 'translucent core is painted above the outer casing');
    assert.equal(halo[1].inner, true);
    assert.deepEqual(haloWidths(7, 2), { halo: 11, casing: 7 }, 'active route halo widens by the halo width, not the outline width');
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

    const track = routesOf(buildGeographic([entry], ctx, { routeStyles: { 'op||r1': 'track' }, outlineWidth: 1.5, dashLength: 10, dashGap: 4 }).svg);
    assert.equal((track.match(/<path /g) || []).length, 3, 'track route draws three paths');
    assert.ok(track.includes('stroke="#e03131"'), 'track outer and center dashes use the route color');
    assert.ok(track.includes('stroke="#ffffff"'), 'track inner path is white');
    assert.ok(track.includes('stroke-dasharray="10 4"'), 'track center path carries the dash pattern');
    assert.ok(track.includes('stroke-width="0.4"'), 'white inside keeps a visible minimum width on geographic lines');

    const halo = routesOf(buildGeographic([entry], ctx, { routeStyles: { 'op||r1': 'halo' }, outlineWidth: 0.5, haloWidth: 2 }).svg);
    assert.equal((halo.match(/<path /g) || []).length, 2, 'halo route draws solid outer and translucent inner paths');
    assert.ok(halo.includes('stroke="#e03131"'), 'halo outer casing uses the route color');
    assert.ok(halo.includes('stroke="#ffffff"'), 'halo inner path is the translucent white overlay');
    assert.ok(halo.indexOf('stroke="#e03131"') < halo.indexOf('stroke="#ffffff"'), 'solid outer casing is drawn before the translucent inner core');
    assert.ok(halo.includes('stroke-opacity="0.72"'), 'halo inner core is translucent');
    assert.ok(halo.includes('stroke-width="7.2"'), 'halo widens the geographic base width by haloWidth on both sides');
    assert.ok(halo.includes('stroke-width="3.2"'), 'halo inner core keeps the geographic base width');
    const haloLegend = (buildGeographic([entry], ctx, { routeStyles: { 'op||r1': 'halo' }, outlineWidth: 0.5, haloWidth: 2 }).svg.match(/<g id="legend">([\s\S]*?)<\/g>/) || [])[1] || '';
    assert.equal((haloLegend.match(/<line /g) || []).length, 2, 'legend swatch shows both halo layers');

    const mixed = routesOf(buildGeographic([entry], ctx, {
        routeStyles: { 'op||r1': 'track' }, perSegment: { 'op||r1': true },
        segmentStyles: { 'op||r1': { [segmentKey('A', 'B')]: 'halo' } },
        outlineWidth: 1.5, haloWidth: 2, dashLength: 6, dashGap: 3,
    }).svg);
    assert.equal((mixed.match(/<path /g) || []).length, 5, 'per-segment halo override splits one halo segment and one track segment into five paths');
    assert.ok(mixed.includes('stroke-opacity="0.72"'), 'the overridden segment is halo');
    assert.ok(mixed.includes('stroke-dasharray="6 3"'), 'the rest of the route keeps its track center dashes');

    const titled = { ...entry, title: '7 — Новый маршрут' };
    const titleSvg = buildGeographic([titled], ctx, {}).svg;
    const titleLegend = (titleSvg.match(/<g id="legend">([\s\S]*?)<\/g>/) || [])[1] || '';
    const legendText = [...titleLegend.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]).join(' | ');
    assert.ok(legendText.includes('7 — Новый маршрут'), `legend must show the route title, got ${legendText}`);
    assert.ok(!legendText.includes('Alpha') && !legendText.includes('Beta') && !legendText.includes('Gamma') && !legendText.includes('→'),
        'legend must not add stop or destination text');
    const landscape = buildGeographic([titled], ctx, { sheetSize: 'A2', sheetOrientation: 'landscape' });
    const portrait = buildGeographic([titled], ctx, { sheetSize: 'A2', sheetOrientation: 'portrait' });
    assert.ok(landscape.bounds.width > landscape.bounds.height, 'default sheet is landscape');
    assert.ok(portrait.bounds.width < portrait.bounds.height, 'portrait sheet is taller than wide');
    assert.ok(Math.abs(portrait.bounds.width - 877) <= 1, `portrait A2 width must be about 877, got ${portrait.bounds.width}`);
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
            options: { outlineWidth: 2, haloWidth: 3, markerOutlineWidth: 0.5, dashLength: 12, dashGap: 7 },
        },
    });
    const parsed = parseEditorWork(JSON.parse(JSON.stringify(payload)));
    assert.deepEqual(parsed.edits.lineStyles.routeStyles, { R1: 'outline' }, 'route styles survive export and import');
    assert.deepEqual(parsed.edits.lineStyles.perSegment, { R1: true });
    assert.deepEqual(parsed.edits.lineStyles.segmentStyles, { R1: { seg_A__B: 'dashed' } });
    assert.deepEqual(parsed.edits.lineStyles.options, { outlineWidth: 2, haloWidth: 3, markerOutlineWidth: 0.5, dashLength: 12, dashGap: 7 });
    const bad = parseEditorWork({
        format: 'scheme-editor-work', version: 1,
        edits: { lineStyles: { routeStyles: { R1: 'nope' }, options: { markerOutlineWidth: 5, haloWidth: 0, dashLength: -1 } } },
    });
    assert.deepEqual(bad.edits.lineStyles.routeStyles, {}, 'unknown route styles are dropped on import');
    assert.equal(bad.edits.lineStyles.options.markerOutlineWidth, 1, 'import clamps marker outline to 1 px');
    assert.equal(bad.edits.lineStyles.options.haloWidth, 0.5, 'import clamps halo width');
    assert.equal(bad.edits.lineStyles.options.dashLength, 2, 'import clamps dash length');
});

check('scheme editor: transfer links sanitize, survive editor work, and draw black connector and dotted links', () => {
    const clean = sanitizeTransferLinks([
        { from: 'A', to: 'B', style: 'connector' },
        { from: 'B', to: 'A', style: 'dotted' },
        { from: 'A', to: 'A', style: 'connector' },
        { from: 'A', to: 'C', style: 'bad' },
        { from: 'D', to: 'E', style: 'dotted' },
    ]);
    assert.equal(transferLinkKey('B', 'A'), 'A||B', 'transfer link keys are undirected');
    assert.equal(transferLinkKey('A', 'A'), '', 'a stop group cannot link to itself');
    assert.equal(clean.length, 2, 'valid unique pairs survive sanitizing');
    assert.deepEqual(clean.find((l) => l.id === 'A||B'), { id: 'A||B', from: 'B', to: 'A', style: 'dotted' }, 'the last style for one pair wins');

    assert.deepEqual(transferLinkClickAction({ id: 'A||B', style: 'connector' }, 'dotted', 'A'), { action: 'restyle', id: 'A||B', fromStyle: 'connector', style: 'dotted' }, 'a different active style restyles the whole link');
    assert.deepEqual(transferLinkClickAction({ id: 'A||B', style: 'dotted' }, 'dotted', 'B'), { action: 'remove', id: 'A||B', style: 'dotted', stop: 'B' }, 'the same style removes the link at the clicked stop');
    assert.equal(transferLinkClickAction(null, 'dotted'), null);

    const connector = transferLinkLayers('connector');
    assert.equal(connector.length, 2, 'capsule connector draws black outer and white inner lines');
    assert.equal(connector[0].stroke, '#000000');
    assert.equal(connector[0].width, 6);
    assert.equal(connector[1].stroke, '#ffffff');
    assert.equal(connector[1].width, 3.4);
    const dotted = transferLinkLayers('dotted');
    assert.equal(dotted.length, 1, 'dotted walking link draws one black dotted line');
    assert.equal(dotted[0].stroke, '#000000');
    assert.equal(dotted[0].dashArray, '1 5');
    assert.equal(dotted[0].linecap, 'round');

    const payload = buildEditorWork({
        schemeKey: 'metro|routes', mode: 'metro', label: 'Metro',
        transferLinks: clean,
    });
    const parsed = parseEditorWork(JSON.parse(JSON.stringify(payload)));
    assert.deepEqual(parsed.edits.transferLinks, clean, 'transfer links survive editor work export and import');
    const bad = parseEditorWork({
        format: 'scheme-editor-work', version: 1,
        edits: { transferLinks: [{ from: 'A', to: 'B' }, { from: 'A', to: 'C', style: 'bad' }, { from: 'A', to: 'A', style: 'dotted' }] },
    });
    assert.deepEqual(bad.edits.transferLinks, [], 'unknown or self transfer links are dropped on import');

    const makeEl = (tag, attrs = {}, classes = []) => {
        const el = {
            tagName: tag, attrs: { ...attrs }, children: [], parentNode: null,
            _classes: new Set(classes),
            get firstChild() { return this.children[0] || null; },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
            removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; },
            insertBefore(c, before) { const i = this.children.indexOf(before); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); c.parentNode = this; return c; },
            querySelectorAll(sel) {
                const out = [];
                const matchOne = (node, part) => {
                    if (part.startsWith('#')) return node.getAttribute('id') === part.slice(1);
                    const m = part.match(/^([a-z0-9-]*)(?:\.([\w-]+))?$/i);
                    if (!m) return false;
                    if (m[1] && node.tagName.toLowerCase() !== m[1].toLowerCase()) return false;
                    if (m[2] && !node._classes.has(m[2])) return false;
                    return true;
                };
                const walk = (node) => {
                    for (const child of node.children) {
                        if (sel.split(',').some((part) => matchOne(child, part.trim()))) out.push(child);
                        walk(child);
                    }
                };
                walk(this);
                return out;
            },
            querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
        };
        el.classList = {
            contains: (name) => el._classes.has(name),
            add: (name) => el._classes.add(name),
            remove: (name) => el._classes.delete(name),
            toggle: (name, on) => (on ? el._classes.add(name) : el._classes.delete(name)),
        };
        return el;
    };
    const doc = { createElementNS: (_ns, tag) => { const el = makeEl(tag); el.ownerDocument = doc; return el; } };
    const root = makeEl('svg');
    root.ownerDocument = doc;
    const stations = makeEl('g', { class: 'metro-stations' }, ['metro-stations']);
    root.appendChild(stations);
    const marker = (id, x, y, extra = []) => {
        const g = makeEl('g', { 'data-stop-id': id, transform: `translate(${x} ${y}) rotate(0)` }, ['metro-stop', ...extra]);
        g.ownerDocument = doc;
        stations.appendChild(g);
        return g;
    };
    marker('A', 10, 20);
    marker('B', 50, 60);
    marker('P', 70, 80, ['metro-stop-small']);
    marker('W', 100, 100, ['metro-waypoint']);
    const links = [
        { from: 'A', to: 'B', style: 'connector' },
        { from: 'A', to: 'P', style: 'dotted' },
        { from: 'A', to: 'W', style: 'dotted' },
        { from: 'A', to: 'MISSING', style: 'dotted' },
    ];
    const layer = renderTransferLinks(root, links);
    assert.ok(layer, 'transfer link layer is created');
    assert.ok(root.children.indexOf(layer) < root.children.indexOf(stations), 'transfer links draw below the stop groups');
    assert.equal(layer.children.length, 2, 'two valid links draw; waypoint and missing endpoints are skipped');
    const byStyle = (style) => layer.children.find((g) => g.getAttribute('data-link-style') === style);
    const conn = byStyle('connector');
    assert.equal(conn.children.length, 3, 'connector link draws outer black, inner white, and a wide hit line');
    assert.equal(conn.children[0].getAttribute('stroke'), '#000000');
    assert.equal(conn.children[0].getAttribute('stroke-width'), '6');
    assert.equal(conn.children[1].getAttribute('stroke'), '#ffffff');
    assert.equal(conn.children[2].getAttribute('class'), 'transfer-link-hit');
    assert.equal(conn.children[2].getAttribute('stroke-width'), '12');
    assert.equal(conn.children[2].getAttribute('pointer-events'), 'stroke');
    assert.equal(conn.children[0].getAttribute('x1'), '10');
    assert.equal(conn.children[0].getAttribute('y1'), '20');
    assert.equal(conn.children[0].getAttribute('x2'), '50');
    assert.equal(conn.children[0].getAttribute('y2'), '60');
    const dot = byStyle('dotted');
    assert.ok(dot, 'dotted link to a plain marker stop group draws');
    assert.equal(dot.children.length, 2);
    assert.equal(dot.children[0].getAttribute('stroke'), '#000000');
    assert.equal(dot.children[0].getAttribute('stroke-dasharray'), '1 5');
    assert.equal(dot.children[0].getAttribute('x2'), '70', 'dotted link ends at the plain marker group');
    assert.equal(dot.children[0].getAttribute('y2'), '80');
    assert.equal(dot.children[1].getAttribute('class'), 'transfer-link-hit');

    applyEditsToSvg(root, { A: { dx: 8, dy: -8 } });
    renderTransferLinks(root, links);
    const movedLayer = root.querySelector('.scheme-transfer-links');
    const movedConn = movedLayer.children.find((g) => g.getAttribute('data-link-style') === 'connector');
    assert.equal(movedConn.children[0].getAttribute('x1'), '18', 'transfer link follows a moved stop group');
    assert.equal(movedConn.children[0].getAttribute('y1'), '12');
});

check('scheme editor: direction arrows sanitize, survive editor work, draw grey triangles, and follow moves', () => {
    assert.equal(directionArrowKey('edge-1', 'A', 'B'), 'edge-1', 'edge id is the direction mark key');
    assert.equal(directionArrowKey('', 'B', 'A'), 'A||B', 'missing edge id falls back to the undirected endpoints');
    const clean = sanitizeDirectionArrows([
        { edgeId: 'e1', from: 'A', to: 'B', direction: 'forward' },
        { edgeId: 'e2', from: 'B', to: 'C', direction: 'bad' },
        { edgeId: 'e2', from: 'B', to: 'C', direction: 'reverse' },
        { from: 'D', to: 'D', direction: 'forward' },
    ]);
    assert.equal(clean.length, 2, 'valid unique direction marks survive sanitizing');
    assert.equal(clean.find((m) => m.id === 'e1').direction, 'forward', 'default direction is forward');
    assert.equal(clean.find((m) => m.id === 'e2').direction, 'reverse', 'the last direction for one segment wins');
    const payload = buildEditorWork({ schemeKey: 'metro|routes', mode: 'metro', directionArrows: clean });
    const parsed = parseEditorWork(JSON.parse(JSON.stringify(payload)));
    assert.deepEqual(parsed.edits.directionArrows, clean, 'direction arrows survive editor work export and import');

    const makeEl = (tag, attrs = {}, classes = []) => {
        const el = {
            tagName: tag, attrs: { ...attrs }, children: [], parentNode: null,
            _classes: new Set(classes),
            get firstChild() { return this.children[0] || null; },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
            removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; },
            insertBefore(c, before) { const i = this.children.indexOf(before); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); c.parentNode = this; return c; },
            querySelectorAll(sel) {
                const out = [];
                const matchOne = (node, part) => {
                    if (part.startsWith('#')) return node.getAttribute('id') === part.slice(1);
                    const m = part.match(/^([a-z0-9-]*)(?:\.([\w-]+))?$/i);
                    if (!m) return false;
                    if (m[1] && node.tagName.toLowerCase() !== m[1].toLowerCase()) return false;
                    if (m[2] && !node._classes.has(m[2])) return false;
                    return true;
                };
                const walk = (node) => {
                    for (const child of node.children) {
                        if (sel.split(',').some((part) => matchOne(child, part.trim()))) out.push(child);
                        walk(child);
                    }
                };
                walk(this);
                return out;
            },
            querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
        };
        el.classList = {
            contains: (name) => el._classes.has(name),
            add: (name) => el._classes.add(name),
            remove: (name) => el._classes.delete(name),
            toggle: (name, on) => (on ? el._classes.add(name) : el._classes.delete(name)),
        };
        return el;
    };
    const doc = { createElementNS: (_ns, tag) => { const el = makeEl(tag); el.ownerDocument = doc; return el; } };
    const root = makeEl('svg');
    root.ownerDocument = doc;
    const stations = makeEl('g', { class: 'metro-stations' }, ['metro-stations']);
    root.appendChild(stations);
    const marker = (id, x, y) => {
        const g = makeEl('g', { 'data-stop-id': id, transform: `translate(${x} ${y}) rotate(0)` }, ['metro-stop']);
        g.ownerDocument = doc;
        stations.appendChild(g);
        return g;
    };
    marker('A', 10, 20);
    marker('B', 110, 20);
    marker('C', 110, 120);
    const marks = [
        { edgeId: 'e1', from: 'A', to: 'B', direction: 'forward' },
        { edgeId: 'e2', from: 'B', to: 'C', direction: 'reverse' },
    ];
    const layer = renderDirectionArrows(root, marks);
    assert.ok(layer, 'direction arrow layer is created');
    assert.ok(root.children.indexOf(layer) < root.children.indexOf(stations), 'direction arrows draw below stop groups');
    assert.equal(layer.children.length, 2, 'two marked segments draw');
    const forward = layer.children.find((g) => g.getAttribute('data-direction-id') === 'e1');
    assert.ok(forward && forward.getAttribute('data-direction') === 'forward', 'forward mark keeps its direction');
    const forwardArrows = forward.children.filter((c) => c.classList.contains('scheme-direction-arrow'));
    assert.ok(forwardArrows.length >= 2, 'a long segment gets a series of triangles');
    const firstPts = forwardArrows[0].getAttribute('points').split(' ').map((p) => p.split(',').map(Number));
    assert.ok(firstPts[0][0] > firstPts[1][0], 'forward arrow tip points toward the segment end');
    assert.equal(forwardArrows[0].getAttribute('fill'), '#6c757d', 'arrows are grey');
    const reverse = layer.children.find((g) => g.getAttribute('data-direction-id') === 'e2');
    assert.ok(reverse && reverse.getAttribute('data-direction') === 'reverse', 'reverse mark keeps its direction');
    const reversePts = reverse.children[0].getAttribute('points').split(' ').map((p) => p.split(',').map(Number));
    assert.ok(reversePts[0][1] < reversePts[1][1], 'reverse arrow points opposite the segment orientation');
    const before = forwardArrows[0].getAttribute('points');
    applyEditsToSvg(root, { A: { dx: 8, dy: -8 } });
    renderDirectionArrows(root, marks);
    const movedLayer = root.querySelector('.scheme-direction-arrows');
    const movedForward = movedLayer.children.find((g) => g.getAttribute('data-direction-id') === 'e1');
    assert.notEqual(movedForward.children[0].getAttribute('points'), before, 'direction arrows follow a moved stop');
});

check('scheme geometry: octilinear rebuild snaps a stop graph to 45° lines', () => {
    const nodes = [
        { key: 'A', x: 0, y: 0 },
        { key: 'B', x: 100, y: 12 },
        { key: 'C', x: 190, y: 100 },
        { key: 'D', x: 300, y: 110 },
    ];
    const edges = [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }, { from: 'C', to: 'D' }];
    const before = graphOctilinearDeviation(nodes, edges);
    assert.ok(before > 5, `test graph starts off-axis (${before.toFixed(1)}°)`);
    const plan = snapOctilinearPositions(nodes, edges);
    assert.ok(plan.maxDeviationAfter < 1e-6, `all lines are octilinear (max deviation ${plan.maxDeviationAfter})`);
    assert.ok(Math.abs(plan.positions.A.x) < 1e-9 && Math.abs(plan.positions.A.y) < 1e-9, 'the default root stays fixed');
    assert.ok(plan.changedKeys.includes('B') && plan.changedKeys.includes('C'), 'off-axis stops move');
    const checkEdges = plan.edges.map((e) => ({ ...e, x: plan.positions[e.from].x, y: plan.positions[e.from].y, x2: plan.positions[e.to].x, y2: plan.positions[e.to].y }));
    for (const e of checkEdges) {
        const angle = Math.atan2(e.y2 - e.y, e.x2 - e.x) * 180 / Math.PI;
        const dev = Math.abs(angle - Math.round(angle / 45) * 45);
        assert.ok(dev < 1e-6, `edge ${e.from}-${e.to} has a 45° multiple bearing (got ${angle}°)`);
    }

    const anchored = snapOctilinearPositions(nodes, edges, { pinKeys: ['C'] });
    assert.deepEqual(anchored.pinnedKeys, ['C'], 'a requested anchor becomes the pinned root');
    assert.equal(anchored.positions.C.x, 190, 'anchored stop keeps X');
    assert.equal(anchored.positions.C.y, 100, 'anchored stop keeps Y');
    assert.ok(anchored.maxDeviationAfter < 1e-6, 'lines stay octilinear around the anchor');
    const deduped = snapOctilinearPositions(nodes, [...edges, { from: 'B', to: 'A' }]);
    assert.equal(deduped.edges.length, 3, 'duplicate undirected edges count once');
});

check('scheme editor: octilinear plan reads metro edges and reports pinned anchor', () => {
    const marker = (key, x, y) => ({
        tagName: 'g',
        attrs: { 'data-stop-id': key, transform: `translate(${x} ${y})` },
        classList: { contains: (name) => name === 'metro-stop' },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
    });
    const edge = (from, to) => ({
        tagName: 'polyline',
        attrs: { 'data-from': from, 'data-to': to },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    });
    const markers = [marker('A', 0, 0), marker('B', 100, 16), marker('C', 200, 120)];
    const edges = [edge('A', 'B'), edge('B', 'C')];
    const root = {
        querySelectorAll(sel) {
            if (sel.includes('.scheme-stop, .metro-stop')) return markers;
            if (sel === 'polyline.metro-edge') return edges;
            return [];
        },
        querySelector() { return null; },
    };
    const plan = editorOctilinearPlan(root, { anchorKey: 'A' });
    assert.ok(plan, 'a plan is returned');
    assert.equal(plan.edges.length, 2, 'both metro edges are read');
    assert.ok(plan.pinnedKeys.includes('A'), 'the anchor stop is pinned');
    assert.ok(plan.maxDeviationBefore > 5, 'the starting metro lines are not octilinear');
    assert.ok(plan.maxDeviationAfter < 1e-6, 'the rebuilt metro lines are octilinear');
    const a = plan.nodes.find((n) => n.key === 'A');
    assert.deepEqual(a.base, { x: 0, y: 0 }, 'base center is kept for offset edits');
    assert.ok(plan.changedKeys.includes('B'), 'the off-axis stop is marked changed');
});

check('scheme editor: octilinear plan reads connected route paths for a geographic scheme', () => {
    const circle = (cx, cy) => ({
        tagName: 'circle',
        attrs: { cx: String(cx), cy: String(cy) },
        classList: { contains: (name) => name === 'stop-end' },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    });
    const marker = (key, x, y) => {
        const shape = circle(x, y);
        return {
            tagName: 'g',
            attrs: { 'data-node-key': key },
            classList: { contains: (name) => name === 'scheme-stop' },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            querySelectorAll(sel) { return sel === 'circle, rect, polygon' ? [shape] : []; },
        };
    };
    const path = {
        tagName: 'path',
        attrs: { d: 'M100,100 L200,110 L300,200' },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    };
    const routeLayer = { querySelectorAll(sel) { return sel === 'path, polyline' ? [path] : []; } };
    const markers = [marker('A', 100, 100), marker('B', 200, 110), marker('C', 300, 200)];
    const root = {
        querySelectorAll(sel) {
            if (sel.includes('.scheme-stop, .metro-stop')) return markers;
            return [];
        },
        querySelector(sel) { return sel === '#routes' ? routeLayer : null; },
    };
    const plan = editorOctilinearPlan(root);
    assert.ok(plan, 'a plan is returned');
    assert.equal(plan.edges.length, 2, 'consecutive route stops form two edges');
    assert.ok(plan.maxDeviationAfter < 1e-6, 'geographic rebuilding uses the same octilinear solver');
});

check('scheme editor: grid draws thin 45° diamond guides on the same lattice points', () => {
    const mk = (tag) => ({
        tagName: tag,
        nodeName: tag,
        attrs: {},
        children: [],
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        appendChild(c) { this.children.push(c); return c; },
    });
    const doc = { createElementNS: (_ns, tag) => mk(tag) };
    const root = {
        ownerDocument: doc,
        firstChild: null,
        children: [],
        querySelectorAll() { return []; },
        querySelector() { return null; },
        insertBefore(node) { this.children.push(node); return node; },
    };
    installEditorGrid(root, 8);
    const defs = root.children.find((n) => n.getAttribute('id') === 'schemeEditGridDefs');
    const pattern = defs && defs.children.find((n) => n.getAttribute('id') === 'schemeEditGridPattern');
    assert.ok(pattern, 'grid pattern is in the SVG defs');
    assert.equal(pattern.getAttribute('width'), '16', 'pattern repeats every two grid steps');
    assert.equal(pattern.getAttribute('height'), '16', 'pattern repeats every two grid steps');
    const lines = pattern.children.filter((n) => n.tagName === 'path');
    assert.equal(lines.length, 2, 'grid pattern has axis lines and diagonal lines');
    const axis = lines.find((n) => n.getAttribute('class') !== 'scheme-edit-grid-diagonals');
    assert.equal(axis.getAttribute('d'), 'M 0 0 H 16 M 0 8 H 16 M 0 0 V 16 M 8 0 V 16', 'axis lines keep the 8 px grid');
    const diag = lines.find((n) => n.getAttribute('class') === 'scheme-edit-grid-diagonals');
    assert.ok(diag, 'diagonal guide path exists');
    assert.equal(diag.getAttribute('d'), 'M 0 0 L 8 8 L 16 0 M 0 16 L 8 8 L 16 16', '45° guides are one diagonal per cell and meet only at 8 px lattice points');
    assert.equal(diag.getAttribute('stroke'), '#6c757d', 'diagonals use the grid color');
    assert.equal(diag.getAttribute('stroke-opacity'), '0.12', 'diagonals are fainter than the axis grid (0.24)');
    assert.equal(diag.getAttribute('stroke-width'), '0.5', 'diagonal lines are thinner than the axis grid (1)');
    assert.equal(diag.getAttribute('vector-effect'), 'non-scaling-stroke', 'diagonal lines keep a thin stroke at any zoom');
});

check('scheme editor: bold whole-segment drag guide shows angle from horizontal 0°', () => {
    assert.equal(segmentAngleFromHorizontalDeg({ x: 0, y: 0 }, { x: 10, y: 0 }), 0, 'horizontal is 0°');
    assert.ok(Math.abs(segmentAngleFromHorizontalDeg({ x: 0, y: 10 }, { x: 10, y: 0 }) - 45) < 1e-9, 'rising diagonal is 45°');
    assert.ok(Math.abs(segmentAngleFromHorizontalDeg({ x: 0, y: 10 }, { x: 0, y: 0 }) - 90) < 1e-9, 'vertical is 90°');
    assert.ok(Math.abs(segmentAngleFromHorizontalDeg({ x: 0, y: 0 }, { x: 10, y: 10 }) - 135) < 1e-9, 'falling diagonal is 135°');
    assert.ok(Math.abs(segmentAngleFromHorizontalDeg({ x: 10, y: 0 }, { x: 0, y: 0 })) < 1e-9, 'leftward horizontal is still 0°');

    const mk = (tag, attrs = {}, classes = []) => {
        const node = {
            tagName: tag, nodeName: tag, attrs: { ...attrs }, children: [], parentNode: null,
            _classes: new Set(classes),
            get childNodes() { return this.children; },
            get firstChild() { return this.children[0] || null; },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
            insertBefore(c, b) { const i = this.children.indexOf(b); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); c.parentNode = this; return c; },
            remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); } this.parentNode = null; },
            cloneNode() { const c = mk(this.tagName, this.attrs, [...this._classes]); c.ownerDocument = this.ownerDocument; return c; },
            querySelectorAll(sel) { return queryAll(this, sel); },
            querySelector(sel) { return queryAll(this, sel)[0] || null; },
        };
        node.classList = {
            contains: (name) => node._classes.has(name),
            add: (name) => node._classes.add(name),
            remove: (name) => node._classes.delete(name),
        };
        return node;
    };
    const matchesSimple = (node, part) => {
        if (!node || !node.tagName) return false;
        let rest = String(part || '').trim();
        if (!rest) return false;
        const attrs = [];
        rest = rest.replace(/\[([^\]=]+)(?:="?([^\]"]*)"?)?\]/g, (_m, k, v) => { attrs.push([k, v]); return ''; });
        let id = '';
        const classes = [];
        const tokens = rest.match(/([a-zA-Z0-9-]+|\.[\w-]+|#[\w-]+)/g) || [];
        for (const tok of tokens) {
            if (tok.startsWith('.')) classes.push(tok.slice(1));
            else if (tok.startsWith('#')) id = tok.slice(1);
            else if (/\./.test(tok) || node.tagName.toLowerCase() !== tok.toLowerCase()) return false;
        }
        if (id && node.getAttribute('id') !== id) return false;
        for (const c of classes) if (!node._classes.has(c)) return false;
        for (const [k, v] of attrs) {
            const val = node.getAttribute(k);
            if (val == null) return false;
            if (v != null && v !== '' && val !== v) return false;
        }
        return true;
    };
    const queryAll = (rootNode, selector) => {
        const out = [];
        const groups = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
        const walk = (node) => {
            for (const child of node.children) {
                for (const group of groups) {
                    const parts = group.split(/\s+/).filter(Boolean);
                    if (!matchesSimple(child, parts[parts.length - 1])) continue;
                    let ok = true;
                    let anc = child.parentNode;
                    for (let i = parts.length - 2; i >= 0 && ok; i--) {
                        let found = false;
                        while (anc) {
                            if (matchesSimple(anc, parts[i])) { found = true; break; }
                            anc = anc.parentNode;
                        }
                        if (!found) ok = false;
                    }
                    if (ok) { out.push(child); break; }
                }
                walk(child);
            }
        };
        walk(rootNode);
        return out;
    };

    const doc = { createElementNS: (_ns, tag) => { const n = mk(tag); n.ownerDocument = doc; return n; } };
    const root = mk('svg');
    root.ownerDocument = doc;
    const marker = (key, x, y) => {
        const el = mk('circle', { 'data-stop-id': key, cx: String(x), cy: String(y) }, ['metro-stop']);
        root.appendChild(el);
        return el;
    };
    const edge = (from, to, x1, y1, x2, y2) => {
        const el = mk('polyline', { 'data-from': from, 'data-to': to, points: `${x1},${y1} ${x2},${y2}` }, ['metro-edge']);
        root.appendChild(el);
        return el;
    };
    marker('A', 0, 100);
    marker('B', 100, 0);
    edge('A', 'B', 0, 96, 100, 2);
    edge('A', 'B', 0, 104, 100, 0);

    const guides = captureDragGuides(root, ['B']);
    assert.ok(guides, 'drag guides are created');
    assert.equal(root.querySelectorAll('.scheme-drag-guide').length, 2, 'both individual route guides are kept');
    const segGuides = root.querySelectorAll('.scheme-drag-segment-guide');
    assert.equal(segGuides.length, 1, 'routes sharing one segment produce one bold whole-segment guide');
    assert.equal(segGuides[0].getAttribute('data-segment-from'), 'A');
    assert.equal(segGuides[0].getAttribute('data-segment-to'), 'B');
    assert.equal(segGuides[0].getAttribute('stroke-width'), '2.6', 'whole-segment guide is thicker than the route guides');
    assert.equal(segGuides[0].getAttribute('x1'), '0');
    assert.equal(segGuides[0].getAttribute('y1'), '100');
    assert.equal(segGuides[0].getAttribute('x2'), '100');
    assert.equal(segGuides[0].getAttribute('y2'), '0');

    updateDragGuideAngles(root);
    let labels = root.querySelectorAll('.scheme-angle-label');
    const segLabel = labels.find((l) => l.getAttribute('data-angle-kind') === 'segment');
    assert.ok(segLabel, 'whole-segment angle label exists');
    assert.equal(segLabel.textContent, '45.0°', 'segment label reads the absolute angle from horizontal 0°');
    assert.ok(segLabel.getAttribute('class').includes('scheme-segment-angle-label'), 'segment label has its dominant class');

    shiftStopLive(root, 'B', 0, 0, 100, 100);
    updateDragGuideAngles(root);
    const movedGuide = root.querySelector('.scheme-drag-segment-guide');
    assert.equal(movedGuide.getAttribute('x2'), '200', 'bold guide follows the live stop');
    assert.equal(movedGuide.getAttribute('y2'), '100');
    labels = root.querySelectorAll('.scheme-angle-label');
    const movedLabel = labels.find((l) => l.getAttribute('data-angle-kind') === 'segment');
    assert.equal(movedLabel.textContent, '0.0°', 'segment angle updates to horizontal 0° while dragging');
    assert.ok(labels.some((l) => l.getAttribute('data-angle-kind') === 'delta'), 'individual delta labels are still shown');

    updateDragGuideAngles(root, { showAngles: false });
    assert.equal(root.querySelectorAll('.scheme-drag-angles').length, 0, 'angle labels hide when the angle checkbox is off');
});

check('changes list order: newest change is first and keeps its place', () => {
    const A = { kind: 'marker', key: 'stopA', label: 'Stop A', detail: 'moved 10, 0 px' };
    const B = { kind: 'manual', key: 'stopB', label: 'Label B', detail: 'side left' };
    const C = { kind: 'order', key: 'stopA', label: 'Marker order', detail: '2 routes' };
    let st = { stamps: {}, seq: 0 };
    // First call: every row is new, the last one listed is on top.
    let r = stampChangesNewestFirst([A, B], st);
    assert.deepEqual(r.changes.map((c) => c.key), ['stopB', 'stopA']);
    assert.equal(r.seq, 2);
    // A new edit lands on top.
    r = stampChangesNewestFirst([A, B, C], { stamps: r.stamps, seq: r.seq });
    assert.deepEqual(r.changes.map((c) => c.key), ['stopA', 'stopB', 'stopA']);
    assert.equal(r.changes[0].kind, 'order');
    st = { stamps: r.stamps, seq: r.seq };
    // No change: order and stamps stay as they are.
    const same = stampChangesNewestFirst([A, B, C], st);
    assert.deepEqual(same.changes.map((c) => c.key), ['stopA', 'stopB', 'stopA']);
    assert.equal(same.seq, 3);
    // Edit an older row again: it moves to the top.
    const A2 = { ...A, detail: 'moved 20, 0 px' };
    const moved = stampChangesNewestFirst([A2, B, C], { stamps: same.stamps, seq: same.seq });
    assert.deepEqual(moved.changes.map((c) => c.key), ['stopA', 'stopA', 'stopB']);
    assert.equal(moved.changes[0].detail, 'moved 20, 0 px');
    assert.equal(moved.seq, 4);
    // A reverted row leaves the stamps; added back, it counts as new.
    const dropped = stampChangesNewestFirst([A2, C], { stamps: moved.stamps, seq: moved.seq });
    assert.ok(!dropped.stamps['manual:stopB'], 'a reverted row must not keep its stamp');
    assert.equal(dropped.seq, 4, 'rows that did not change keep their stamps');
    const back = stampChangesNewestFirst([A2, B, C], { stamps: dropped.stamps, seq: dropped.seq });
    assert.equal(back.changes[0].key, 'stopB', 'a row added back sits on top');
    assert.equal(back.seq, 5);
    // Empty input is safe.
    const empty = stampChangesNewestFirst([], { stamps: {}, seq: 0 });
    assert.deepEqual(empty, { changes: [], stamps: {}, seq: 0 });
    return 'newest first, stable, a changed row moves to top';
});

check('route colour helpers: one colour, colour-free metro key, redraw recolour', () => {
    assert.equal(normalizeRouteColor('#00AA55'), '00aa55');
    assert.equal(normalizeRouteColor(' 0a5 '), '00aa55', 'short hex expands to six digits');
    assert.equal(normalizeRouteColor('not-a-colour'), '', 'a non-colour is rejected');
    let edits = routeColorEditsAfter({}, 'Op||1', '0d6efd', '#00aa55');
    assert.deepEqual(edits, { 'Op||1': { from: '0d6efd', to: '00aa55' } });
    edits = routeColorEditsAfter(edits, 'Op||1', '00aa55', '123456');
    assert.deepEqual(edits, { 'Op||1': { from: '0d6efd', to: '123456' } }, 'second change keeps the original colour');
    assert.deepEqual(routeColorEditsAfter(edits, 'Op||1', '123456', '#0d6efd'), {}, 'picking the original back clears the edit');
    assert.deepEqual(routeColorEditsAfter({}, 'Op||1', '', '00aa55'), { 'Op||1': { from: '', to: '00aa55' } });
    const k1 = metroRoutesKeyFor('metro', new Set(['Op||1', 'Op||2']));
    const k2 = metroRoutesKeyFor('metro', new Set(['Op||2', 'Op||1']));
    assert.equal(k1, k2, 'the metro key does not depend on order');
    assert.ok(!/0d6efd|00aa55/i.test(k1), 'the metro key carries no colour');
    const gj = {
        type: 'FeatureCollection',
        features: [
            { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: { id: 's1' } },
            { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: { id: 'seg', from: 's1', to: 's2', lines: [
                { id: 'Op||1', label: '1', color: '#0d6efd' },
                { id: 'Op||2', label: '2', color: '#e03131' },
            ] } },
        ],
    };
    const recol = recolorMetroGeojson(gj, { 'Op||1': '00aa55' });
    const lines = recol.features[1].properties.lines;
    assert.equal(lines.find((l) => l.id === 'Op||1').color, '#00aa55', 'matching line takes the new colour');
    assert.equal(lines.find((l) => l.id === 'Op||2').color, '#e03131', 'other routes keep their colour');
    assert.deepEqual(recol.features[1].geometry, gj.features[1].geometry, 'layout coordinates do not change');
    assert.equal(recol.features[1].properties.id, 'seg', 'edge id does not change');
    assert.equal(gj.features[1].properties.lines[0].color, '#0d6efd', 'input geojson is not mutated');
    assert.equal(recolorMetroGeojson(gj, {}), gj, 'no colour change returns the same object');
    return 'normalise, edit map, colour-free key, line recolour without layout change';
});

check('scheme library: routeUidOf is stable and newRouteUid makes unique ids', () => {
    const a = routeUidOf('Op', 'Route 1');
    assert.equal(a, routeUidOf('Op', 'Route 1'), 'same operator and route give the same uid');
    assert.match(a, /^rt_[0-9a-f]{16}$/);
    assert.equal(a, `rt_${hashString('Op||Route 1')}`, 'uid uses op||route with the shared hash');
    assert.notEqual(a, routeUidOf('Op', 'Route 2'), 'a different route gives a different uid');
    assert.notEqual(a, routeUidOf('Other', 'Route 1'), 'a different operator gives a different uid');
    const ids = Array.from({ length: 12 }, () => newRouteUid());
    for (const id of ids) assert.match(id, /^rt_[0-9a-f]{12}$/);
    assert.equal(new Set(ids).size, ids.length, 'new random uids differ per call');
    return 'stable routeUidOf and 12 unique random route ids';
});

check('scheme library: normalizeRouteUids repairs missing, junk and duplicate route uids', () => {
    const kept = { uid: 'rt_keepme', stopRefs: ['s1'] };
    const ops = {
        Op: { routes: {
            Good: kept,
            Missing: { stopRefs: ['s2'] },
            Junk: { uid: 42 },
            Blank: { uid: 'not-a-route-uid' },
            DupA: { uid: 'rt_dup' },
            DupB: { uid: 'rt_dup' },
            DupC: { uid: 'rt_dup' },
        } },
        NullOp: null,
        NoRoutes: {},
    };
    const out = normalizeRouteUids(ops);
    assert.equal(out, ops, 'returns the same operators object');
    assert.equal(ops.Op.routes.Good.uid, 'rt_keepme', 'valid uid stays');
    assert.equal(ops.Op.routes.Good.stopRefs, kept.stopRefs, 'route fields stay');
    assert.equal(ops.Op.routes.Missing.uid, routeUidOf('Op', 'Missing'), 'missing uid is derived from op and route key');
    assert.equal(ops.Op.routes.Junk.uid, routeUidOf('Op', 'Junk'), 'number uid is junk and replaced');
    assert.equal(ops.Op.routes.Blank.uid, routeUidOf('Op', 'Blank'), 'non-route uid is junk and replaced');
    assert.equal(ops.Op.routes.DupA.uid, 'rt_dup', 'first duplicate keeps its uid');
    assert.equal(ops.Op.routes.DupB.uid, 'rt_dup_2', 'later duplicate gets _2');
    assert.equal(ops.Op.routes.DupC.uid, 'rt_dup_3', 'third duplicate gets _3');
    const snapshot = JSON.stringify(ops);
    normalizeRouteUids(ops);
    assert.equal(JSON.stringify(ops), snapshot, 'second pass changes nothing');
    assert.equal(normalizeRouteUids(null), null, 'null input stays null');
    return 'keeps valid uids, repairs missing and junk uids, suffixes duplicates, idempotent';
});

check('scheme library: normalizeSchemeLibrary keeps a good block and is idempotent', () => {
    const goodBlock = {
        version: 1,
        junk: 'drop me',
        master: {
            mode: 'metro',
            settings: { fontSize: 15, showLabels: true, nested: { gap: 4 } },
            updatedAt: '2026-12-23T10:00:00.000Z',
            updatedBy: 'owner@example.com',
            junk: true,
            edits: {
                markers: { s1: { dx: 10, dy: -4 } },
                anchorStopId: 's1',
            },
        },
        items: [{
            id: 'sch_1',
            name: 'Centre',
            mode: 'metro',
            routeRefs: [{ uid: 'rt_a1b2c3d4', key: 'Op||Route 1', op: 'Op', name: 'Route 1' }],
            view: {
                selMode: 'routes', focalStopId: null, includeOpposite: true,
                firstNEnabled: true, firstN: 8, collapse: false,
                settings: { sheetSize: 'A4', marks: true },
            },
            anchor: {
                nodes: { s1: [10, 20], s2: [30, 40] },
                edges: [{ id: 'e1', from: 's1', to: 's2', routes: ['rt_a1b2c3d4'] }],
            },
            createdAt: '2026-12-23T10:00:00.000Z',
            updatedAt: '2026-12-23T10:05:00.000Z',
            updatedBy: 'owner@example.com',
            junk: 'drop me',
            edits: {
                markers: { s2: { dx: -4, dy: 6 } },
                transferLinks: [{ from: 's1', to: 's2', style: 'dotted' }],
            },
        }],
    };
    const clean = normalizeSchemeLibrary(goodBlock);
    assert.ok(clean, 'good block is kept');
    assert.equal(clean.version, 1);
    assert.equal('junk' in clean, false, 'top-level unknown key is dropped');
    assert.equal(clean.master.mode, 'metro');
    assert.deepEqual(clean.master.settings, { fontSize: 15, showLabels: true, nested: { gap: 4 } });
    assert.equal(clean.master.updatedAt, '2026-12-23T10:00:00.000Z');
    assert.equal(clean.master.updatedBy, 'owner@example.com');
    assert.equal('junk' in clean.master, false, 'master unknown key is dropped');
    assert.equal('anchor' in clean.master, false, 'master has no anchor field');
    assert.equal(clean.master.edits.markers.s1.dx, 10);
    assert.equal(clean.master.edits.markers.s1.dy, -4);
    assert.equal(clean.master.edits.anchorStopId, 's1');
    assert.equal(clean.items.length, 1);
    const item = clean.items[0];
    assert.equal(item.id, 'sch_1');
    assert.equal(item.name, 'Centre');
    assert.equal(item.mode, 'metro');
    assert.equal('junk' in item, false, 'item unknown key is dropped');
    assert.deepEqual(item.routeRefs, goodBlock.items[0].routeRefs);
    assert.deepEqual(item.view, goodBlock.items[0].view);
    assert.deepEqual(item.anchor, goodBlock.items[0].anchor);
    assert.equal(item.createdAt, '2026-12-23T10:00:00.000Z');
    assert.equal(item.updatedAt, '2026-12-23T10:05:00.000Z');
    assert.equal(item.updatedBy, 'owner@example.com');
    assert.equal(item.edits.markers.s2.dx, -4);
    assert.equal(item.edits.markers.s2.dy, 6);
    assert.deepEqual(item.edits.transferLinks, [{ id: 's1||s2', from: 's1', to: 's2', style: 'dotted' }]);
    assert.deepEqual(item.edits.directionArrows, []);
    assert.equal(item.edits.geometryEdits.edges && Object.keys(item.edits.geometryEdits.edges).length, 0);
    const twice = normalizeSchemeLibrary(clean);
    assert.deepEqual(twice, clean, 'second pass gives the same block');
    assert.equal(JSON.stringify(twice), JSON.stringify(clean), 'stored JSON is stable');
    return 'keeps master and item fields, drops unknown keys, edits cleaned, idempotent';
});

check('scheme library: master edits merge first, then selection overrides per key', () => {
    const master = {
        markers: {
            A: { dx: 0.01, dy: 0.02 },
            B: { dx: 0.03, dy: 0.04 },
        },
        anchorStopId: 'A',
        geometryEdits: {
            edges: { e1: { coords: [[0, 0], [8, 8]], ids: ['', ''] } },
            removedWaypoints: ['w1'],
        },
        nodeOrders: { A: ['R1', 'R2'] },
        chainBorders: { start: 'A', end: 'B' },
        manual: { A: { side: 'left' }, B: { highlight: true } },
        lineStyles: {
            routeStyles: { R1: 'dashed' },
            perSegment: { R1: true },
            segmentStyles: { R1: { seg1: 'track' } },
            options: { haloWidth: 2.5 },
        },
        transferLinks: [{ id: 'A||B', from: 'A', to: 'B', style: 'dotted' }],
        directionArrows: [{ id: 'e1', edgeId: 'e1', from: 'A', to: 'B', direction: 'forward' }],
    };
    const selection = {
        markers: { B: { dx: 0.05, dy: 0.06 }, C: { dx: 0.07, dy: 0.08 } },
        anchorStopId: 'C',
        geometryEdits: {
            edges: { e2: { coords: [[8, 8], [16, 16]], ids: ['', ''] } },
            removedWaypoints: ['w2'],
        },
        nodeOrders: { B: ['R2', 'R1'] },
        chainBorders: { start: 'B', end: 'C' },
        manual: { B: { side: 'right' }, C: { hiddenLabel: true } },
        lineStyles: {
            routeStyles: { R2: 'outline' },
            perSegment: { R2: true },
            segmentStyles: { R2: { seg2: 'halo' } },
            options: { haloWidth: 3 },
        },
        transferLinks: [{ id: 'B||C', from: 'B', to: 'C', style: 'connector' }],
        directionArrows: [{ id: 'e2', edgeId: 'e2', from: 'B', to: 'C', direction: 'reverse' }],
    };
    const merged = mergeEditorWorkEdits(master, selection);
    assert.deepEqual(merged.markers.A, { dx: 0.01, dy: 0.02 }, 'master marker A stays');
    assert.deepEqual(merged.markers.B, { dx: 0.05, dy: 0.06 }, 'selection marker B overrides master B');
    assert.deepEqual(merged.markers.C, { dx: 0.07, dy: 0.08 }, 'selection marker C is added');
    assert.equal(merged.anchorStopId, 'C', 'selection scalar overrides master');
    assert.ok(merged.geometryEdits.edges.e1 && merged.geometryEdits.edges.e2, 'geometry edges merge per edge key');
    assert.deepEqual(merged.geometryEdits.removedWaypoints, ['w1', 'w2'], 'removed waypoints add up');
    assert.deepEqual(merged.nodeOrders, { A: ['R1', 'R2'], B: ['R2', 'R1'] }, 'node orders merge per node key');
    assert.deepEqual(merged.chainBorders, { start: 'B', end: 'C' }, 'selection chain borders override master');
    assert.deepEqual(merged.manual.A, { side: 'left' });
    assert.deepEqual(merged.manual.B, { side: 'right' });
    assert.deepEqual(merged.manual.C, { hiddenLabel: true });
    assert.deepEqual(merged.lineStyles.routeStyles, { R1: 'dashed', R2: 'outline' });
    assert.deepEqual(merged.lineStyles.perSegment, { R1: true, R2: true });
    assert.deepEqual(merged.lineStyles.segmentStyles, { R1: { seg1: 'track' }, R2: { seg2: 'halo' } });
    assert.equal(merged.lineStyles.options.haloWidth, 3, 'selection line style option overrides');
    assert.equal(merged.lineStyles.options.dashLength, DEFAULT_LINE_STYLE_OPTIONS.dashLength, 'missing option keeps the default');
    assert.deepEqual(merged.transferLinks.map((x) => x.id), ['A||B', 'B||C'], 'links merge by id');
    assert.deepEqual(merged.directionArrows.map((x) => x.id), ['e1', 'e2'], 'arrows merge by id');

    // The selection stores only what differs from the master.
    const override = editorWorkOverride(merged, master);
    assert.deepEqual(Object.keys(override.markers).sort(), ['B', 'C'], 'only changed or new markers are stored as overrides');
    assert.equal(override.anchorStopId, 'C');
    assert.deepEqual(Object.keys(override.geometryEdits.edges), ['e2']);
    assert.deepEqual(override.geometryEdits.removedWaypoints, ['w2']);
    assert.deepEqual(Object.keys(override.nodeOrders), ['B']);
    assert.deepEqual(Object.keys(override.manual).sort(), ['B', 'C']);
    assert.deepEqual(override.lineStyles.routeStyles, { R2: 'outline' });
    assert.deepEqual(override.transferLinks.map((x) => x.id), ['B||C']);
    assert.deepEqual(override.directionArrows.map((x) => x.id), ['e2']);
    assert.deepEqual(mergeEditorWorkEdits(master, override), merged, 'master plus stored override equals the merged work');
    assert.deepEqual(editorWorkOverride(master, master), sanitizeEditorWorkEdits({}), 'unchanged work stores no overrides');
    assert.equal(newSchemeId([]), 'sch_1');
    assert.equal(newSchemeId([{ id: 'sch_1' }, { id: 'sch_3' }]), 'sch_4', 'new id skips used ids');
    assert.equal(newSchemeId([{ id: 'sch_1' }]), 'sch_2');
    return 'master then selection per key; selection stores only its own overrides';
});

check('scheme library: normalizeSchemeLibrary drops junk items and bad blocks', () => {
    assert.equal(normalizeSchemeLibrary(null), null);
    assert.equal(normalizeSchemeLibrary('junk'), null);
    assert.equal(normalizeSchemeLibrary([]), null);
    assert.equal(normalizeSchemeLibrary({}), null, 'no master gives null');
    assert.equal(normalizeSchemeLibrary({ master: { mode: 'bogus' }, items: [] }), null, 'bad master mode gives null');
    assert.equal(normalizeSchemeLibrary({ master: 'junk', items: [] }), null);
    const clean = normalizeSchemeLibrary({
        version: 99,
        master: { mode: 'thermometer' },
        items: [
            null,
            'junk',
            [],
            { id: '', name: 'No id', mode: 'metro' },
            { id: 'sch_no_name', name: '   ', mode: 'metro' },
            { id: 'sch_bad_mode', name: 'Bad mode', mode: 'other' },
            { id: 'sch_keep', name: 'First', mode: 'geographic' },
            { id: 'sch_keep', name: 'Duplicate id', mode: 'geographic' },
            { id: 'sch_keep2', name: 'Second', mode: 'metrom' },
        ],
    });
    assert.ok(clean);
    assert.equal(clean.version, 1, 'library version is always 1');
    assert.equal(clean.master.mode, 'thermometer');
    assert.deepEqual(clean.master.settings, {});
    assert.equal(clean.master.edits.anchorStopId, null);
    assert.equal(clean.items.length, 1, 'only the valid first item stays');
    assert.equal(clean.items[0].id, 'sch_keep');
    assert.equal(clean.items[0].name, 'First');
    const allJunk = normalizeSchemeLibrary({
        master: { mode: 'metro' },
        items: [null, 'junk', { id: 'bad', name: 'Bad', mode: 'nope' }],
    });
    assert.ok(allJunk, 'valid master with only bad items keeps an empty list');
    assert.deepEqual(allJunk.items, []);
    return 'null for bad blocks, junk items dropped, duplicate ids dropped';
});

check('scheme library: normalizeSchemeLibrary sanitises edits', () => {
    const badEdits = {
        markers: {
            good: { dx: '10', dy: -4, rotation: 370, markerRows: 99, shape: 'nonsense' },
            bad: 'junk',
            empty: { shape: 'nonsense' },
        },
        anchorStopId: '',
        geometryEdits: {
            edges: { e1: { coords: [[0, 0], [5, 5]], ids: ['a', 'b'] }, bad: { coords: [[0, 0]] } },
            removedWaypoints: ['w1', 'w1', ''],
        },
        lineStyles: {
            routeStyles: { r1: 'dashed', r2: 'nonsense' },
            perSegment: { r1: true, r2: false },
            segmentStyles: { r1: { seg1: 'track', seg2: 'nonsense' } },
            options: { dashLength: 8 },
        },
        transferLinks: [
            { from: 'a', to: 'b', style: 'dotted' },
            { from: 'a', to: 'c', style: 'nonsense' },
        ],
        directionArrows: [
            { from: 'a', to: 'b', direction: 'reverse' },
            { from: 'a', to: 'a' },
        ],
        unknownKey: true,
    };
    const clean = normalizeSchemeLibrary({
        master: { mode: 'metro', edits: badEdits },
        items: [{ id: 'sch_e', name: 'Edits', mode: 'metro', edits: badEdits }],
    });
    assert.ok(clean);
    for (const edits of [clean.master.edits, clean.items[0].edits]) {
        assert.equal('unknownKey' in edits, false, 'unknown edit keys are dropped');
        assert.equal(edits.markers.good.dx, 10);
        assert.equal(edits.markers.good.dy, -4);
        assert.equal(edits.markers.good.rotation, 10, 'rotation is wrapped');
        assert.equal(edits.markers.good.markerRows, 8, 'marker rows are clamped');
        assert.equal('shape' in edits.markers.good, false, 'bad marker shape is dropped');
        assert.equal(edits.markers.bad, undefined);
        assert.equal(edits.markers.empty, undefined);
        assert.equal(edits.anchorStopId, null);
        assert.deepEqual(edits.geometryEdits.edges.e1.coords, [[0, 0], [5, 5]]);
        assert.equal(edits.geometryEdits.edges.bad, undefined);
        assert.deepEqual(edits.geometryEdits.removedWaypoints, ['w1']);
        assert.deepEqual(edits.lineStyles.routeStyles, { r1: 'dashed' });
        assert.deepEqual(edits.lineStyles.perSegment, { r1: true });
        assert.deepEqual(edits.lineStyles.segmentStyles, { r1: { seg1: 'track' } });
        assert.equal(edits.lineStyles.options.dashLength, 8);
        assert.deepEqual(edits.transferLinks, [{ id: 'a||b', from: 'a', to: 'b', style: 'dotted' }]);
        assert.equal(edits.directionArrows.length, 1);
        assert.equal(edits.directionArrows[0].direction, 'reverse');
    }
    return 'marker, geometry, line style, link and arrow edits go through the editor sanitiser';
});

check('scheme library: add route ref and refresh the op/name snapshot while keeping missing routes', () => {
    const t1 = routeRefFor('Op', 'T1', { uid: 'rt_t1', name: 'One' });
    assert.deepEqual(t1, { uid: 'rt_t1', key: 'Op||T1', op: 'Op', name: 'One' });
    const t2 = routeRefFor('Op', 'T2', { uid: 'rt_t2', number: '2' });
    assert.deepEqual(t2, { uid: 'rt_t2', key: 'Op||T2', op: 'Op', name: '2' });
    const generated = routeRefFor('Other', 'R', {});
    assert.equal(generated.uid, routeUidOf('Other', 'R'), 'a missing uid uses the stable route uid');
    const before = [{ uid: 'rt_t1', key: 'Op||T1', op: 'Op', name: 'One' }];
    const added = addSchemeRouteRef(before, t2);
    assert.equal(added.length, 2, 'a new route joins the selection');
    assert.deepEqual(added[1], t2);
    assert.equal(addSchemeRouteRef(added, t2).length, 2, 'a duplicate uid is not added twice');
    assert.equal(addSchemeRouteRef(added, { uid: 'junk' }).length, 2, 'a bad ref is dropped');
    const missing = { uid: 'rt_gone', key: 'Old||Gone', op: 'Old', name: 'Gone' };
    const withMissing = addSchemeRouteRef(added, missing);
    const refreshed = refreshSchemeRouteRefs(withMissing, [
        { uid: 'rt_t1', key: 'NewOp||Renamed', op: 'NewOp', name: 'Renamed' },
        { uid: 'rt_t2', key: 'Op||T2', op: 'Op', name: 'Two' },
    ]);
    assert.deepEqual(refreshed[0], { uid: 'rt_t1', key: 'NewOp||Renamed', op: 'NewOp', name: 'Renamed' }, 'live op and name refresh');
    assert.deepEqual(refreshed[1], { uid: 'rt_t2', key: 'Op||T2', op: 'Op', name: 'Two' });
    assert.deepEqual(refreshed[2], missing, 'a missing route keeps its stored ref');
    return 'add dedupes by uid; refresh rewrites live refs and keeps missing ones';
});

check('scheme library: normalizeSchemeLibrary cleans the anchor', () => {
    const clean = normalizeSchemeLibrary({
        master: { mode: 'metro', anchor: { nodes: { junk: [1, 2] } } },
        items: [
            {
                id: 'sch_a', name: 'Anchor', mode: 'metro',
                routeRefs: [
                    { uid: 'rt_ok', key: 'Op||R', op: 'Op', name: 'R' },
                    { uid: 'junk', key: 'Op||X', op: 'Op', name: 'X' },
                    { foo: 1 },
                    { uid: 'rt_ok', key: 'Op||R', op: 'Op', name: 'R' },
                ],
                anchor: {
                    nodes: {
                        s1: [10, 20],
                        badStr: ['10', 20],
                        badLen: [1, 2, 3],
                        badNaN: [NaN, 0],
                        badObj: { x: 1, y: 2 },
                    },
                    edges: [
                        { id: 'e1', from: 's1', to: 's2', routes: ['rt_1', 5, '', 'rt_1'] },
                        { id: '', from: 's1', to: 's2' },
                        { id: 'e2', from: 's1' },
                        null,
                    ],
                },
            },
            {
                id: 'sch_n', name: 'Junk anchor', mode: 'metro',
                anchor: { nodes: { bad: ['x', 2] }, edges: [{ id: '', from: 'a', to: 'b' }] },
            },
        ],
    });
    assert.ok(clean);
    assert.equal('anchor' in clean.master, false, 'master anchor is not kept');
    assert.deepEqual(clean.items[0].routeRefs, [{ uid: 'rt_ok', key: 'Op||R', op: 'Op', name: 'R' }], 'only valid unique route refs stay');
    assert.deepEqual(clean.items[0].anchor, {
        nodes: { s1: [10, 20] },
        edges: [{ id: 'e1', from: 's1', to: 's2', routes: ['rt_1'] }],
    });
    assert.equal(clean.items[1].anchor, null, 'all-junk anchor becomes null');
    return 'keeps only string ids and finite coordinate pairs, drops junk nodes, edges and refs';
});

check('scheme library: fork gets a new route uid and keeps its own stopRefs, and a rename keeps the uid', () => {
    const saved = {
        operators: state.operators,
        activeOperatorName: state.activeOperatorName,
        activeRouteName: state.activeRouteName,
        _activeRouteMine: state._activeRouteMine,
        isViewingShared: state.isViewingShared,
        isWorkspaceLocked: state.isWorkspaceLocked,
        updateUI: window.updateUI,
    };
    try {
        window.updateUI = () => {};
        state.isViewingShared = false;
        state.isWorkspaceLocked = false;
        state.operators = {
            Op: { visible: true, routes: {
                Parent: {
                    uid: 'rt_parent_uid',
                    stopRefs: [{ id: 's1', isEndStop: true }, { id: 's2', isEndStop: false }],
                    startBoundaries: ['s1'], endBoundaries: ['s2'],
                    visible: true, creator: '', category: 'current', color: '0d6efd',
                    annualRidership: 0, mode: 'bus', number: 'Parent', name: '',
                },
            } },
        };
        window.forkRoute('Op', 'Parent');
        const routes = state.operators.Op.routes;
        const parent = routes.Parent;
        const forkKey = Object.keys(routes).find((key) => key !== 'Parent');
        assert.ok(forkKey, 'fork route is created');
        const fork = routes[forkKey];
        assert.equal(parent.uid, 'rt_parent_uid', 'parent keeps its uid');
        assert.match(fork.uid, /^rt_[0-9a-f]{12}$/);
        assert.notEqual(fork.uid, parent.uid, 'fork gets a new uid');
        assert.notEqual(fork.stopRefs, parent.stopRefs, 'fork has its own stopRefs array');
        assert.deepEqual(fork.stopRefs, parent.stopRefs, 'fork keeps the source stop list');
        fork.stopRefs[0].id = 'changed';
        assert.equal(parent.stopRefs[0].id, 's1', 'editing fork stopRefs does not change the parent');
        // A rename keeps the route object, so the uid stays.
        const moved = fork;
        delete routes[forkKey];
        routes.Renamed = moved;
        normalizeRouteUids(state.operators);
        assert.equal(routes.Renamed.uid, fork.uid, 'rename keeps the route object uid');
    } finally {
        state.operators = saved.operators;
        state.activeOperatorName = saved.activeOperatorName;
        state.activeRouteName = saved.activeRouteName;
        state._activeRouteMine = saved._activeRouteMine;
        state.isViewingShared = saved.isViewingShared;
        state.isWorkspaceLocked = saved.isWorkspaceLocked;
        window.updateUI = saved.updateUI;
    }
    return 'new fork uid, separate stopRefs, rename keeps the uid';
});

check('auto-place: known stops keep their position and get no new marker', () => {
    const out = autoPlaceRouteStops({
        routeStops: ['A', 'B'],
        placedPositions: { A: { x: 10, y: 20 }, B: { x: 30, y: 40 } },
        mapPositions: { A: { x: 10, y: 20 }, B: { x: 30, y: 40 } },
    });
    assert.deepEqual(out.placed, {}, 'known stops are not placed again');
    assert.deepEqual(out.skipped, []);
    return 'known stops stay on the canvas';
});

check('auto-place: a missing stop between adjacent known stops sits on the link by route distance share', () => {
    const map = { A: { x: 0, y: 0 }, K: { x: 10, y: 0 }, B: { x: 40, y: 0 } };
    const out = autoPlaceRouteStops({
        routeStops: ['A', 'K', 'B'],
        placedPositions: { A: { x: 100, y: 100 }, B: { x: 300, y: 100 } },
        mapPositions: map,
    });
    assert.equal(out.how.K, 'link');
    const share = 10 / 40;
    const wantX = Math.round((100 + 200 * share) * 100) / 100;
    assert.equal(out.placed.K.x, wantX, `expected x ${wantX}, got ${out.placed.K.x}`);
    assert.equal(out.placed.K.y, 100, 'horizontal link stays horizontal');
    assert.equal(out.placed.K.y, out.placed.K.y);
    return 'route distance share 10/40 puts K at 1/4 of the link';
});

check('auto-place: snapped position follows the nearest 45°/90° ray from the reference stop', () => {
    const out = autoPlaceRouteStops({
        routeStops: ['A', 'K', 'B'],
        placedPositions: { A: { x: 0, y: 0 }, B: { x: 100, y: 30 } },
        mapPositions: { A: { x: 0, y: 0 }, K: { x: 10, y: 0 }, B: { x: 20, y: 0 } },
    });
    assert.equal(out.how.K, 'link');
    assert.equal(out.placed.K.y, 0, 'a shallow link snaps to the horizontal ray');
    assert.equal(out.placed.K.x, 52.2, 'the length from A is kept');
    return 'raw (50, 15) snaps to (52.2, 0)';
});

check('auto-place: missing stops whose known neighbours are not adjacent use their own map position', () => {
    const out = autoPlaceRouteStops({
        routeStops: ['A', 'X', 'Y', 'B'],
        placedPositions: { A: { x: 0, y: 0 }, B: { x: 400, y: 0 } },
        mapPositions: { A: { x: 0, y: 0 }, X: { x: 40, y: 40 }, Y: { x: 120, y: 40 }, B: { x: 200, y: 0 } },
    });
    assert.equal(out.how.X, 'map');
    assert.equal(out.how.Y, 'map');
    assert.deepEqual(out.placed.X, { x: 40, y: 40 }, 'X uses its map position on the 45° ray from A');
    assert.equal(out.placed.Y.y, 0, 'Y snaps to the horizontal ray from A');
    assert.equal(out.placed.Y.x, 126.49, 'Y keeps its distance from A');
    return 'map position wins when the gap has more than one missing stop';
});

check('auto-place: a missing stop beyond an end starts at the nearest known stop along the route bearing', () => {
    const out = autoPlaceRouteStops({
        routeStops: ['M', 'A', 'B', 'N'],
        placedPositions: { A: { x: 100, y: 100 }, B: { x: 200, y: 100 } },
        mapPositions: { M: { x: 90, y: 80 }, A: { x: 100, y: 100 }, B: { x: 200, y: 100 }, N: { x: 220, y: 130 } },
    });
    assert.equal(out.how.M, 'end');
    assert.equal(out.how.N, 'end');
    assert.deepEqual(out.placed.M, { x: 84.19, y: 84.19 }, 'leading stop follows the route bearing on the 225° ray');
    assert.deepEqual(out.placed.N, { x: 225.5, y: 125.5 }, 'trailing stop follows the route bearing on the 45° ray');
    return 'end stops take the route bearing from the nearest known stop';
});

check('auto-place: a route with no known stops uses map positions; empty input is safe', () => {
    const out = autoPlaceRouteStops({
        routeStops: ['P', 'Q'],
        placedPositions: {},
        mapPositions: { P: { x: 10, y: 20 }, Q: { x: 30, y: 50 } },
    });
    assert.deepEqual(out.placed, { P: { x: 10, y: 20 }, Q: { x: 30, y: 50 } });
    assert.equal(out.how.P, 'map');
    const empty = autoPlaceRouteStops({});
    assert.deepEqual(empty.placed, {});
    return 'map positions place a route with no canvas anchor';
});

check('auto-place: autoPlaced marker flag survives sanitizeMarkerEdits and only true is kept', () => {
    const clean = sanitizeMarkerEdits({
        s1: { autoPlaced: true },
        s2: { autoPlaced: false },
        s3: { autoPlaced: true, dx: 0.1 },
        s4: { autoPlaced: 'yes' },
    });
    assert.deepEqual(clean, {
        s1: { autoPlaced: true },
        s3: { autoPlaced: true, dx: 0.1 },
    });
    return 'auto-placed marks store with the marker edits';
});

check('layout anchor: builds nodes and edges from metro geojson, splits bends into junction nodes, cleans idempotently', () => {
    const geo = {
        type: 'FeatureCollection',
        features: [
            { type: 'Feature', geometry: { type: 'Point', coordinates: [55.95, 54.73] }, properties: { id: 'cs_a', station_id: 'cs_a' } },
            { type: 'Feature', geometry: { type: 'Point', coordinates: [55.96, 54.74] }, properties: { id: 'cs_b', station_id: 'cs_b' } },
            {
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: [[55.95, 54.73], [55.955, 54.735], [55.96, 54.74]] },
                properties: { id: '0xedge', from: 'cs_a', to: 'cs_b', lines: [{ id: 'Op||R1', label: '1', color: 'e11a2a' }] },
            },
        ],
    };
    const anchor = anchorFromMetroGeojson(geo, { 'Op||R1': 'rt_r1' });
    assert.deepEqual(anchor.nodes.cs_a, [55.95, 54.73]);
    assert.deepEqual(anchor.nodes.cs_b, [55.96, 54.74]);
    assert.deepEqual(anchor.nodes['jn:0xedge:1'], [55.955, 54.735], 'bend becomes a junction node');
    assert.equal(anchor.edges.length, 2, 'a bent edge splits into two end pairs');
    assert.deepEqual(anchor.edges[0].routes, ['rt_r1']);
    assert.equal('coords' in anchor.edges[0], false, 'the anchor stores no road polyline');
    const ids = anchor.edges.map((e) => e.id).sort();
    assert.deepEqual(ids, ['0xedge', '0xedge:e1']);
    const lib1 = normalizeSchemeLibrary({ master: { mode: 'metro', edits: {} }, items: [{ id: 'sch_a', name: 'A', mode: 'metro', anchor }] });
    const lib2 = normalizeSchemeLibrary(JSON.parse(JSON.stringify(lib1)));
    assert.deepEqual(lib2, lib1, 'anchor cleaning is idempotent');
    return 'nodes, junction split, route uids, no road polyline, idempotent';
});

check('layout anchor: adding a route shares an existing edge and adds missing stop nodes', () => {
    const base = {
        nodes: { cs_a: [55.95, 54.73], cs_b: [55.96, 54.74] },
        edges: [{ id: 'e_ab', from: 'cs_a', to: 'cs_b', routes: ['rt_r1'] }],
    };
    const next = anchorAddRoute(base, {
        routeStops: ['cs_a', 'cs_b', 'cs_c'],
        uid: 'rt_r2',
        placedNodes: { cs_c: [55.955, 54.735] },
    });
    assert.deepEqual(next.nodes.cs_c, [55.955, 54.735], 'missing stop joins the anchor nodes');
    assert.equal(next.edges.length, 2, 'the shared pair keeps one edge and one new pair joins');
    const ab = next.edges.find((e) => e.from === 'cs_a' && e.to === 'cs_b');
    assert.ok(ab, 'shared edge is still there');
    assert.deepEqual(ab.routes, ['rt_r1', 'rt_r2'], 'shared edge carries both route uids');
    const bc = next.edges.find((e) => e.from === 'cs_b' && e.to === 'cs_c');
    assert.ok(bc && bc.routes.includes('rt_r2'), 'new pair takes the added route');
    const again = anchorAddRoute(next, { routeStops: ['cs_a', 'cs_b'], uid: 'rt_r2' });
    assert.deepEqual(again.edges.find((e) => e.from === 'cs_a' && e.to === 'cs_b').routes, ['rt_r1', 'rt_r2'], 'uid is not duplicated');
    return 'one edge per stop pair; route uid added once';
});

check('layout anchor: metroGeojsonFromAnchor rebuilds points and lines and skips missing routes', () => {
    const anchor = {
        nodes: { cs_a: [55.95, 54.73], cs_b: [55.96, 54.74], cs_c: [55.955, 54.735] },
        edges: [
            { id: 'e1', from: 'cs_a', to: 'cs_b', routes: ['rt_r1', 'rt_r2'] },
            { id: 'e2', from: 'cs_b', to: 'cs_c', routes: ['rt_gone'] },
        ],
    };
    const geo = metroGeojsonFromAnchor(anchor, {
        canonicalById: {
            cs_a: { id: 'cs_a', label: 'Alpha', members: ['s1'], routeIds: ['Op||R1'], terminal: true },
            cs_b: { id: 'cs_b', label: 'Beta', members: ['s2'], routeIds: ['Op||R1'] },
            cs_c: { id: 'cs_c', label: 'Gamma', members: ['s3'], routeIds: ['Op||R2'] },
        },
        routesByUid: {
            rt_r1: { key: 'Op||R1', label: '1', color: 'e11a2a' },
            rt_r2: { key: 'Op||R2', label: '2', color: '0d6efd' },
        },
    });
    const pts = geo.features.filter((f) => f.geometry.type === 'Point');
    const lines = geo.features.filter((f) => f.geometry.type === 'LineString');
    assert.deepEqual(pts.map((p) => p.properties.id).sort(), ['cs_a', 'cs_b', 'cs_c']);
    assert.deepEqual(pts.find((p) => p.properties.id === 'cs_a').geometry.coordinates, [55.95, 54.73]);
    assert.equal(lines.length, 1, 'an edge whose only route is missing is dropped');
    assert.equal(lines[0].properties.id, 'e1');
    assert.deepEqual(lines[0].properties.lines.map((l) => l.id), ['Op||R1', 'Op||R2']);
    assert.deepEqual(pts.find((p) => p.properties.id === 'cs_a').properties.routeIds, ['Op||R1', 'Op||R2']);
    assert.equal(metroGeojsonFromAnchor(null, {}), null);
    return 'points, line lanes, live-route filter';
});

check('layout anchor: removing a route drops only its edges and keeps node positions for add back', () => {
    const anchor = {
        nodes: { cs_a: [55.95, 54.73], cs_b: [55.96, 54.74], cs_c: [55.955, 54.735] },
        edges: [
            { id: 'e_ab', from: 'cs_a', to: 'cs_b', routes: ['rt_r1', 'rt_r2'] },
            { id: 'e_bc', from: 'cs_b', to: 'cs_c', routes: ['rt_r2'] },
        ],
    };
    const after = anchorRemoveRoute(anchor, 'rt_r2');
    assert.equal(after.edges.length, 1, 'an edge with only the removed route is dropped');
    assert.deepEqual(after.edges[0].routes, ['rt_r1'], 'a shared edge keeps the other route');
    assert.deepEqual(after.nodes.cs_c, [55.955, 54.735], 'the removed route stop keeps its node position');
    assert.deepEqual(after.nodes.cs_a, [55.95, 54.73]);
    assert.deepEqual(anchorRemoveRoute(anchor, 'rt_missing'), anchor, 'an unknown uid changes nothing');
    const back = anchorAddRoute(after, {
        routeStops: ['cs_a', 'cs_b', 'cs_c'],
        uid: 'rt_r2',
        placedNodes: { cs_c: [1, 2] },
        keepAnchor: { nodes: { cs_c: [55.955, 54.735] }, edges: [] },
    });
    assert.deepEqual(back.nodes.cs_c, [55.955, 54.735], 'the stored node wins over a new placement');
    const bc = back.edges.find((e) => e.from === 'cs_b' && e.to === 'cs_c');
    assert.ok(bc && bc.routes.includes('rt_r2'), 'the added route rebuilds its edge at the old nodes');
    assert.deepEqual(back.edges.find((e) => e.from === 'cs_a' && e.to === 'cs_b').routes, ['rt_r1', 'rt_r2']);
    return 'only removed edges go; shared edges keep routes; nodes stay for add back';
});

check('layout anchor: add route with keepAnchor restores a hidden stop node', () => {
    const current = {
        nodes: { cs_a: [55.95, 54.73], cs_b: [55.96, 54.74] },
        edges: [{ id: 'e_ab', from: 'cs_a', to: 'cs_b', routes: ['rt_r1'] }],
    };
    const stored = { nodes: { ...current.nodes, cs_c: [55.955, 54.735] }, edges: [] };
    const next = anchorAddRoute(current, {
        routeStops: ['cs_a', 'cs_c', 'cs_b'],
        uid: 'rt_r2',
        placedNodes: { cs_c: [1, 2] },
        keepAnchor: stored,
    });
    assert.deepEqual(next.nodes.cs_c, [55.955, 54.735], 'the kept node position is used');
    assert.ok(next.edges.some((e) => e.from === 'cs_a' && e.to === 'cs_c' && e.routes.includes('rt_r2')), 'an edge joins the restored stop');
    assert.ok(next.edges.some((e) => e.from === 'cs_b' && e.to === 'cs_c' && e.routes.includes('rt_r2')), 'the next edge joins too');
    return 'kept nodes join add back before placed nodes';
});

check('layout anchor: place a missing stop splits its route edge and links both placed neighbours', () => {
    const anchor = {
        nodes: { cs_a: [55.95, 54.73], cs_b: [55.96, 54.74] },
        edges: [{ id: 'e_ab', from: 'cs_a', to: 'cs_b', routes: ['rt_r1', 'rt_r2'] }],
    };
    const placed = anchorPlaceStop(anchor, {
        stopId: 'cs_c',
        point: [55.955, 54.735],
        routes: [{ uid: 'rt_r2', prevId: 'cs_a', nextId: 'cs_b' }],
    });
    assert.deepEqual(placed.nodes.cs_c, [55.955, 54.735], 'the missing stop takes the drop or link point');
    const ab = placed.edges.find((e) => e.from === 'cs_a' && e.to === 'cs_b');
    assert.deepEqual(ab.routes, ['rt_r1'], 'a shared edge keeps only the routes that do not pass the new stop');
    const ac = placed.edges.find((e) => e.from === 'cs_a' && e.to === 'cs_c');
    const bc = placed.edges.find((e) => e.from === 'cs_b' && e.to === 'cs_c');
    assert.ok(ac && ac.routes.includes('rt_r2'), 'the link from the previous stop joins');
    assert.ok(bc && bc.routes.includes('rt_r2'), 'the link to the next stop joins');
    const single = anchorPlaceStop({ nodes: { cs_a: [1, 1] }, edges: [] }, {
        stopId: 'cs_d', point: [2, 2], routes: [{ uid: 'rt_r3', prevId: 'cs_a', nextId: '' }],
    });
    assert.deepEqual(single.nodes.cs_d, [2, 2]);
    assert.equal(single.edges.length, 1, 'one placed neighbour makes one link');
    const alone = anchorPlaceStop({ nodes: { cs_a: [1, 1] }, edges: [] }, {
        stopId: 'cs_e', point: [3, 3], routes: [{ uid: 'rt_r4', prevId: '', nextId: '' }],
    });
    assert.deepEqual(alone.nodes.cs_e, [3, 3], 'no placed neighbour keeps the drop point');
    assert.equal(alone.edges.length, 0, 'no neighbour adds no link');
    assert.deepEqual(anchorPlaceStop(anchor, { stopId: '', point: [1, 2], routes: [] }), anchor, 'bad input leaves the anchor');
    return 'shared edge split by uid; one or no neighbour links; bad input no change';
});

check('scheme editor: mid-route number pills follow route mode, line angle and scheme font', () => {
    assert.equal(routePillShapeForMode('bus'), 'pill');
    assert.equal(routePillShapeForMode('trolleybus'), 'hexagon');
    assert.equal(routePillShapeForMode('tram'), 'rectangle');
    assert.equal(routePillShapeForMode('subway'), 'pill', 'other modes use the regular pill');
    assert.equal(routePillShapeForMode(undefined), 'pill');
    const hex = routePillOutline('hexagon', 40, 14);
    assert.equal(hex.length, 6, 'trolleybus is a stretched hexagon');
    assert.equal(hex[0].y, -7);
    assert.ok(hex[0].x > -20 && hex[0].x < hex[1].x, 'left corner is cut off');
    assert.ok(hex[2].x === 20 && hex[2].y === 0, 'right point sits on the line centre');
    assert.equal(routePillOutline('pill', 30, 12), null, 'regular pill uses a rounded rect');
    assert.equal(routePillOutline('rectangle', 30, 12), null, 'tram uses a plain rect');
    const size = routePillSize('39', 13);
    assert.equal(size.height, 12);
    assert.equal(size.fontSize, 9);
    assert.ok(size.width >= size.height + 2);
    const flat = routePillPointAtFraction([{ x: 0, y: 0 }, { x: 100, y: 0 }], 0.25);
    assert.deepEqual({ x: flat.x, y: flat.y, angle: flat.angle }, { x: 25, y: 0, angle: 0 });
    const down = routePillPointAtFraction([{ x: 0, y: 0 }, { x: 0, y: 100 }], 0.5);
    assert.equal(down.angle, 90, 'vertical line reads downward, never upside down');
    const back = routePillPointAtFraction([{ x: 100, y: 0 }, { x: 0, y: 0 }], 0.5);
    assert.equal(back.angle, 0, 'right-to-left line stays readable');
    const diag = routePillPointAtFraction([{ x: 100, y: 0 }, { x: 0, y: 100 }], 0.5);
    assert.equal(diag.angle, -45, 'falling diagonal is flipped to stay readable');
    const fraction = routePillFractionFromNearest([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], { segment: 1, t: 0.5 });
    assert.ok(Math.abs(fraction - 0.75) < 1e-9, 'fraction counts the whole polyline length');
    const line = {
        getAttribute(k) {
            return ({ 'data-route-id': 'Op||39', 'data-edge-id': 'e1', 'data-base-edge-id': 'e1', 'data-from': 'A', 'data-to': 'B', points: '0,0 100,0' })[k] || null;
        },
    };
    const clickPill = routePillFromEdgeHit(line, { segment: 0, t: 0.4 }, 'pill_1');
    assert.ok(clickPill && clickPill.id === 'pill_1' && clickPill.routeId === 'Op||39');
    assert.ok(Math.abs(clickPill.t - 0.4) < 1e-9 && Math.abs(clickPill.x - 40) < 1e-9);
    assert.equal(clickPill.angle, 0);
    const clean = sanitizeRoutePills([
        clickPill,
        { id: 'bad', routeId: '', x: 1, y: 2 },
        { id: 'clamp', routeId: 'Op||1', t: 5, angle: 135, x: 'x', y: 10 },
    ]);
    assert.equal(clean.length, 2, 'a pill without a route is dropped');
    const clamped = clean.find((p) => p.id === 'clamp');
    assert.equal(clamped.t, 1, 'line fraction is clamped');
    assert.equal(clamped.angle, -45, 'angle is signed for readable text');
    assert.equal(clamped.x, 0, 'junk coordinates fall back to zero');
    const work = sanitizeEditorWorkEdits({ routePills: clean });
    assert.equal(work.routePills.length, 2, 'editor work keeps mid-route pills');
    const exported = parseEditorWork(JSON.parse(JSON.stringify(buildEditorWork({ routePills: clean }))));
    assert.equal(exported.edits.routePills.length, 2, 'export/import round-trip keeps pills');
    const merged = mergeEditorWorkEdits({ routePills: [clean[0]] }, { routePills: [clamped] });
    assert.equal(merged.routePills.length, 2, 'selection edits merge with master pills');
    const over = editorWorkOverride({ routePills: [clean[0], clamped] }, { routePills: [clean[0]] });
    assert.equal(over.routePills.length, 1, 'selection override stores only its own pill');
    assert.equal(over.routePills[0].id, 'clamp');

    const fakeNode = (tag) => {
        const node = {
            tagName: tag, attrs: {}, classes: [], children: [],
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        };
        return node;
    };
    const doc = { createElementNS: (_ns, tag) => fakeNode(tag) };
    const polyline = {
        getAttribute(k) {
            return ({ 'data-route-id': 'Op||39', 'data-edge-id': 'e1', 'data-base-edge-id': 'e1', 'data-from': 'A', 'data-to': 'B', points: '0,0 100,100' })[k] || null;
        },
    };
    let layer = null;
    const root = {
        ownerDocument: doc,
        querySelector(sel) { return sel === '.scheme-route-pills' ? layer : null; },
        querySelectorAll(sel) { return sel === 'polyline.metro-edge' ? [polyline] : []; },
        appendChild(child) { if (child.attrs.class === 'scheme-route-pills') layer = child; return child; },
    };
    const drawn = renderRoutePills(root, clean, {
        fontFamily: 'Golos Text', fontSize: 13,
        resolveRoute: (rid) => (rid === 'Op||39' ? { label: '39', color: '#e03131', mode: 'trolleybus' } : { label: '7', color: '#0d6efd', mode: 'tram' }),
    });
    assert.ok(drawn && layer, 'pill layer is added');
    assert.equal(layer.children.length, 2);
    const trolley = layer.children[0];
    assert.equal(trolley.getAttribute('data-shape'), 'hexagon');
    assert.equal(trolley.getAttribute('data-mode'), 'trolleybus');
    assert.ok(trolley.getAttribute('transform').includes('rotate(45)'), 'pill turns with the current line');
    assert.ok(trolley.getAttribute('transform').includes('translate(40 40)'), 'pill follows the current line point');
    const hexShape = trolley.children[0];
    assert.equal(hexShape.tagName, 'polygon');
    assert.equal(hexShape.getAttribute('fill'), '#ffffff', 'default fill is white');
    assert.equal(hexShape.getAttribute('stroke'), '#000000', 'default outline is black');
    assert.equal(hexShape.getAttribute('stroke-width'), '1');
    const text = trolley.children[1];
    assert.equal(text.textContent, '39', 'pill text is the route number');
    assert.equal(text.getAttribute('fill'), '#e03131', 'text uses the route colour');
    assert.equal(text.getAttribute('font-family'), 'Golos Text', 'pill uses the scheme font');
    const tram = layer.children[1];
    assert.equal(tram.getAttribute('data-shape'), 'rectangle');
    assert.equal(tram.children[0].tagName, 'rect');
    assert.equal(tram.children[0].getAttribute('rx'), '0', 'tram is a plain rectangle');
    // A bus pill is rounded.
    layer.children = [];
    renderRoutePills(root, [clean[0]], { fontSize: 13, resolveRoute: () => ({ label: '1', color: '#000000', mode: 'bus' }) });
    const layer2 = root.querySelector('.scheme-route-pills');
    assert.equal(layer2.children.length, 1);
    assert.equal(layer2.children[0].getAttribute('data-shape'), 'pill');
    assert.equal(layer2.children[0].children[0].getAttribute('rx'), '6', 'bus pill is rounded');
    // A pill only follows its own clicked segment, never another segment of
    // the same route; with its segment gone it stays at its stored point.
    const otherLine = {
        getAttribute(k) {
            return ({ 'data-route-id': 'Op||39', 'data-edge-id': 'e_other', 'data-base-edge-id': 'e_other', 'data-from': 'C', 'data-to': 'D', points: '0,0 100,100' })[k] || null;
        },
    };
    let otherLayer = null;
    const otherRoot = {
        ownerDocument: doc,
        querySelector(sel) { return sel === '.scheme-route-pills' ? otherLayer : null; },
        querySelectorAll(sel) { return sel === 'polyline.metro-edge' ? [otherLine] : []; },
        appendChild(child) { if (child.attrs.class === 'scheme-route-pills') otherLayer = child; return child; },
    };
    renderRoutePills(otherRoot, [clean[0]], {
        fontSize: 13,
        resolveRoute: () => ({ label: '39', color: '#e03131', mode: 'bus' }),
    });
    const held = otherLayer.children[0].getAttribute('transform') || '';
    assert.ok(held.includes('translate(40 0)'), 'a pill on another segment keeps its stored point instead of jumping');
    assert.ok(held.includes('rotate(0)'), 'a pill on another segment keeps its stored angle');
    return 'bus pill, trolleybus hexagon, tram rectangle; route colour text; scheme font; exact segment only';
});

check('scheme editor: end-stop pills are independent and end-stop route lists link to the stop centroid', () => {
    const pills = sanitizeEndStopPills({ S: { dx: 0.05, dy: -0.02 }, bad: {}, junk: { dx: 'x', dy: 'y' } });
    assert.deepEqual(pills, { S: { dx: 0.05, dy: -0.02 } }, 'pill offsets keep real moves and drop empty entries');
    assert.deepEqual(sanitizeEndStopPills([{ dx: 1 }]), {}, 'pill offsets reject a list');
    const lists = sanitizeEndStopLists([
        { stopId: 'S', dx: 0.1, dy: -0.02 },
        { id: 'dup', stopId: 'S', dx: 0.2, dy: 0.03 },
        { id: 'bad' },
    ]);
    assert.equal(lists.length, 1, 'one table per end-stop');
    assert.deepEqual(lists[0], { id: 'dup', stopId: 'S', dx: 0.2, dy: 0.03 }, 'the last valid table for a stop wins');
    const work = sanitizeEditorWorkEdits({ endStopPills: pills, endStopLists: lists });
    assert.deepEqual(work.endStopPills, pills, 'editor work keeps end-stop pill offsets');
    assert.equal(work.endStopLists.length, 1, 'editor work keeps end-stop lists');
    const exported = parseEditorWork(JSON.parse(JSON.stringify(buildEditorWork({ endStopPills: pills, endStopLists: lists }))));
    assert.deepEqual(exported.edits.endStopPills, pills, 'export/import round-trip keeps pill offsets');
    assert.equal(exported.edits.endStopLists[0].id, 'dup', 'export/import round-trip keeps lists');
    const merged = mergeEditorWorkEdits({ endStopPills: { A: { dx: 0.01, dy: 0 } }, endStopLists: [{ id: 'a', stopId: 'A', dx: 0.1, dy: 0 }] },
        { endStopPills: { S: { dx: 0.05, dy: -0.02 } }, endStopLists: lists });
    assert.equal(Object.keys(merged.endStopPills).length, 2, 'selection pill offsets merge with master');
    assert.equal(merged.endStopLists.length, 2, 'selection lists merge with master');
    const over = editorWorkOverride({ endStopPills: { A: { dx: 0.01, dy: 0 }, S: { dx: 0.05, dy: -0.02 } }, endStopLists: [{ id: 'a', stopId: 'A', dx: 0.1, dy: 0 }, ...lists] },
        { endStopPills: { A: { dx: 0.01, dy: 0 } }, endStopLists: [{ id: 'a', stopId: 'A', dx: 0.1, dy: 0 }] });
    assert.deepEqual(Object.keys(over.endStopPills), ['S'], 'override stores only its own pill offset');
    assert.equal(over.endStopLists.length, 1, 'override stores only its own list');

    const node = (tag, attrs = {}, classes = []) => {
        const n = {
            tagName: tag, attrs: { ...attrs }, classes: [...classes], children: [], parentNode: null,
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.classes = String(v).split(/\s+/).filter(Boolean); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
            removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; },
            get firstChild() { return this.children[0] || null; },
        };
        n.classList = {
            contains: (name) => n.classes.includes(name),
            add: (name) => { if (!n.classes.includes(name)) n.classes.push(name); },
            remove: (name) => { n.classes = n.classes.filter((c) => c !== name); },
        };
        return n;
    };
    const doc = { createElementNS: (_ns, tag) => node(tag) };
    const marker = node('g', { transform: 'translate(100 80)', 'data-stop-id': 'S' }, ['metro-stop']);
    const squares = [
        node('rect', { 'data-route-id': 'Op||1' }, ['metro-stop-square']),
        node('rect', { 'data-route-id': 'Op||2' }, ['metro-stop-square']),
    ];
    marker.querySelectorAll = (sel) => (sel.includes('metro-stop-square') ? squares : []);
    const label = node('text', { 'data-stop-id': 'S' }, ['metro-label']);
    label.textContent = 'Alpha';
    const stations = node('g', {}, ['metro-stations']);
    const root = node('g', { viewBox: '0 0 1000 600' });
    root.ownerDocument = doc;
    root.appendChild(stations);
    root.insertBefore = (child, anchor) => {
        const at = root.children.indexOf(anchor);
        root.children.splice(at < 0 ? root.children.length : at, 0, child);
        child.parentNode = root;
        return child;
    };
    root.querySelector = (sel) => {
        if (sel === '.metro-stations') return stations;
        if (sel.startsWith('.')) return root.children.find((c) => c.classes.includes(sel.slice(1))) || null;
        return null;
    };
    root.querySelectorAll = (sel) => {
        if (sel === 'text.scheme-label, text.metro-label') return [label];
        if (sel === '.scheme-stop, .metro-stop') return [marker];
        return [];
    };
    const tableLayer = renderEndStopLists(root, lists, {
        sheetWidth: 1000, fontFamily: 'Golos Text', fontSize: 13,
        resolveRoute: (rid) => (rid === 'Op||1'
            ? { label: '1', color: '#e03131', mode: 'bus', name: 'First route' }
            : { label: '2', color: '#0d6efd', mode: 'tram', name: 'Second route' }),
        modeLabel: (mode) => (mode === 'bus' ? 'Bus' : 'Tram'),
    });
    assert.ok(tableLayer && tableLayer.classes.includes('scheme-end-stop-lists'), 'table layer is added');
    const pointerLayer = root.children.find((c) => c.classes.includes('scheme-end-stop-pointers'));
    assert.ok(pointerLayer, 'pointer layer is added');
    assert.ok(root.children.indexOf(pointerLayer) < root.children.indexOf(stations), 'pointer line sits below the stop markers');
    assert.ok(root.children.indexOf(tableLayer) > root.children.indexOf(stations), 'tables sit above the stop markers');
    const line = pointerLayer.children[0];
    assert.equal(line.classes.includes('scheme-end-stop-pointer'), true, 'gray pointer line has its class');
    assert.equal(line.getAttribute('stroke'), '#868e96', 'pointer line is gray');
    assert.deepEqual([line.getAttribute('x1'), line.getAttribute('y1')], ['100', '80'], 'pointer line starts at the stop centroid');
    assert.deepEqual([line.getAttribute('x2'), line.getAttribute('y2')], ['300', '110'], 'pointer line ends at the table centre');
    const table = tableLayer.children[0];
    assert.equal(table.getAttribute('data-list-id'), 'dup');
    assert.equal(table.getAttribute('data-stop-id'), 'S');
    const card = table.children[0];
    assert.equal(card.getAttribute('fill'), '#ffffff', 'table has an opaque white card that hides the line under it');
    const tr = /translate\((-?[\d.]+) (-?[\d.]+)\)/.exec(table.getAttribute('transform'));
    assert.ok(tr, 'table has a position transform');
    const centerX = Number(tr[1]) + Number(card.getAttribute('width')) / 2;
    const centerY = Number(tr[2]) + Number(card.getAttribute('height')) / 2;
    assert.ok(Math.abs(centerX - 300) < 0.05 && Math.abs(centerY - 110) < 0.05, 'table centre sits at the stop centroid plus its offset');
    assert.equal(table.children.find((c) => c.classes.includes('scheme-end-stop-heading')).textContent, 'Alpha', 'heading is the end-stop name');
    const modes = table.children.filter((c) => c.classes.includes('scheme-end-stop-mode'));
    assert.deepEqual(modes.map((c) => c.textContent), ['Bus', 'Tram'], 'each row shows the route mode');
    const numbers = table.children.filter((c) => c.classes.includes('scheme-end-stop-number'));
    assert.deepEqual(numbers.map((c) => c.getAttribute('data-route-id')), ['Op||1', 'Op||2'], 'each row has one route-number pill');
    assert.deepEqual(numbers.map((c) => c.getAttribute('data-shape')), ['pill', 'rectangle'], 'number pills follow route mode shape');
    assert.deepEqual(numbers.map((c) => c.children[0].getAttribute('fill')), ['#e03131', '#0d6efd'], 'number pills use route colours');
    assert.deepEqual(numbers.map((c) => c.children[1].textContent), ['1', '2'], 'number pills show route numbers');
    const names = table.children.filter((c) => c.classes.includes('scheme-end-stop-route-name'));
    assert.deepEqual(names.map((c) => c.textContent), ['First route', 'Second route'], 'each row shows the route name');
    assert.equal(numbers[0].children[1].getAttribute('font-family'), 'Golos Text', 'table uses the scheme font');

    // Dragging the list changes the table centre and the pointer line together.
    renderEndStopLists(root, [{ ...lists[0], dx: 0.3, dy: 0.1 }], {
        sheetWidth: 1000, fontSize: 13,
        resolveRoute: (rid) => ({ label: rid.endsWith('1') ? '1' : '2', color: '#000000', mode: 'bus', name: 'R' }),
    });
    const movedLine = pointerLayer.children[0];
    assert.deepEqual([movedLine.getAttribute('x1'), movedLine.getAttribute('y1')], ['100', '80'], 'moved table still points to the same stop centroid');
    assert.deepEqual([movedLine.getAttribute('x2'), movedLine.getAttribute('y2')], ['400', '180'], 'pointer line follows the moved table');

    // End-stop pill offsets add to the stop offset for the pill group only.
    const pillGroup = node('g', {}, ['route-pills', 'metro-route-pills']);
    pillGroup.setAttribute('data-node-key', 'S');
    const pillRoot = node('g', {});
    pillRoot.ownerDocument = doc;
    pillRoot.querySelectorAll = (sel) => {
        if (sel === '.scheme-stop, .metro-stop') return [marker];
        if (sel === 'g.route-pills') return [pillGroup];
        return [];
    };
    pillRoot.querySelector = () => null;
    applyEditsToSvg(pillRoot, {}, { sheetWidth: 1000, endStopPills: { S: { dx: 0.05, dy: -0.02 } } });
    assert.equal(pillGroup.getAttribute('transform'), 'translate(50 -20)', 'end-stop pill offset moves the pill group');
    return 'pill offsets, one table per stop, heading/mode/pill/name rows, gray pointer to centroid, table stays linked when dragged';
});

check('readable pill contrast helpers pick light or dark text and flag pale colours', () => {
    assert.ok(Math.abs(colorContrastRatio('#000000', '#ffffff') - 21) < 0.01, 'black on white is 21:1');
    assert.equal(readableTextColor('#ffd43b'), '#111111', 'yellow fill gets dark text');
    assert.equal(readableTextColor('#0d6efd'), '#ffffff', 'strong blue fill gets white text');
    assert.ok(colorContrastRatio('#ffd43b', '#ffffff') < 2, 'pale yellow on white is flagged');
    return 'WCAG ratio and readableTextColor choose light or dark pill text';
});

check('scheme editor: sheet extras sanitize sparse values and merge by selection', () => {
    const sanitized = sanitizeSheetExtras({
        showTitle: false, showLegend: true, title: '  Ufa tram  ', subtitle: '  Night  ',
        titleDx: 0.1, titleDy: -0.2, legendDx: 0, legendDy: 0.3,
    });
    assert.deepEqual(sanitized, {
        showTitle: false, title: 'Ufa tram', subtitle: 'Night', titleDx: 0.1, titleDy: -0.2, legendDy: 0.3,
    }, 'only non-default sparse values are stored');
    const state = sheetExtrasState(sanitized);
    assert.equal(state.showTitle, false, 'stored false hides the title');
    assert.equal(state.showLegend, true, 'legend is shown by default');
    assert.equal(state.title, 'Ufa tram', 'title survives state conversion');
    const merged = mergeEditorWorkEdits({ sheetExtras: { title: 'Master', showLegend: false } }, { sheetExtras: { title: 'Child', titleDx: 0.2 } });
    assert.equal(merged.sheetExtras.title, 'Child', 'selection title overrides the master');
    assert.equal(merged.sheetExtras.showLegend, false, 'master false survives a partial override');
    assert.equal(merged.sheetExtras.titleDx, 0.2, 'selection offset is kept');
    const over = editorWorkOverride({ sheetExtras: { title: 'Child', showLegend: false } }, { sheetExtras: { title: 'Master', showLegend: false } });
    assert.deepEqual(over.sheetExtras, { title: 'Child' }, 'override stores only the difference from the master');
    return 'sparse sanitize, defaults, merge and override';
});

check('scheme editor: sheet title block and legend render on the sheet', () => {
    const makeNode = (tag) => {
        const n = {
            tagName: tag, attrs: {}, classes: [], children: [], parentNode: null, textContent: '',
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.classes = String(v).split(/\s+/).filter(Boolean); },
            removeAttribute(k) { delete this.attrs[k]; },
            appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
            removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; },
            get firstChild() { return this.children[0] || null; },
        };
        return n;
    };
    const doc = { createElementNS: (_ns, tag) => makeNode(tag) };
    const oldTitle = makeNode('g'); oldTitle.setAttribute('id', 'title');
    const oldLegend = makeNode('g'); oldLegend.setAttribute('id', 'legend');
    const root = makeNode('svg');
    root.ownerDocument = doc;
    root.setAttribute('viewBox', '0 0 1000 600');
    let extrasLayer = null;
    root.querySelector = (sel) => (sel === '.scheme-sheet-extras' ? extrasLayer : null);
    const baseAppend = root.appendChild.bind(root);
    root.appendChild = (child) => {
        if (child.classes && child.classes.includes('scheme-sheet-extras')) extrasLayer = child;
        return baseAppend(child);
    };
    root.querySelectorAll = (sel) => {
        if (sel === '#title, #legend') return [oldTitle, oldLegend];
        return [];
    };
    const layer = renderSheetExtras(root, { title: 'Ufa', subtitle: 'Tram', titleDx: 0.05, legendDy: -0.1 }, {
        sheetWidth: 1000, sheetHeight: 600, fontSize: 13, fontFamily: 'Golos Text',
        date: '26.12.2026', legendItems: [{ routeKey: 'Op||1', label: '1', color: '#0d6efd', modeText: 'Tram' }],
    });
    assert.ok(layer && layer.classes.includes('scheme-sheet-extras'), 'extras layer is added');
    assert.equal(oldTitle.getAttribute('display'), 'none', 'old generated title is hidden');
    assert.equal(oldLegend.getAttribute('display'), 'none', 'old generated legend is hidden');
    const title = layer.children.find((c) => c.classes.includes('scheme-sheet-title'));
    const legend = layer.children.find((c) => c.classes.includes('scheme-sheet-legend'));
    assert.ok(title && legend, 'title block and legend groups exist');
    const titleText = title.children.filter((c) => c.tagName === 'text').map((c) => c.textContent);
    assert.deepEqual(titleText, ['Ufa', 'Tram', '26.12.2026'], 'title block shows title, subtitle and date');
    const card = title.children[0];
    assert.equal(card.getAttribute('fill'), '#ffffff', 'title card is opaque white');
    assert.ok(Math.abs(Number(card.getAttribute('x')) - 66) < 0.01, 'title offset uses the sheet width share');
    const legendText = legend.children.filter((c) => c.tagName === 'text').map((c) => c.textContent);
    assert.deepEqual(legendText, ['1 · Tram'], 'legend shows route label and mode');
    const swatch = legend.children.find((c) => c.tagName === 'rect' && c.getAttribute('fill') === '#0d6efd');
    assert.ok(swatch, 'legend row has a route colour swatch');
    // Hidden extras are not drawn.
    renderSheetExtras(root, { showTitle: false, showLegend: false }, { sheetWidth: 1000, sheetHeight: 600, legendItems: [{ label: '1', color: '#0d6efd' }] });
    assert.equal(layer.children.length, 0, 'showTitle/showLegend false leave no cards');
    return 'title, subtitle, date, legend row, opaque cards, offsets and hiding';
});

check('scheme editor: geographic end-stop rows read data-end-routes', () => {
    const marker = {
        attrs: { 'data-stop-id': 'G', 'data-end-routes': JSON.stringify(['Op||1', 'Op||2', 'Op||1']) },
        getAttribute(k) { return this.attrs[k] == null ? null : String(this.attrs[k]); },
        querySelectorAll: () => [],
    };
    const root = {
        querySelectorAll: (sel) => (sel === '.scheme-stop, .metro-stop' ? [marker] : []),
        querySelector: () => null,
    };
    assert.deepEqual(endStopRouteIds(root, 'G'), ['Op||1', 'Op||2'], 'unique route keys come from the geographic marker');
    return 'geographic markers list their ending routes';
});

check('scheme editor: sheetOverflowElements reports visible items outside the sheet', () => {
    const el = (box, attrs = {}, classes = []) => ({
        tagName: 'rect', attrs, classes, parentNode: null,
        getAttribute(k) { return this.attrs[k] == null ? null : String(this.attrs[k]); },
        getBBox() { return box; },
    });
    const inside = el({ x: 10, y: 10, width: 50, height: 20 }, {}, ['scheme-end-stop-card']);
    const hanging = el({ x: 950, y: 10, width: 100, height: 20 }, { class: 'scheme-end-stop-card' });
    const hidden = el({ x: 900, y: 900, width: 10, height: 10 }, { display: 'none' }, ['scheme-end-stop-card']);
    const background = el({ x: -50, y: -50, width: 2000, height: 2000 }, { id: 'background' });
    background.id = 'background';
    background.matches = (sel) => sel.includes('#background');
    const skip = el({ x: 2000, y: 2000, width: 10, height: 10 }, {}, ['metro-waypoint']);
    skip.matches = (sel) => sel.includes('.metro-waypoint');
    const root = {
        querySelectorAll: (sel) => (sel.includes('path') ? [inside, hanging, hidden, background, skip] : []),
    };
    const out = sheetOverflowElements(root, { x: 0, y: 0, width: 1000, height: 600 });
    assert.equal(out.length, 1, 'only the visible item outside the sheet is reported');
    assert.equal(out[0].x, 950, 'reported item keeps its box');
    assert.deepEqual(sheetOverflowElements(root, { x: 0, y: 0, width: 1200, height: 600 }), [], 'a wider sheet has no overflow');
    return 'inside, hidden, background and waypoint elements are skipped; outside items are reported';
});

console.log(`\nschemes: ${passed} checks passed${process.exitCode ? ' (with failures above)' : ''}`);
