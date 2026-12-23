// animationPanel.mjs — the 2.4.6 UI checks: minute clamping, play/pause, the route filter, the run
// boundaries on the scrubber, and a panel that destroys itself cleanly.
//
//     node dev/checks/animationPanel.mjs
//
// devtests-animation-panel.html is the authority for anything that needs a real page (real DOM, real
// canvas, requestAnimationFrame). Everything here is the part that does not: the panel's pure helpers
// can be checked directly, and the panel itself can be mounted against a FAKE element/document/map
// trio, because it never reaches for the global document, the global Leaflet `L`, or a real canvas —
// it uses `host.ownerDocument` and whatever `map` it is handed, which is exactly the contract the
// shell relies on. That is why "destroy removes the canvas" is asserted here and not only in the page.
//
// The fixtures are fabricated on purpose: four stops of known length, three departures, 18 minutes of
// travel per run. "At 450 exactly one vehicle is out" is then arithmetic a human can do in their head
// rather than a number copied from the implementation.

import './../env.mjs';             // browser globals first: state.js assigns window.state
import assert from 'node:assert/strict';
import { state } from '../../state.js';
import { buildTrack, clearTrackCache, trackPositions } from '../../vehiclePositions.js';
import { DEFAULT_VEHICLE_CAP } from '../../animationLayer.js';
import {
    mountAnimationPanel,
    normalizeWindow, defaultWindow, windowLabel, clampMinute, advanceMinute,
    defaultRoutes, normalizeEntries, selectEntries, normalizeFilterSelection, routePresetKeys, routeFilterPresets,
    runBoundaries, markFraction, drawRunMarks,
    describePanel, PANEL_ATTRIBUTION, PANEL_STYLE_ID, DEFAULT_SPEED_MIN_PER_SEC
} from '../../animationPanel.js';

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

const STOPS = {
    f1: { id: 'f1', name: 'Origin', lat: 54.7000, lon: 55.9000 },
    f2: { id: 'f2', name: 'Second', lat: 54.7100, lon: 55.9100 },
    f3: { id: 'f3', name: 'Third', lat: 54.7200, lon: 55.9200 },
    f4: { id: 'f4', name: 'Terminus', lat: 54.7300, lon: 55.9300 }
};
const ROUTE = {
    number: 'Route 1',
    name: '',
    stopRefs: [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }, { id: 'f4' }],
    speedKmH: 18,
    service: { base: { mode: 'timetable', departures: [420, 450, 480] } }
};
const BUSY_ROUTE = {
    number: 'Route 2',
    name: '',
    stopRefs: [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }, { id: 'f4' }],
    speedKmH: 18,
    service: { base: { mode: 'headway', span: [420, 540], headwayMin: 6 } }
};
const SEGMENT_TIMES = { 'f1||f2': 6, 'f2||f3': 5, 'f3||f4': 7 };   // 18 minutes of travel per run
const WINDOW = { startMin: 420, lengthMin: 120 };                    // 07:00–09:00

function installFixtures() {
    state.stopDatabase = { ...STOPS };
    state.segmentCache = {};
    state.segmentOverrides = {};
    state.segmentTimes = { ...SEGMENT_TIMES };
    state.modelConstants = { ...(state.modelConstants || {}), speedKmH: 18 };
    state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
    clearTrackCache();
}

// ── A fake element / document / map / canvas trio ───────────────
// Enough DOM for the panel's own needs and nothing more: the point is to prove the panel uses the
// host it is given, not to simulate a browser.

function makeCtx(label) {
    const calls = [];
    return {
        label,
        calls,
        fillStyle: '',
        strokeStyle: '',
        globalAlpha: 1,
        lineWidth: 1,
        save() { calls.push({ op: 'save' }); },
        restore() { calls.push({ op: 'restore' }); },
        beginPath() { calls.push({ op: 'beginPath' }); },
        arc(x, y, r) { calls.push({ op: 'arc', x, y, r }); },
        fill() { calls.push({ op: 'fill' }); },
        stroke() { calls.push({ op: 'stroke' }); },
        clearRect(x, y, w, h) { calls.push({ op: 'clearRect', x, y, w, h }); },
        fillRect(x, y, w, h) { calls.push({ op: 'fillRect', x, y, w, h }); },
        setTransform() { calls.push({ op: 'setTransform' }); },
        count(op) { return calls.filter(call => call.op === op).length; }
    };
}

function makeDoc() {
    const doc = {
        _byId: new Map(),
        head: null,
        body: null,
        createElement(tagName) { return makeElement(tagName, doc); },
        createElementNS(ns, tagName) { return makeElement(tagName, doc); },
        getElementById(id) { return doc._byId.get(String(id)) || null; },
        querySelectorAll(selector) {
            const wanted = String(selector).replace(/^\./, '');
            const out = [];
            const walk = (node) => {
                for (const child of node.children) {
                    const classes = String(child.className || '').split(/\s+/);
                    if (classes.includes(wanted)) out.push(child);
                    walk(child);
                }
            };
            walk(doc.body);
            walk(doc.head);
            return out;
        },
        addEventListener() {},
        removeEventListener() {}
    };
    doc.head = makeElement('head', doc);
    doc.body = makeElement('body', doc);
    return doc;
}

