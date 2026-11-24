// animation.mjs — the 2.4.6 checks: per-minute vehicle positions and the one vehicle canvas.
//
//     node dev/checks/animation.mjs              the checks (no browser, no Leaflet, no canvas)
//     node dev/checks/animation.mjs --bench      the same checks, then the 2,400-stop frame bench
//
// devtests.html is the authority for anything that needs a real page. These assertions need none:
// vehicle positions are arithmetic over the timetable, and the drawing layer only ever talks to a
// 2D context. Both facts are the reason they can be checked from a terminal before a commit.
//
// The check names are the invariants themselves, because that is what a later reader needs to see:
// a bus is where the schedule says, nothing moves faster than the stated speed, no coordinate is
// ever NaN, the same minute twice gives the same answer, and a window with no departures shows no
// bus. The last is not a nicety: "empty" and "we guessed one" look identical on a map, and only one
// of them is honest.
//
// The fixtures are fabricated here on purpose — a four-stop route of known length, so "6 minutes of
// travel" can be checked against a number a human can do in their head. No fixture files are added
// to the repository; `--bench` uses the gitignored 2,400-stop workspace instead, and says so.

import './../env.mjs';             // browser globals first: state.js assigns window.state
import assert from 'node:assert/strict';
import { state } from '../../state.js';
import {
    buildTrack, positionsAt, trackPositions, describeTrack, clearTrackCache,
    effectiveSpeed, DEFAULT_SPEED_KMH, SPEED_EPSILON_KMH, MEASURE_EPSILON_KMH
} from '../../vehiclePositions.js';
import {
    drawVehicles, chooseVehicles, vehicleCount, resolveFilter, radiusForZoom,
    DEFAULT_VEHICLE_CAP, VEHICLE_COLOURS
} from '../../animationLayer.js';
import { getDistance } from '../../geo.js';
import { normalizeService } from '../../serviceSchedule.js';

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

// ── Fixtures ────────────────────────────────────────────────────
// Four stops about 1.3 km apart (0.01° lat, 0.01° lon at Ufa's latitude). At 18 km/h a link takes
// about 4.3 minutes, so a typed 5–7 minute link is above the kinematic minimum and is used as
// typed — which is what makes "at stop 2 after 6 minutes" an exact expectation rather than a
// tolerance.
const STOPS = {
    f1: { id: 'f1', name: 'Origin', lat: 54.7000, lon: 55.9000 },
    f2: { id: 'f2', name: 'Second', lat: 54.7100, lon: 55.9100 },
    f3: { id: 'f3', name: 'Third', lat: 54.7200, lon: 55.9200 },
    f4: { id: 'f4', name: 'Terminus', lat: 54.7300, lon: 55.9300 }
};
const ROUTE = {
    stopRefs: [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }, { id: 'f4' }],
    speedKmH: 18,
    color: '#0d6efd'
};
const SERVICE = { mode: 'timetable', departures: [420, 450, 480] };
const SEGMENT_TIMES = { 'f1||f2': 6, 'f2||f3': 5, 'f3||f4': 7 };
const CURVED_PATH = [[54.7000, 55.9000], [54.7040, 55.9060], [54.7080, 55.9090], [54.7100, 55.9100]];

function installFixtures({ segmentCache = {}, segmentTimes = SEGMENT_TIMES } = {}) {
    state.stopDatabase = { ...STOPS };
    state.segmentCache = segmentCache;
    state.segmentOverrides = {};
    state.segmentTimes = { ...segmentTimes };
    state.modelConstants = { ...(state.modelConstants || {}), speedKmH: 18 };
    state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
    clearTrackCache();
}

const byRun = positions => {
    const map = new Map();
    for (const p of positions) {
        if (!map.has(p.runIndex)) map.set(p.runIndex, p);
    }
    return map;
};

// ── 1. The schedule places the bus ──────────────────────────────

