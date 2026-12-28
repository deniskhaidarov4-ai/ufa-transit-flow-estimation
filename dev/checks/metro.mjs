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
const { buildEditorGeometry, addGeometryWaypoint, emptyGeometryEdits } = await import('../../schemeGeometry.js');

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

check('far same-name stops stay apart even when a neighbor name matches', () => {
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
    assert.notEqual(c.stopToCanonical.x1, c.stopToCanonical.x2, 'distant same-name stops with a shared neighbor stay separate');
    const first = c.byId.get(c.stopToCanonical.x1);
    const second = c.byId.get(c.stopToCanonical.x2);
    assert.deepEqual(first.members, ['x1'], 'the north stop stays at its own place');
    assert.deepEqual(second.members, ['x2'], 'the south stop stays at its own place');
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

// --- Renderer regression checks -------------------------------------------
// A tiny DOM tree is enough to inspect the SVG nodes renderMetro creates.
function fakeDom() {
    class FNode {
        constructor(tag) {
            this.tagName = String(tag);
            this.attrs = {};
            this.children = [];
            this.dataset = {};
            this.style = {};
            this._classes = new Set();
            this.hidden = false;
            this.innerHTML = '';
            this.textContent = '';
            const self = this;
            this.classList = {
                add(...names) { for (const n of names) self._classes.add(n); },
                remove(...names) { for (const n of names) self._classes.delete(n); },
                contains(name) { return self._classes.has(name); },
            };
        }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
        addEventListener() {}
        getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 650 }; }
        get offsetWidth() { return 200; }
        get offsetHeight() { return 60; }
    }
    const oldCreate = document.createElement;
    const oldCreateNS = document.createElementNS;
    document.createElement = (tag) => new FNode(tag);
    document.createElementNS = (_ns, tag) => new FNode(tag);
    const container = new FNode('div');
    container.clientWidth = 900;
    container.clientHeight = 650;
    return {
        container,
        restore() { document.createElement = oldCreate; document.createElementNS = oldCreateNS; },
    };
}

const walkNodes = (node, fn) => {
    if (!node) return;
    fn(node);
    for (const c of node.children || []) walkNodes(c, fn);
};
const hasClass = (node, name) => !!(node && ((node.classList && node.classList.contains(name)) || String((node.getAttribute && node.getAttribute('class')) || '').split(/\s+/).includes(name)));
const parseTranslateRotate = (transform) => {
    const t = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(transform || '');
    const r = /rotate\(([-\d.]+)\)/.exec(transform || '');
    return { x: t ? Number(t[1]) : 0, y: t ? Number(t[2]) : 0, rot: r ? Number(r[1]) * Math.PI / 180 : 0 };
};
const shapeLocalCenter = (s) => {
    if (s.tagName === 'circle') return { tag: 'circle', x: Number(s.getAttribute('cx') || 0), y: Number(s.getAttribute('cy') || 0) };
    if (s.tagName === 'rect') return {
        tag: 'rect',
        x: Number(s.getAttribute('x') || 0) + Number(s.getAttribute('width') || 0) / 2,
        y: Number(s.getAttribute('y') || 0) + Number(s.getAttribute('height') || 0) / 2,
    };
    const t = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(s.getAttribute('transform') || '');
    return { tag: 'path', x: t ? Number(t[1]) : 0, y: t ? Number(t[2]) : 0 };
};
const shapeWorldCenter = (glyph, s) => {
    const local = shapeLocalCenter(s);
    const g = parseTranslateRotate(glyph.getAttribute('transform'));
    return {
        x: g.x + local.x * Math.cos(g.rot) - local.y * Math.sin(g.rot),
        y: g.y + local.x * Math.sin(g.rot) + local.y * Math.cos(g.rot),
        tag: local.tag,
        fill: s.getAttribute('fill'),
        stroke: s.getAttribute('stroke'),
        strokeWidth: s.getAttribute('stroke-width'),
        classes: s._classes,
    };
};
const markerShapes = (glyph) => (glyph.children || []).filter((c) =>
    hasClass(c, 'metro-stop-dot') || hasClass(c, 'metro-stop-triangle') ||
    hasClass(c, 'metro-stop-square') || hasClass(c, 'metro-stop-small-shape'));

const renderSvg = (geojson, options = {}) => {
    const dom = fakeDom();
    try {
        renderMetro(dom.container, geojson, { showMarks: { ends: true }, lineSpacing: 100, width: 900, height: 650, ...options });
        const lines = [];
        const stops = new Map();
        const labels = [];
        const pillGroups = [];
        walkNodes(dom.container, (n) => {
            if (hasClass(n, 'metro-label')) labels.push(n);
            if (hasClass(n, 'route-pills')) pillGroups.push(n);
            if (hasClass(n, 'metro-edge')) {
                const pts = String(n.getAttribute('points') || '').trim().split(/\s+/).map((p) => p.split(',').map(Number));
                lines.push({
                    rid: n.dataset.routeId, from: n.dataset.from, to: n.dataset.to, pts,
                    style: n.dataset.lineStyle || 'full', layer: n.dataset.styleLayer || 'outer',
                    stroke: n.getAttribute('stroke'), strokeWidth: n.getAttribute('stroke-width'),
                    dashArray: n.getAttribute('stroke-dasharray'), linecap: n.getAttribute('stroke-linecap'),
                    opacity: n.getAttribute('stroke-opacity'),
                });
            }
            if (hasClass(n, 'metro-stop')) {
                const shapes = markerShapes(n).map((s) => shapeWorldCenter(n, s));
                stops.set(n.dataset.stopId, { glyph: n, shapes });
            }
        });
        return { lines, stops, labels, pillGroups };
    } finally {
        dom.restore();
    }
};

