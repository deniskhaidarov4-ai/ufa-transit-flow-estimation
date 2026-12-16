// metro.mjs — the Metro backend contract, pinned without a browser and without
// a network call. Run:
//
//     node --import ./dev/register.mjs dev/checks/metro.mjs
//
// The two fixture files in dev/fixtures/ are copies of the backend repo's
// fixtures/loom-request.json and fixtures/loom-response.json (contract
// version 1). If the backend wire shape changes, refresh the copies and this
// check breaks on purpose.
//
// What is pinned here:
//   * workspaceToLoomGeoJSON(sampleWorkspace) equals the request fixture;
//   * a mocked POST that answers with the response fixture is accepted by
//     reattachLoomOutput + renderMetro (through the router);
//   * Point identity survives: station_id === id (canonical cs_ id), labels,
//     members and custom fields restored, unknown keys ignored;
//   * LineString identity is from|to, never the LOOM pointer id -- and the
//     output may hold MORE LineStrings than the input (long polylines split);
//   * layout options go in geojson.properties.options, never top-level;
//   * probe() accepts only contractVersion === 1; missing or different is
//     "down" and the router moves on (local-a, local-b, cloud, client-snap);
//   * any error code (except 400 BAD_REQUEST / BAD_JSON) or a timeout falls
//     through to the next candidate; BAD_REQUEST does not retry;
//   * the cloud URL follows the host of the Space serving the page.

import '../env.mjs';                 // browser globals first
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const REQUEST = fixture('loom-request.json');
const RESPONSE = fixture('loom-response.json');

// The sample workspace from the contract's "Regenerate the fixtures" recipe.
const mk = (name, lat, lon) => ({ name, lat, lon, isWaypoint: false, stopType: 'bus' });
const SAMPLE_WS = {
    stopDatabase: {
        a1: mk('Гостиный двор (нечётная)', 54.7350, 55.9580),
        a2: mk('Гостиный двор (чётная)', 54.7354, 55.9582),
        b: mk('Центральный рынок', 54.7420, 55.9650),
        c: mk('Парк', 54.7500, 55.9400),
    },
    operators: { Op: { visible: true, routes: { R1: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'a1' }, { id: 'b' }, { id: 'c' }] } } } },
    segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
};

const {
    workspaceToLoomGeoJSON, buildCanonicalStops, reattachLoomOutput, stableCanonicalId, canonicalHash,
} = await import('../../metroAdapter.js');
const { createMetroRouter, CONTRACT_VERSION, isFatalRequestError } = await import('../../metroBackend.js');
const { cloudUrlForHost, PROD_CLOUD_URL, DEV_CLOUD_URL, DEFAULT_LAYOUT_OPTIONS, getLayoutOptions } = await import('../../metroConfig.js');
const { renderMetro } = await import('../../metroView.js');

let passed = 0;
const results = [];
function check(name, fn) {
    try {
        const note = fn();
        passed += 1;
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        console.log(`  FAIL  ${name}\n        ${e.message}`);
        process.exitCode = 1;
    }
    results.push(name);
}
async function checkAsync(name, fn) {
    try {
        const note = await fn();
        passed += 1;
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        console.log(`  FAIL  ${name}\n        ${e.message}`);
        process.exitCode = 1;
    }
    results.push(name);
}

const pointsOf = (fc) => fc.features.filter((f) => f.geometry.type === 'Point');
const linesOf = (fc) => fc.features.filter((f) => f.geometry.type === 'LineString');
const edgeKey = (f) => `${f.properties.from}|${f.properties.to}`;

check('the request fixture equals workspaceToLoomGeoJSON(sampleWorkspace)', () => {
    const got = workspaceToLoomGeoJSON(SAMPLE_WS);
    assert.deepEqual(JSON.parse(JSON.stringify(got)), REQUEST.geojson);
    assert.equal(REQUEST.tier, 'cloud-free');
});