check('a bus is at the origin stop at departure, and at the next stop after the scheduled travel time', () => {
    installFixtures();
    const track = buildTrack(ROUTE, SERVICE);
    assert.equal(track.stops.length, 4, 'four stops must produce four stops');
    assert.equal(track.links.length, 3, 'four stops produce three links');
    assert.equal(track.runs.length, 3, 'three departures must produce three runs');
    assert.equal(track.links[0].minutes, 6, `the typed 6-minute link must be used as typed, got ${track.links[0].minutes}`);
    assert.equal(track.stops[1].arriveMin, 6, 'stop 2 is reached 6 minutes after departure');
    assert.equal(track.travelMinutes, 18, `6 + 5 + 7 = 18 minutes of travel, got ${track.travelMinutes}`);

    const atDeparture = byRun(positionsAt(ROUTE, SERVICE, 420)).get(0);
    assert.ok(atDeparture, 'run 0 must exist at its own departure minute');
    assert.equal(atDeparture.phase, 'dwelling', 'a run at its departure minute is at the origin stop');
    assert.equal(atDeparture.stopIndex, 0, 'it is at stop 0');
    assert.equal(atDeparture.lat, STOPS.f1.lat, 'latitude must be the origin stop');
    assert.equal(atDeparture.lon, STOPS.f1.lon, 'longitude must be the origin stop');
    assert.equal(atDeparture.geometry, 'straight', 'with no cached path the link is a straight line');

    const atSecond = byRun(positionsAt(ROUTE, SERVICE, 426)).get(0);
    assert.ok(atSecond, 'run 0 must still be on the road 6 minutes later');
    assert.equal(atSecond.stopIndex, 1, 'at departure + 6 it has reached stop 1');
    assert.equal(atSecond.lat, STOPS.f2.lat, 'latitude must be the second stop');
    assert.equal(atSecond.lon, STOPS.f2.lon, 'longitude must be the second stop');

    // A run ends at its last stop. One minute later there is no vehicle: a dot at the terminus must
    // mean "a bus is there", never "a bus finished a while ago".
    assert.equal(byRun(positionsAt(ROUTE, SERVICE, 438)).get(0).stopIndex, 3, 'at departure + 18 it is at the terminus');
    assert.equal(byRun(positionsAt(ROUTE, SERVICE, 439)).get(0), undefined, 'one minute past arrival the run is gone');

    return '6 min to stop 2, 18 min per run, 3 runs';
});

check('runs are bounded, ordered, and identified by run index only', () => {
    installFixtures();
    const track = buildTrack(ROUTE, SERVICE);
    for (let i = 1; i < track.runs.length; i++) {
        assert.ok(track.runs[i].departureMinute > track.runs[i - 1].departureMinute, 'runs must be in departure order');
    }
    const seen = new Set();
    for (let m = 0; m <= 1440; m++) {
        for (const p of trackPositions(track, m)) {
            seen.add(p.runIndex);
            assert.ok(p.minute === m, 'the reported minute must be the minute asked for');
            assert.ok(p.departureMinute <= m, `run ${p.runIndex} cannot be out before it departs`);
            assert.ok(m <= p.arrivalMinute, `run ${p.runIndex} cannot be out after it arrives`);
        }
    }
    assert.deepEqual([...seen].sort((a, b) => a - b), [0, 1, 2], 'every run must appear, and no other');
    assert.equal(track.identity, 'runIndex', 'identity is a run, not a vehicle');
    assert.match(track.identityNote, /2\.5\.0/, 'the output must say when a real vehicle identity arrives');
    const summary = describeTrack(track);
    assert.equal(summary.identity, 'runIndex');
    assert.ok(summary.assumptions.some(a => /no loads and no boardings/.test(a)), 'the summary must state what a dot is not');
    return '3 runs seen across the day, no run outside its own window';
});

// ── 2. Never faster than the stated speed ───────────────────────