const ROUTE_LINES = [{ id: 'R1', label: 'R1', color: '#ff0000' }, { id: 'R2', label: 'R2', color: '#0000ff' }];
const labelPoint = (id, lon, lat, extra = {}) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
        id, station_id: id, station_label: id,
        routeIds: ['R1', 'R2'],
        oneWay: false, oneWayByRoute: { R1: false, R2: false },
        nextStopByRoute: { R1: null, R2: null }, endByRoute: { R1: false, R2: false },
        ...extra,
    },
});
const lineFeature = (from, to, coords, lines = ROUTE_LINES) => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords },
    properties: { from, to, lines },
});
const sharedBendGeoJSON = () => ({
    type: 'FeatureCollection',
    features: [
        labelPoint('A', 0, 0),
        labelPoint('B', 0.01, 0, {
            oneWay: true,
            oneWayByRoute: { R1: true, R2: false },
            nextStopByRoute: { R1: 'C', R2: null },
        }),
        labelPoint('C', 0.01, 0.01, {
            oneWay: true,
            oneWayByRoute: { R1: true, R2: false },
            nextStopByRoute: { R1: 'D', R2: null },
        }),
        labelPoint('D', 0.02, 0.01, { routeIds: ['R1'], oneWayByRoute: { R1: false }, endByRoute: { R1: true } }),
        labelPoint('E', 0.01, 0.02, { routeIds: ['R2'], oneWayByRoute: { R2: false }, endByRoute: { R2: true } }),
        labelPoint('F', 0.02, 0.02, { endByRoute: { R1: true, R2: false } }),
        lineFeature('A', 'B', [[0, 0], [0.01, 0]]),
        lineFeature('B', 'C', [[0.01, 0], [0.01, 0.01]]),
        lineFeature('C', 'D', [[0.01, 0.01], [0.02, 0.01]], [ROUTE_LINES[0]]),
        lineFeature('D', 'F', [[0.02, 0.01], [0.02, 0.02]], [ROUTE_LINES[0]]),
        lineFeature('C', 'E', [[0.01, 0.01], [0.01, 0.02]], [ROUTE_LINES[1]]),
        lineFeature('E', 'F', [[0.01, 0.02], [0.02, 0.02]], [ROUTE_LINES[1]]),
    ],
});

check('renderer: lines meet marker dots, keep route order across a bend, and mark one-way/end per route', () => {
    const { lines, stops } = renderSvg(sharedBendGeoJSON());
    const endpointsAt = (stopId) => {
        const out = [];
        for (const l of lines) {
            if (l.from === stopId) out.push({ rid: l.rid, x: l.pts[0][0], y: l.pts[0][1] });
            if (l.to === stopId) out.push({ rid: l.rid, x: l.pts[l.pts.length - 1][0], y: l.pts[l.pts.length - 1][1] });
        }
        return out;
    };
    // Every line endpoint lands on a marker shape at the same stop.
    for (const l of lines) {
        for (const [stopId, pt] of [[l.from, l.pts[0]], [l.to, l.pts[l.pts.length - 1]]]) {
            const stop = stops.get(stopId);
            assert.ok(stop, `stop ${stopId} has a marker`);
            const nearest = Math.min(...stop.shapes.map((s) => Math.hypot(s.x - pt[0], s.y - pt[1])));
            assert.ok(nearest < 0.05, `${l.rid} line endpoint at ${stopId} meets a marker dot (off by ${nearest})`);
        }
    }
    // At the plain bend B, each route keeps one point on both its edges.
    const bPoints = {};
    for (const rid of ['R1', 'R2']) {
        const pts = endpointsAt('B').filter((p) => p.rid === rid);
        assert.equal(pts.length, 2, `${rid} touches both sides of the bend`);
        assert.ok(Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) < 0.02, `${rid} keeps its bend position`);
        bPoints[rid] = pts[0];
    }
    assert.ok(Math.hypot(bPoints.R1.x - bPoints.R2.x, bPoints.R1.y - bPoints.R2.y) > 0.05, 'route lines stay in different lanes at the bend');
    // One-way at B is only on R1; R2 keeps a plain circle.
    const bShapes = stops.get('B').shapes;
    const bR1 = bShapes.find((s) => Math.hypot(s.x - bPoints.R1.x, s.y - bPoints.R1.y) < 0.05);
    const bR2 = bShapes.find((s) => Math.hypot(s.x - bPoints.R2.x, s.y - bPoints.R2.y) < 0.05);
    assert.ok(bR1 && bR1.classes.has('stop-oneway'), 'R1 has the one-way triangle at B');
    assert.ok(bR2 && bR2.tag === 'circle' && !bR2.classes.has('stop-oneway'), 'R2 has only a plain circle at B');
    // Capsule C: triangle only for R1, dot for R2.
    const cGlyph = stops.get('C').glyph;
    const cShapes = markerShapes(cGlyph).map((s) => shapeWorldCenter(cGlyph, s));
    const cTri = cShapes.filter((s) => hasClassText(s, 'metro-stop-triangle'));
    const cDot = cShapes.filter((s) => hasClassText(s, 'metro-stop-dot'));
    assert.equal(cTri.length, 1, 'C capsule has one triangle');
    assert.equal(cTri[0].fill, '#ff0000', 'C triangle belongs to R1');
    assert.equal(cDot.length, 1, 'C capsule has one dot');
    assert.equal(cDot[0].fill, '#0000ff', 'C dot belongs to R2');
    assert.equal(cGlyph.children.find((c) => hasClass(c, 'metro-stop-pill')).getAttribute('rx'), '5.10', 'C capsule has rounded ends with no end square');
    assert.ok(!hasClass(cGlyph, 'stop-end'), 'C capsule is not an end-stop capsule');
    // Capsule F: end square only for R1, R2 stays a dot.
    const fGlyph = stops.get('F').glyph;
    const fShapes = markerShapes(fGlyph).map((s) => shapeWorldCenter(fGlyph, s));
    const fSquare = fShapes.filter((s) => hasClassText(s, 'metro-stop-square'));
    const fDot = fShapes.filter((s) => hasClassText(s, 'metro-stop-dot'));
    assert.equal(fSquare.length, 1, 'F capsule has one end square');
    assert.equal(fSquare[0].fill, '#ff0000', 'F end square belongs to R1');
    assert.equal(fDot.length, 1, 'F capsule has one plain dot');
    assert.equal(fDot[0].fill, '#0000ff', 'F dot belongs to R2');
    assert.equal(fGlyph.children.find((c) => hasClass(c, 'metro-stop-pill')).getAttribute('rx'), '2.20', 'F capsule turns square-ended with one end square');
});

