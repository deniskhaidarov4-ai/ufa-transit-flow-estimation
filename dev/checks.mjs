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
import assert from 'node:assert/strict';
import { buildDemandPlaceOD } from '../demandwiring.js';
import { tourFlows, directedPartnerEntries, partnerDirection, partnerTint, PARTNER_LAYERS } from '../desireLines.js';
import { periodWindows, activePeriodId } from '../allocation.js';
import { DEFAULT_PERIODS } from '../periods.js';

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

check('the three layers rank partners by three different quantities', () => {
    const zones = {
        ready: true, signature: 'n2', zones: [
            zone('zW', 54.70, 55.90, 900, 50),
            zone('zE', 54.74, 55.97, 100, 300),
            zone('zN', 54.78, 55.93, 300, 100)
        ]
    };
    const places = [place('pW', 54.70, 55.90, 900, 100), place('pE', 54.74, 55.97, 100, 600), place('pN', 54.78, 55.93, 300, 200)];
    const r = buildDemandPlaceOD({ places, zones, rate: 2.0, maxAccessWalkKm: 1.0 });
    assert.ok(r.ready, 'scenario must build');

    const wiring = Object.assign({}, r, { access: [[{ placeId: 'pW', weight: 1, place: places[0] }]] });
    const cents = new Map([['pE', places[1].centroid], ['pN', places[2].centroid]]);

    const origins = directedPartnerEntries(wiring, 0, cents, 'origins');
    const destinations = directedPartnerEntries(wiring, 0, cents, 'destinations');
    const total = directedPartnerEntries(wiring, 0, cents, 'total');

    assert.ok(origins.length > 0, 'the cell must send people somewhere');
    assert.ok(destinations.length > 0, 'the cell must attract someone, or this check has no teeth');
    assert.ok(origins.every(e => e.outbound > 0), 'the origins layer lists only partners it sends to');
    assert.ok(destinations.every(e => e.inbound > 0), 'the destinations layer lists only partners that send here');
    for (const e of total) assert.equal(e.value, e.outbound + e.inbound, 'total ranks by the sum');
    for (const e of origins) assert.equal(e.value, e.outbound, 'origins ranks by outbound only');
    for (const e of destinations) assert.equal(e.value, e.inbound, 'destinations ranks by inbound only');

    // The point of the whole exercise: the two single-direction layers must be able to disagree.
    const topOrigin = origins.slice().sort((a, b) => b.value - a.value)[0].id;
    const topDestination = destinations.slice().sort((a, b) => b.value - a.value)[0].id;
    return `${origins.length} out / ${destinations.length} in / ${total.length} total · top out ${topOrigin}, top in ${topDestination}`;
});

check('colour says which question was asked, and how big the answer is', () => {
    const dark = (rgb) => rgb[0] + rgb[1] + rgb[2];
    const weak = partnerTint({ layer: 'origins', share: 0.02, maxShare: 0.4 });
    const strong = partnerTint({ layer: 'origins', share: 0.4, maxShare: 0.4 });
    assert.ok(dark(strong) < dark(weak), 'a bigger share must be a stronger colour on a white map');
    assert.ok(dark(partnerTint({ layer: 'origins', share: 0, maxShare: 0.4 })) < 765, 'a zero share must not vanish');

    const o = partnerTint({ layer: 'origins', share: 0.4, maxShare: 0.4 });
    const d = partnerTint({ layer: 'destinations', share: 0.4, maxShare: 0.4 });
    assert.notDeepEqual(o, d, 'the two single-direction layers must not look alike');

    const sends = partnerDirection(90, 10, 0.5, 0.5);
    const receives = partnerDirection(10, 90, 0.5, 0.5);
    const even = partnerDirection(50, 50, 0.5, 0.5);
    assert.equal(sends.kind, 'origin');
    assert.equal(receives.kind, 'destination');
    assert.equal(even.kind, 'balanced');
    assert.notDeepEqual(sends.color, receives.color, 'green and red must differ');
    assert.notDeepEqual(sends.color, even.color, 'green and yellow must differ');
    assert.equal(PARTNER_LAYERS.length, 3);
    return 'hue = question, saturation = share';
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

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