check('no vehicle ever moves faster than the configured speed, and a fast typed link is reported', () => {
    // 1 minute typed for a 1.3 km link is 77 km/h at a stated 18: the dot would outrun its own
    // timetable. The track lengthens the link to the kinematic minimum and counts it.
    installFixtures({ segmentCache: { 'f1||f2': CURVED_PATH }, segmentTimes: { 'f1||f2': 1, 'f2||f3': 1, 'f3||f4': 1 } });
    const route = { ...ROUTE, speedKmH: 18 };
    const track = buildTrack(route, SERVICE);
    assert.ok(track.clampedLinks >= 1, `the over-fast typed links must be reported, got ${track.clampedLinks}`);
    assert.ok(describeTrack(track).assumptions.some(a => /kinematic minimum/.test(a)), 'the summary must say links were lengthened');

    // Two measurements of the same movement, and both are stated:
    //   km of ROUTE per minute      the kinematic invariant, to float precision;
    //   great-circle chord/minute   what a map would actually draw, with the geodesic slack that
    //                               linear lat/lon interpolation introduces (MEASURE_EPSILON_KMH).
    const kmLimit = track.speedKmH / 60;
    let maxKmSpeed = 0;
    let maxChordSpeed = 0;
    let samples = 0;
    for (let m = 0; m < 1440; m++) {
        const here = byRun(trackPositions(track, m));
        const next = byRun(trackPositions(track, m + 1));
        for (const [runIndex, a] of here) {
            const b = next.get(runIndex);
            if (!b) continue;
            samples++;
            if (b.km < a.km) {
                // Only possible because a run restarts at its origin; within one run, distance is
                // monotone and a vehicle never goes backwards.
                assert.fail(`run ${runIndex} went backwards between ${m} and ${m + 1}: ${a.km} -> ${b.km}`);
            }
            const kmSpeed = (b.km - a.km) * 60;
            assert.ok(kmSpeed <= track.speedKmH * (1 + SPEED_EPSILON_KMH) + 1e-9,
                `run ${runIndex} advanced ${(b.km - a.km).toFixed(6)} km of route in a minute (${kmSpeed.toFixed(4)} km/h) at a stated ${track.speedKmH} km/h`);
            // Chord distance is the drawn movement. It can only under-state the route distance when
            // the path curves, so the slack below is about the metric, not about the bus.
            const chord = getDistance(a.lat, a.lon, b.lat, b.lon);
            const chordSpeed = chord * 60;
            assert.ok(chordSpeed <= track.speedKmH * (1 + MEASURE_EPSILON_KMH) + 1e-9,
                `run ${runIndex} moved ${chord.toFixed(4)} km across the ground in a minute (${chordSpeed.toFixed(3)} km/h) at a stated ${track.speedKmH} km/h`);
            maxKmSpeed = Math.max(maxKmSpeed, kmSpeed);
            maxChordSpeed = Math.max(maxChordSpeed, chordSpeed);
        }
    }
    assert.ok(samples > 30, `the sample must not be vacuous: ${samples} one-minute pairs`);
    assert.ok(maxKmSpeed > track.speedKmH * 0.9, `the vehicle must actually reach the speed: max ${maxKmSpeed.toFixed(3)} km/h of route`);
    assert.ok(kmLimit > 0, 'the limit must be a real number');
    return `${samples} one-minute pairs: route speed max ${maxKmSpeed.toFixed(4)} km/h, ground speed max ${maxChordSpeed.toFixed(3)} km/h, stated ${track.speedKmH} km/h (epsilon ${SPEED_EPSILON_KMH} km/h kinematic, ${MEASURE_EPSILON_KMH} km/h metric), ${track.clampedLinks} links lengthened`;
});

// ── 3. Coordinates are always real ──────────────────────────────