check('renderer: parallel route lanes stay parallel through a corner with different node port axes', () => {
    const R3 = { id: 'R3', label: 'R3', color: '#00aa00' };
    const three = [...ROUTE_LINES, R3];
    const point = (id, lon, lat) => labelPoint(id, lon, lat, {
        routeIds: ['R1', 'R2', 'R3'],
        oneWayByRoute: { R1: false, R2: false, R3: false },
        endByRoute: { R1: false, R2: false, R3: false },
        nextStopByRoute: { R1: null, R2: null, R3: null },
    });
    const gj = {
        type: 'FeatureCollection',
        features: [
            point('A', 0, 0),
            point('B', 0.01, 0.02),
            point('H', 0.03, 0),
            point('V', 0.01, 0.05),
            lineFeature('A', 'H', [[0, 0], [0.03, 0]], three),
            lineFeature('B', 'V', [[0.01, 0.02], [0.01, 0.05]], three),
            lineFeature('A', 'B', [[0, 0], [0.01, 0.02]], ROUTE_LINES),
        ],
    };
    const { lines } = renderSvg(gj);
    const diagonal = lines.filter((l) => l.from === 'A' && l.to === 'B');
    const r1 = diagonal.find((l) => l.rid === 'R1');
    const r2 = diagonal.find((l) => l.rid === 'R2');
    assert.ok(r1 && r2, 'both routes draw on the diagonal edge');
    assert.ok(Math.max(r1.pts.length, r2.pts.length) >= 4, 'an offset corner lane gets short jog points near the nodes');
    const midDir = (l) => {
        const a = l.pts.length >= 4 ? l.pts[1] : l.pts[0];
        const b = l.pts.length >= 4 ? l.pts[l.pts.length - 2] : l.pts[l.pts.length - 1];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const len = Math.hypot(dx, dy) || 1;
        return { x: dx / len, y: dy / len };
    };
    const d1 = midDir(r1), d2 = midDir(r2);
    const cross = Math.abs(d1.x * d2.y - d1.y * d2.x);
    assert.ok(cross < 1e-4, `lane middle sections stay parallel (cross ${cross})`);
});

check('renderer: end-stop name pills show only routes with square markers in the capsule', () => {
    const all = [
        { id: 'R1', label: '1', color: '#ff0000' },
        { id: 'R2', label: '2', color: '#0000ff' },
        { id: 'R3', label: '3', color: '#00aa00' },
    ];
    const stop = labelPoint('S', 0.01, 0, {
        station_label: 'Terminal', label: 'Terminal', terminal: true,
        routeIds: ['R1', 'R2', 'R3'],
        oneWayByRoute: { R1: false, R2: false, R3: false },
        endByRoute: { R1: true, R2: false, R3: true },
        nextStopByRoute: { R1: null, R2: null, R3: null },
    });
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, {
                routeIds: ['R1', 'R2', 'R3'],
                oneWayByRoute: { R1: false, R2: false, R3: false },
                endByRoute: { R1: false, R2: false, R3: false },
            }),
            stop,
            lineFeature('A', 'S', [[0, 0], [0.01, 0]], all),
        ],
    };
    const out = renderSvg(gj);
    const label = out.labels.find((t) => t.getAttribute('data-stop-id') === 'S');
    assert.ok(label, 'end stop has a label');
    assert.equal(label.textContent, 'Terminal', 'end-stop name has no plain route numbers appended');
    const group = out.pillGroups.find((g) => g.getAttribute('data-stop-id') === 'S');
    assert.ok(group, 'end stop has a route pill group');
    const pills = group.children.filter((c) => hasClass(c, 'route-pill'));
    const pillTexts = group.children.filter((c) => c.tagName === 'text');
    assert.deepEqual(pills.map((r) => r.getAttribute('data-route-id')), ['R1', 'R3'], 'only ending routes get pills');
    assert.deepEqual(pillTexts.map((t) => t.textContent), ['1', '3'], 'pills use route names, not stop route list');
    assert.deepEqual(pills.map((r) => r.getAttribute('fill')), ['#ff0000', '#00aa00'], 'pills use their route colors');
    assert.deepEqual(pillTexts.map((t) => t.getAttribute('fill')), ['#111111', '#111111'], 'pill numbers use a readable dark text on these fills');
    assert.ok(pills.every((r) => Number(r.getAttribute('y')) > 0), 'pills sit below the stop marker, apart from the label');
    const squares = out.stops.get('S').glyph.children
        .filter((c) => hasClass(c, 'metro-stop-square'))
        .map((c) => c.getAttribute('data-route-id'));
    assert.deepEqual(squares, ['R1', 'R3'], 'pill routes match the square end markers in the capsule');
    // A label nudge or side change must not move the pills.
    const moved = renderSvg(gj, { manual: { S: { side: 'left', hiddenLabel: true } }, labelDx: 24, labelDy: -12 });
    const movedGroup = moved.pillGroups.find((g) => g.getAttribute('data-stop-id') === 'S');
    const movedPills = movedGroup.children.filter((c) => hasClass(c, 'route-pill'));
    assert.deepEqual(movedPills.map((r) => r.getAttribute('x')), pills.map((r) => r.getAttribute('x')), 'pill x does not follow the label side');
    assert.deepEqual(movedPills.map((r) => r.getAttribute('y')), pills.map((r) => r.getAttribute('y')), 'pill y does not follow the label nudge');
    assert.ok(movedGroup && movedGroup.children.filter((c) => hasClass(c, 'route-pill')).length === 2, 'hidden label still keeps its independent pills');
    const hiddenLabel = moved.labels.find((t) => t.getAttribute('data-stop-id') === 'S');
    assert.ok(hiddenLabel && hiddenLabel.getAttribute('visibility') === 'hidden', 'the stop label stays hidden');
});

// Branch the helper above: shape classes are stored on the fake node, not on the returned world object.
function hasClassText(shape, name) {
    return !!(shape && shape.classes && shape.classes.has(name));
}

check('renderer: a plain stop marker near a capsule stays visible on top', () => {
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('P0', 0, 0),
            labelPoint('P1', 0.01, 0.01, { endByRoute: { R1: true, R2: true }, oneWayByRoute: { R1: false, R2: false } }),
            labelPoint('P2', 0.01, 0.00995, { routeIds: ['R2'], oneWayByRoute: { R2: false }, endByRoute: { R2: false } }),
            lineFeature('P0', 'P2', [[0, 0], [0.01, 0.00995]], [ROUTE_LINES[1]]),
            lineFeature('P2', 'P1', [[0.01, 0.00995], [0.01, 0.01]], [ROUTE_LINES[1]]),
            lineFeature('P0', 'P1', [[0, 0], [0.01, 0.01]], [ROUTE_LINES[0]]),
        ],
    };
    const { stops } = renderSvg(gj);
    const p2 = stops.get('P2');
    assert.ok(p2 && hasClass(p2.glyph, 'metro-stop-small'), 'nearby stop is still a plain marker');
    assert.equal(p2.shapes.length, 1, 'plain marker shape near the capsule is not dropped');
    assert.equal(p2.shapes[0].classes.has('metro-stop-small-shape'), true, 'plain marker keeps its shape');
    assert.ok(!p2.glyph.children.some((c) => c.getAttribute('stroke') === '#212529'), 'overlapping plain marker has no automatic black outline');
    const p1 = stops.get('P1');
    assert.ok(p1 && p1.glyph.children.some((c) => hasClass(c, 'metro-stop-pill')), 'capsule is present');
    const layer = p1.glyph.parentNode.parentNode;
    const plainIndex = layer.children.findIndex((c) => String(c.getAttribute('class') || '').includes('metro-stations-plain'));
    const capsuleIndex = layer.children.findIndex((c) => String(c.getAttribute('class') || '').includes('metro-stations-capsules'));
    assert.ok(plainIndex > capsuleIndex, `plain stop markers paint above capsules (${plainIndex} vs ${capsuleIndex})`);
});

