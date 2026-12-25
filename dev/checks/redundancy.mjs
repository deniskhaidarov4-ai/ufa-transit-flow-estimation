// redundancy.mjs — the pure redundancy comparison functions, pinned without a browser.
//
//     node --import ./dev/register.mjs dev/checks/redundancy.mjs
//
// `redundancy.js` has no state, DOM or solver imports: the panel hands it stop lists and route OD
// objects. These checks pin the catchment, shared-ridership and network helpers:
//
//   * catchmentCategories — every distinct stop of two routes lands in ONE of five buckets
//     (used by both, 0-400 m, 400-800 m, unique to A, unique to B), classified by its nearest stop
//     on the other route, with counts that add up to the union and within400/within800 totals,
//     and table pairs that show each mutual nearest pair once;
//   * sharedRidershipByStop — the per-stop ridership breakdown uses the same place-pair contested
//     rule as the total bar, so the stop-level totals equal the place-level totals, rows are the
//     common stops only, and a stop with no flow stays listed as a zero row;
//   * networkLineWidth and layoutNetworkGraph — width grows with contested ridership within a
//     readable range, and higher-share links draw shorter than weaker links, both in a small
//     graph and in a realistic 12-route set with conflicting links.

import assert from 'node:assert/strict';
import {
    catchmentCategories, sharedRidershipByStop, sharedRidershipComparison,
    networkLineWidth, NETWORK_LINE_WIDTH_MIN, NETWORK_LINE_WIDTH_MAX,
    layoutNetworkGraph
} from '../../redundancy.js';

const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        results.push({ name, ok: false });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
    }
}