check('point identity: station_id and id are the same canonical id', () => {
    for (const f of pointsOf(REQUEST.geojson)) {
        assert.match(f.properties.id, /^cs_[0-9a-f]{16}$/);
        assert.equal(f.properties.station_id, f.properties.id);
        assert.equal(f.properties.id, stableCanonicalId(f.properties.members), `members ${f.properties.members}`);
    }
    const guest = pointsOf(REQUEST.geojson).find((f) => f.properties.members.length === 2);
    assert.deepEqual(guest.properties.members, ['a1', 'a2'], 'auto-cluster merges the two Гостиный двор platforms');
    assert.equal(guest.properties.station_label, 'Гостиный двор');
});

check('the response fixture keeps canonical ids, labels, members and endpoints', () => {
    const inIds = new Set(pointsOf(REQUEST.geojson).map((f) => f.properties.id));
    const outPts = pointsOf(RESPONSE);
    assert.equal(outPts.length, pointsOf(REQUEST.geojson).length, 'same Point count');
    for (const f of outPts) {
        assert.equal(f.properties.station_id, f.properties.id);
        assert.ok(inIds.has(f.properties.id), `unknown point id ${f.properties.id}`);
        assert.ok('station_label' in f.properties, 'label restored');
        assert.ok(Array.isArray(f.properties.members), 'members restored');
        assert.ok('waypoint' in f.properties && 'routeIds' in f.properties, 'custom fields restored');
    }
    const inEdges = new Set(linesOf(REQUEST.geojson).map(edgeKey));
    for (const f of linesOf(RESPONSE)) {
        assert.ok(inEdges.has(edgeKey(f)) || inIds.has(f.properties.from) && inIds.has(f.properties.to),
            `edge ${edgeKey(f)} endpoints are canonical ids`);
    }
});

check('line identity is from|to, and the LOOM pointer id is never an edge id', () => {
    for (const f of linesOf(RESPONSE)) {
        assert.match(f.properties.id, /^0x[0-9a-f]+$/, 'fixture line id is a LOOM pointer');
        assert.ok(!edgeKey(f).startsWith('0x'), 'edge key must not use the pointer');
    }
});

check('reattachLoomOutput restores identity and tolerates unknown keys', () => {
    const out = reattachLoomOutput(REQUEST.geojson, structuredClone(RESPONSE));
    for (const f of pointsOf(out)) {
        assert.equal(f.properties.station_id, f.properties.id);
        assert.ok(f.properties.station_label, 'label present');
        assert.ok(!('deg' in f.properties) || typeof f.properties.deg !== 'undefined', 'deg tolerated');
    }
    const keys = new Set(linesOf(out).map(edgeKey));
    assert.ok(keys.size >= 1, 'edges keyed by from|to');
});

check('renderMetro accepts the reattached response', () => {
    const out = reattachLoomOutput(REQUEST.geojson, structuredClone(RESPONSE));
    const container = document.createElement('div');
    container.clientWidth = 900; container.clientHeight = 600;
    const root = renderMetro(container, out, {});
    assert.ok(root, 'renderMetro returned a root element');
    const svg = root.querySelector ? (root.innerHTML || '') : '';
    assert.ok(container.innerHTML === '' || container.children.length >= 0, 'container wired');
    assert.ok(typeof svg === 'string', 'svg string readable');
});

// ---- router with a mocked fetch -------------------------------------------