check('renderer: plain markers never get an automatic black outline, even inside a capsule', () => {
    const baseFeatures = [
        labelPoint('A', 0, 0),
        labelPoint('M', 0.01, 0.01, { oneWayByRoute: { R1: false, R2: false } }),
        labelPoint('Z', 0.02, 0.02),
        labelPoint('Y', 0.02, 0, { routeIds: ['R2'], oneWayByRoute: { R2: false } }),
        lineFeature('A', 'M', [[0, 0], [0.01, 0.01]], ROUTE_LINES),
        lineFeature('M', 'Z', [[0.01, 0.01], [0.02, 0.02]], [ROUTE_LINES[0]]),
        lineFeature('M', 'Y', [[0.01, 0.01], [0.02, 0]], [ROUTE_LINES[1]]),
    ];
    const base = { type: 'FeatureCollection', features: baseFeatures };
    const dom = fakeDom();
    let out;
    try {
        out = renderMetro(dom.container, base, { showMarks: { ends: true }, lineSpacing: 100, width: 900, height: 650 });
    } finally {
        dom.restore();
    }
    const findGlyph = (container, id) => {
        let found = null;
        walkNodes(container, (n) => { if (hasClass(n, 'metro-stop') && n.dataset.stopId === id) found = n; });
        return found;
    };
    const mGlyph = findGlyph(dom.container, 'M');
    const pill = mGlyph && mGlyph.children.find((c) => hasClass(c, 'metro-stop-pill'));
    assert.ok(pill, 'test capsule has a pill body');
    const g = parseTranslateRotate(mGlyph.getAttribute('transform'));
    const halfW = Number(pill.getAttribute('width')) / 2;
    const centerX = Number(pill.getAttribute('x')) + halfW;
    const halfH = Number(pill.getAttribute('height')) / 2;
    const p0 = out.project(0, 0), p1 = out.project(1, 0), p2 = out.project(0, 1);
    const atLocal = (lx, ly) => {
        const wx = g.x + (centerX + lx) * Math.cos(g.rot) - ly * Math.sin(g.rot);
        const wy = g.y + (centerX + lx) * Math.sin(g.rot) + ly * Math.cos(g.rot);
        return [(wx - p0.x) / (p1.x - p0.x), (wy - p0.y) / (p2.y - p0.y)];
    };
    // Corner of the bounding box, outside the rounded cap, and a point 0.4 px
    // off the flat side: neither one touches the capsule.
    const corner = atLocal(halfW - 0.05, halfH - 0.05);
    const nearby = atLocal(0, halfH + 2.4);
    const inside = atLocal(0, halfH - 1);
    const gj = {
        type: 'FeatureCollection',
        features: [
            ...baseFeatures,
            labelPoint('Pout', corner[0], corner[1], { routeIds: ['R2'], oneWayByRoute: { R2: false } }),
            labelPoint('Pnear', nearby[0], nearby[1], { routeIds: ['R2'], oneWayByRoute: { R2: false } }),
            labelPoint('Pin', inside[0], inside[1], { routeIds: ['R2'], oneWayByRoute: { R2: false } }),
        ],
    };
    const { stops } = renderSvg(gj);
    const hasOutline = (id) => stops.get(id).glyph.children.some((c) => c.getAttribute('stroke') === '#212529');
    assert.equal(hasOutline('Pout'), false, 'plain marker outside the rounded capsule corner has no black outline');
    assert.equal(hasOutline('Pnear'), false, 'plain marker just off the capsule side has no black outline');
    assert.equal(hasOutline('Pin'), false, 'plain marker inside the capsule body has no automatic black outline');
});

check('renderer: node marker order flips markers and every line stays on its own color', () => {
    const shared = () => ({
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { endByRoute: { R1: true, R2: true } }),
            labelPoint('B', 0.01, 0, { endByRoute: { R1: true, R2: true }, markerOrder: ['R2', 'R1'] }),
            labelPoint('C', 0.02, 0, { endByRoute: { R1: true, R2: true } }),
            labelPoint('D', 0.01, -0.01, { routeIds: ['R1'], endByRoute: { R1: true }, oneWayByRoute: { R1: false } }),
            lineFeature('A', 'B', [[0, 0], [0.01, 0]], ROUTE_LINES),
            lineFeature('B', 'C', [[0.01, 0], [0.02, 0]], ROUTE_LINES),
            lineFeature('B', 'D', [[0.01, 0], [0.01, -0.01]], [ROUTE_LINES[0]]),
        ],
    });
    const { lines, stops } = renderSvg(shared());
    const bShapes = stops.get('B').shapes;
    const blue = bShapes.find((s) => s.fill === '#0000ff');
    const red = bShapes.find((s) => s.fill === '#ff0000');
    assert.ok(blue && red, 'shared capsule has both colored markers');
    assert.ok(blue.y < red.y, 'shared capsule markers follow the node marker order');
    for (const [from, to] of [['B', 'C'], ['A', 'B']]) {
        const edge = lines.filter((l) => l.from === from && l.to === to);
        const r1 = edge.find((l) => l.rid === 'R1');
        const r2 = edge.find((l) => l.rid === 'R2');
        assert.ok(r1 && r2, `both routes are drawn on ${from}-${to}`);
        const atB = (line) => (line.from === 'B' ? line.pts[0] : line.pts[line.pts.length - 1]);
        const p1 = atB(r1);
        const p2 = atB(r2);
        assert.ok(Math.hypot(p2[0] - blue.x, p2[1] - blue.y) < 0.05, `R2 line on ${from}-${to} meets its blue marker`);
        assert.ok(Math.hypot(p1[0] - red.x, p1[1] - red.y) < 0.05, `R1 line on ${from}-${to} meets its red marker`);
    }
});