check('no NaN or undefined coordinate, including a route with a missing segment path', () => {
    // One link has a cached road, one has nothing, and one has a junk polyline. All three must
    // produce real coordinates, and the two without road geometry must say so.
    installFixtures({
        segmentCache: {
            'f1||f2': CURVED_PATH,
            // f2||f3 deliberately absent
            'f3||f4': [[NaN, NaN], [54.7300, 55.9300]]
        }
    });
    const track = buildTrack(ROUTE, SERVICE);
    assert.equal(track.links[0].geometry, 'path', 'a cached polyline must be used as road geometry');
    assert.equal(track.links[1].geometry, 'straight', 'a missing path must be labelled straight');
    assert.equal(track.links[2].geometry, 'straight', 'a junk path must be labelled straight');
    assert.equal(track.straightLinks, 2, 'both non-road links must be counted');

    const expected = { f1: STOPS.f1, f2: STOPS.f2, f3: STOPS.f3, f4: STOPS.f4 };
    let positions = 0;
    let onStraight = 0;
    for (let m = 0; m <= 1440; m++) {
        for (const p of trackPositions(track, m)) {
            positions++;
            assert.ok(Number.isFinite(p.lat), `lat is not finite at minute ${m}: ${p.lat}`);
            assert.ok(Number.isFinite(p.lon), `lon is not finite at minute ${m}: ${p.lon}`);
            assert.ok(p.geometry === 'path' || p.geometry === 'straight', `unknown geometry label ${p.geometry}`);
            assert.ok(Number.isFinite(p.km) && p.km >= 0, `km is not a distance at minute ${m}: ${p.km}`);
            assert.ok(p.progress >= 0 && p.progress <= 1, `progress outside 0..1: ${p.progress}`);
            assert.ok(expected[p.stopId], `stopIndex ${p.stopIndex} must name a stop of the route, got ${p.stopId}`);
            if (p.geometry === 'straight') onStraight++;
        }
    }
    assert.ok(positions > 0, 'the route must have vehicles to check');
    assert.ok(onStraight > 0, 'the straight fallback must actually be exercised');

    // A stop that the route references but the workspace does not hold is dropped, not turned into
    // a NaN: the remaining two stops still make a journey.
    installFixtures();
    const missingStop = { stopRefs: [{ id: 'f1' }, { id: 'nope' }, { id: 'f2' }], speedKmH: 18 };
    const partial = buildTrack(missingStop, SERVICE, { segmentTimes: { 'f1||f2': 6 } });
    assert.equal(partial.stops.length, 2, 'the unknown stop must be dropped');
    for (let m = 400; m <= 460; m++) {
        for (const p of trackPositions(partial, m)) {
            assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lon), `partial route produced ${p.lat},${p.lon}`);
        }
    }
    return `${positions} positions, ${onStraight} on straight fallbacks, no NaN`;
});

// ── 4. Determinism ──────────────────────────────────────────────

check('the same minute twice returns the same positions, with or without a cached track', () => {
    installFixtures();
    const first = JSON.stringify(positionsAt(ROUTE, SERVICE, 447));
    const second = JSON.stringify(positionsAt(ROUTE, SERVICE, 447));
    assert.equal(first, second, 'two calls for one minute must be identical');
    clearTrackCache();
    const third = JSON.stringify(positionsAt(ROUTE, SERVICE, 447));
    assert.equal(first, third, 'a rebuilt track must place the vehicle in the same spot');
    const track = buildTrack(ROUTE, SERVICE);
    const viaTrack = JSON.stringify(trackPositions(track, 447));
    assert.equal(first, viaTrack, 'positionsAt must be the track answer, not a second implementation');
    return 'identical across calls and across a cache clear';
});

// ── 5. No service, no vehicle ───────────────────────────────────

check('a window with no departures is empty, and a route with no service has no vehicle', () => {
    installFixtures();
    const headway = { mode: 'headway', headwayMin: 15, span: [420, 1380] };
    const morningWindow = buildTrack(ROUTE, headway, { fromMin: 60, toMin: 180 });
    assert.equal(morningWindow.runs.length, 0, `a 01:00–03:00 window has no departures, got ${morningWindow.runs.length}`);
    assert.deepEqual(trackPositions(morningWindow, 120), [], 'the window must draw nothing at 02:00');
    assert.deepEqual(positionsAt(ROUTE, headway, 120), [], 'positionsAt must not guess a bus before service starts');

    // The same service, same route, five minutes after the first departure: a real vehicle.
    const live = positionsAt(ROUTE, headway, 425);
    assert.ok(live.length > 0, 'the service does run at 07:05, so the empty window is not a broken route');

    // A run that departed before the window but is still out IS in the window: that is a real
    // vehicle, and dropping it would erase a bus that genuinely exists.
    const middayWindow = buildTrack(ROUTE, headway, { fromMin: 430, toMin: 440 });
    assert.ok(middayWindow.runs.length > 0, 'a window inside the service must contain the runs on the road');

    // No service described at all: no departures, and therefore no vehicle. A default headway here
    // would put buses on the map that nobody scheduled.
    const noService = buildTrack(ROUTE, null);
    assert.equal(noService.runs.length, 0, 'a route with no service has no runs');
    assert.equal(noService.serviceSource, 'none');
    assert.deepEqual(positionsAt(ROUTE, null, 480), [], 'no service must mean no vehicle');
    return 'empty window empty, live service live, no service no vehicle';
});