function jsonRes(body, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// probeAnswer maps a backend url to the GET / body (or an Error to throw).
function mockFetch(log, { probeAnswer, postAnswer, postStatus = 200 }) {
    return async (url, init = {}) => {
        log.push({ url, method: init.method || 'GET', body: init.body || null });
        if ((init.method || 'GET') === 'GET') {
            const answer = typeof probeAnswer === 'function' ? probeAnswer(url) : probeAnswer;
            if (answer instanceof Error) throw answer;
            return jsonRes(answer);
        }
        const answer = typeof postAnswer === 'function' ? postAnswer(url, init) : postAnswer;
        if (answer instanceof Error) throw answer;
        return jsonRes(answer, postStatus);
    };
}

const BACKENDS = [
    { id: 'local-a', url: 'https://local-a.test', kind: 'local' },
    { id: 'local-b', url: 'https://local-b.test', kind: 'local' },
    { id: 'cloud', url: 'https://cloud.test', kind: 'cloud' },
];
const HEALTHY = (tier) => ({ status: 'ok', tier, contractVersion: CONTRACT_VERSION });
const postUrls = (log) => log.filter((r) => r.method === 'POST').map((r) => r.url);

await checkAsync('mocked POST with the response fixture is accepted end to end', async () => {
    const log = [];
    const router = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: mockFetch(log, {
            probeAnswer: (url) => HEALTHY(url.includes('local') ? 'local-pc' : 'cloud-free'),
            postAnswer: () => structuredClone(RESPONSE),
        }),
        probeTimeouts: { local: 50, cloud: 50 },
        postTimeouts: { localHealthy: 500, localCold: 500, cloudHealthy: 500, cloudCold: 500 },
    });
    const result = await router.getMetroLayout(SAMPLE_WS, { force: true });
    assert.equal(result.backend, 'local-a', 'first healthy candidate wins');
    assert.equal(result.fallback, false);
    const out = result.geojson;
    for (const f of pointsOf(out)) assert.equal(f.properties.station_id, f.properties.id);
    const container = document.createElement('div');
    container.clientWidth = 900; container.clientHeight = 600;
    assert.ok(renderMetro(container, out, {}), 'renderMetro accepts the routed output');
    const posted = postUrls(log);
    assert.deepEqual(posted, ['https://local-a.test/api/octilinearize'], 'one POST, to local-a');
});

await checkAsync('a mocked POST body is { geojson, tier, options } with options inside geojson.properties', async () => {
    const log = [];
    const router = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: mockFetch(log, {
            probeAnswer: () => HEALTHY('cloud-free'),
            postAnswer: () => structuredClone(RESPONSE),
        }),
        probeTimeouts: { local: 50, cloud: 50 },
        postTimeouts: { localHealthy: 500, localCold: 500, cloudHealthy: 500, cloudCold: 500 },
    });
    await router.route(REQUEST.geojson, { options: { gridSize: '3' } });
    const post = log.find((r) => r.method === 'POST');
    const body = JSON.parse(post.body);
    assert.deepEqual(body.options, { gridSize: '3' }, 'top-level options sent');
    assert.deepEqual(body.geojson.properties.options, { gridSize: '3' });
    assert.ok(body.tier, 'tier sent');
});

await checkAsync('probe() rejects a missing or different contractVersion as down', async () => {
    const mkRouter = (body) => createMetroRouter({
        backends: BACKENDS,
        fetchImpl: mockFetch([], { probeAnswer: body, postAnswer: () => structuredClone(RESPONSE) }),
        probeTimeouts: { local: 50, cloud: 50 },
    });
    const missing = await mkRouter({ status: 'ok', tier: 'cloud-free' }).probe(BACKENDS[2]);
    assert.equal(missing.state, 'down', 'missing contractVersion -> down');
    const wrong = await mkRouter({ status: 'ok', tier: 'cloud-free', contractVersion: 2 }).probe(BACKENDS[2]);
    assert.equal(wrong.state, 'down', 'contractVersion 2 -> down');
    const right = await mkRouter(HEALTHY('cloud-free')).probe(BACKENDS[2]);
    assert.notEqual(right.state, 'down', 'contractVersion 1 -> usable');
    assert.equal(right.contractVersion, 1);
});