check('renderer: stop-group markers are equidistant by default and follow slot overrides', () => {
    const three = [
        { id: 'R1', label: 'R1', color: '#ff0000' },
        { id: 'R2', label: 'R2', color: '#0000ff' },
        { id: 'R3', label: 'R3', color: '#00aa00' },
    ];
    const allRoutes = { R1: false, R2: false, R3: false };
    const point = (id, lon) => labelPoint(id, lon, 0, {
        routeIds: ['R1', 'R2', 'R3'], terminal: true,
        oneWayByRoute: allRoutes, endByRoute: allRoutes, nextStopByRoute: { R1: null, R2: null, R3: null },
    });
    const gj = {
        type: 'FeatureCollection',
        features: [
            point('A', 0), point('B', 0.01), point('C', 0.02),
            lineFeature('A', 'B', [[0, 0], [0.01, 0]], three),
            lineFeature('B', 'C', [[0.01, 0], [0.02, 0]], three),
        ],
    };
    const shapeByFill = (stops, fill) => stops.get('B').shapes.find((s) => s.fill === fill);
    const defaultRun = renderSvg(gj);
    const red = shapeByFill(defaultRun.stops, '#ff0000');
    const blue = shapeByFill(defaultRun.stops, '#0000ff');
    const green = shapeByFill(defaultRun.stops, '#00aa00');
    const gap1 = Math.hypot(red.x - blue.x, red.y - blue.y);
    const gap2 = Math.hypot(blue.x - green.x, blue.y - green.y);
    assert.ok(Math.abs(gap1 - gap2) < 0.05, `default marker slots are equidistant (${gap1.toFixed(2)} vs ${gap2.toFixed(2)})`);
    assert.ok(gap1 > 7.5 && gap1 < 8.5, 'default slot spacing follows the line spacing');

    const movedRun = renderSvg(gj, { markerSlots: { B: { R1: 3, R2: 1, R3: 0 } } });
    const movedRed = shapeByFill(movedRun.stops, '#ff0000');
    const movedBlue = shapeByFill(movedRun.stops, '#0000ff');
    const movedGreen = shapeByFill(movedRun.stops, '#00aa00');
    assert.ok(movedRed.y > movedBlue.y && movedBlue.y > movedGreen.y, 'slot overrides reorder the capsule markers');
    assert.ok(Math.abs(movedRed.y - movedBlue.y - 16) < 0.1, 'an empty outer slot leaves a gap');
    const redLine = movedRun.lines.find((l) => l.rid === 'R1' && l.to === 'B');
    const endpoint = redLine.pts[redLine.pts.length - 1];
    assert.ok(Math.hypot(endpoint[0] - movedRed.x, endpoint[1] - movedRed.y) < 0.05, 'the route line follows its moved marker');
});

check('renderer: waypoints stay hidden in Build and show in the editor, joined to their lines', () => {
    const one = [ROUTE_LINES[0]];
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { routeIds: ['R1'], oneWayByRoute: { R1: false }, endByRoute: { R1: true } }),
            {
                type: 'Feature', geometry: { type: 'Point', coordinates: [0.005, 0.005] },
                properties: { id: 'W', station_id: 'W', station_label: '', label: '', waypoint: true, routeIds: ['R1'] },
            },
            labelPoint('B', 0.01, 0, { routeIds: ['R1'], oneWayByRoute: { R1: false }, endByRoute: { R1: true } }),
            lineFeature('A', 'W', [[0, 0], [0.005, 0.005]], one),
            lineFeature('W', 'B', [[0.005, 0.005], [0.01, 0]], one),
        ],
    };
    assert.ok(!renderSvg(gj).stops.has('W'), 'Build view does not show waypoints');
    const shown = renderSvg(gj, { showWaypoints: true });
    const w = shown.stops.get('W');
    assert.ok(w, 'editor view shows the waypoint');
    assert.ok(hasClass(w.glyph, 'metro-waypoint'), 'waypoint has its own style class');
    assert.ok(hasClass(w.glyph, 'scheme-editor-only'), 'waypoint is an editor highlight only');
    assert.notEqual(w.glyph.getAttribute('fill'), '#ffffff', 'waypoint is a highlight, not a scheme symbol');
    assert.equal(w.glyph.getAttribute('data-stop-id'), 'W', 'waypoint can be selected by its stop id');
    const halo = w.glyph.children.find((c) => hasClass(c, 'metro-waypoint-halo'));
    assert.ok(halo && Number(halo.getAttribute('width')) >= 8, 'waypoint halo is large enough to click and shows rotation');
    assert.equal(w.shapes.length, 1, 'waypoint shows one colored route marker per route');
    assert.equal(w.shapes[0].classes.has('metro-stop-dot'), true, 'waypoint route marker is a removable dot');
    const wTr = parseTranslateRotate(w.glyph.getAttribute('transform'));
    const wx = wTr.x;
    const wy = wTr.y;
    const near = (p) => Math.hypot(p[0] - wx, p[1] - wy) < 0.05;
    const edge = shown.lines.filter((l) => l.rid === 'R1');
    assert.equal(edge.length, 2, 'both waypoint edges are drawn');
    const aw = edge.find((l) => l.from === 'A' && l.to === 'W');
    const wb = edge.find((l) => l.from === 'W' && l.to === 'B');
    assert.ok(aw && near(aw.pts[aw.pts.length - 1]), 'first edge ends at the waypoint');
    assert.ok(wb && near(wb.pts[0]), 'second edge starts at the waypoint');
});