const approx = (actual, expected, msg) => {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${msg}: expected ${expected}, got ${actual}`);
};

// Stops on one meridian, so latitude gaps give known distances: 0.002 deg ~ 0.222 km,
// 0.005 deg ~ 0.556 km, 0.035 deg ~ 3.89 km, 0.05 deg ~ 5.56 km.
const STOPS_A = [
    { id: 'sBoth', name: 'Shared', lat: 54.7000, lon: 55.9000 },
    { id: 'sNearA', name: 'Near A', lat: 54.7100, lon: 55.9000 },
    { id: 'sShareA', name: 'Share A', lat: 54.7200, lon: 55.9000 },
    { id: 'sOnlyA', name: 'Only A', lat: 54.7600, lon: 55.9000 },
    { id: 'sBoth', name: 'Shared', lat: 54.7000, lon: 55.9000 }   // duplicate id must be dropped
];
const STOPS_B = [
    { id: 'sBoth', name: 'Shared', lat: 54.7000, lon: 55.9000 },
    { id: 'sNearB', name: 'Near B', lat: 54.7120, lon: 55.9000 },
    { id: 'sShareB', name: 'Share B', lat: 54.7250, lon: 55.9000 },
    { id: 'sOnlyB', name: 'Only B', lat: 54.6500, lon: 55.9000 }
];

check('catchment categories split the union into five disjoint buckets, each near its nearest other-route stop', () => {
    const r = catchmentCategories(STOPS_A, STOPS_B, 0.4);
    assert.equal(r.totalA, 4, 'route A counts distinct stops, so its duplicate id is dropped');
    assert.equal(r.totalB, 4, 'route B counts distinct stops');
    assert.equal(r.union, 7, 'the shared stop counts once in the union');
    assert.deepEqual(r.counts, { uniqueA: 1, near400: 2, share800: 2, both: 1, uniqueB: 1 });
    assert.equal(r.uniqueA, 1);
    assert.equal(r.near400, 2);
    assert.equal(r.share800, 2);
    assert.equal(r.both, 1);
    assert.equal(r.uniqueB, 1);
    // Each route's own reach: both routes are within 400 m of 2 stops and within 800 m of 3 stops.
    assert.equal(r.within400A, 2, 'within400A = shared + A stops with a B stop inside 400 m');
    assert.equal(r.within400B, 2, 'within400B = shared + B stops with an A stop inside 400 m');
    assert.equal(r.within800A, 3, 'within800A includes the 400-800 m band');
    assert.equal(r.within800B, 3, 'within800B includes the 400-800 m band');
    approx(r.share400A, 2 / 4, 'share400A');
    approx(r.share400B, 2 / 4, 'share400B');
    approx(r.share800A, 3 / 4, 'share800A');
    approx(r.share800B, 3 / 4, 'share800B');

    // Rows are ordered by category rank: both, near400, share800, uniqueA, uniqueB.
    assert.deepEqual(r.rows.map((row) => row.category),
        ['both', 'near400', 'near400', 'share800', 'share800', 'uniqueA', 'uniqueB']);

    const byId = new Map(r.rows.map((row) => [row.id, row]));
    const shared = byId.get('sBoth');
    assert.equal(shared.inA, true);
    assert.equal(shared.inB, true);
    assert.equal(shared.route, 'both');
    assert.equal(shared.distanceKm, 0);
    assert.equal(shared.nearestId, 'sBoth', 'a shared stop points at itself');

    const nearA = byId.get('sNearA');
    assert.equal(nearA.route, 'a');
    assert.equal(nearA.inB, false);
    assert.equal(nearA.nearestId, 'sNearB', 'classified by the nearest B stop');
    assert.ok(nearA.distanceKm > 0.2 && nearA.distanceKm < 0.25, `expected ~0.222 km, got ${nearA.distanceKm}`);

    const shareB = byId.get('sShareB');
    assert.equal(shareB.route, 'b');
    assert.equal(shareB.nearestId, 'sShareA');
    assert.ok(shareB.distanceKm > 0.5 && shareB.distanceKm < 0.6, `expected ~0.556 km, got ${shareB.distanceKm}`);

    const onlyA = byId.get('sOnlyA');
    assert.equal(onlyA.nearestId, 'sShareB', 'a unique stop still records its nearest stop on the other route');
    assert.equal(onlyA.nearestName, 'Share B', 'and its name, for the table');
    assert.ok(onlyA.distanceKm > 3.8 && onlyA.distanceKm < 3.95, `expected ~3.89 km, got ${onlyA.distanceKm}`);

    const onlyB = byId.get('sOnlyB');
    assert.equal(onlyB.nearestId, 'sBoth');
    assert.ok(onlyB.distanceKm > 5.5, `expected ~5.56 km, got ${onlyB.distanceKm}`);

    // The table pairs the two routes' stops and shows a mutual nearest pair once.
    assert.equal(r.pairs.length, 5, 'two mutual pairs collapse to one row each');
    assert.deepEqual(r.pairs.map((row) => row.category), ['both', 'near400', 'share800', 'uniqueA', 'uniqueB']);
    const nearPair = r.pairs.find((row) => row.category === 'near400');
    assert.equal(nearPair.stopA, 'Near A');
    assert.equal(nearPair.stopB, 'Near B');
    assert.ok(nearPair.distanceKm > 0.2 && nearPair.distanceKm < 0.25);
    const sharePair = r.pairs.find((row) => row.category === 'share800');
    assert.equal(sharePair.stopA, 'Share A');
    assert.equal(sharePair.stopB, 'Share B');
    const pairA = r.pairs.find((row) => row.category === 'uniqueA');
    assert.equal(pairA.stopA, 'Only A');
    assert.equal(pairA.stopB, 'Share B');
    const pairB = r.pairs.find((row) => row.category === 'uniqueB');
    assert.equal(pairB.stopA, 'Shared');
    assert.equal(pairB.stopB, 'Only B');
    assert.equal(r.near400, 2, 'the summary still counts two stops, not one row');
    return '1 both, 2 near 400 m, 2 in 400-800 m, 1 + 1 unique · 5 paired rows';
});

check('catchment categories follow the radius: 400 m is near, twice the radius is the shared band', () => {
    // At 200 m the 0.222 km pair becomes the shared band (2 x 200 = 400 m) and the 0.556 km pair
    // is beyond it, so it is unique.
    const narrow = catchmentCategories(STOPS_A, STOPS_B, 0.2);
    assert.equal(narrow.radiusKm, 0.2);
    assert.equal(narrow.both, 1);
    assert.equal(narrow.near400, 0, 'no stop is inside a 200 m radius');
    assert.equal(narrow.share800, 2, 'the 0.222 km pair sits inside the 2 x 200 m = 400 m band');
    assert.equal(narrow.uniqueA, 2, 'the 0.556 km stop and the far stop are unique to A');
    assert.equal(narrow.uniqueB, 2, 'the 0.556 km stop and the far stop are unique to B');
    assert.equal(narrow.union, 7);
    assert.equal(narrow.within400A, 1, 'only the shared stop is within 200 m for A');
    assert.equal(narrow.within800A, 2, 'one A stop in the shared band joins it');

    const empty = catchmentCategories([], []);
    assert.equal(empty.union, 0);
    assert.equal(empty.totalA, 0);
    assert.equal(empty.totalB, 0);
    assert.equal(empty.share400A, null, 'no stops means no share, not 0%');
    assert.deepEqual(empty.rows, []);
    return 'radius 0.2 km moves the 0.222 km pair into the shared band · empty lists stay null';
});

// Route OD fixtures: two routes share places p1, p2, p3; A also serves p2 -> p3, B has pY -> p2.
const placeOfStop = {
    sA1: 'p1', sB1: 'p1',
    sA2: 'p2', sB2: 'p2',
    sA3: 'p3', sB3: 'p3',
    sX: 'px', sY: 'py'
};
const odA = {
    placeOfStop,
    allocFloat: {
        sA1: { sA2: 30, sA3: 10 },   // p1||p2 and p1||p3: served by both routes
        sA2: { sA3: 20 },            // p2||p3: served by A alone
        sX: { sA3: 5 }               // px||p3: origin is not a common stop
    },
    servedPlacePairs: new Set(['p1||p2', 'p1||p3', 'p2||p3'])
};
const odB = {
    placeOfStop,
    allocFloat: {
        sB1: { sB2: 40, sB3: 15 },   // p1||p2 and p1||p3: served by both routes
        sY: { sB2: 5 }               // py||p2: served by B alone
    },
    servedPlacePairs: new Set(['p1||p2', 'p1||p3'])
};
const STOP_NAMES = {
    sA1: 'Alpha A', sB1: 'Beta B', sA2: 'Gamma A', sA3: 'Delta A', sB2: 'Epsilon B', sB3: 'Zeta B'
};

check('stop-level ridership uses the place-pair contested rule and keeps every common stop as a row', () => {
    const r = sharedRidershipByStop(
        odA, odB,
        ['sB1', 'sA1', 'sA2', 'sB2', 'sA3', 'sB3', 'sA1', 'sUnknown'],
        STOP_NAMES
    );
    // Totals: A 30 + 10 contested + 20 + 5 exclusive = 65; B 40 + 15 contested + 5 exclusive = 60.
    assert.equal(r.exclusiveA, 25);
    assert.equal(r.contestedA, 40);
    assert.equal(r.exclusiveB, 5);
    assert.equal(r.contestedB, 55);
    assert.equal(r.totalA, 65);
    assert.equal(r.totalB, 60);
    assert.equal(r.combinedTotal, 125);
    assert.equal(r.contestedTotal, 95);
    approx(r.contestedShare, 95 / 125, 'contestedShare');
    approx(r.routeA.contestedShare, 40 / 65, 'routeA.contestedShare');
    approx(r.routeA.contestedPoolShare, 40 / 95, 'routeA.contestedPoolShare');
    approx(r.routeB.contestedShare, 55 / 60, 'routeB.contestedShare');
    approx(r.routeB.contestedPoolShare, 55 / 95, 'routeB.contestedPoolShare');

    // One row per distinct common stop: the repeated sA1 is listed once, sX is not listed because the
    // caller does not pass it as common, and sUnknown has no name so it falls back to its id.
    const ids = r.rows.map((row) => row.stopId);
    assert.equal(new Set(ids).size, ids.length, 'no common stop is listed twice');
    assert.equal(r.rows.length, 7, `expected 7 common-stop rows, got ${ids.join(', ')}`);
    assert.equal(ids.includes('sX'), false, 'a stop that is not common is not listed');
    const byId = new Map(r.rows.map((row) => [row.stopId, row]));
    assert.equal(byId.get('sUnknown').name, 'sUnknown', 'a stop without a name uses its id');
    assert.equal(byId.get('sA1').name, 'Alpha A');

    // Rows are sorted by combined ridership, highest first.
    assert.deepEqual(ids.slice(0, 3), ['sB1', 'sA1', 'sA2'], `richest rows first: ${ids.join(', ')}`);

    const rowB1 = byId.get('sB1');
    assert.equal(rowB1.totalB, 55);
    assert.equal(rowB1.contestedB, 55);
    assert.equal(rowB1.exclusiveB, 0);
    assert.equal(rowB1.totalA, 0, 'the flow recorded under B\'s stop is not copied to A\'s stop');
    approx(rowB1.contestedShare, 1, 'a fully contested row shares 100%');

    const rowA1 = byId.get('sA1');
    assert.equal(rowA1.totalA, 40);
    assert.equal(rowA1.contestedA, 40);
    assert.equal(rowA1.exclusiveA, 0);

    const rowA2 = byId.get('sA2');
    assert.equal(rowA2.totalA, 20);
    assert.equal(rowA2.exclusiveA, 20);
    assert.equal(rowA2.contestedA, 0);
    assert.equal(rowA2.contestedShare, 0, 'an exclusive row has no contested share');

    const rowB2 = byId.get('sB2');
    assert.equal(rowB2.totalA + rowB2.totalB, 0, 'a common stop with no flow stays as a zero row');
    assert.equal(rowB2.combined, 0);
    assert.equal(rowB2.contestedShare, 0);

    // The stop-level totals are the same place-pair arithmetic as the place-level comparison.
    const places = sharedRidershipComparison(odA, odB, ['p1', 'p2', 'p3'], { p1: 'P1', p2: 'P2', p3: 'P3' });
    assert.equal(r.totalA, places.totalA);
    assert.equal(r.totalB, places.totalB);
    assert.equal(r.contestedA, places.contestedA);
    assert.equal(r.contestedB, places.contestedB);
    assert.equal(r.exclusiveA, places.exclusiveA);
    assert.equal(r.exclusiveB, places.exclusiveB);
    return 'A 40 contested + 25 exclusive, B 55 + 5 · rows sorted, zero rows kept, totals match place level';
});

check('stop-level ridership handles empty input without inventing numbers', () => {
    const r = sharedRidershipByStop(null, undefined, [], {});
    assert.equal(r.totalA, 0);
    assert.equal(r.totalB, 0);
    assert.equal(r.combinedTotal, 0);
    assert.equal(r.contestedTotal, 0);
    assert.equal(r.contestedShare, 0);
    assert.equal(r.routeA.contestedShare, 0);
    assert.equal(r.routeA.contestedPoolShare, 0);
    assert.deepEqual(r.rows, []);
    return 'no OD and no stops: zero totals, empty rows, zero shares';
});

check('network line width grows with contested ridership and stays readable', () => {
    const zero = networkLineWidth(0, 1000);
    const low = networkLineWidth(10, 1000);
    const mid = networkLineWidth(100, 1000);
    const high = networkLineWidth(1000, 1000);
    assert.equal(zero, NETWORK_LINE_WIDTH_MIN, 'zero contested ridership keeps the thinnest line');
    assert.equal(high, NETWORK_LINE_WIDTH_MAX, 'the busiest link gets the thickest line');
    assert.ok(zero < low && low < mid && mid < high, 'more contested passengers means a thicker line');
    approx(mid, NETWORK_LINE_WIDTH_MIN + (NETWORK_LINE_WIDTH_MAX - NETWORK_LINE_WIDTH_MIN) * Math.sqrt(0.1), 'square-root scale');
    assert.equal(networkLineWidth(0, 0), NETWORK_LINE_WIDTH_MIN, 'a graph with no contested ridership stays thin');
    assert.equal(networkLineWidth(null, 1000), NETWORK_LINE_WIDTH_MIN, 'bad input stays thin');
    assert.equal(networkLineWidth(2000, 1000), NETWORK_LINE_WIDTH_MAX, 'values above the local top stay at the cap');
    assert.ok(NETWORK_LINE_WIDTH_MAX <= 8, 'the thickest line must not hide the graph');
    assert.ok(NETWORK_LINE_WIDTH_MAX - NETWORK_LINE_WIDTH_MIN >= 5, 'the width range must be easy to see');
    return `${NETWORK_LINE_WIDTH_MIN}–${NETWORK_LINE_WIDTH_MAX} px, square-root scale`;
});

check('network layout turns high-share links shorter in a small graph', () => {
    const edges = [
        { source: 'A', target: 'B', contestedShare: 0.54 },
        { source: 'A', target: 'C', contestedShare: 0.99 },
        { source: 'A', target: 'D', contestedShare: 0.95 },
        { source: 'B', target: 'D', contestedShare: 0.12 },
        { source: 'C', target: 'D', contestedShare: 0.26 }
    ];
    const nodes = ['A', 'B', 'C', 'D'].map((id) => ({ id }));
    const pos = layoutNetworkGraph(nodes, edges, { width: 900, height: 540, paddingX: 96, paddingY: 64 });
    const dist = (a, b) => Math.hypot(pos.get(a).x - pos.get(b).x, pos.get(a).y - pos.get(b).y);
    const ordered = [
        ['A', 'C', 0.99], ['A', 'D', 0.95], ['A', 'B', 0.54], ['C', 'D', 0.26], ['B', 'D', 0.12]
    ];
    for (let i = 1; i < ordered.length; i++) {
        const [a, b, share] = ordered[i];
        const [prevA, prevB, prevShare] = ordered[i - 1];
        assert.ok(dist(a, b) > dist(prevA, prevB),
            `${share} link must be longer than ${prevShare} link`);
    }
    return 'shares 0.99 > 0.95 > 0.54 > 0.26 > 0.12 draw progressively longer links';
});

check('network layout keeps the share order in a 12-route graph with conflicting links', () => {
    // A subset of the real Ufa route network: two nearly identical pairs (22-22а, 31-234),
    // several strong links that pull the same route, and many weak links between them.
    const ids = ['3', '6', '9', '22', '22а', '31', '39', '43', '74', '167п', '226', '234'];
    const nodes = ids.map((id) => ({ id }));
    const edges = [
        ['3', '6', 0.0127], ['3', '22а', 0.0011], ['3', '31', 0.3375], ['3', '74', 0.04],
        ['3', '167п', 0.0012], ['3', '234', 0.1408], ['6', '31', 0.0009], ['6', '39', 0.2063],
        ['6', '167п', 0.0663], ['6', '234', 0.0003], ['9', '43', 0.5103], ['22', '22а', 0.9244],
        ['22', '74', 0.3213], ['22а', '74', 0.0094], ['31', '167п', 0.0002], ['31', '234', 0.3951],
        ['39', '167п', 0.032], ['74', '167п', 0.1414], ['74', '226', 0.1355], ['167п', '226', 0.4054]
    ].map(([source, target, contestedShare]) => ({ source, target, contestedShare }));
    const pos = layoutNetworkGraph(nodes, edges, { width: 900, height: 540, paddingX: 96, paddingY: 64 });
    const dist = (a, b) => Math.hypot(pos.get(a).x - pos.get(b).x, pos.get(a).y - pos.get(b).y);

    const strong = edges.filter((edge) => edge.contestedShare >= 0.1).sort((a, b) => b.contestedShare - a.contestedShare);
    for (let i = 1; i < strong.length; i++) {
        if (strong[i].contestedShare === strong[i - 1].contestedShare) continue;
        assert.ok(dist(strong[i].source, strong[i].target) >= dist(strong[i - 1].source, strong[i - 1].target) - 1,
            `strong links must not shorten as share drops: ${strong.map((e) => e.contestedShare + ':' + dist(e.source, e.target).toFixed(1)).join(' ')}`);
    }

    const pairClose = dist('31', '234');
    const weakPair = dist('6', '39');
    assert.ok(pairClose < weakPair, `31-234 (0.40) must be closer than 6-39 (0.21): ${pairClose} vs ${weakPair}`);
    assert.ok(pairClose < 900 / 4, `31-234 (0.40) must cluster close: ${pairClose} px`);
    let minGap = Infinity;
    for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) minGap = Math.min(minGap, dist(ids[i], ids[j]));
    }
    assert.ok(minGap > 40, `routes must stay separated, min gap ${minGap} px`);
    return `strong links follow share order, 31-234 at ${pairClose.toFixed(0)} px, min gap ${minGap.toFixed(0)} px`;
});

check('network layout: strong order wins, 1-10% fades smoothly, under 1% is free', () => {
    // A star around one route: every share band from 90% down to 0% in one picture.
    const shares = [0.9, 0.5, 0.2, 0.1, 0.08, 0.05, 0.02, 0.011, 0.005, 0];
    const nodes = [{ id: 'H' }, ...shares.map((_, i) => ({ id: 'N' + i }))];
    const edges = shares.map((share, i) => ({ source: 'H', target: 'N' + i, contestedShare: share }));
    const pos = layoutNetworkGraph(nodes, edges, { width: 900, height: 540, paddingX: 96, paddingY: 64 });
    const d = (i) => Math.hypot(pos.get('H').x - pos.get('N' + i).x, pos.get('H').y - pos.get('N' + i).y);

    // Every step down in share is a step out in distance: strong links need a clear step,
    // and 10% -> 8% -> 5% -> 2% fades out smoothly with no cliff just below 10%.
    for (let i = 1; i < 7; i++) {
        assert.ok(d(i) > d(i - 1) + (i < 4 ? 1 : 0),
            `${shares[i]} must be farther than ${shares[i - 1]}: ${d(i).toFixed(1)} vs ${d(i - 1).toFixed(1)}`);
    }
    assert.ok(d(4) - d(3) < d(6) - d(4), 'the 10-8% step must be smaller than the whole 8-2% fade');
    // Under 1% the rule is free: those links are not forced outward past the 2% link.
    assert.ok(d(8) < d(6) && d(9) < d(6),
        `under-1% links are not forced outward: 2% ${d(6).toFixed(1)}, 0.5% ${d(8).toFixed(1)}, 0% ${d(9).toFixed(1)}`);
    return `strong 90%->10% at ${[0, 1, 2, 3].map((i) => d(i).toFixed(0)).join(', ')} px; 8/5/2% at ${[4, 5, 6].map((i) => d(i).toFixed(0)).join(', ')} px`;
});

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