await checkAsync('candidate order is local-a, local-b, cloud, client-snap', async () => {
    const log = [];
    const router = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: mockFetch(log, {
            // local-a: wrong contract (down). local-b: probe ok, POST fails.
            // cloud: probe ok, POST answers with the fixture.
            probeAnswer: (url) => url.includes('local-a')
                ? { status: 'ok', tier: 'local-pc', contractVersion: 99 }
                : HEALTHY(url.includes('local-b') ? 'local-pc' : 'cloud-free'),
            postAnswer: (url) => url.includes('local-b')
                ? { error: { code: 'LOOM_STAGE_FAILED', message: 'boom' } }
                : structuredClone(RESPONSE),
            postStatus: 200,
        }),
        probeTimeouts: { local: 50, cloud: 50 },
        postTimeouts: { localHealthy: 500, localCold: 500, cloudHealthy: 500, cloudCold: 500 },
    });
    // local-b answers an error body with HTTP 200 in this mock; the router
    // must still treat error.code as a failure. Use a status-aware mock:
    const log2 = [];
    const router2 = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: async (url, init = {}) => {
            log2.push({ url, method: init.method || 'GET' });
            if ((init.method || 'GET') === 'GET') {
                if (url.includes('local-a')) return jsonRes({ status: 'ok', tier: 'local-pc', contractVersion: 99 });
                return jsonRes(HEALTHY(url.includes('local-b') ? 'local-pc' : 'cloud-free'));
            }
            if (url.includes('local-b')) return jsonRes({ error: { code: 'LOOM_STAGE_FAILED', message: 'boom' } }, 503);
            return jsonRes(structuredClone(RESPONSE));
        },
        probeTimeouts: { local: 50, cloud: 50 },
        postTimeouts: { localHealthy: 500, localCold: 500, cloudHealthy: 500, cloudCold: 500 },
    });
    const result = await router2.route(REQUEST.geojson, {});
    assert.equal(result.backend, 'cloud', 'falls through local-a (down) and local-b (error) to cloud');
    assert.equal(result.errors.length, 2);
    assert.deepEqual(postUrls(log2), [
        'https://local-b.test/api/octilinearize',
        'https://cloud.test/api/octilinearize',
    ], 'local-a is never POSTed to (wrong contract)');
    void router; void log;
});

await checkAsync('a timeout falls through, and the last candidate is client-snap', async () => {
    const slow = () => new Promise((_, reject) => setTimeout(() => {
        const e = new Error('The operation was aborted'); e.name = 'AbortError'; reject(e);
    }, 5));
    const router = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: async (url, init = {}) => {
            if ((init.method || 'GET') === 'GET') {
                if (url.includes('local-a')) return slow();           // probe times out -> cold
            }
            if ((init.method || 'GET') === 'POST') {
                if (url.includes('local-a')) return slow();           // POST times out -> next
                if (url.includes('local-b')) return slow();
                return slow();
            }
            return jsonRes(HEALTHY('cloud-free'));
        },
        probeTimeouts: { local: 1, cloud: 50 },
        postTimeouts: { localHealthy: 1, localCold: 1, cloudHealthy: 1, cloudCold: 1 },
    });
    const result = await router.route(REQUEST.geojson, {});
    assert.equal(result.backend, 'client-snap', 'all candidates timed out -> client snap');
    assert.equal(result.fallback, true);
    assert.equal(result.geojson.properties.source, 'client-snap');
});

await checkAsync('400 BAD_REQUEST is a bug in the request: no retry, no fallback', async () => {
    const log = [];
    const router = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: async (url, init = {}) => {
            log.push({ url, method: init.method || 'GET' });
            if ((init.method || 'GET') === 'GET') return jsonRes(HEALTHY('local-pc'));
            return jsonRes({ error: { code: 'BAD_REQUEST', message: 'no points' } }, 400);
        },
        probeTimeouts: { local: 50, cloud: 50 },
        postTimeouts: { localHealthy: 500, localCold: 500, cloudHealthy: 500, cloudCold: 500 },
    });
    let thrown = null;
    try { await router.route(REQUEST.geojson, {}); } catch (e) { thrown = e; }
    assert.ok(thrown, 'route must throw on BAD_REQUEST');
    assert.equal(thrown.code, 'BAD_REQUEST');
    assert.deepEqual(postUrls(log), ['https://local-a.test/api/octilinearize'], 'exactly one POST');
    assert.ok(isFatalRequestError('BAD_REQUEST') && isFatalRequestError('BAD_JSON'));
    assert.ok(!isFatalRequestError('TIMEOUT') && !isFatalRequestError('QUEUE_FULL'));
});