// ── 6. Dwell is stated, and only where it is stated ─────────────

check('standing time is spent at intermediate stops only, never invented at the ends', () => {
    installFixtures();
    const track = buildTrack(ROUTE, SERVICE, { dwell: 3 });
    assert.equal(track.stops[1].arriveMin, 6, 'arrival is not delayed by dwell');
    assert.equal(track.stops[1].departMin, 9, 'departure is arrival plus the 3 minutes of standing');
    assert.equal(track.stops[0].dwellMinutes, 0, 'the origin must not be padded: the wait before departure is the headway');
    assert.equal(track.stops[3].dwellMinutes, 0, 'the terminus must not be padded: the run ends there');
    assert.equal(track.dwellMinutes, 6, 'one pause at each of the two intermediate stops');

    const atStop = byRun(trackPositions(track, 426)).get(0);
    assert.equal(atStop.phase, 'dwelling', 'at arrival the vehicle is at the stop');
    assert.equal(atStop.stopIndex, 1);
    const standing = byRun(trackPositions(track, 428)).get(0);
    assert.equal(standing.phase, 'dwelling', 'it is still standing inside the dwell');
    assert.equal(standing.lat, STOPS.f2.lat, 'a standing vehicle does not drift');
    const leaving = byRun(trackPositions(track, 430)).get(0);
    assert.equal(leaving.phase, 'moving', 'after the dwell it is on the next link');
    assert.equal(leaving.stopIndex, 2, 'and its next stop is the third');
    return '3 min at each intermediate stop, ends unpadded';
});

// ── 7. The canvas layer ─────────────────────────────────────────

// A context that records what was asked of it and creates nothing. Enough to prove the layer paints
// circles and nothing else, without a browser.
function recordingCtx() {
    const calls = [];
    const target = { globalAlpha: 1, lineWidth: 1, fillStyle: '', strokeStyle: '' };
    const ctx = new Proxy(target, {
        get(obj, prop) {
            if (prop in obj) return obj[prop];
            return (...args) => { calls.push({ fn: String(prop), args }); return undefined; };
        },
        set(obj, prop, value) { obj[prop] = value; return true; },
        has(obj, prop) { return prop in obj; }
    });
    return { ctx, calls, count: fn => calls.filter(c => c.fn === fn).length };
}

function gridPositions(n, extra = {}) {
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push({
            lon: 55.90 + (i % 20) * 0.01,
            lat: 54.70 + Math.floor(i / 20) * 0.01,
            runIndex: i,
            stopIndex: 1,
            phase: i % 3 === 0 ? 'dwelling' : 'moving',
            minute: 480,
            geometry: 'path',
            label: i % 2 === 0 ? 'op · 39' : 'op · 12',
            corridor: 'centre',
            ...extra
        });
    }
    return out;
}