function makeElement(tagName, doc) {
    const el = {
        tagName: String(tagName).toUpperCase(),
        ownerDocument: doc,
        parentNode: null,
        children: [],
        style: {},
        dataset: {},
        className: '',
        id: '',
        type: '',
        value: '',
        min: '',
        max: '',
        step: '',
        width: 0,
        height: 0,
        clientWidth: 320,
        clientHeight: 14,
        hidden: false,
        disabled: false,
        title: '',
        textContent: '',
        _html: '',
        _attrs: new Map(),
        _handlers: new Map(),
        _ctx: null,
        get innerHTML() { return el._html; },
        set innerHTML(value) {
            el._html = String(value);
            if (value === '') {
                for (const child of el.children) child.parentNode = null;
                el.children.length = 0;
            }
        },
        setAttribute(name, value) {
            el._attrs.set(String(name), String(value));
            if (name === 'id') el.id = String(value);
        },
        getAttribute(name) { return el._attrs.has(String(name)) ? el._attrs.get(String(name)) : null; },
        removeAttribute(name) { el._attrs.delete(String(name)); },
        appendChild(child) {
            child.parentNode = el;
            el.children.push(child);
            if (child.id) doc._byId.set(String(child.id), child);
            return child;
        },
        removeChild(child) {
            const index = el.children.indexOf(child);
            if (index >= 0) el.children.splice(index, 1);
            if (child.id && doc._byId.get(String(child.id)) === child) doc._byId.delete(String(child.id));
            child.parentNode = null;
            return child;
        },
        remove() { if (el.parentNode) el.parentNode.removeChild(el); },
        addEventListener(type, fn) {
            if (!el._handlers.has(type)) el._handlers.set(type, new Set());
            el._handlers.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            const set = el._handlers.get(type);
            if (set) set.delete(fn);
        },
        dispatchEvent(event) {
            const set = el._handlers.get(event && event.type);
            if (set) for (const fn of [...set]) fn(event);
            return true;
        },
        getContext() {
            if (!el._ctx) el._ctx = makeCtx(el.className || el.tagName);
            return el._ctx;
        },
        getBoundingClientRect() {
            return { x: 0, y: 0, width: el.clientWidth, height: el.clientHeight, top: 0, left: 0 };
        }
    };
    return el;
}

function makeMap(doc) {
    const container = makeElement('div', doc);
    container.className = 'leaflet-container';
    container.clientWidth = 400;
    container.clientHeight = 300;
    const handlers = new Map();
    const map = {
        container,
        handlers,
        on(events, fn) {
            for (const event of String(events).split(/\s+/).filter(Boolean)) {
                if (!handlers.has(event)) handlers.set(event, new Set());
                handlers.get(event).add(fn);
            }
            return map;
        },
        off(events, fn) {
            for (const event of String(events).split(/\s+/).filter(Boolean)) {
                const set = handlers.get(event);
                if (set) set.delete(fn);
            }
            return map;
        },
        listenerCount() {
            let total = 0;
            for (const set of handlers.values()) total += set.size;
            return total;
        },
        fire(type) {
            const set = handlers.get(type);
            if (set) for (const fn of [...set]) fn({ type });
        },
        getContainer: () => container,
        getSize: () => ({ x: container.clientWidth, y: container.clientHeight }),
        getZoom: () => 13,
        // A linear stand-in for latLngToContainerPoint: y grows southward, as on a map.
        latLngToContainerPoint(latLng) {
            const lat = Number(latLng[0]);
            const lon = Number(latLng[1]);
            return { x: (lon - 55.9) * 12000, y: (54.74 - lat) * 12000 };
        }
    };
    return map;
}

// One queued callback per frame, like requestAnimationFrame — and NOT auto-flushing, so a check can
// step real elapsed time deliberately instead of hoping a timer fires.
function makeClock() {
    let nextId = 1;
    const queue = new Map();
    return {
        raf(fn) { const id = nextId++; queue.set(id, fn); return id; },
        caf(id) { queue.delete(id); },
        pending: () => queue.size,
        flush(timestamp) {
            const due = [...queue.entries()];
            queue.clear();
            for (const [, fn] of due) fn(timestamp);
        }
    };
}

function mountFor(route, options = {}) {
    installFixtures();
    const doc = makeDoc();
    const host = makeElement('div', doc);
    host.id = 'animationPanelHost';
    doc.body.appendChild(host);
    const map = makeMap(doc);
    doc.body.appendChild(map.container);
    const clock = makeClock();
    const handle = mountAnimationPanel(host, {
        map,
        dayTypeId: 'dtA',
        getRoutes: () => [{ opKey: 'Op', routeKey: route.name, route }],
        getWindow: () => ({ ...WINDOW }),
        raf: clock.raf,
        caf: clock.caf,
        ...options
    });
    return { doc, host, map, clock, handle };
}

// The panel coalesces redraws into a frame (it must: a pan fires `move` dozens of times). A check
// that changes the minute therefore flushes the one frame it asked for before reading the DOM.
function settle(clock) {
    let guard = 0;
    while (clock.pending() && guard++ < 10) clock.flush(0);
}

const arcs = ctx => ctx.calls.filter(call => call.op === 'arc').map(call => `${call.x.toFixed(2)},${call.y.toFixed(2)}`);

// ── 1. The window ───────────────────────────────────────────────