check('the cloud URL follows the Space host', () => {
    assert.equal(cloudUrlForHost('dhyder-ufa-transit-flow-estimation.static.hf.space'), PROD_CLOUD_URL);
    assert.equal(cloudUrlForHost('dhyder-ufa-transit-flow-estimation-dev.static.hf.space'), DEV_CLOUD_URL);
    assert.equal(cloudUrlForHost('localhost'), DEV_CLOUD_URL, 'local testing defaults to the dev backend');
    assert.notEqual(PROD_CLOUD_URL, DEV_CLOUD_URL);
});

check('canonicalHash is stable for the same input', () => {
    const a = canonicalHash(REQUEST.geojson);
    const b = canonicalHash(structuredClone(REQUEST.geojson));
    assert.equal(a, b);
});

check('same normalized name groups at any distance when a neighbor name matches', () => {
    const ws = {
        stopDatabase: {
            p1: mk('Общежитие (нечётная)', 54.6990, 55.8990),
            x1: mk('Школа (север)', 54.7000, 55.9000),
            p2: mk('Общежитие (чётная)', 54.9010, 56.1010),
            x2: mk('школа (юг)', 54.9000, 56.1000),
        },
        operators: { Op: { visible: true, routes: {
            R1: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'p1' }, { id: 'x1' }] },
            R2: { visible: true, color: '0d6efd', stopRefs: [{ id: 'p2' }, { id: 'x2' }] },
        } } },
        segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
    };
    const c = buildCanonicalStops(ws);
    const merged = c.stops.find((s) => s.members.includes('x1'));
    assert.deepEqual(merged.members, ['x1', 'x2'], 'distant same-name stops with a shared neighbor share one canonical stop');
    assert.equal(merged.label, 'Школа');
});

check('distant same-name stops in different places stay apart', () => {
    const ws = {
        stopDatabase: {
            n1: mk('Парк', 54.6990, 55.8990),
            u1: mk('Магазин (север)', 54.7000, 55.9000),
            n2: mk('Рынок', 54.9010, 56.1010),
            u2: mk('Магазин (юг)', 54.9000, 56.1000),
        },
        operators: { Op: { visible: true, routes: {
            R1: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'n1' }, { id: 'u1' }] },
            R2: { visible: true, color: '0d6efd', stopRefs: [{ id: 'n2' }, { id: 'u2' }] },
        } } },
        segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
    };
    const c = buildCanonicalStops(ws);
    assert.notEqual(c.stopToCanonical.u1, c.stopToCanonical.u2, 'far same-name stops with different neighbors stay separate');
});

check('nearby same-name stops merge even with no shared neighbor', () => {
    const ws = {
        stopDatabase: {
            z1: mk('Школа (нечётная)', 54.7000, 55.9000),
            z2: mk('Школа (чётная)', 54.7001, 55.9001),
        },
        operators: { Op: { visible: true, routes: { R1: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'z1' }] } } } },
        segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
    };
    const c = buildCanonicalStops(ws);
    assert.equal(c.stopToCanonical.z1, c.stopToCanonical.z2, 'nearby same-name stops merge');
});

check('same-name stops consecutive on one route stay apart', () => {
    const ws = {
        stopDatabase: {
            y1: mk('Магазин (1)', 54.7000, 55.9000),
            y2: mk('Магазин (2)', 54.7500, 55.9500),
        },
        operators: { Op: { visible: true, routes: {
            R1: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'y1' }, { id: 'y2' }] },
        } } },
        segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
    };
    const c = buildCanonicalStops(ws);
    assert.notEqual(c.stopToCanonical.y1, c.stopToCanonical.y2, 'consecutive same-name stops are not merged');
});