check('the vehicle layer paints one canvas and never creates a marker or a divIcon', () => {
    const { ctx, calls, count } = recordingCtx();
    const positions = gridPositions(60);
    const project = p => [p.lon * 1000, -p.lat * 1000];

    // If the layer ever reached for the DOM, this would record it. It must record nothing.
    const originalCreate = globalThis.document.createElement;
    let created = 0;
    globalThis.document.createElement = (...args) => { created++; return originalCreate.apply(globalThis.document, args); };
    let stats;
    try {
        stats = drawVehicles(ctx, positions, { zoom: 12, project, cap: 40 });
    } finally {
        globalThis.document.createElement = originalCreate;
    }
    assert.equal(created, 0, 'the layer must not create DOM nodes (no markers, no divIcons)');
    assert.equal(count('arc'), stats.drawn, 'one arc per drawn vehicle, and nothing else painted');
    assert.equal(stats.stopsDrawn, 0, 'stops are never drawn by the vehicle layer');
    assert.equal(stats.drawn, 40, `the cap of 40 must be respected, drew ${stats.drawn}`);
    assert.ok(stats.capped > 0, 'the cap must report what it dropped');
    assert.ok(calls.some(c => c.fn === 'fill') && calls.some(c => c.fn === 'stroke'), 'vehicles are filled and ringed');
    assert.ok(radiusForZoom(10) < radiusForZoom(16), 'a vehicle grows as the planner zooms in');

    // A position that cannot be projected is counted, never drawn at NaN.
    const bad = chooseVehicles([{ lon: NaN, lat: NaN }], { project: () => [NaN, NaN] });
    assert.equal(bad.stats.drawn, 0);
    assert.equal(bad.stats.unprojectable, 1, 'an unprojectable vehicle must be counted, not painted');

    // Without a projector, positions must already carry screen coordinates; otherwise nothing is
    // drawn. That is what "no guessed pixel" means.
    assert.equal(vehicleCount(positions, { zoom: 12 }), 0, 'lon/lat without a projector must not be drawn');
    assert.equal(vehicleCount(positions, { zoom: 12, project }), positions.length, 'a projector draws every vehicle within the cap');
    return `${stats.candidates} candidates -> ${stats.thinned} thinned, ${stats.capped} capped, ${stats.drawn} drawn`;
});

check('the cap thins vehicles, and the filter selects routes, corridors and the viewport', () => {
    const positions = gridPositions(200);
    const project = p => [(p.lon - 55.9) * 20000, (p.lat - 54.7) * 20000];

    // Overlapping dots: ten vehicles on one pixel are one dot, and nine are reported as thinned.
    const stacked = Array.from({ length: 10 }, (_, i) => ({
        lon: 55.9, lat: 54.7, runIndex: i, stopIndex: 1, phase: 'moving', minute: 480, geometry: 'path'
    }));
    const oneDot = chooseVehicles(stacked, { project });
    assert.equal(oneDot.stats.drawn, 1, 'overlapping vehicles must thin to one dot');
    assert.equal(oneDot.stats.thinned, 9, 'thinning must be reported');
    assert.equal(oneDot.stats.stopsDrawn, 0, 'thinning never removes stops, because nothing here draws stops');

    const capped = chooseVehicles(positions, { project, cap: 25 });
    assert.equal(capped.stats.drawn, 25, 'the cap is a hard limit');
    assert.ok(capped.stats.capped >= 100, `the cap must report the drop, got ${capped.stats.capped}`);
    // Deterministic: the same input gives the same dots, so a redrawn frame cannot flicker.
    const again = chooseVehicles(positions, { project, cap: 25 });
    assert.deepEqual(again.drawn.map(d => [d.x, d.y]), capped.drawn.map(d => [d.x, d.y]), 'the same frame must thin the same way');

    const onlyRoute39 = chooseVehicles(positions, { project, filter: { routes: ['op · 39'] } });
    assert.ok(onlyRoute39.stats.drawn > 0 && onlyRoute39.stats.drawn < positions.length, 'a route filter must select, not pass everything');
    assert.ok(onlyRoute39.drawn.every(d => d.position.label === 'op · 39'), 'a route filter must not leak other routes');

    const onlyCorridor = chooseVehicles(positions, { project, filter: { corridors: ['elsewhere'] } });
    assert.equal(onlyCorridor.stats.drawn, 0, 'a corridor filter must exclude what is not in it');

    const movingOnly = chooseVehicles(positions, { project, filter: { phases: ['moving'] } });
    assert.ok(movingOnly.drawn.every(d => d.position.phase === 'moving'), 'a phase filter must hold');

    const hidden = chooseVehicles(positions, { project, filter: { minZoom: 14 } , zoom: 11 });
    assert.equal(hidden.stats.drawn, 0, 'a minZoom filter must hide the layer below that zoom');

    const viewport = chooseVehicles(positions, {
        project,
        filter: { bbox: { minLon: 55.899, maxLon: 55.905, minLat: 54.699, maxLat: 54.705 } }
    });
    assert.ok(viewport.stats.drawn > 0 && viewport.stats.drawn < 20, `a bbox must clip, drew ${viewport.stats.drawn}`);

    assert.equal(resolveFilter(null, 12).test({ phase: 'moving' }, 0), true, 'no filter means everything');
    assert.equal(resolveFilter(p => p.phase === 'moving', 12).test({ phase: 'dwelling' }, 0), false, 'a function filter is called');
    assert.equal(chooseVehicles(positions, { project, cap: 0 }).stats.drawn, 0, 'a zero cap draws nothing and says so');
    assert.equal(chooseVehicles(null, { project }).stats.candidates, 0, 'junk input is an empty frame, not a crash');
    assert.equal(DEFAULT_VEHICLE_CAP > 0, true, 'the default cap must be a real budget');
    assert.ok(VEHICLE_COLOURS.moving && VEHICLE_COLOURS.dwelling, 'moving and standing vehicles are distinguishable');
    return `${positions.length} positions: cap 25, route/corridor/phase/bbox filters and overlap thinning all hold`;
});