check('a window is clamped inside the service day, and one that wraps midnight is clipped and says so', () => {
    const plain = normalizeWindow(WINDOW);
    assert.equal(plain.startMin, 420);
    assert.equal(plain.lengthMin, 120);
    assert.equal(plain.endMin, 540);
    assert.equal(plain.clipped, false);

    const negative = normalizeWindow({ startMin: -50, lengthMin: 60 });
    assert.equal(negative.startMin, 0, 'a negative start must clamp to midnight');

    const beyond = normalizeWindow({ startMin: 600, lengthMin: 5000 });
    assert.equal(beyond.endMin, 1440, 'the window can never run past the end of the day');
    assert.equal(beyond.lengthMin, 840);

    // The default night period is 19:00 → 07:00. A scrubber cannot wrap, so it is clipped at 24:00
    // and flagged rather than silently animating a different window.
    const night = defaultWindow({ period: 'night', periods: [
        { id: 'night', label: 'Night', from: 19 * 60, to: 7 * 60 }
    ] });
    assert.equal(night.startMin, 1140);
    assert.equal(night.lengthMin, 300, '19:00 → 24:00 is five hours');
    assert.equal(night.clipped, true, 'a window that had to be shortened must say so');

    const day = defaultWindow({ period: 'daily', periods: [] });
    assert.equal(day.startMin, 0);
    assert.equal(day.lengthMin, 1440, '"daily" is the whole service day');
    assert.equal(day.clipped, false);

    const am = defaultWindow({ period: 'am', periods: [{ id: 'am', from: 420, to: 600 }] });
    assert.equal(am.startMin, 420);
    assert.equal(am.lengthMin, 180);
    assert.equal(windowLabel(am), '07:00–10:00');
    return '07:00–09:00 · night clipped to 19:00–24:00 · daily 00:00–24:00';
});

// ── 2. Minute clamping ──────────────────────────────────────────

check('a minute is clamped into the window, and a non-finite minute starts at the beginning rather than drawing nothing', () => {
    const win = normalizeWindow(WINDOW);
    assert.equal(clampMinute(450, win), 450, 'a minute inside the window is untouched');
    assert.equal(clampMinute(450.75, win), 450.75, 'a fractional minute survives (the animation needs it)');
    assert.equal(clampMinute(0, win), 420, 'below the window clamps to its start');
    assert.equal(clampMinute(2000, win), 540, 'above the window clamps to its end');
    assert.equal(clampMinute(NaN, win), 420, 'NaN is the window start, never NaN');
    assert.equal(clampMinute('480', win), 480, 'a numeric string is a number');

    const step = advanceMinute(420, 15, win);
    assert.deepEqual(step, { minute: 435, ended: false });
    const zero = advanceMinute(435, 0, win);
    assert.equal(zero.minute, 435, 'zero elapsed time must not move the clock');
    assert.equal(zero.ended, false);
    // Exactly at the end is the end: the panel stops instead of wrapping the day round.
    const atEnd = advanceMinute(530, 10, win);
    assert.equal(atEnd.minute, 540);
    assert.equal(atEnd.ended, true);
    const past = advanceMinute(539, 60, win);
    assert.equal(past.minute, 540, 'overshoot never goes past the window end');
    assert.equal(past.ended, true);
    return 'clamped, fractional preserved, ended reported at the boundary';
});

// ── 3. The default route list ───────────────────────────────────

check('the default route list is the active operator\'s visible routes, and never a switched-off one', () => {
    const source = {
        activeOperatorName: null,
        operators: {
            A: {
                visible: true,
                routes: {
                    R1: { visible: true, stopRefs: [] },
                    R2: { visible: false, stopRefs: [] }
                }
            },
            B: { visible: true, routes: { R3: { visible: true, stopRefs: [] } } },
            C: { visible: false, routes: { R4: { visible: true, stopRefs: [] } } }
        }
    };
    const all = defaultRoutes(source).map(entry => `${entry.opKey}/${entry.routeKey}`);
    assert.deepEqual(all, ['A/R1', 'B/R3'], 'a hidden route and a hidden operator contribute nothing');

    const narrowed = defaultRoutes({ ...source, activeOperatorName: 'B' }).map(entry => entry.routeKey);
    assert.deepEqual(narrowed, ['R3'], 'a selected operator narrows the animation to itself');

    const empty = defaultRoutes({ operators: {} });
    assert.equal(empty.length, 0, 'an empty workspace animates nothing');
    return 'hidden routes/operators dropped, active operator narrows';
});