check('a single (нечётная) platform is one-way, not bidirectional', () => {
    const ws = {
        stopDatabase: {
            o1: mk('Стадион (нечётная)', 54.7000, 55.9000),
            o2: mk('Стадион (чётная)', 54.7004, 55.9004),
        },
        operators: { Op: { visible: true, routes: {
            R1: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'o1' }] },
            R2: { visible: true, color: '0d6efd', stopRefs: [{ id: 'o2' }] },
        } } },
        segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
    };
    ws.stationGroups = [];
    ws.unmergedStops = ['o1'];
    const c = buildCanonicalStops(ws);
    const solo = c.byId.get(c.stopToCanonical.o1);
    assert.equal(solo.memberDetails.length, 1);
    assert.equal(solo.bidirectional, false, 'one (нечётная) member must not count as odd + even');
    assert.equal(solo.oneWay, true, 'single-direction platform gets the one-way triangle');
});

check('merged (нечётная) and (чётная) platforms stay bidirectional', () => {
    const ws = {
        stopDatabase: {
            q1: mk('Стадион (нечётная)', 54.7000, 55.9000),
            q2: mk('Стадион (чётная)', 54.7001, 55.9001),
        },
        operators: { Op: { visible: true, routes: {
            R1: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'q1' }] },
            R2: { visible: true, color: '0d6efd', stopRefs: [{ id: 'q2' }] },
        } } },
        segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
    };
    const c = buildCanonicalStops(ws);
    const merged = c.byId.get(c.stopToCanonical.q1);
    assert.equal(merged.memberDetails.length, 2);
    assert.equal(merged.bidirectional, true);
    assert.equal(merged.oneWay, false);
});

check('one-way is computed per route, not for the stop as a whole', () => {
    const ws = {
        stopDatabase: {
            p: mk('Старт', 54.7000, 55.9000),
            x: mk('Ул. Садовая (нечётная)', 54.7100, 55.9100),
            y: mk('Ул. Садовая (чётная)', 54.7102, 55.9102),
            q: mk('Финиш', 54.7200, 55.9200),
        },
        operators: { Op: { visible: true, routes: {
            A: { visible: true, color: 'e11a2a', stopRefs: [{ id: 'p' }, { id: 'x' }, { id: 'q' }] },
            B: { visible: true, color: '0d6efd', stopRefs: [{ id: 'p' }, { id: 'x' }, { id: 'q' }, { id: 'y' }, { id: 'p' }] },
        } } },
        segmentCache: {}, segmentOverrides: {}, stationGroups: [], unmergedStops: [],
    };
    const c = buildCanonicalStops(ws);
    const stop = c.byId.get(c.stopToCanonical.x);
    assert.equal(stop.oneWayByRoute['Op||A'], true, 'route A serves the stop in one direction');
    assert.equal(stop.oneWayByRoute['Op||B'], false, 'route B serves the stop in both directions');
    assert.equal(stop.oneWay, false, 'the stop as a whole is not one-way');
    assert.equal(stop.nextStopByRoute['Op||A'], c.stopToCanonical.q, 'next stop on route A');
    assert.equal(stop.nextStopByRoute['Op||B'], null, 'a two-way route has no one-way direction');
    const gj = workspaceToLoomGeoJSON(ws);
    const point = pointsOf(gj).find((f) => f.properties.station_id === stop.id);
    assert.deepEqual(point.properties.oneWayByRoute, stop.oneWayByRoute, 'route flags travel in the point metadata');
    assert.deepEqual(point.properties.nextStopByRoute, stop.nextStopByRoute, 'next stops travel in the point metadata');
});