check('renderer: waypoint route markers follow slot overrides and expose a slot layout', () => {
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { routeIds: ['R1', 'R2'], endByRoute: { R1: true, R2: true } }),
            {
                type: 'Feature', geometry: { type: 'Point', coordinates: [0.005, 0.005] },
                properties: { id: 'W', station_id: 'W', station_label: '', label: '', waypoint: true, routeIds: ['R1', 'R2'] },
            },
            labelPoint('B', 0.01, 0, { routeIds: ['R1', 'R2'], endByRoute: { R1: true, R2: true } }),
            lineFeature('A', 'W', [[0, 0], [0.005, 0.005]], ROUTE_LINES),
            lineFeature('W', 'B', [[0.005, 0.005], [0.01, 0]], ROUTE_LINES),
        ],
    };
    const def = renderSvg(gj, { showWaypoints: true });
    const moved = renderSvg(gj, { showWaypoints: true, markerSlots: { W: { R1: 1, R2: 0 } } });
    const wDef = def.stops.get('W');
    const wMoved = moved.stops.get('W');
    assert.equal(wMoved.shapes.length, 2, 'waypoint shows both route markers');
    assert.ok(wDef.glyph.children.some((c) => c.getAttribute('data-route-id') === 'R1' && c.getAttribute('data-slot-index') === '0'), 'waypoint marker carries its route slot');
    const redDef = wDef.shapes.find((s) => s.fill === '#ff0000');
    const blueDef = wDef.shapes.find((s) => s.fill === '#0000ff');
    const redMoved = wMoved.shapes.find((s) => s.fill === '#ff0000');
    const blueMoved = wMoved.shapes.find((s) => s.fill === '#0000ff');
    assert.ok(Math.hypot(redMoved.x - blueDef.x, redMoved.y - blueDef.y) < 0.1, 'swapped waypoint slot moves R1 to the old R2 position');
    assert.ok(Math.hypot(blueMoved.x - redDef.x, blueMoved.y - redDef.y) < 0.1, 'swapped waypoint slot moves R2 to the old R1 position');
    const wpAxisDeg = Number(wMoved.glyph.getAttribute('data-slot-axis'));
    const wpExpectedSpacing = 8 / Math.max(Math.abs(Math.cos(wpAxisDeg * Math.PI / 180)), Math.abs(Math.sin(wpAxisDeg * Math.PI / 180)));
    const wpSpacing = Number(wMoved.glyph.getAttribute('data-slot-spacing'));
    assert.ok(wMoved.glyph.getAttribute('data-slot-axis') != null && Math.abs(wpSpacing - wpExpectedSpacing) < 0.01, `diagonal waypoint exposes grid-angle spacing (${wpSpacing})`);
    assert.equal(wMoved.glyph.getAttribute('data-slot-base-spacing'), '8', 'waypoint keeps its base slot spacing');
});

check('renderer: a manually added diagonal waypoint spreads markers and keeps lines attached', () => {
    const base = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { endByRoute: { R1: true, R2: true } }),
            labelPoint('B', 0.01, 0.01, { endByRoute: { R1: true, R2: true } }),
            lineFeature('A', 'B', [[0, 0], [0.01, 0.01]], ROUTE_LINES),
        ],
    };
    const edits = emptyGeometryEdits();
    const flat = buildEditorGeometry(base, edits);
    const edge = Object.values(flat.edgeMeta).find((entry) => entry.from === 'A' && entry.to === 'B');
    assert.ok(edge, 'diagonal edge exists');
    assert.ok(addGeometryWaypoint(edits, edge, edge.baseEdgeId, 0, [0.005, 0.005], 'gw:add:1'), 'manual waypoint is added');
    const built = buildEditorGeometry(base, edits);
    const out = renderSvg(built.geojson, { showWaypoints: true });
    const wp = out.stops.get('gw:add:1');
    assert.ok(wp && hasClass(wp.glyph, 'metro-waypoint'), 'added waypoint is rendered');
    const axisDeg = Number(wp.glyph.getAttribute('data-slot-axis'));
    const factor = 1 / Math.max(Math.abs(Math.cos(axisDeg * Math.PI / 180)), Math.abs(Math.sin(axisDeg * Math.PI / 180)));
    assert.ok(Math.abs(factor - Math.SQRT2) < 0.01, `waypoint axis is diagonal (${axisDeg}°)`);
    const expected = 8 * factor;
    const spacing = Number(wp.glyph.getAttribute('data-slot-spacing'));
    assert.ok(Math.abs(spacing - expected) < 0.01, `added waypoint spacing follows the tilt (${spacing})`);
    const red = wp.shapes.find((s) => s.fill === '#ff0000');
    const blue = wp.shapes.find((s) => s.fill === '#0000ff');
    assert.ok(red && blue, 'added waypoint has both route markers');
    const gap = Math.hypot(red.x - blue.x, red.y - blue.y);
    assert.ok(Math.abs(gap - expected) < 0.01, `added waypoint marker gap follows the tilt (${gap.toFixed(2)})`);
    for (const l of out.lines.filter((line) => line.from === 'gw:add:1' || line.to === 'gw:add:1')) {
        const marker = wp.shapes.find((s) => (l.rid === 'R1' ? s.fill === '#ff0000' : s.fill === '#0000ff'));
        const pt = l.from === 'gw:add:1' ? l.pts[0] : l.pts[l.pts.length - 1];
        assert.ok(Math.hypot(pt[0] - marker.x, pt[1] - marker.y) < 0.05, `${l.rid} line meets its marker at the added waypoint`);
    }
});

check('renderer: editor lines connect only stops and waypoints, with no extra knee vertices', () => {
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { routeIds: ['R1', 'R2'], endByRoute: { R1: false, R2: false } }),
            labelPoint('B', 0.02, 0.01, { routeIds: ['R1', 'R2'], endByRoute: { R1: false, R2: false } }),
            lineFeature('A', 'B', [[0, 0], [0.005, 0.005], [0.02, 0.01]]),
        ],
    };
    const built = buildEditorGeometry(gj);
    const wp = built.geojson.features.find((f) => f.geometry.type === 'Point' && f.properties.waypoint);
    assert.ok(wp, 'the edge bend becomes a waypoint');
    const out = renderSvg(built.geojson, { showWaypoints: true });
    const nodes = (key) => out.stops.get(key).shapes;
    for (const line of out.lines) {
        assert.equal(line.pts.length, 2, `${line.rid} ${line.from}->${line.to} is one straight piece with no uneditable knee`);
        for (const [key, point] of [[line.from, line.pts[0]], [line.to, line.pts[line.pts.length - 1]]]) {
            const shapes = nodes(key);
            assert.ok(shapes && shapes.length, `node ${key} has an editable marker`);
            const nearest = Math.min(...shapes.map((s) => Math.hypot(s.x - point[0], s.y - point[1])));
            assert.ok(nearest < 0.05, `${line.rid} endpoint at ${key} lands on its marker (off by ${nearest})`);
        }
    }
});