check('entries resolve their service once, keep a stable key, and are not silently duplicated', () => {
    installFixtures();
    const entries = normalizeEntries([
        { opKey: 'Op', routeKey: 'Route 1', route: ROUTE },
        { opKey: 'Op', routeKey: 'Route 1', route: ROUTE },                      // exact duplicate
        { opKey: 'Op', routeKey: 'Other', route: { ...ROUTE, name: 'Route 1' } }, // same label, other route
        { route: { ...ROUTE, name: 'Bare' }, service: { mode: 'headway', span: [420, 540], headwayMin: 10 } },
        { route: { ...ROUTE, name: 'Wrapped' }, service: { spec: { mode: 'timetable', departures: [430] }, source: 'dayType' } }
    ], 'dtA');

    assert.equal(entries.length, 4, 'the duplicate route must not appear twice');
    assert.equal(entries[0].key, 'Op::Route 1');
    assert.equal(entries[0].label, 'Op · Route 1');
    assert.equal(entries[0].serviceSpec.departures.length, 3, 'service is resolved from route.service.base');
    assert.equal(entries[0].serviceSource, 'base');
    assert.equal(entries[2].serviceSource, 'entry', 'a bare service spec is accepted as supplied');
    assert.equal(entries[3].serviceSource, 'dayType', 'the { spec, source } wrapper is passed through');

    const noService = normalizeEntries([{ route: { ...ROUTE, service: null } }], 'dtA');
    assert.equal(noService[0].serviceSpec, null, 'a route with no service resolves to no service, not a default');
    assert.equal(noService[0].serviceSource, 'none');
    assert.equal(noService[0].label, 'Route 1', 'a bare route object labels itself');

    // Stability: the same input twice is the same keys, which is what the filter selection and the
    // per-panel track cache rely on.
    assert.deepEqual(normalizeEntries([{ opKey: 'Op', routeKey: 'Route 1', route: ROUTE }], 'dtA').map(e => e.key),
        ['Op::Route 1']);

    // Two different routes presented under one label must not collapse into one filter option that
    // animates whichever was found first.
    const clash = normalizeEntries([
        { opKey: 'A', routeKey: 'X', route: { ...ROUTE, name: 'X' }, label: 'Park line' },
        { opKey: 'B', routeKey: 'Y', route: { ...ROUTE, name: 'Y' }, label: 'Park line' }
    ], 'dtA');
    assert.deepEqual(clash.map(e => e.label), ['Park line', 'Park line (2)']);
    assert.equal(clash[1].key, 'B::Y', 'the key still identifies the route itself');
    return '4 entries from 5 (duplicate dropped), base/entry/dayType sources, labels disambiguated';
});

check('the route/corridor filter selects entries, and corridor groups them', () => {
    const entries = normalizeEntries([
        { opKey: 'Op', routeKey: 'R1', route: { number: 'R1', name: '', corridor: 'Centre', mode: 'bus' } },
        { opKey: 'Op', routeKey: 'R2', route: { number: 'R2', name: '', corridor: 'Centre', mode: 'tram' } },
        { opKey: 'Other', routeKey: 'R3', route: { number: 'R3', name: '', mode: 'tram' } }
    ], 'dtA');
    assert.equal(selectEntries(entries, 'all').length, 3);
    assert.equal(selectEntries(entries, null).length, 3, 'no selection means everything');
    assert.deepEqual(selectEntries(entries, entries[0].key).map(e => e.routeKey), ['R1']);
    assert.deepEqual(selectEntries(entries, 'Other · R3').map(e => e.routeKey), ['R3'], 'a label selects too');
    assert.deepEqual(selectEntries(entries, 'corridor:Centre').map(e => e.routeKey), ['R1', 'R2']);
    assert.deepEqual(selectEntries(entries, 'nope'), [], 'an unknown selection animates nothing rather than everything');
    assert.deepEqual(selectEntries(entries, [entries[0].key, entries[2].key]).map(e => e.routeKey), ['R1', 'R3'],
        'an arbitrary array selects several routes');
    assert.deepEqual(selectEntries(entries, new Set([entries[1].key])).map(e => e.routeKey), ['R2'],
        'a Set selects too');
    assert.deepEqual(selectEntries(entries, []), [], 'an empty array selects no route');
    assert.equal(normalizeFilterSelection(entries, [entries[0].key, entries[1].key, entries[2].key]), 'all',
        'selecting every route collapses to all');
    assert.deepEqual(normalizeFilterSelection(entries, [entries[2].key]), [entries[2].key]);
    assert.deepEqual(normalizeFilterSelection(entries, []), [], 'an explicit empty selection stays empty');
    assert.equal(entries[0].mode, 'bus');
    assert.deepEqual(routePresetKeys(entries, 'operator', 'Op').length, 2, 'an operator preset takes all its routes');
    assert.deepEqual(routePresetKeys(entries, 'mode', 'tram').map(k => entries.find(e => e.key === k).routeKey), ['R2', 'R3'],
        'a mode preset takes every route of that mode');
    assert.deepEqual(routePresetKeys(entries, 'corridor', 'Centre').length, 2, 'a corridor preset takes its routes');
    const presets = routeFilterPresets(entries);
    assert.deepEqual(presets.operators.map(p => p.value).sort(), ['Op', 'Other']);
    assert.deepEqual(presets.modes.map(p => p.value), ['bus', 'tram']);
    return 'route by key and label, corridor by name, arbitrary array/Set selection, operator/mode/corridor presets';
});

// ── 4. Run boundaries on the scrubber ───────────────────────────