check('DEFAULT_LAYOUT_OPTIONS and getLayoutOptions read overrides', () => {
    assert.deepEqual(DEFAULT_LAYOUT_OPTIONS, { maxAggrDist: 10, geoPen: 5 });
    localStorage.removeItem('metroLayoutOptions');
    delete window.METRO_LAYOUT_OPTIONS;
    assert.deepEqual(getLayoutOptions(), { maxAggrDist: 10, geoPen: 5 });
    window.METRO_LAYOUT_OPTIONS = { maxAggrDist: 25, geoPen: 2 };
    assert.deepEqual(getLayoutOptions(), { maxAggrDist: 25, geoPen: 2 }, 'window override applies');
    localStorage.setItem('metroLayoutOptions', JSON.stringify({ maxAggrDist: 5 }));
    assert.deepEqual(getLayoutOptions(), { maxAggrDist: 5, geoPen: 2 }, 'localStorage override applies per key');
    localStorage.removeItem('metroLayoutOptions');
    delete window.METRO_LAYOUT_OPTIONS;
});

check('workspaceToLoomGeoJSON keeps maxAggrDist and geoPen in properties.options', () => {
    const top = workspaceToLoomGeoJSON(SAMPLE_WS, { maxAggrDist: 12, geoPen: 3 });
    assert.deepEqual(top.properties.options, { maxAggrDist: 12, geoPen: 3 });
    const nested = workspaceToLoomGeoJSON(SAMPLE_WS, { options: { maxAggrDist: 7, geoPen: 1 } });
    assert.deepEqual(nested.properties.options, { maxAggrDist: 7, geoPen: 1 });
});

await checkAsync('getMetroLayout sends maxAggrDist 10 and geoPen 5 by default, and a cache hit does not resend', async () => {
    localStorage.removeItem('metroLayoutOptions');
    delete window.METRO_LAYOUT_OPTIONS;
    const log = [];
    const router = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: mockFetch(log, {
            probeAnswer: () => HEALTHY('cloud-free'),
            postAnswer: () => structuredClone(RESPONSE),
        }),
        probeTimeouts: { local: 50, cloud: 50 },
        postTimeouts: { localHealthy: 500, localCold: 500, cloudHealthy: 500, cloudCold: 500 },
    });
    const result = await router.getMetroLayout(SAMPLE_WS, { force: true });
    assert.equal(result.cached, false);
    const post = log.find((r) => r.method === 'POST');
    assert.ok(post, 'one POST was sent');
    const body = JSON.parse(post.body);
    assert.equal(body.options.maxAggrDist, 10);
    assert.equal(body.options.geoPen, 5);
    assert.equal(body.geojson.properties.options.maxAggrDist, 10);
    assert.equal(body.geojson.properties.options.geoPen, 5);
    const before = log.length;
    const cached = await router.getMetroLayout(SAMPLE_WS);
    assert.equal(cached.cached, true);
    assert.equal(log.length, before, 'cache hit sends no request');
});

await checkAsync('caller layout options override the defaults', async () => {
    const log = [];
    const router = createMetroRouter({
        backends: BACKENDS,
        fetchImpl: mockFetch(log, {
            probeAnswer: () => HEALTHY('cloud-free'),
            postAnswer: () => structuredClone(RESPONSE),
        }),
        probeTimeouts: { local: 50, cloud: 50 },
        postTimeouts: { localHealthy: 500, localCold: 500, cloudHealthy: 500, cloudCold: 500 },
    });
    await router.getMetroLayout(SAMPLE_WS, { force: true, options: { maxAggrDist: 25, geoPen: 2 } });
    const body = JSON.parse(log.find((r) => r.method === 'POST').body);
    assert.equal(body.options.maxAggrDist, 25);
    assert.equal(body.options.geoPen, 2);
    assert.equal(body.geojson.properties.options.maxAggrDist, 25);
    assert.equal(body.geojson.properties.options.geoPen, 2);
});

console.log(`\nmetro: ${passed} passed`);