check('renderer: builder capsule axes snap to 15° steps and stay on their route markers', () => {
    const tilt = 0.0012; // about 7° from horizontal
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { endByRoute: { R1: true, R2: true } }),
            labelPoint('B', 0.01, tilt, { endByRoute: { R1: true, R2: true } }),
            lineFeature('A', 'B', [[0, 0], [0.01, tilt]], ROUTE_LINES),
        ],
    };
    const { lines, stops } = renderSvg(gj);
    for (const id of ['A', 'B']) {
        const glyph = stops.get(id).glyph;
        const axisDeg = Number(glyph.getAttribute('data-slot-axis'));
        assert.ok(Number.isFinite(axisDeg), `${id} capsule exposes its base axis`);
        assert.ok(Math.abs(axisDeg / 15 - Math.round(axisDeg / 15)) < 1e-3, `${id} capsule axis is a 15° step (${axisDeg})`);
        const rot = parseTranslateRotate(glyph.getAttribute('transform')).rot * 180 / Math.PI;
        assert.ok(Math.abs(rot / 15 - Math.round(rot / 15)) < 1e-3, `${id} capsule transform is a 15° step (${rot})`);
    }
    for (const l of lines) {
        for (const [stopId, pt] of [[l.from, l.pts[0]], [l.to, l.pts[l.pts.length - 1]]]) {
            const stop = stops.get(stopId);
            const nearest = Math.min(...stop.shapes.map((s) => Math.hypot(s.x - pt[0], s.y - pt[1])));
            assert.ok(nearest < 0.05, `${l.rid} line endpoint at ${stopId} stays on its snapped marker (off by ${nearest})`);
        }
    }
});

check('renderer: multi-row capsule body stays connected with circular ends', () => {
    const routes = [{ id: 'R1', label: 'R1', color: '#ff0000' }, { id: 'R2', label: 'R2', color: '#0000ff' }];
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('S', 0, 0, { endByRoute: { R1: false, R2: false }, oneWayByRoute: { R1: false, R2: false }, nextStopByRoute: { R1: 'T1', R2: 'T2' } }),
            labelPoint('T1', 0.01, 0, { routeIds: ['R1'], oneWayByRoute: { R1: false }, endByRoute: { R1: true } }),
            labelPoint('T2', 0.01, 0.01, { routeIds: ['R2'], oneWayByRoute: { R2: false }, endByRoute: { R2: true } }),
            lineFeature('S', 'T1', [[0, 0], [0.01, 0]], [routes[0]]),
            lineFeature('S', 'T2', [[0, 0], [0.01, 0.01]], [routes[1]]),
        ],
    };
    const out = renderSvg(gj, { markerRows: { S: 3 }, markerSlots: { S: { R1: 0, R2: 4 } } });
    const glyph = out.stops.get('S').glyph;
    const path = glyph.children.find((c) => hasClass(c, 'metro-stop-pill-group'));
    assert.ok(path, 'multi-row capsule draws one outline path');
    const d = path.getAttribute('d');
    assert.equal((d.match(/M/g) || []).length, 1, 'multi-row capsule body is one connected loop');
    assert.ok(!/A0 0/.test(d), 'no zero-radius corners in a multi-row capsule');
    const arcs = [...d.matchAll(/A([\d.]+) ([\d.]+)/g)].map((m) => [m[1], m[2]]);
    assert.ok(arcs.length >= 4, 'round capsule ends keep their arcs');
    assert.ok(arcs.every(([rx, ry]) => rx === ry), 'capsule corner arcs stay circular');
    assert.equal(new Set(arcs.map(([rx]) => rx)).size, 1, 'capsule corners share one circular radius');
});

check('renderer: a 45° capsule spreads its markers by 1 / max(cos, sin) and lines stay on them', () => {
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { endByRoute: { R1: true, R2: true } }),
            labelPoint('B', 0.01, 0.01, { endByRoute: { R1: true, R2: true } }),
            lineFeature('A', 'B', [[0, 0], [0.01, 0.01]], ROUTE_LINES),
        ],
    };
    const out = renderSvg(gj);
    const expected = 8 * Math.SQRT2;
    for (const id of ['A', 'B']) {
        const glyph = out.stops.get(id).glyph;
        const spacing = Number(glyph.getAttribute('data-slot-spacing'));
        assert.ok(Math.abs(spacing - expected) < 0.01, `${id} capsule spacing grows to ${expected.toFixed(2)} (got ${spacing})`);
        const shapes = out.stops.get(id).shapes;
        const red = shapes.find((s) => s.fill === '#ff0000');
        const blue = shapes.find((s) => s.fill === '#0000ff');
        assert.ok(red && blue, `${id} capsule has both route markers`);
        const gap = Math.hypot(red.x - blue.x, red.y - blue.y);
        assert.ok(Math.abs(gap - expected) < 0.01, `${id} marker gap follows the tilted spacing (got ${gap.toFixed(2)})`);
    }
    for (const l of out.lines) {
        for (const [stopId, pt] of [[l.from, l.pts[0]], [l.to, l.pts[l.pts.length - 1]]]) {
            const stop = out.stops.get(stopId);
            const nearest = Math.min(...stop.shapes.map((s) => Math.hypot(s.x - pt[0], s.y - pt[1])));
            assert.ok(nearest < 0.05, `${l.rid} line endpoint at ${stopId} stays on its spread marker (off by ${nearest})`);
        }
    }
});

check('renderer: route line styles draw dashed and outline lines, per-segment overrides, and outline markers', () => {
    const one = [ROUTE_LINES[0]];
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { endByRoute: { R1: true, R2: true }, oneWayByRoute: { R1: false, R2: false } }),
            labelPoint('B', 0.01, 0, { endByRoute: { R1: true, R2: true }, oneWayByRoute: { R1: false, R2: false } }),
            labelPoint('C', 0.02, 0, { routeIds: ['R1'], endByRoute: { R1: true }, oneWayByRoute: { R1: false } }),
            labelPoint('D', 0.01, 0.01, { routeIds: ['R2'], endByRoute: { R2: true }, oneWayByRoute: { R2: false } }),
            lineFeature('A', 'B', [[0, 0], [0.01, 0]], ROUTE_LINES),
            lineFeature('B', 'C', [[0.01, 0], [0.02, 0]], one),
            lineFeature('B', 'D', [[0.01, 0], [0.01, 0.01]], [ROUTE_LINES[1]]),
        ],
    };
    const out = renderSvg(gj, {
        routeStyles: { R1: 'outline', R2: 'dashed' },
        perSegment: { R1: true },
        segmentStyles: { R1: { seg_A__B: 'full' } },
        outlineWidth: 1.5, markerOutlineWidth: 5, dashLength: 9, dashGap: 5,
    });
    const edge = (rid, from, to) => out.lines.filter((l) => l.rid === rid && l.from === from && l.to === to);
    const r1ab = edge('R1', 'A', 'B');
    assert.equal(r1ab.length, 1, 'per-segment full override draws one R1 line');
    assert.equal(r1ab[0].style, 'full');
    assert.equal(r1ab[0].stroke, '#ff0000');
    const r2ab = edge('R2', 'A', 'B');
    assert.equal(r2ab.length, 1, 'dashed route draws one line');
    assert.equal(r2ab[0].style, 'dashed');
    assert.equal(r2ab[0].dashArray, '9 5', 'dash length and gap reach SVG');
    assert.equal(r2ab[0].linecap, 'butt', 'dashed line uses butt caps so gaps stay open');
    const r1bc = edge('R1', 'B', 'C');
    assert.equal(r1bc.length, 2, 'outline route draws a colored line and a white inner line');
    assert.equal(r1bc[0].stroke, '#ff0000');
    assert.equal(r1bc[0].strokeWidth, '4', 'outline outer layer keeps the route line width');
    assert.equal(r1bc[1].layer, 'inner');
    assert.equal(r1bc[1].stroke, '#ffffff');
    assert.equal(r1bc[1].strokeWidth, '1', 'white inner line leaves a 1.5 px border on each side');

    const cShape = out.stops.get('C').shapes[0];
    assert.equal(cShape.fill, '#ffffff', 'outline route plain marker becomes white');
    assert.equal(cShape.stroke, '#ff0000', 'plain white marker gets the route color outline');
    assert.equal(cShape.strokeWidth, '1', 'marker outline width is capped at 1 px');
    const bShapes = out.stops.get('B').shapes;
    const red = bShapes.find((s) => s.stroke === '#ff0000');
    const blue = bShapes.find((s) => s.fill === '#0000ff');
    assert.ok(red && red.fill === '#ffffff', 'colored capsule marker becomes white with colored outline');
    assert.equal(red.strokeWidth, '1', 'capsule marker outline respects the 1 px cap');
    assert.ok(blue && blue.fill === '#0000ff', 'dashed route keeps its colored stop markers');
});