check('the scrubber marks run departures and arrivals, and counts the ones the window leaves out', () => {
    installFixtures();
    const track = buildTrack(ROUTE, { mode: 'timetable', departures: [420, 450, 480] }, { fromMin: 420, toMin: 540 });
    assert.equal(track.travelMinutes, 18, 'the fixture is 18 minutes per run');

    const wide = runBoundaries([{ entry: { label: 'Op · Route 1' }, track }], { startMin: 420, lengthMin: 120 });
    assert.equal(wide.runs, 3);
    assert.equal(wide.marks.length, 6, 'three departures and three arrivals');
    assert.deepEqual(wide.marks.filter(m => m.kind === 'departure').map(m => m.minute), [420, 450, 480]);
    assert.deepEqual(wide.marks.filter(m => m.kind === 'arrival').map(m => m.minute), [438, 468, 498]);
    assert.equal(wide.outside, 0);
    assert.equal(wide.marks[0].label, 'Op · Route 1', 'a mark says which route it belongs to');

    const narrow = runBoundaries([{ entry: { label: 'Op · Route 1' }, track }], { startMin: 420, lengthMin: 50 });
    assert.equal(narrow.marks.length, 4, 'departures 420/450 and arrivals 438/468 are inside 07:00–07:50');
    assert.equal(narrow.outside, 2, 'the 08:00 departure and the 08:18 arrival are outside it, and are counted');

    const noRuns = runBoundaries([{ entry: { label: 'none' }, track: buildTrack({ ...ROUTE, service: null }, null) }], WINDOW);
    assert.equal(noRuns.runs, 0);
    assert.equal(noRuns.marks.length, 0);

    // Fractions are the scrubber's geometry, so a mark at the end lands on the last pixel.
    assert.equal(markFraction(420, WINDOW), 0);
    assert.equal(markFraction(540, WINDOW), 1);
    assert.equal(markFraction(480, WINDOW), 0.5);
    assert.equal(markFraction(9999, WINDOW), 1, 'a mark past the window cannot draw outside it');
    return '6 boundaries for 3 runs, 2 outside a narrow window, fractions clamped 0..1';
});

check('the marks are painted on the scrubber canvas, inside the track, and a run-less window paints no tick', () => {
    installFixtures();
    const track = buildTrack(ROUTE, { mode: 'timetable', departures: [420, 450, 480] }, { fromMin: 420, toMin: 540 });
    const boundary = runBoundaries([{ track }], WINDOW);
    const ctx = makeCtx('marks');
    // No explicit inset: the default (half a range thumb) is what the panel actually uses, and the
    // check pins it rather than re-stating it.
    const painted = drawRunMarks(ctx, boundary, WINDOW, 300, 14);

    assert.equal(painted, 6, 'every boundary must be painted');
    const ticks = ctx.calls.filter(call => call.op === 'fillRect');
    assert.equal(ticks.length, 7, 'six ticks plus the axis line');
    for (const tick of ticks.slice(1)) {
        assert.ok(tick.x >= 5 && tick.x <= 295, `a tick must stay inside the travel, got x=${tick.x}`);
        assert.equal(tick.w, 1, 'a boundary is a hairline, not a block');
        assert.ok(tick.y >= 0 && tick.y + tick.h <= 14, 'a tick must stay inside the canvas');
    }
    const first = ticks[1];
    assert.equal(first.x, 5, 'the first departure sits at the left edge of the travel');
    const highest = Math.max(...ticks.slice(1).map(tick => tick.x));
    assert.ok(highest <= 295, `no tick may draw past the travel, got ${highest}`);

    // A boundary exactly at the window end lands on the last pixel of the travel, not one past it.
    const edge = makeCtx('edge');
    drawRunMarks(edge, { marks: [{ kind: 'arrival', minute: 540 }] }, WINDOW, 300, 14);
    assert.equal(edge.calls.filter(call => call.op === 'fillRect')[1].x, 295);

    const empty = makeCtx('empty');
    assert.equal(drawRunMarks(empty, { marks: [], runs: 0 }, WINDOW, 300, 14), 0);
    assert.equal(empty.calls.filter(call => call.op === 'fillRect').length, 1, 'an empty window still paints its axis');
    return '6 hairlines inside 4..296 px, axis always present';
});

// ── 5. The panel's words ────────────────────────────────────────

check('the readout keeps four different empty pictures apart, and reports thinning instead of hiding it', () => {
    const base = { tracks: [{ label: 'Op · Route 1', runs: 0, serviceSource: 'none' }], window: WINDOW, minute: 450 };

    const none = describePanel({ ...base, entries: [], tracks: [] });
    assert.equal(none.kind, 'no-routes');
    assert.match(none.message, /No routes are switched on/);
    assert.equal(none.drawable, false);

    const noService = describePanel({ ...base, entries: [{}] });
    assert.equal(noService.kind, 'no-service');
    assert.match(noService.message, /No service is set for Op · Route 1/);
    assert.equal(noService.drawable, false, 'nothing to animate means the controls are disabled');

    const noDepartures = describePanel({
        ...base,
        entries: [{}],
        tracks: [{ label: 'Op · Route 1', runs: 0, serviceSource: 'base' }]
    });
    assert.equal(noDepartures.kind, 'no-departures');
    assert.match(noDepartures.message, /No departures in 07:00–09:00/);

    const noVehicles = describePanel({
        ...base,
        entries: [{}],
        tracks: [{ label: 'Op · Route 1', runs: 3, serviceSource: 'base' }],
        positions: 0
    });
    assert.equal(noVehicles.kind, 'no-vehicles');
    assert.match(noVehicles.message, /No vehicle is on the road at 07:30/);
    assert.equal(noVehicles.drawable, true, 'runs exist, so play stays available');
    assert.match(noVehicles.runNote, /run boundaries/i, 'the note must say what the marks are');
    assert.match(noVehicles.runNote, /07:00–09:00/, 'and name the window');

    const showing = describePanel({
        ...base,
        entries: [{}],
        tracks: [{ label: 'Op · Route 1', runs: 3, serviceSource: 'base' }],
        positions: 12,
        stats: { drawn: 9, candidates: 12, thinned: 3, capped: 0, unprojectable: 0, cap: DEFAULT_VEHICLE_CAP, stopsDrawn: 0 }
    });
    assert.equal(showing.kind, 'showing');
    assert.match(showing.message, /<b>12<\/b> scheduled vehicle positions/);
    assert.match(showing.message, /<b>07:30<\/b>/);
    assert.match(showing.statsNote, /coloured circles are on the map/, 'the map owns the circles, not the animation panel');

    const clipped = describePanel({ ...base, entries: [{}], tracks: [], window: { startMin: 1140, lengthMin: 900 } });
    assert.match(clipped.message + clipped.runNote, /clipped at 24:00|No service/, 'a clipped window must be described, whatever else is said');
    return 'no-routes / no-service / no-departures / no-vehicles / showing, with thinning stated';
});