// ── 8. The bench ────────────────────────────────────────────────
//
// A frame at 2,400 stops. The fixture is the gitignored 2,400-stop / 171-route workspace; it carries
// no per-route service (it predates the 2.4 operating model), so the bench gives every route the
// DEFAULT service a fresh route gets — headway 15 over 07:00–23:00 — and says so. Nothing else is
// assumed: the geometry, the speeds and the stop coordinates are the fixture's own.
//
// Node is not a browser. There is no compositing and no real requestAnimationFrame here, so these
// are CPU frame costs, not presented frames; the report says which is which. What they do measure is
// the part that scales with the network: building tracks for every route, asking every route where
// its vehicles are, and issuing every circle.

async function bench() {
    const { readFileSync } = await import('node:fs');
    const fixture = new URL('../workspace_synthetic_2400_171_named_unique.json', import.meta.url);
    let payload;
    try {
        payload = JSON.parse(readFileSync(fixture, 'utf8'));
    } catch (e) {
        console.log(`\nBENCH SKIPPED — the fixture is not there: ${fixture.pathname}`);
        console.log('  It is gitignored user data, not source. Generate it with dev/make_scale_workspace.py.');
        process.exitCode = 1;
        return;
    }

    const { buildRouteProfile } = await import('../../routeProfile.js');
    const { busesOnRoute } = await import('../../busKinematics.js');
    const { expandDepartures } = await import('../../serviceSchedule.js');

    state.stopDatabase = payload.stopDatabase;
    state.segmentCache = payload.segmentCache || {};
    state.segmentOverrides = payload.segmentOverrides || {};
    state.segmentTimes = {};
    state.operators = payload.operators;
    state.modelConstants = { ...(state.modelConstants || {}), ...(payload.modelConstants || {}) };
    state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
    clearTrackCache();

    const spec = normalizeService(null);
    const routes = [];
    for (const opKey of Object.keys(state.operators || {})) {
        const op = state.operators[opKey] || {};
        for (const routeKey of Object.keys(op.routes || {})) {
            const route = op.routes[routeKey];
            if (!route || !Array.isArray(route.stopRefs) || route.stopRefs.length < 2) continue;
            routes.push({ label: `${opKey} · ${routeKey}`, route });
        }
    }

    const stops = Object.keys(state.stopDatabase).length;
    const project = p => [(p.lon - 55.3) * 3000, (54.95 - p.lat) * 3000];

    console.log(`\n--- frame bench: ${routes.length} routes / ${stops} stops ---`);
    console.log(`  fixture   dev/workspace_synthetic_2400_171_named_unique.json (gitignored)`);
    console.log(`  service   ${spec.mode} ${spec.headwayMin} min, span ${spec.span[0]}–${spec.span[1]} (fixture carries none; this is a fresh route's default)`);

    // Cold build: geometry + schedule for every route.
    const coldStart = performance.now();
    const tracks = [];
    let trackStops = 0;
    let trackLinks = 0;
    let straightLinks = 0;
    let clampedLinks = 0;
    let runs = 0;
    for (const entry of routes) {
        const track = buildTrack(entry.route, spec);
        tracks.push({ ...entry, track });
        trackStops += track.stops.length;
        trackLinks += track.links.length;
        straightLinks += track.straightLinks;
        clampedLinks += track.clampedLinks;
        runs += track.runs.length;
    }
    const coldMs = performance.now() - coldStart;
    console.log(`  cold      ${coldMs.toFixed(0)} ms to build ${tracks.length} tracks (${trackStops} stops, ${trackLinks} links, ${runs} runs, ${straightLinks} without road geometry, ${clampedLinks} lengthened to the stated speed)`);

    // 130 frames from 08:00, the same window the browser measurement page uses, so the two can be
    // read against each other.
    const FRAMES = 130;
    const minutes = Array.from({ length: FRAMES }, (_, i) => 480 + i);
    const samples = { existing: [], newPositions: [], draw: [], frame: [] };
    let vehicles = 0;
    let drawn = 0;
    let peak = 0;
    const rctx = recordingCtx();

    const timed = fn => {
        const t0 = performance.now();
        const value = fn();
        return { value, ms: performance.now() - t0 };
    };

    // Warm-up so the first-frame cache fill is not reported as the steady state.
    for (const minute of minutes.slice(0, 5)) {
        for (const entry of tracks) positionsAt(entry.route, spec, minute);
    }

    for (const minute of minutes) {
        // The 2.4.1 kinematics path this replaces: rebuild the route profile, expand departures, then
        // ask where each bus is. Measured for comparison, not used by the layer.
        const existing = timed(() => {
            let count = 0;
            for (const entry of tracks) {
                const profile = buildRouteProfile(entry.route);
                const expanded = expandDepartures(spec, { cycleMinutes: profile.path.totalMinutes });
                count += busesOnRoute(expanded.out, profile.path, profile.speedKmH, minute).length;
            }
            return count;
        });

        const positions = timed(() => {
            const out = [];
            for (const entry of tracks) {
                const at = positionsAt(entry.route, spec, minute);
                for (const p of at) out.push({ ...p, label: entry.label, corridor: entry.label });
            }
            return out;
        });

        const painting = timed(() => drawVehicles(rctx.ctx, positions.value, { zoom: 12, project, cap: DEFAULT_VEHICLE_CAP }));

        samples.existing.push(existing.ms);
        samples.newPositions.push(positions.ms);
        samples.draw.push(painting.ms);
        samples.frame.push(positions.ms + painting.ms);
        vehicles += positions.value.length;
        drawn += painting.value.drawn;
        peak = Math.max(peak, painting.value.drawn);
    }

    const pct = (list, p) => {
        const sorted = list.slice().sort((a, b) => a - b);
        return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    };
    const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
    const report = (name, list) => {
        console.log(`  ${name.padEnd(22)} mean ${mean(list).toFixed(2)} ms · p50 ${pct(list, 0.5).toFixed(2)} · p95 ${pct(list, 0.95).toFixed(2)} · max ${Math.max(...list).toFixed(2)}`);
        return mean(list);
    };

    console.log(`  frames    ${FRAMES} minutes, ${(vehicles / FRAMES).toFixed(0)} vehicles on the road on average (peak drawn ${peak})`);
    report('existing path', samples.existing);
    const positionsMean = report('new positions', samples.newPositions);
    const drawMean = report('new draw', samples.draw);
    const frameMean = report('new frame (pos+draw)', samples.frame);
    console.log(`  drawn     ${(drawn / FRAMES).toFixed(0)} circles per frame on average, cap ${DEFAULT_VEHICLE_CAP}, stops drawn 0`);
    console.log(`  budget    ${frameMean.toFixed(2)} ms of CPU per frame; a 60 fps frame is 16.67 ms, so ${(16.67 / Math.max(frameMean, 1e-6)).toFixed(0)}x headroom in Node (no compositing, no real rAF)`);
    console.log('  honesty   this is a Node CPU frame (positions + circles into a recording 2D context). Presentation cost is not measured here.');
    if (!(positionsMean >= 0) || !(drawMean >= 0)) {
        console.log('  FAIL      the frame could not be measured');
        process.exitCode = 1;
    }
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;

if (process.argv.includes('--bench')) {
    await bench();
    if (process.exitCode) console.log('\nBENCH/CHECKS FAILED — do not commit.');
} else if (!process.exitCode) {
    console.log('Run with --bench for the 2,400-stop frame numbers.');
}