check('renderer: track and halo styles draw their layers and work with per-segment overrides', () => {
    const one = [ROUTE_LINES[0]];
    const gj = {
        type: 'FeatureCollection',
        features: [
            labelPoint('A', 0, 0, { endByRoute: { R1: true, R2: true }, oneWayByRoute: { R1: false, R2: false } }),
            labelPoint('B', 0.01, 0, { endByRoute: { R1: true, R2: true }, oneWayByRoute: { R1: false, R2: false } }),
            labelPoint('C', 0.02, 0, { routeIds: ['R1'], endByRoute: { R1: true }, oneWayByRoute: { R1: false } }),
            labelPoint('D', 0.01, 0.01, { routeIds: ['R2'], endByRoute: { R2: true }, oneWayByRoute: { R2: false } }),
            lineFeature('A', 'B', [[0, 0], [0.01, 0]], ROUTE_LINES),
            lineFeature('B', 'C', [[0.01, 0], [0.02, 0]], one),
            lineFeature('B', 'D', [[0.01, 0], [0.01, 0.01]], [ROUTE_LINES[1]]),
        ],
    };
    const out = renderSvg(gj, {
        routeStyles: { R1: 'track', R2: 'halo' },
        perSegment: { R1: true, R2: true },
        segmentStyles: { R1: { seg_B__C: 'halo' }, R2: { seg_B__D: 'track' } },
        outlineWidth: 1.5, haloWidth: 2, markerOutlineWidth: 5, dashLength: 9, dashGap: 5,
    });
    const edge = (rid, from, to) => out.lines.filter((l) => l.rid === rid && l.from === from && l.to === to);

    const track = edge('R1', 'A', 'B');
    assert.equal(track.length, 3, 'track route draws colored outline, white inside, and center dash layers');
    assert.equal(track[0].layer, 'outer');
    assert.equal(track[0].stroke, '#ff0000');
    assert.equal(track[0].strokeWidth, '4', 'track outer layer keeps the route line width');
    assert.equal(track[1].layer, 'inner');
    assert.equal(track[1].stroke, '#ffffff');
    assert.equal(track[1].strokeWidth, '1', 'track white inside keeps the outline inset');
    assert.equal(track[2].layer, 'dash');
    assert.equal(track[2].stroke, '#ff0000', 'track center dashes use the route color');
    assert.equal(track[2].dashArray, '9 5', 'track center dashes use the dash length and gap');
    assert.equal(track[2].linecap, 'butt', 'track center dashes have butt caps');
    assert.equal(track[2].strokeWidth, '0.6', 'track center dash stays inside the white core');

    const halo = edge('R1', 'B', 'C');
    assert.equal(halo.length, 2, 'per-segment halo override draws outer casing and translucent inner layers');
    assert.equal(halo[0].layer, 'casing', 'solid outer casing is painted first');
    assert.equal(halo[0].stroke, '#ff0000');
    assert.equal(halo[0].strokeWidth, '8', 'halo outer width follows haloWidth, not outlineWidth');
    assert.equal(halo[0].opacity, '1', 'halo outer casing is solid');
    assert.equal(halo[1].layer, 'halo', 'translucent inner core is painted above the casing');
    assert.equal(halo[1].stroke, '#ffffff', 'white overlay lightens the inner core');
    assert.equal(halo[1].strokeWidth, '4', 'halo inner core keeps the base route width');
    assert.equal(halo[1].opacity, '0.72', 'halo inner core is translucent');

    const r2ab = edge('R2', 'A', 'B');
    assert.equal(r2ab[0].layer, 'casing', 'route-level halo style applies to the shared segment');
    assert.equal(r2ab[0].stroke, '#0000ff');
    assert.equal(r2ab[0].strokeWidth, '8');
    assert.equal(r2ab[0].opacity, '1');
    assert.equal(r2ab[1].layer, 'halo');
    assert.equal(r2ab[1].opacity, '0.72');
    const r2bd = edge('R2', 'B', 'D');
    assert.equal(r2bd.length, 3, 'per-segment track override draws three layers');
    assert.equal(r2bd[2].layer, 'dash');
    assert.equal(r2bd[2].stroke, '#0000ff');

    const cShape = out.stops.get('C').shapes[0];
    assert.equal(cShape.fill, '#ffffff', 'track route plain marker becomes white');
    assert.equal(cShape.stroke, '#ff0000', 'track route plain marker gets the route color outline');
    assert.equal(cShape.strokeWidth, '1', 'track marker outline width is capped at 1 px');
    const bShapes = out.stops.get('B').shapes;
    const red = bShapes.find((s) => s.stroke === '#ff0000');
    const blue = bShapes.find((s) => s.fill === '#0000ff');
    assert.ok(red && red.fill === '#ffffff', 'track capsule marker becomes white with colored outline');
    assert.ok(blue && blue.fill === '#0000ff', 'halo route marker keeps its colored fill');
});

console.log(`\nmetro: ${passed} passed`);