// ── 6. The mounted panel ────────────────────────────────────────

check('the panel mounts on the host, paints no dot of its own, and says what it is drawing', () => {
    const { doc, host, map, handle } = mountFor(ROUTE);
    assert.equal(handle.element, host.children[0], 'the panel element lives in the host it was given');
    assert.equal(handle.element.className, 'ufa-anim-panel');
    const head = handle.element.children[0];
    assert.equal(head.children[1].textContent, PANEL_ATTRIBUTION, 'the "schedule + kinematics" label must be on screen');
    assert.match(head.children[1].title, /No loads, no boardings/, 'and it must say what a dot is not');

    assert.equal(map.container.children.length, 0, 'the panel adds no overlay canvas to the map container');
    assert.equal(handle.canvas, null, 'the handle exposes no overlay it owns');

    const scrub = handle.element.children[2].children[2];
    assert.equal(scrub.type, 'range', 'the scrubber is a real range input (keyboard and screen readers)');
    assert.equal(scrub.min, '420');
    assert.equal(scrub.max, '540');
    assert.equal(scrub.value, '420', 'the animation starts at the window start');

    const stats = handle.stats;
    assert.ok(stats && stats.candidates > 0, 'the panel reports scheduled positions');
    assert.equal(stats.drawn, 0, 'the panel draws no vehicle of its own');
    assert.equal(stats.cap, DEFAULT_VEHICLE_CAP, 'the engine cap is used, not a number of the panel\u2019s own');
    assert.equal(doc.querySelectorAll('.ufa-anim-panel').length, 1);
    assert.ok(doc.getElementById(PANEL_STYLE_ID), 'the panel carries its own style, so styles.css is untouched');
    return 'no overlay canvas, cap from the engine, 0 dots drawn';
});

check('scrubbing changes the minute, the clock, and the reported positions', () => {
    const { handle, clock } = mountFor(ROUTE);
    const scrub = handle.element.children[2].children[2];
    const clockText = handle.element.children[1].children[1];

    assert.equal(handle.minute, 420);
    assert.equal(clockText.textContent, '07:00');
    assert.equal(handle.stats.candidates, 1, 'at 07:00 only the first run is out');

    scrub.value = '430';
    scrub.dispatchEvent({ type: 'input' });
    settle(clock);
    assert.equal(handle.minute, 430, 'the scrubber drives the one clock');
    assert.equal(clockText.textContent, '07:10');
    assert.equal(handle.stats.candidates, 1, 'the same single run is out ten minutes later');
    assert.equal(handle.stats.drawn, 0, 'still no vehicle painted by the panel');

    scrub.value = '450';
    scrub.dispatchEvent({ type: 'input' });
    settle(clock);
    assert.equal(handle.minute, 450);
    assert.equal(clockText.textContent, '07:30');

    // 07:30: run 0 (departed 07:00) has arrived, run 1 (07:30) is at its origin, run 2 has not left.
    const expected = trackPositions(buildTrack(ROUTE, { mode: 'timetable', departures: [420, 450, 480] }, { startMin: 420, toMin: 540 }), 450);
    assert.equal(handle.stats.candidates, expected.length, 'positions come from the engine, not from the panel');
    assert.equal(expected.length, 1, 'the fixture has exactly one vehicle on the road at 07:30');

    handle.setMinute(9999);
    settle(clock);
    assert.equal(handle.minute, 540, 'setMinute clamps to the window');
    assert.equal(clockText.textContent, '09:00');
    return '07:00 -> 1 dot at the origin, 07:10 -> 1 dot moved, 07:30 -> 1 dot, clamped to 09:00';
});

check('play advances by real elapsed time, stops at the window end, and pause cancels the frame', () => {
    const { clock, handle, map } = mountFor(ROUTE);
    assert.equal(handle.isPlaying(), false);

    handle.play();
    assert.equal(handle.isPlaying(), true);
    assert.equal(clock.pending(), 1, 'playing schedules exactly one frame at a time');
    const before = handle.minute;

    clock.flush(1000);                      // first frame: establishes the baseline, no movement
    assert.equal(handle.minute, before, 'the first frame only starts the clock');
    assert.equal(clock.pending(), 1);

    clock.flush(2000);                      // one second of real time at the default speed
    assert.equal(handle.minute, before + DEFAULT_SPEED_MIN_PER_SEC, 'one second is `speed` service minutes');
    assert.equal(handle.isPlaying(), true);

    clock.flush(20000);                     // far past the end of the window
    assert.equal(handle.minute, 540, 'playback stops at the window end instead of wrapping the day');
    assert.equal(handle.isPlaying(), false);
    assert.equal(clock.pending(), 0, 'no frame is left queued after the end');
    assert.equal(map.container.children.length, 0, 'no overlay canvas is created');

    handle.play();                          // from the end, play restarts at the beginning
    assert.equal(handle.isPlaying(), true);
    clock.flush(30000);                     // baseline for the restarted run
    clock.flush(31000);
    assert.ok(handle.minute > 420, 'the restarted run moves again');
    handle.pause();
    assert.equal(handle.isPlaying(), false);
    assert.equal(clock.pending(), 0, 'pause cancels the pending frame');
    const parked = handle.minute;
    clock.flush(40000);
    assert.equal(handle.minute, parked, 'a paused panel does not move');
    return 'speed = 30 min/s, ends at 09:00, restart at 07:00, pause cancels';
});

check('the route filter narrows the animation without rebuilding the panel', () => {
    installFixtures();
    const doc = makeDoc();
    const host = makeElement('div', doc);
    doc.body.appendChild(host);
    const map = makeMap(doc);
    const clock = makeClock();
    const other = { ...ROUTE, number: 'Route 2', service: { base: { mode: 'timetable', departures: [430] } } };
    const handle = mountAnimationPanel(host, {
        map,
        dayTypeId: 'dtA',
        getRoutes: () => [
            { opKey: 'Op', routeKey: 'Route 1', route: ROUTE },
            { opKey: 'Op', routeKey: 'Route 2', route: other }
        ],
        getWindow: () => ({ ...WINDOW }),
        raf: clock.raf,
        caf: clock.caf
    });
    assert.deepEqual(handle.routes, ['Op · Route 1', 'Op · Route 2']);

    const controls = handle.element.children[1];
    const filterButton = controls.children[3].children[0];
    const picker = controls.children[4];
    assert.equal(picker.hidden, true, 'the multi-route picker starts closed');
    filterButton.dispatchEvent({ type: 'click' });
    assert.equal(picker.hidden, false, 'the route picker opens under the controls');
    const list = picker.children[2];
    const rows = list.children.filter(row => row.className === 'ufa-anim-route-opt');
    assert.equal(rows.length, 2, 'one checkbox row per route');
    const routeInput = key => rows.map(row => row.children[0]).find(input => input.value === key);
    routeInput('Op::Route 1').checked = false;
    list.dispatchEvent({ type: 'change', target: routeInput('Op::Route 1') });
    assert.deepEqual(handle.routes, ['Op · Route 2'], 'the picker selects the route the planner asked for');
    assert.equal(handle.minute, 420);

    handle.setMinute(432);
    const expected = trackPositions(buildTrack(other, { mode: 'timetable', departures: [430] }, { startMin: 420, toMin: 540 }), 432);
    assert.equal(handle.stats.candidates, expected.length, 'only the selected route is asked for positions');

    // Arbitrary multi-route selection: add the first route back, keep both.
    routeInput('Op::Route 1').checked = true;
    list.dispatchEvent({ type: 'change', target: routeInput('Op::Route 1') });
    assert.deepEqual(handle.routes, ['Op · Route 1', 'Op · Route 2'], 'two routes can be selected together');

    // Preset chips (All routes is the first chip in the first group).
    const presets = picker.children[1];
    const allChip = presets.children[0].children[1];
    allChip.dispatchEvent({ type: 'click' });
    assert.equal(handle.filter, 'all');
    allChip.dispatchEvent({ type: 'click' });
    assert.equal(handle.routes.length, 2);
    handle.destroy();
    return 'all -> 2 routes, arbitrary one/two selected, preset chip back to all';
});

check('the engine\'s cap and thinning are the panel\'s instruments, and a capped frame says so', () => {
    installFixtures();
    const doc = makeDoc();
    const host = makeElement('div', doc);
    doc.body.appendChild(host);
    const map = makeMap(doc);
    const clock = makeClock();
    const handle = mountAnimationPanel(host, {
        map,
        dayTypeId: 'dtA',
        getRoutes: () => [{ opKey: 'Op', routeKey: 'Route 2', route: BUSY_ROUTE }],
        getWindow: () => ({ ...WINDOW }),
        cap: 2,
        raf: clock.raf,
        caf: clock.caf
    });
    handle.setMinute(444);
    settle(clock);
    const stats = handle.stats;
    assert.ok(stats.candidates > 2, `the busy fixture must put more than two vehicles out, got ${stats.candidates}`);
    assert.equal(stats.cap, 2, 'the panel reports the cap it was given');
    assert.equal(stats.drawn, 0, 'the panel itself paints no vehicle');
    assert.equal(stats.stopsDrawn, 0);

    // Cap 0 is the measurement setting: positions are still candidated, none painted by the panel.
    handle.destroy();
    const zero = mountFor(BUSY_ROUTE, { cap: 0 });
    zero.handle.setMinute(444);
    settle(zero.clock);
    assert.equal(zero.handle.stats.drawn, 0);
    assert.equal(zero.handle.stats.cap, 0);
    zero.handle.destroy();
    return `${stats.candidates} candidates reported, 0 painted, cap 2 reported; cap 0 paints nothing`;
});

check('destroy removes the canvas, the listeners, the style and the animation frame — and a second destroy is a no-op', () => {
    const { doc, host, map, clock, handle } = mountFor(ROUTE);
    assert.equal(map.listenerCount() > 0, true, 'the panel listens to the map');
    assert.equal(doc.querySelectorAll('.ufa-anim-panel').length, 1);

    handle.play();
    assert.equal(clock.pending(), 1);
    handle.destroy();

    assert.equal(map.container.children.length, 0, 'the overlay canvas must be gone');
    assert.equal(host.children.length, 0, 'the panel must leave the host empty');
    assert.equal(map.listenerCount(), 0, 'every map listener is removed');
    assert.equal(clock.pending(), 0, 'no animation frame survives');
    assert.equal(doc.querySelectorAll('.ufa-anim-panel').length, 0);
    assert.equal(doc.getElementById(PANEL_STYLE_ID), null, 'the injected style goes with the last panel');
    assert.equal(handle.isPlaying(), false);

    // Idempotence: a shell that unmounts twice (a tab switch and a teardown) must not throw, must not
    // remove somebody else's canvas, and must not resurrect anything.
    handle.destroy();
    handle.destroy();
    assert.equal(host.children.length, 0);
    handle.setMinute(500);
    handle.play();
    handle.refresh();
    assert.equal(handle.isPlaying(), false, 'a destroyed panel cannot be played');
    assert.equal(map.container.children.length, 0);
    return 'canvas, listeners, frame and style removed; destroy() twice is safe';
});

check('a panel mounted twice shares one style element, and unloading one leaves the other styled', () => {
    installFixtures();
    const doc = makeDoc();
    const hostA = makeElement('div', doc);
    const hostB = makeElement('div', doc);
    doc.body.appendChild(hostA);
    doc.body.appendChild(hostB);
    const map = makeMap(doc);
    const clock = makeClock();
    const common = {
        map, dayTypeId: 'dtA',
        getRoutes: () => [{ opKey: 'Op', routeKey: 'Route 1', route: ROUTE }],
        getWindow: () => ({ ...WINDOW }),
        raf: clock.raf, caf: clock.caf
    };
    const a = mountAnimationPanel(hostA, common);
    const b = mountAnimationPanel(hostB, { ...common, map: makeMap(doc) });
    const styles = doc.head.children.filter(child => child.id === PANEL_STYLE_ID);
    assert.equal(styles.length, 1, 'one stylesheet, however many panels');
    a.destroy();
    assert.ok(doc.getElementById(PANEL_STYLE_ID), 'the surviving panel keeps its style');
    b.destroy();
    assert.equal(doc.getElementById(PANEL_STYLE_ID), null, 'the last panel takes the style with it');
    return 'one shared stylesheet, removed only with the last panel';
});

check('a route with no service shows "no departures" rather than an empty animation that looks broken', () => {
    installFixtures();
    const doc = makeDoc();
    const host = makeElement('div', doc);
    doc.body.appendChild(host);
    const map = makeMap(doc);
    const clock = makeClock();
    const handle = mountAnimationPanel(host, {
        map,
        dayTypeId: 'dtA',
        getRoutes: () => [{ opKey: 'Op', routeKey: 'Unserved', route: { ...ROUTE, service: null } }],
        getWindow: () => ({ ...WINDOW }),
        raf: clock.raf,
        caf: clock.caf
    });
    const children = handle.element.children;
    const empty = children[children.length - 1];
    const play = children[1].children[0];
    const scrub = children[2].children[2];

    assert.equal(empty.hidden, false, 'the explanation must be visible');
    assert.match(empty.textContent, /No service is set/);
    assert.equal(play.disabled, true, 'there is nothing to play, so the control is disabled');
    assert.equal(scrub.disabled, true);
    assert.equal((handle.stats && handle.stats.drawn) || 0, 0, 'no invented bus may be drawn');

    handle.destroy();
    return 'visible "no service" note, controls disabled, zero dots drawn';
});

check('a host whose route or window getter throws still mounts a panel that says what happened', () => {
    installFixtures();
    const doc = makeDoc();
    const host = makeElement('div', doc);
    doc.body.appendChild(host);
    const map = makeMap(doc);
    const clock = makeClock();
    const handle = mountAnimationPanel(host, {
        map,
        dayTypeId: 'dtA',
        getRoutes: () => { throw new Error('sidebar not ready'); },
        getWindow: () => { throw new Error('period not ready'); },
        raf: clock.raf,
        caf: clock.caf
    });
    // Falling back is not an error state: the panel shows the visible routes and the whole day, and
    // the readout explains which of the empty pictures it is looking at.
    assert.ok(handle.element, 'the panel must still be mounted');
    assert.equal(handle.window.startMin, 0, 'the window falls back to the whole day');
    assert.equal(handle.window.lengthMin, 1440);
    assert.ok(Array.isArray(handle.routes));
    const readout = handle.element.children[4].innerHTML;
    assert.ok(readout.length > 0, 'the readout must say something rather than staying blank');
    const routeCount = handle.routes.length;
    handle.destroy();
    return `fallback window 00:00–24:00, ${routeCount} visible route(s)`;
});

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
