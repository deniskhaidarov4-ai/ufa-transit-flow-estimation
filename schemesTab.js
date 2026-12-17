// schemesTab.js — the Schemes tab UI: Thermometer / Geographic / Topological

// (45°/90°) SVG schemes with route and stop-focused selection, an optional OSM tile

// background (stitched client-side, never a Leaflet screenshot), fonts,

// manual stop marks, pan/zoom preview and .svg/.png download.

//

// Session-only by design (see the plan, 2026-12-12): nothing here writes to

// `state`, so no schema bump and no saveState dirtying. The pure builders live

// in routeSchematic.js; this module is the impure adapter (state routes,

// profiles, places, tile fetching, canvas).

import { state } from './state.js';

import { buildRouteProfile } from './routeProfile.js';

import { getSegmentGeometry } from './api.js';

import { computePlaces } from './places.js';

import { normalizeRules, restStopsInForce } from './duties.js';

import { escapeHtml } from './utils.js';

const esc = escapeHtml;

import {

    buildThermometer, buildGeographic, buildMetro, legsForStop, osmTilePlan,

} from './routeSchematic.js';

import { workspaceToLoomGeoJSON, buildCanonicalStops } from './metroAdapter.js';

import { getMetroRouter } from './metroBackend.js';

import { getLayoutOptions } from './metroConfig.js';

import { renderMetro } from './metroView.js';



const FONTS = ['PT Sans', 'Golos Text', 'Manrope', 'Roboto', 'Segoe UI', 'Arial', 'Bahnschrift'];

const PALETTE = ['0d6efd', 'e03131', '2b8a3e', 'f08c00', '7048e8', '0ca678', 'd6336c', '1971c2', 'e8590c', '5f3dc4'];



const S = {

    mode: 'thermometer',

    thermoKey: null,

    selMode: 'routes',               // 'routes' (A) | 'stop' (B)

    checked: new Set(),              // Schemes-only checklist; starts empty on purpose

    colors: {},

    focalStopId: null,

    includeOpposite: false,

    firstNEnabled: false,

    firstN: 8,

    fontFamily: 'PT Sans',

    fontCustom: '',

    fontSize: 13,

    bold: false,

    labelRotation: 60,

    stripParen: false,

    collapse: true,

    sheetSize: 'A2',

    showBadges: { se: true, relief: true },

    showMarks: { ends: true, ticks: true, interchange: true },

    osm: false,

    osmEmbed: true,

    editMode: false,

    editedSvg: null,

    selectedStop: null,

    editedMarkers: {},

    manual: {},

    selectedNodeKey: null,

    undoStack: [],

    redoStack: [],


    osmCache: { key: null, dataUrl: null, failed: false },
    view: null,                      // {x,y,w,h} viewBox

    lastResult: null,

    lastEntries: null,

    metroGeojson: null,

    metroKey: null,

    metroPendingKey: null,

    metroLoading: false,

    metroError: null,

    metroRevision: 0,        // bumps when station groups change, so stale layouts are ignored

    metroShownKey: null,     // route key of the Metro layout currently on screen

    metroBusy: false,        // a Metro layout request is in flight

    showGroupCheck: false,   // station-group check panel (Metro mode)

    groupDraft: null,        // draft state for the Edit groups modal

    renderSeq: 0,

    mounted: false,

    lineSpacing: 100,          // line spacing in meters for metro view (0 = disabled)

    layoutOptions: getLayoutOptions(),

    routeOrder: [],             // ordered list of route keys for parallel segment stacking
};

// Load persisted line spacing from localStorage
try {
    const stored = localStorage.getItem('metroLineSpacing');
    if (stored !== null) {
        const v = Number(stored);
        if (Number.isFinite(v)) S.lineSpacing = Math.max(0, Math.min(300, v));
    }
} catch (e) {}

// Load persisted route order from localStorage
try {
    const stored = localStorage.getItem('metroRouteOrder');
    if (stored !== null) {
        const v = JSON.parse(stored);
        if (Array.isArray(v)) S.routeOrder = v;
    }
} catch (e) {}



function allRouteRows() {

    const rows = [];

    let idx = 0;

    for (const op of Object.keys(state.operators || {}).sort()) {

        const routes = state.operators[op].routes || {};

        for (const name of Object.keys(routes).sort()) {

            const route = routes[name];

            const key = `${op}||${name}`;

            rows.push({

                key, op, name, route,

                color: String(S.colors[key] || route.color || PALETTE[idx % PALETTE.length]).replace(/^#/, ''),

            });

            idx++;

        }

    }

    return rows;

}

function placeMap() {

    try {

        const map = {};

        for (const place of computePlaces() || []) {

            for (const id of place.memberStopIds || []) map[id] = place.id || place.name;

        }

        return map;

    } catch (e) {

        console.warn('[schemes] places unavailable:', e);

        return {};

    }

}

function buildEntry(row, ctx) {

    const route = row.route;

    const refs = (route.stopRefs || []).map((r) => {

        const stop = (state.stopDatabase || {})[String(r.id)] || {};

        return { id: String(r.id), isEndStop: !!r.isEndStop, isWaypoint: !!stop.isWaypoint };

    }).filter((r) => r.id);

    let links = [];

    try {

        links = buildRouteProfile(route).links.map((l) => ({

            fromStopId: l.fromStopId, toStopId: l.toStopId, km: l.km, minutes: l.minutes,

            geom: getSegmentGeometry(l.fromStopId, l.toStopId) || null,

        }));

    } catch (e) {

        console.warn('[schemes] route profile failed for', row.key, e);

    }

    if (!links.length && refs.length > 1) {

        links = refs.slice(1).map((r, i) => ({ fromStopId: refs[i].id, toStopId: r.id, km: null, minutes: null, geom: null }));

    }

    const relief = new Set();

    try {

        const rules = normalizeRules(state.dutyRules);

        const here = new Set(refs.map((r) => r.id));

        for (const id of rules.reliefStops || []) if (here.has(String(id))) relief.add(String(id));

    } catch (e) { /* default: none */ }

    let rests = new Set();

    try { rests = new Set(restStopsInForce(route, state.dutyRules, row.key).map(String)); } catch (e) { /* none */ }

    return {

        key: row.key, name: row.name, color: row.color, refs, links,

        startIds: new Set((route.startBoundaries || []).map(String)),

        endIds: new Set((route.endBoundaries || []).map(String)),

        reliefIds: relief, restIds: rests,

        slices: undefined,

    };

}

function buildCtx() {

    return { stopsById: state.stopDatabase || {}, placeOfStop: placeMap() };

}

// Reorder the lines in geojson edges based on the user's route order.
// Returns a new geojson with lines reordered; original is not modified.
function applyRouteOrderToGeojson(geojson, routeOrder) {

    if (!geojson || !Array.isArray(geojson.features) || !routeOrder || !routeOrder.length) return geojson;

    const orderIndex = new Map(routeOrder.map((k, i) => [String(k), i]));

    const sortLines = (lines) => {

        if (!Array.isArray(lines) || lines.length < 2) return lines;

        return [...lines].sort((a, b) => {

            const ai = orderIndex.has(String(a.id)) ? orderIndex.get(String(a.id)) : Infinity;

            const bi = orderIndex.has(String(b.id)) ? orderIndex.get(String(b.id)) : Infinity;

            if (ai !== bi) return ai - bi;

            // Fallback: keep original order for routes not in the list

            return 0;

        });

    };

    return {

        ...geojson,

        features: geojson.features.map((f) => {

            if (!f || !f.properties || !Array.isArray(f.properties.lines)) return f;

            return {

                ...f,

                properties: {

                    ...f.properties,

                    lines: sortLines(f.properties.lines),

                },

            };

        }),

    };

}

function populateRouteOrderList() {

    const container = document.getElementById('schemeRouteOrderList');

    if (!container) return;

    const checked = [...S.checked];

    // Initialize route order if empty or if routes changed

    if (S.routeOrder.length === 0 || !checked.every((k) => S.routeOrder.includes(k))) {

        S.routeOrder = [...checked];

    } else {

        // Remove unchecked routes from order

        S.routeOrder = S.routeOrder.filter((k) => checked.includes(k));

        // Add newly checked routes at the end

        for (const k of checked) {

            if (!S.routeOrder.includes(k)) S.routeOrder.push(k);

        }

    }

    // Build the list HTML

        const rows = S.routeOrder.map((key, idx) => {

        const route = findRouteByKey(key);

        const name = route ? route.name : key;

        const color = route ? route.color : '#0d6efd';

        return `<div style="display:flex; align-items:center; gap:6px; padding:2px 4px; border-bottom:1px solid #f0f0f0;" data-route-key="${esc(key)}" class="route-order-item">

            <span class="route-order-handle" style="cursor:grab; color:#adb5bd; font-size:14px; user-select:none;">☰</span>

            <span style="width:12px; height:12px; background:${esc(color)}; border-radius:2px; display:inline-block;"></span>

            <span style="flex:1; font-size:12px;">${esc(name)}</span>

        </div>`;

    }).join('');

    container.innerHTML = rows || '<div style="color:#6c757d; font-size:12px; padding:4px;">No routes selected.</div>';

    // Initialize drag-and-drop reordering via SortableJS

    if (window.Sortable && S.routeOrder.length > 0) {

        if (container._sortable) { try { container._sortable.destroy(); } catch (e) {} }

        container._sortable = new Sortable(container, {

            handle: '.route-order-handle',

            animation: 150,

            ghostClass: 'sortable-ghost',

            onEnd: function () {

                const items = container.querySelectorAll('.route-order-item');

                S.routeOrder = Array.from(items).map((el) => el.getAttribute('data-route-key'));

                try { localStorage.setItem('metroRouteOrder', JSON.stringify(S.routeOrder)); } catch (e) {}

                render();

            }

        });

    }

}

function findRouteByKey(key) {

    for (const op of Object.keys(state.operators || {}).sort()) {

        const routes = state.operators[op].routes || {};

        for (const name of Object.keys(routes).sort()) {

            const route = routes[name];

            const k = `${op}||${name}`;

            if (k === key) return { ...route, name, op };

        }

    }

    return null;

}

function effectiveFont() {

    return (S.fontCustom || '').trim() || S.fontFamily;

}

// ---------------------------------------------------------------------------

// Metro backend rendering helpers

// ---------------------------------------------------------------------------

function metroInputKey(entries) {

    // A stable key for caching the backend result (checked route keys).

    const checked = [...entries].sort((a, b) => a.key.localeCompare(b.key));

    const parts = checked.map((e) => `${e.key}:${e.color}`);

    return parts.join('|');

}

function metroRoutesKey() {

    return `${S.mode || ''}::` + [...S.checked].sort().map((k) => `${k}:${S.colors[k] || ''}`).join('|');

}

function metroCurrentKey() {

    return `${metroRoutesKey()}||rev:${S.metroRevision || 0}`;

}

function metroPrepareWorkspace() {

    const operators = {};

    const checkedKeys = [...S.checked].sort();

    // Collect stop ids from checked routes only.

    const checkedStopIds = new Set();

    for (const key of checkedKeys) {

        const sep = key.indexOf('||');

        if (sep < 0) continue;

        const opKey = key.slice(0, sep);

        const routeKey = key.slice(sep + 2);

        const route = (((state.operators || {})[opKey] || {}).routes || {})[routeKey];

        if (!route) continue;

        if (!operators[opKey]) operators[opKey] = { visible: true, routes: {} };

        operators[opKey].routes[routeKey] = {

            visible: true,

            color: String(S.colors[key] || route.color || '0d6efd').replace(/^#/, ''),

            stopRefs: (route.stopRefs || []).map((r) => (typeof r === 'string' ? { id: r } : { id: String(r.id), isEndStop: !!r.isEndStop })),

        };

        for (const ref of (route.stopRefs || [])) {

            checkedStopIds.add(typeof ref === 'string' ? ref : String(ref.id));

        }

    }

    const stopDbFiltered = { };

    if (state.stopDatabase) {

        for (const [id, s] of Object.entries(state.stopDatabase)) {

            if (!s) continue;

            if (checkedStopIds.has(id)) {

                stopDbFiltered[id] = s;

            }

        }

    }

    return {

        stopDatabase: stopDbFiltered || {},

        operators,

        segmentCache: state.segmentCache,

        segmentOverrides: state.segmentOverrides,

        stationGroups: state.stationGroups,

        unmergedStops: state.unmergedStops,

    };

}

function applyLineSpacing(raw) {

    const v = Number(raw);

    S.lineSpacing = Number.isFinite(v) ? Math.max(0, Math.min(300, v)) : 100;

    const valEl = document.getElementById('schemeLineSpacingVal');

    if (valEl) valEl.textContent = S.lineSpacing === 0 ? 'Off' : S.lineSpacing + ' m';

    try { localStorage.setItem('metroLineSpacing', String(S.lineSpacing)); } catch (e) {}

    // Spacing is applied when the SVG is drawn, so a redraw is enough.

    render();

}

let layoutOptionsTimer = null;

function updateLayoutOption(id, rawValue, normalizeInput) {

    const spec = id === 'schemeMaxAggrDist'

        ? { key: 'maxAggrDist', min: 0, max: 1000 }

        : { key: 'geoPen', min: 0, max: 100 };

    if (rawValue === '' && !normalizeInput) return;

    const num = Number(rawValue);

    const value = Number.isFinite(num)

        ? Math.max(spec.min, Math.min(spec.max, num))

        : S.layoutOptions[spec.key];

    S.layoutOptions[spec.key] = value;

    const valId = id === 'schemeMaxAggrDist' ? 'schemeMaxAggrDistVal' : 'schemeGeoPenVal';

    const valEl = document.getElementById(valId);

    if (valEl) valEl.textContent = String(value);

    if (normalizeInput) {

        const el = document.getElementById(id);

        if (el) el.value = String(value);

    }

    try { localStorage.setItem('metroLayoutOptions', JSON.stringify(S.layoutOptions)); } catch (e) {}

    clearTimeout(layoutOptionsTimer);

    layoutOptionsTimer = setTimeout(() => {

        layoutOptionsTimer = null;

        S.metroRevision = (S.metroRevision || 0) + 1;

        S.metroPendingKey = null;

        S.metroError = null;

        render();

    }, 300);

}

async function ensureMetroLayout() {

    if (S.mode !== 'metro' || S.selMode !== 'routes' || !S.checked.size) return false;

    const key = metroCurrentKey();

    if (S.metroPendingKey === key) return false;

    if (S.metroKey === key && S.metroGeojson) return false;

    if (S.metroKey === key && S.metroError) return false;

    S.metroPendingKey = key;

    S.metroLoading = true;

    const seq = S.renderSeq;

    try {

        const ws = metroPrepareWorkspace();

        const result = await getMetroRouter().getMetroLayout(ws, { force: true, options: { layout: 'octilinear', ...S.layoutOptions } });

        if (metroCurrentKey() !== key) return false;

        if (S.mode !== 'metro') return false;

        S.metroGeojson = result.geojson

        S.metroKey = key;

        S.metroError = null;

        S.metroLoading = false;

        S.metroPendingKey = null;

        render();

        return true;

    } catch (e) {

        if (metroCurrentKey() !== key) return false;

        S.metroKey = key;

        S.metroGeojson = null;

        S.metroError = e;

        S.metroLoading = false;

        S.metroPendingKey = null;

        render();

        return true;

    }

}

function render() {

    const seq = ++S.renderSeq;

    const { result, entries } = buildCurrent({ withBg: true });

    S.lastResult = result;

    S.lastEntries = entries;

    const host = document.getElementById('schemePreview');

    if (!host) return;

    if (!result) {

        host.innerHTML = '<div class="scheme-note" style="padding:16px;">Select a route (thermometer) or check routes / pick a focal stop to build a scheme.</div>';

        S.view = null;

        renderRouteChecklists();

        renderGroupCheck();

        renderStopList();

        return;

    }

    // Metro backend path (routes mode only; stop mode + Geographic unchanged).

    if (S.mode === 'metro' && S.selMode === 'routes') {

        const curKey = metroCurrentKey();

        const routesKey = metroRoutesKey();

        if (S.metroGeojson && S.metroKey === curKey) {

            // Apply route order to geojson edges before rendering

            const orderedGeojson = applyRouteOrderToGeojson(S.metroGeojson, S.routeOrder);

            const renderResult = renderMetro(host, orderedGeojson, {

                fontFamily: effectiveFont(), fontSize: S.fontSize, bold: S.bold,

                labelRotation: S.labelRotation, manual: S.manual, sheetSize: S.sheetSize,

                showMarks: S.showMarks, lineSpacing: S.lineSpacing,
                maxAggrDist: S.layoutOptions.maxAggrDist, geoPen: S.layoutOptions.geoPen,

            });

            if (renderResult) {

                S.metroShownKey = routesKey;

                S.view = { x: 0, y: 0, w: renderResult.width, h: renderResult.height };

                S._viewMode = S.mode;

                applyView();

            }

            if (S.metroError) setStatus('');

            if (S.metroBusy) { S.metroBusy = false; setStatus(''); }

            renderRouteChecklists();

            renderStopList();

            applyEditedMarkers();

            return;

        }

        if (S.metroError && S.metroKey === curKey) {

            S.metroBusy = false;

            setStatus(`Metro layout failed (${S.metroError.code || S.metroError.message || 'error'}). Showing the simple local layout.`, true);

        } else if (entries.length) {

            if (S.metroGeojson && S.metroShownKey === routesKey) {

                // Same route selection is already drawn: keep it visible while the new layout builds.

                S.metroBusy = true;

                setStatus('Rebuilding Metro scheme\u2026');

                showMetroBusy(host, 'Rebuilding Metro scheme\u2026');

                void ensureMetroLayout();

                renderRouteChecklists();

                renderStopList();

                applyEditedMarkers();

                return;

            }

            S.metroBusy = true;

            setStatus('Building Metro layout\u2026');

            void ensureMetroLayout();

        }

        // fall through to local buildMetro while loading / on fatal error

    }



    const hadView = S.view && S.mode === S._viewMode;

    host.innerHTML = result.svg;

    if (S.mode === 'metro' && S.selMode === 'routes' && S.metroBusy) {

        showMetroBusy(host, 'Building Metro layout\u2026');

    }

    if (!hadView || !S.view) {

        S.view = { x: 0, y: 0, w: result.bounds.width, h: result.bounds.height };

        S._viewMode = S.mode;

    }

    S.view.w = Math.min(S.view.w, result.bounds.width * 1.2);

    applyView();

    renderRouteChecklists();

    renderGroupCheck();

    renderStopList();

    // Populate route order list for metro mode
    if (S.mode === 'metro' && S.selMode === 'routes') populateRouteOrderList();

    applyEditedMarkers();

    if (S.mode === 'geographic' && S.osm && result.boundsLatLon && (result.dataRect || result.plotRect)) {

        ensureOsm(result.boundsLatLon, result.dataRect || result.plotRect, seq);

    }

}

async function ensureOsm(bounds, plotRect, seq) {

    const validBg = S.osmCache.dataUrl && !S.osmCache.failed;

    const key = `${bounds.north.toFixed(4)},${bounds.south.toFixed(4)},${bounds.west.toFixed(4)},${bounds.east.toFixed(4)},${Math.round(plotRect.x)},${Math.round(plotRect.y)},${Math.round(plotRect.width)}x${Math.round(plotRect.height)}`;

    const note = document.getElementById('schemeOsmNote');

    if (S.osmCache.key === key && validBg) return;

    if (S.osmCache.key === key && S.osmCache.failed) {

        if (note) note.textContent = 'OSM background unavailable (offline or blocked) — showing vector only.';

        return;

    }

    const plan = osmTilePlan(bounds, Math.round(plotRect.width * 1.5), Math.round(plotRect.height * 1.5));

    if (!plan) return;

    if (note) note.textContent = `Loading OSM background (zoom ${plan.zoom}, ${plan.tiles.length} tiles)…`;

    try {

        const canvas = document.createElement('canvas');

        canvas.width = plan.canvasW;

        canvas.height = plan.canvasH;

        const g = canvas.getContext('2d');

        if (!g) throw new Error('no 2d context');

        g.fillStyle = '#f8f9fa';

        g.fillRect(0, 0, canvas.width, canvas.height);

        await Promise.all(plan.tiles.map((t) => new Promise((resolve, reject) => {

            const img = new Image();

            img.crossOrigin = 'anonymous';

            img.onload = () => { g.drawImage(img, t.destX, t.destY); resolve(); };

            img.onerror = () => reject(new Error(`tile ${t.x}/${t.y} failed`));

            img.src = t.url;

        })));

        const dataUrl = canvas.toDataURL('image/png');

        if (seq !== S.renderSeq) return;

        S.osmCache = { key, dataUrl, failed: false };

        if (note) note.textContent = 'OSM background loaded (© OpenStreetMap contributors).';

        render();

    } catch (e) {

        if (seq !== S.renderSeq) return;

        S.osmCache = { key, dataUrl: null, failed: true };

        if (note) note.textContent = 'OSM background unavailable (offline or blocked) — showing vector only.';

        console.warn('[schemes] OSM stitch failed:', e);

    }

}

function autoSelectFromStop() {

    if (!S.focalStopId) return;

    const ctx = buildCtx();

    const all = allRouteRows().map((r) => buildEntry(r, ctx));

    const legs = legsForStop(all, S.focalStopId, ctx, {

        includeOpposite: S.includeOpposite,

        firstN: S.firstNEnabled ? S.firstN : null,

    });

    S.checked = new Set(legs.map((x) => x.entry.key));

}

function syncVisibility() {

    const mode = S.mode;

    const show = (id, on, flex = true) => {

        const el = document.getElementById(id);

        if (el) el.style.display = on ? (flex ? 'flex' : '') : 'none';

    };

    const mSel = document.getElementById('schemeModeSel');

    if (mSel) mSel.value = mode;

    show('schemeThermoRow', mode === 'thermometer', false);

    show('schemeGeoRow', mode !== 'thermometer', true);

    show('schemeRoutesBox', S.selMode === 'routes', false);

    show('schemeStopBox', S.selMode === 'stop', true);

    show('schemeOsmRow', mode === 'geographic', false);

    show('schemeGroupRow', mode === 'metro', false);

    show('schemeEditGroupRow', mode === 'metro', false);

    show('schemeSheetRow', mode === 'geographic' || mode === 'metro', false);

    show('schemeLineSpacingRow', mode === 'metro', false);

    show('schemeRouteOrderRow', mode === 'metro', false);

    show('schemeLayoutOptionsRow', mode === 'metro', false);

    const selMode = document.getElementById('schemeSelModeSel');

    if (selMode) selMode.value = S.selMode;

    const osmT = document.getElementById('schemeOsmToggle');

    if (osmT) osmT.checked = S.osm;

    const sheetSel = document.getElementById('schemeSheetSel');

    if (sheetSel) sheetSel.value = S.sheetSize;

    const collapseT = document.getElementById('schemeCollapse');

    if (collapseT) collapseT.checked = S.collapse;

    const osmE = document.getElementById('schemeOsmEmbed');

    if (osmE) osmE.checked = S.osmEmbed;

    show('schemeParenRow', mode !== 'metro', false);

    if (S.editMode) setupEditMode();

}

function downloadBlob(blob, filename) {

    const url = URL.createObjectURL(blob);

    // Chrome blocks a second anchor download from the same page. A hidden

    // same-origin iframe with sandbox="allow-downloads" keeps each download

    // separate, so repeated clicks keep working.

    let frame = null;

    try {

        frame = document.createElement('iframe');

        frame.style.display = 'none';

        frame.setAttribute('sandbox', 'allow-downloads allow-same-origin');

        frame.src = 'about:blank';

        document.body.appendChild(frame);

        const doc = frame.contentDocument;

        if (doc && doc.body) {

            const a = doc.createElement('a');

            a.href = url;

            a.download = filename;

            doc.body.appendChild(a);

            a.click();

            setTimeout(() => { try { frame.remove(); } catch (e) { /* noop */ } URL.revokeObjectURL(url); }, 2000);

            return;

        }

    } catch (e) { /* fall back below */ }

    if (frame) frame.remove();

    const a = document.createElement('a');

    a.href = url;

    a.download = filename;

    a.style.display = 'none';

    document.body.appendChild(a);

    a.click();

    a.remove();

    setTimeout(() => URL.revokeObjectURL(url), 2000);

}

async function pickSaveTarget(filename, mime, exts) {

    if (typeof window === 'undefined' || typeof window.showSaveFilePicker !== 'function') return null;

    try {

        return await window.showSaveFilePicker({

            suggestedName: filename,

            types: [{ description: `${exts[0].slice(1).toUpperCase()} file`, accept: { [mime]: exts } }],

        });

    } catch (e) {

        if (e && e.name === 'AbortError') return 'aborted';

        // No user gesture or the picker is blocked: use a browser download.

        return null;

    }

}

async function writeSavedFile(target, blob, filename) {

    if (target === 'aborted') return false;

    if (target && typeof target.createWritable === 'function') {

        const w = await target.createWritable();

        await w.write(blob);

        await w.close();

        return true;

    }

    downloadBlob(blob, filename);

    return true;

}

function slug() {

    const d = new Date().toISOString().slice(0, 10);

    return `scheme-${S.mode}-${d}`;

}

function metroSvgExport() {

    const out = renderMetro(document.createElement('div'), S.metroGeojson, {

        fontFamily: effectiveFont(), fontSize: S.fontSize, bold: S.bold,

        labelRotation: S.labelRotation, manual: S.manual, sheetSize: S.sheetSize,

        showMarks: S.showMarks, lineSpacing: S.lineSpacing,
        maxAggrDist: S.layoutOptions.maxAggrDist, geoPen: S.layoutOptions.geoPen,

    });

    if (!out || !out.svg) return null;

    const svg = out.svg.cloneNode(true);

    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    svg.setAttribute('width', String(out.width));

    svg.setAttribute('height', String(out.height));

    const markup = new XMLSerializer().serializeToString(svg);

    return { markup, width: out.width, height: out.height };

}

async function downloadSvg() {

    setStatus('Preparing SVG…');

    let text;

    // If we have a Metro geojson, render it with renderMetro; otherwise fall back to buildCurrent

    if (S.mode === 'metro' && S.metroGeojson) {

        const out = metroSvgExport();

        if (!out) { setStatus('Nothing to download — no Metro stops to draw.', true); return; }

        text = `<?xml version="1.0" encoding="UTF-8"?>\n${out.markup}`;

    } else {

        const { result } = buildCurrent({ withBg: !(S.mode === 'geographic' && S.osm && !S.osmEmbed) });

        if (!result) { setStatus('Nothing to download — build a scheme first.', true); return; }

        text = `<?xml version="1.0" encoding="UTF-8"?>\n${result.svg}`;

    }

    const filename = `${slug()}.svg`;

    // Ask the save dialog before any await, while the click still counts as a user gesture.

    const target = await pickSaveTarget(filename, 'image/svg+xml', ['.svg']);

    if (target === 'aborted') { setStatus(''); return; }

    try {

        const blob = new Blob([text], { type: 'image/svg+xml;charset=utf-8' });

        const ok = await writeSavedFile(target, blob, filename);

        setStatus(ok ? 'SVG downloaded.' : '');

    } catch (e) {

        console.error('[schemes] SVG export failed:', e);

        setStatus(`SVG export failed: ${e.message}`, true);

    }

}

function svgToPngBlob(svgText, width, height) {

    return new Promise((resolve, reject) => {

        const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));

        const img = new Image();

        img.onload = () => {

            try {

                const scale = 2;

                const canvas = document.createElement('canvas');

                canvas.width = Math.max(1, Math.round(width * scale));

                canvas.height = Math.max(1, Math.round(height * scale));

                const g = canvas.getContext('2d');

                g.fillStyle = '#ffffff';

                g.fillRect(0, 0, canvas.width, canvas.height);

                g.drawImage(img, 0, 0, canvas.width, canvas.height);

                URL.revokeObjectURL(url);

                canvas.toBlob((blob) => {

                    if (blob) resolve(blob);

                    else reject(new Error('PNG blob is empty'));

                }, 'image/png');

            } catch (e) {

                URL.revokeObjectURL(url);

                reject(e);

            }

        };

        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the SVG could not be rasterised')); };

        img.src = url;

    });

}

async function downloadPng() {

    setStatus('Preparing PNG…');

    let svgText, width, height;

    // If we have a Metro geojson, render it with renderMetro; otherwise fall back to buildCurrent

    if (S.mode === 'metro' && S.metroGeojson) {

        const out = metroSvgExport();

        if (!out) { setStatus('Nothing to download — no Metro stops to draw.', true); return; }

        svgText = `<?xml version="1.0" encoding="UTF-8"?>\n${out.markup}`;

        width = out.width;

        height = out.height;

    } else {

        const { result } = buildCurrent({ withBg: true });

        if (!result) { setStatus('Nothing to download — build a scheme first.', true); return; }

        svgText = `<?xml version="1.0" encoding="UTF-8"?>\n${result.svg}`;

        width = result.bounds.width;

        height = result.bounds.height;

    }

    const filename = `${slug()}.png`;

    // Ask the save dialog before the async rasterise, while the click is a user gesture.

    const target = await pickSaveTarget(filename, 'image/png', ['.png']);

    if (target === 'aborted') { setStatus(''); return; }

    try {

        const blob = await svgToPngBlob(svgText, width, height);

        const ok = await writeSavedFile(target, blob, filename);

        setStatus(ok ? 'PNG downloaded.' : '');

    } catch (e) {

        console.error('[schemes] PNG export failed:', e);

        setStatus(`PNG export failed: ${e.message}`, true);

    }

}

function toggleManual(key, patch) {

    const cur = { ...(S.manual[key] || {}) };

    S.manual[key] = { ...cur, ...patch };

    const m = S.manual[key];

    const empty = !m.tag && (!m.side || m.side === 'auto') && m.rotation == null && !m.hiddenLabel && !m.highlight;

    if (empty) delete S.manual[key];

}

function wireEvents() {

    const controls = document.getElementById('schemeControls');

    const preview = document.getElementById('schemePreview');

    const stopList = document.getElementById('schemeStopList');

    controls?.addEventListener('change', (e) => {

        const t = e.target;

        if (t.id === 'schemeModeSel') {

            S.mode = t.value;

            S.view = null; S._viewMode = null;

            // Reset metro layout cache so a mode switch fetches the right backend layout.

            S.metroGeojson = null;

            S.metroKey = null;

            S.metroError = null;

            S.metroPendingKey = null;

            S.metroBusy = false;

            S.metroLoading = false;

            syncVisibility(); render();

        } else if (t.id === 'schemeThermoSel') {

            S.thermoKey = t.value; S.view = null; render();

        } else if (t.id === 'schemeCollapse') {

            S.collapse = t.checked; S.view = null; render();

        } else if (t.id === 'schemeSelModeSel') {

            S.selMode = t.value;

            if (S.selMode === 'stop' && S.focalStopId) autoSelectFromStop();

            syncVisibility(); render();

        } else if (t.id === 'schemeStopSel') {

            S.focalStopId = t.value || null;

            S.selectedNodeKey = null;

            autoSelectFromStop();

            S.view = null;

            render();

        } else if (t.id === 'schemeIncludeOpp') {

            S.includeOpposite = t.checked;

            autoSelectFromStop(); S.view = null; render();

        } else if (t.id === 'schemeFirstNToggle') {

            S.firstNEnabled = t.checked;

            autoSelectFromStop(); S.view = null; render();

        } else if (t.id === 'schemeFontSel') {

            S.fontFamily = t.value; render();

        } else if (t.id === 'schemeBold') {

            S.bold = t.checked; render();

        } else if (t.id === 'schemeStripParen') {

            S.stripParen = t.checked; render();

        } else if (t.id === 'schemeBadgeSE') {

            S.showBadges.se = t.checked; render();

        } else if (t.id === 'schemeBadgeRelief') {

            S.showBadges.relief = t.checked; render();

        } else if (t.id === 'schemeMarkEnds') {

            S.showMarks.ends = t.checked; render();

        } else if (t.id === 'schemeMarkTicks') {

            S.showMarks.ticks = t.checked; render();

        } else if (t.id === 'schemeMarkInterchange') {

            S.showMarks.interchange = t.checked; render();

        } else if (t.id === 'schemeSheetSel') {

            S.sheetSize = t.value; S.view = null; render();

        } else if (t.id === 'schemeLineSpacing') {

            applyLineSpacing(t.value);

        } else if (t.id === 'schemeMaxAggrDist' || t.id === 'schemeGeoPen') {

            updateLayoutOption(t.id, t.value, true);

        } else if (t.id === 'schemeOsmToggle') {

            S.osm = t.checked;

            if (!S.osm) { render(); }

            else { S.osmCache = { key: null, dataUrl: null, failed: false }; render(); }

        } else if (t.id === 'schemeGroupCheckToggle') {

            S.showGroupCheck = !!t.checked;

            render();

        } else if (t.id === 'schemeOsmEmbed') {

            S.osmEmbed = t.checked;

        } else if (t.dataset?.schemeRoute) {

            if (t.checked) S.checked.add(t.dataset.schemeRoute); else S.checked.delete(t.dataset.schemeRoute);

            S.view = null; render();

        } else if (t.dataset?.schemeColor) {

            S.colors[t.dataset.schemeColor] = t.value.replace(/^#/, ''); render();

        } else if (t.id === 'schemeDownloadSvg') {

            downloadSvg();

        } else if (t.id === 'schemeDownloadPng') {

            downloadPng();

        }

    });

    controls?.addEventListener('input', (e) => {

        const t = e.target;

        if (t.id === 'schemeRouteFilter') renderRouteChecklists();

        else if (t.id === 'schemeStopFilter') renderStopOptions();

        else if (t.id === 'schemeFontCustom') { S.fontCustom = t.value; render();         } else if (t.id === 'schemeFontSize') {

            S.fontSize = Number(t.value) || 13;

            const v = document.getElementById('schemeFontSizeVal');

            if (v) v.textContent = String(S.fontSize);

            render();

        } else if (t.id === 'schemeLineSpacing') {

            applyLineSpacing(t.value);

        } else if (t.id === 'schemeMaxAggrDist' || t.id === 'schemeGeoPen') {

            updateLayoutOption(t.id, t.value, false);

        }         else if (t.id === 'schemeLabelRotation') {

            S.labelRotation = Number(t.value) || 0;

            const v = document.getElementById('schemeLabelRotationVal');

            if (v) v.textContent = `${S.labelRotation}°`;

            render();

        }

        else if (t.id === 'editGroupNewFilter') {

            collectGroupDraft();

            renderEditGroupList();

            const f = document.getElementById('editGroupNewFilter');

            if (f) { f.focus(); try { f.setSelectionRange(f.value.length, f.value.length); } catch (e) { /* noop */ } }

        }

        else if (t.id === 'schemeFirstN') {

            S.firstN = Number(t.value) || 8;

            const v = document.getElementById('schemeFirstNVal');

            if (v) v.textContent = String(S.firstN);

            if (S.firstNEnabled) { autoSelectFromStop(); S.view = null; render(); }

        } else if (t.dataset?.schemeColor) {

            S.colors[t.dataset.schemeColor] = t.value.replace(/^#/, '');

        }

    });

    controls?.addEventListener('click', (e) => {

        const t = e.target;

        if (t.id === 'schemeSelectAll') {

            for (const r of allRouteRows()) S.checked.add(r.key);

            S.view = null; render();

        } else if (t.id === 'schemeClear') {

            S.checked.clear(); S.view = null; render();

        } else if (t.id === 'schemeDownloadSvg') downloadSvg();

        else if (t.id === 'schemeDownloadPng') downloadPng();

        else if (t.id === 'editModeBtn') {

            S.editMode = !S.editMode;

            if (S.editMode) {

                setStatus('Edit mode enabled — stops can be selected and modified');

                setupEditMode();

            } else {

                setStatus('Edit mode disabled');

                S.selectedStop = null;

            }

            const btn = document.getElementById('editModeBtn');

            if (btn) {

                btn.textContent = S.editMode ? 'Exit Edit Mode' : 'Enter Edit Mode';

                btn.style.background = S.editMode ? '#ffc107' : '#e2e6ea';

            }

            saveEditedState();

            // Initialize undo/redo stacks when entering edit mode

            if (S.editMode) {

                S.undoStack = [];

                S.redoStack = [];

            }

        }

        // Subview navigation: Build / Edit

        else if (t.classList?.contains('subview-btn')) {

            const subview = t.dataset.subview;

            if (subview === 'edit' && !S.editMode) {

                S.editMode = true;

                setStatus('Edit mode enabled — stops can be selected and modified');

                setupEditMode();

            } else if (subview === 'build' && S.editMode) {

                S.editMode = false;

                setStatus('Edit mode disabled');

                S.selectedStop = null;

            }

            render();

            return;

        }

        // Undo scheme edit changes

        else if (t.id === 'schemeUndoBtn') {

            if (!S.undoStack.length) return;

            // Save current state to redo stack

            S.redoStack.push({

                editedMarkers: JSON.parse(JSON.stringify(S.editedMarkers)),

                selectedStop: S.selectedStop,

                editMode: S.editMode,

            });

            // Apply undo: pop last state from undo stack

            const prev = S.undoStack.pop();

            S.editedMarkers = prev.editedMarkers || {};

            S.selectedStop = prev.selectedStop || null;

            S.editMode = prev.editMode || false;

            render();

            return;

        }

        // Redo scheme edit changes

        else if (t.id === 'schemeRedoBtn') {

            if (!S.redoStack.length) return;

            // Save current state to undo stack

            S.undoStack.push({

                editedMarkers: JSON.parse(JSON.stringify(S.editedMarkers)),

                selectedStop: S.selectedStop,

                editMode: S.editMode,

            });

            // Apply redo: pop last state from redo stack

            const next = S.redoStack.pop();

            S.editedMarkers = next.editedMarkers || {};

            S.selectedStop = next.selectedStop || null;

            S.editMode = next.editMode || false;

            render();

            return;

        }

        // Route order reordering is handled via SortableJS drag-and-drop
        // (up/down buttons removed; see populateRouteOrderList).

        else if (t.closest?.('#schemeEditGroupsBtn')) {

            const modal = document.getElementById('schemeEditGroupModal');

            if (modal) {

                S.groupDraft = null;

                modal.style.display = 'block';

                renderEditGroupList();

            }

        } else if (t.closest?.('[data-cancel-edit-group]')) {

            const modal = document.getElementById('schemeEditGroupModal');

            if (modal) modal.style.display = 'none';

            S.groupDraft = null;

        } else if (t.closest?.('[data-save-edit-group]')) {

            saveEditGroups();

        } else if (t.closest?.('[data-create-edit-group]')) {

            createEditGroup();

        } else if (t.closest?.('[data-remove-edit-group]')) {

            removeEditGroup(t.closest('[data-remove-edit-group]').dataset.removeEditGroup);

        } else if (t.closest?.('[data-ungroup-auto]')) {

            ungroupAutoGroup(t.closest('[data-ungroup-auto]').dataset.ungroupAuto);

        }

    });

    stopList?.addEventListener('change', (e) => {

        const t = e.target;

        if (t.id === 'schemeHideAll') {

            const want = !!t.checked;

            const nodes = (S.lastResult && S.lastResult.nodes) || [];

            for (const n of nodes) {

                const cur = { ...(S.manual[n.key] || {}) };

                S.manual[n.key] = { ...cur, hiddenLabel: want };

                if (!want && !cur.tag && (!cur.side || cur.side === 'auto') && cur.rotation == null && !cur.highlight) {

                    delete S.manual[n.key];

                }

            }

            render();

            return;

        }

        const key = t.dataset?.nodeKey;

        if (!key) return;

        const kind = t.dataset.manual;

        if (kind === 'highlight') toggleManual(key, { highlight: !!t.checked });

        else if (kind === 'side') toggleManual(key, { side: t.value });

        else if (kind === 'rotation') toggleManual(key, { rotation: t.value === 'auto' ? null : Number(t.value) });

        else if (kind === 'hiddenLabel') toggleManual(key, { hiddenLabel: !!t.checked });

        render();

    });

    stopList?.addEventListener('input', (e) => {

        const t = e.target;

        if (t.dataset?.manual === 'tag' && t.dataset.nodeKey) {

            const key = t.dataset.nodeKey;

            const caret = t.selectionStart;

            toggleManual(key, { tag: t.value.trim() });

            render();

            const again = document.querySelector(`#schemeStopList input[data-manual="tag"][data-node-key="${CSS.escape(key)}"]`);

            if (again) {

                again.focus();

                try { again.setSelectionRange(caret, caret); } catch (e) { /* noop */ }

            }

        }

    });

    stopList?.addEventListener('click', (e) => {

        const t = e.target;

        if (t.dataset?.manual === 'clear' && t.dataset.nodeKey) {

            delete S.manual[t.dataset.nodeKey];

            if (S.selectedNodeKey === t.dataset.nodeKey) S.selectedNodeKey = null;

            render();

            return;

        }

        const row = t.closest?.('[data-stop-row]');

        if (row && !t.dataset?.manual) {

            S.selectedNodeKey = row.dataset.stopRow;

            renderStopList();

        }

    });

    if (preview) {

        let drag = null;
        let stopDrag = null;
        let selectedAnchorId = null;
        let anchorDelta = { x: 0, y: 0 };
        function markerCenter(el) {

            // Returns {x,y} in SVG coords for a stop marker element.

            if (!el) return null;

            if (el.classList && el.classList.contains('metro-stop')) {

                const m = (el.getAttribute('transform') || '').match(/translate\(([-\d.]+)[ ,]+([\-\d.]+)\)/);

                return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 };

            }

            // schematic: read first shape (original coords; positions are absolute in the SVG)

            let cx = 0, cy = 0, found = false;

            const circle = el.querySelector('circle');

            if (circle && circle.getAttribute('cx') != null) { cx = Number(circle.getAttribute('cx')); cy = Number(circle.getAttribute('cy')); found = true; }

            if (!found) {

                const rect = el.querySelector('rect:not(.shared-station-pill)');

                if (rect) { cx = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width'))/2; cy = Number(rect.getAttribute('y')) + Number(rect.getAttribute('height'))/2; found = true; }

            }

            if (!found) {

                const poly = el.querySelector('polygon');

                if (poly) {

                    const pts = (poly.getAttribute('points') || '').trim().split(/\s+/).map((p) => p.split(',').map(Number));

                    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);

                    cx = xs.reduce((a,b)=>a+b,0)/xs.length; cy = ys.reduce((a,b)=>a+b,0)/ys.length; found = true;

                }

            }

            // Account for the group's translate transform (edited deltas live here), so this

            // returns the RENDERED center, matching the metro branch above.

            const gm = (el.getAttribute('transform') || '').match(/translate\(([-\d.]+)[ ,]+([\-\d.]+)\)/);

            if (gm) { cx += Number(gm[1]); cy += Number(gm[2]); }

            return { x: cx, y: cy };

        }

        function allMarkerCenters() {

            const out = [];

            document.querySelectorAll('#schemePreview g.scheme-stop, #schemePreview g.metro-stop').forEach((el) => {

                const id = el.getAttribute('data-node-key') || el.getAttribute('data-stop-id');

                const c = markerCenter(el);

                const m = (S.editedMarkers || {})[id] || {};

                const dx = Number(m.dx) || 0, dy = Number(m.dy) || 0;

                out.push({ id, el, base: { x: c.x - dx, y: c.y - dy } });

            });

            return out;

        }

        preview.addEventListener('pointerdown', (e) => {

            if (S.editMode) {

                const el = e.target.closest?.('[data-node-key], [data-stop-id]');

                const id = el?.getAttribute('data-node-key') || el?.getAttribute('data-stop-id');

                if (id && el && el.classList && (el.classList.contains('scheme-stop') || el.classList.contains('metro-stop'))) {

                    // Ctrl+click: toggle or reassign anchor stop

                    if (e.ctrlKey) {

                        // Clicking the same anchor clears it

                        if (selectedAnchorId === id) {

                            selectedAnchorId = null;
                            render();
                            return;

                        }

                        // Reassign anchor to the new stop

                        selectedAnchorId = id;

                        render();

                        return;

                    }

                    const centers = allMarkerCenters();

                    const dragged = centers.find((c) => c.id === id);

                    const centroid = centers.length ? {

                        x: centers.reduce((a,c) => a + c.base.x, 0) / centers.length,

                        y: centers.reduce((a,c) => a + c.base.y, 0) / centers.length,

                    } : { x: 0, y: 0 };

                    const prev = (S.editedMarkers || {})[id] || {};

                    stopDrag = {

                        id, el, moved: false, startX: e.clientX, startY: e.clientY,

                        view: S.view ? { ...S.view } : null,

                        prevDx: Number(prev.dx) || 0, prevDy: Number(prev.dy) || 0,

                        base: dragged ? dragged.base : (() => {
                            const c = markerCenter(el);
                            const m = (S.editedMarkers || {})[id] || {};
                            return { x: c.x - (Number(m.dx) || 0), y: c.y - (Number(m.dy) || 0) };
                        })(),

                        centroid,

                    };

                    try { preview.setPointerCapture?.(e.pointerId); } catch (e) { /* synthetic / unavailable */ }

                    e.preventDefault(); e.stopPropagation();

                    return;

                }

            }

            drag = { x: e.clientX, y: e.clientY, moved: false, view: S.view ? { ...S.view } : null };

            try { preview.setPointerCapture?.(e.pointerId); } catch (e) { /* synthetic / unavailable */ }

        });

        preview.addEventListener('pointermove', (e) => {

            // If an anchor stop is active: dragged stop moves, all other stops (except anchor)
            // move by the same delta, preserving geometry (straight stays straight, angles rebuild)

            if (selectedAnchorId && stopDrag) {

                const rect = preview.getBoundingClientRect();

                const scaleX = stopDrag.view.w / Math.max(1, rect.width);

                const scaleY = stopDrag.view.h / Math.max(1, rect.height);

                const pointerDx = (e.clientX - stopDrag.startX) * scaleX;

                const pointerDy = (e.clientY - stopDrag.startY) * scaleY;

                if (Math.hypot(e.clientX - stopDrag.startX, e.clientY - stopDrag.startY) > 3) stopDrag.moved = true;

                if (stopDrag.moved) {

                    const step = 8;

                    const base = stopDrag.base;

                    const centroid = stopDrag.centroid;

                    const newCenter = {

                        x: base.x + stopDrag.prevDx + pointerDx,

                        y: base.y + stopDrag.prevDy + pointerDy,

                    };

                    // snap to grid relative to centroid

                    const snapped = {

                        x: centroid.x + Math.round((newCenter.x - centroid.x) / step) * step,

                        y: centroid.y + Math.round((newCenter.y - centroid.y) / step) * step,

                    };

                    const newDx = snapped.x - base.x;

                    const newDy = snapped.y - base.y;

                    stopDrag.currentDx = newDx;

                    stopDrag.currentDy = newDy;

                    const centers = allMarkerCenters();

                    centers.forEach((c) => {

                        // Anchor stays fixed — do not move it

                        if (c.id === selectedAnchorId) return;

                        const m = (S.editedMarkers || {})[c.id] || {};

                        const prevDx = Number(m.dx) || 0;

                        const prevDy = Number(m.dy) || 0;

                        const cBase = c.base;

                        if (c.el.classList.contains('metro-stop')) {

                            c.el.setAttribute('transform', `translate(${cBase.x + prevDx + newDx} ${cBase.y + prevDy + newDy})`);

                        } else {

                            c.el.setAttribute('transform', `translate(${prevDx + newDx} ${prevDy + newDy})`);

                        }

                    });

                    // Move the dragged stop itself

                    if (stopDrag.el.classList.contains('metro-stop')) {

                        stopDrag.el.setAttribute('transform', `translate(${snapped.x} ${snapped.y})`);

                    } else {

                        stopDrag.el.setAttribute('transform', `translate(${newDx} ${newDy})`);

                    }

                }

                return;

            }

            if (stopDrag && stopDrag.view && S.view) {

                const rect = preview.getBoundingClientRect();

                const scaleX = stopDrag.view.w / Math.max(1, rect.width);

                const scaleY = stopDrag.view.h / Math.max(1, rect.height);

                const pointerDx = (e.clientX - stopDrag.startX) * scaleX;

                const pointerDy = (e.clientY - stopDrag.startY) * scaleY;

                if (Math.hypot(e.clientX - stopDrag.startX, e.clientY - stopDrag.startY) > 3) stopDrag.moved = true;

                if (stopDrag.moved) {

                    const step = 8;

                    const base = stopDrag.base;

                    const centroid = stopDrag.centroid;

                    const newCenter = {

                        x: base.x + stopDrag.prevDx + pointerDx,

                        y: base.y + stopDrag.prevDy + pointerDy,

                    };

                    // snap to grid relative to centroid

                    const snapped = {

                        x: centroid.x + Math.round((newCenter.x - centroid.x) / step) * step,

                        y: centroid.y + Math.round((newCenter.y - centroid.y) / step) * step,

                    };

                    const newDx = snapped.x - base.x;

                    const newDy = snapped.y - base.y;

                    stopDrag.currentDx = newDx;

                    stopDrag.currentDy = newDy;

                    if (stopDrag.el.classList.contains('metro-stop')) {

                        stopDrag.el.setAttribute('transform', `translate(${snapped.x} ${snapped.y})`);

                    } else {

                        stopDrag.el.setAttribute('transform', `translate(${newDx} ${newDy})`);

                    }

                }

                return;

            }


            if (!drag || !drag.view || !S.view) return;

            const rect = preview.getBoundingClientRect();

            const scaleX = drag.view.w / Math.max(1, rect.width);

            const scaleY = drag.view.h / Math.max(1, rect.height);

            const dx = (e.clientX - drag.x) * scaleX;

            const dy = (e.clientY - drag.y) * scaleY;

            if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 3) drag.moved = true;

            if (drag.moved) {

                S.view.x = drag.view.x - dx;

                S.view.y = drag.view.y - dy;

                applyView();

            }

        });

        preview.addEventListener('pointerup', (e) => {

            // If a drag happened while anchor is active, save all markers' deltas
            // (anchor stays active — do NOT clear it here)

            if (selectedAnchorId && stopDrag && stopDrag.moved) {

                // Push to undo stack BEFORE making changes

                S.undoStack.push({

                    editedMarkers: JSON.parse(JSON.stringify(S.editedMarkers)),

                    selectedStop: S.selectedStop,

                    editMode: S.editMode,

                });

                // Clear redo stack when a new action is performed

                S.redoStack = [];

                const centers = allMarkerCenters();

                centers.forEach((c) => {

                    const id = c.id;
                    const m = (S.editedMarkers || {})[id] || {};
                    const match = (c.el.getAttribute('transform') || '').match(/translate\(([-\d.]+)[ ,]+([\-\d.]+)\)/);
                    const cur = { ...m };

                    if (match) {

                        cur.dx = Number(match[1]);
                        cur.dy = Number(match[2]);

                    }

                    S.editedMarkers[id] = cur;

                });

                // Push to undo stack BEFORE making changes

                S.undoStack.push({

                    editedMarkers: JSON.parse(JSON.stringify(S.editedMarkers)),

                    selectedStop: S.selectedStop,

                    editMode: S.editMode,

                });

                // Clear redo stack when a new action is performed

                S.redoStack = [];

                saveEditedState();

                render();

                stopDrag = null;

                return;

            }

            // If anchor is active but no drag (just a click), select the stop for editing

            if (selectedAnchorId && stopDrag) {

                const sd = stopDrag;

                stopDrag = null;

                S.selectedStop = sd.id;

                addMarkerTypePanel(sd.id);

                setupEditMode();

                return;

            }

            if (stopDrag) {

                const sd = stopDrag;

                stopDrag = null;

                if (sd.moved) {

                    // Push to undo stack BEFORE making changes

                    S.undoStack.push({

                        editedMarkers: JSON.parse(JSON.stringify(S.editedMarkers)),

                        selectedStop: S.selectedStop,

                        editMode: S.editMode,

                    });

                    // Clear redo stack when a new action is performed

                    S.redoStack = [];

                    const cur = { ...(S.editedMarkers[sd.id] || {}) };

                    S.editedMarkers[sd.id] = { ...cur, dx: sd.currentDx || 0, dy: sd.currentDy || 0 };

                    saveEditedState();

                    render();

                    return;

                }

                // click without drag in edit mode -> select stop & show marker panel

                if (S.editMode) {

                    S.selectedStop = sd.id;

                    addMarkerTypePanel(sd.id);

                    setupEditMode();

                }

                return;

            }

            const wasDrag = drag;

            drag = null;

            if (!wasDrag) return;

            if (wasDrag.moved) return;

            if (S.editMode) return; // in edit mode, don't toggle highlight on click

            const g = e.target.closest?.('[data-node-key]');

            if (g) {

                const key = g.getAttribute('data-node-key');

                S.selectedNodeKey = key;

                const cur = S.manual[key] || {};

                toggleManual(key, { highlight: !cur.highlight });

                render();

            }

        });

        preview.addEventListener('wheel', (e) => {

            if (!S.view || !S.lastResult) return;

            e.preventDefault();

            const svg = preview.querySelector('svg');

            if (!svg) return;

            const rect = svg.getBoundingClientRect();

            const fx = (e.clientX - rect.left) / Math.max(1, rect.width);

            const fy = (e.clientY - rect.top) / Math.max(1, rect.height);

            const cx = S.view.x + fx * S.view.w;

            const cy = S.view.y + fy * S.view.h;

            const factor = e.deltaY < 0 ? 0.85 : 1.18;

            const nw = clamp(S.view.w * factor, 60, S.lastResult.bounds.width * 2);

            const nh = nw * (S.view.h / Math.max(1, S.view.w));

            S.view = {

                x: cx - fx * nw, y: cy - fy * nh, w: nw, h: nh,

            };

            applyView();

        }, { passive: false });

    }

}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }


function setupEditMode() {

    const editBtn = document.getElementById('editModeBtn');

    if (editBtn) {

        editBtn.textContent = S.editMode ? 'Exit Edit Mode' : 'Enter Edit Mode';

        editBtn.title = S.editMode ? 'Exit manual edit mode' : 'Enter manual edit mode for stop markers';

        editBtn.style.background = S.editMode ? '#ffc107' : '#e2e6ea';

    }

    const preview = document.getElementById('schemePreview');

    if (preview) {

        preview.classList.toggle('edit-mode-active', S.editMode);

    }

    // Show marker type panel if a stop is selected

    if (preview && S.selectedStop) addMarkerTypePanel(S.selectedStop);

}


function addMarkerTypePanel(stopKey) {

    let panel = document.getElementById('markerTypePanel');

    if (!panel) {

        panel = document.createElement('div');

        panel.id = 'markerTypePanel';

        panel.style.position = 'absolute';

        panel.style.bottom = '20px';

        panel.style.right = '20px';

        panel.style.background = 'white';

        panel.style.padding = '12px';

        panel.style.border = '1px solid #dee2e6';

        panel.style.borderRadius = '6px';

        panel.style.boxShadow = '0 2px 8px rgba(0,0,0,0.15)';

        panel.style.zIndex = '1000';

        panel.innerHTML = '<h4 style="margin:0 0 8px; font-size:14px;">Marker Settings</h4>' +

            '<div style="margin-bottom:8px;">' +

            '<label style="display:block; margin-bottom:4px; font-size:12px;">Type:</label>' +

            '<select id="markerTypeSelect" style="width:100%; padding:4px; font-size:12px;">' +

            '<option value="dot">Dot</option>' +

            '<option value="triangle">Triangle</option>' +

            '<option value="square">Square</option>' +

            '</select>' +

            '</div>' +

            '<div style="margin-bottom:8px;">' +

            '<label style="display:block; margin-bottom:4px; font-size:12px;">Rotation:</label>' +

            '<select id="markerRotationSelect" style="width:100%; padding:4px; font-size:12px;">' +

            '<option value="0">0°</option>' +

            '<option value="15">15°</option>' +

            '<option value="30">30°</option>' +

            '<option value="45">45°</option>' +

            '<option value="90">90°</option>' +

            '</select>' +

            '</div>' +

            '<div style="text-align:right; margin-top:12px;">' +

            '<button id="applyMarkerBtn" style="margin-right:8px; padding:4px 8px; font-size:12px;">Apply</button>' +

            '<button id="cancelMarkerBtn" style="padding:4px 8px; font-size:12px;">Cancel</button>' +

            '</div>';

        document.body.appendChild(panel);

    } else {

        panel.style.display = 'block';

    }

    const applyBtn = document.getElementById('applyMarkerBtn');

    const cancelBtn = document.getElementById('cancelMarkerBtn');

    if (applyBtn) applyBtn.onclick = () => {

        if (!S.selectedStop) { panel.style.display = 'none'; return; }

        const type = document.getElementById('markerTypeSelect')?.value || 'dot';

        const rot = Number(document.getElementById('markerRotationSelect')?.value || 0);

        // Push to undo stack BEFORE making changes

        S.undoStack.push({

            editedMarkers: JSON.parse(JSON.stringify(S.editedMarkers)),

            selectedStop: S.selectedStop,

            editMode: S.editMode,

        });

        // Clear redo stack when a new action is performed

        S.redoStack = [];

        const cur = { ...(S.editedMarkers[S.selectedStop] || {}) };

        S.editedMarkers[S.selectedStop] = { ...cur, type, rotation: rot };

        saveEditedState();

        panel.style.display = 'none';

        render();

    };

    if (cancelBtn) cancelBtn.onclick = () => { panel.style.display = 'none'; };

}


function applyEditedMarkers() {

    const markers = S.editedMarkers || {};

    if (!Object.keys(markers).length) return;

    // Schematic (thermometer / geographic / metro local) stop groups.

    document.querySelectorAll('#schemePreview g.scheme-stop').forEach((g) => {

        const key = g.getAttribute('data-node-key');

        const m = markers[key];

        if (!m) return;

        const dx = Number(m.dx) || 0;

        const dy = Number(m.dy) || 0;

        if (dx || dy) g.setAttribute('transform', `translate(${dx} ${dy})`);

        // Apply marker rotation to the shape elements inside the group.

        if (m.rotation != null && Number.isFinite(Number(m.rotation))) {

            const rot = Number(m.rotation);

            for (const sh of g.querySelectorAll('circle, rect, polygon')) {

                if (sh.classList.contains('shared-station-pill')) continue;

                const cur = sh.getAttribute('transform') || '';

                if (cur.includes('rotate(')) continue;

                let cx = 0, cy = 0;

                if (sh.tagName === 'circle') { cx = Number(sh.getAttribute('cx')) || 0; cy = Number(sh.getAttribute('cy')) || 0; }

                else if (sh.tagName === 'rect') { cx = (Number(sh.getAttribute('x')) || 0) + (Number(sh.getAttribute('width')) || 0) / 2; cy = (Number(sh.getAttribute('y')) || 0) + (Number(sh.getAttribute('height')) || 0) / 2; }

                else if (sh.tagName === 'polygon') {

                    const pts = (sh.getAttribute('points') || '').trim().split(/\s+/).map((p) => p.split(',').map(Number));

                    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);

                    cx = xs.reduce((a,b)=>a+b,0)/xs.length; cy = ys.reduce((a,b)=>a+b,0)/ys.length;

                }

                sh.setAttribute('transform', `rotate(${rot} ${cx} ${cy})`);

            }

        }

    });

    document.querySelectorAll('#schemePreview text.scheme-label').forEach((t) => {

        const key = t.getAttribute('data-node-key');

        const m = markers[key];

        if (!m) return;

        const dx = Number(m.dx) || 0;

        const dy = Number(m.dy) || 0;

        if (!dx && !dy) return;

        const x = Number(t.getAttribute('x')) || 0;

        const y = Number(t.getAttribute('y')) || 0;

        t.setAttribute('x', String(x + dx));

        t.setAttribute('y', String(y + dy));

    });

    // Metro backend stop glyphs.

    document.querySelectorAll('#schemePreview g.metro-stop').forEach((g) => {

        const id = g.getAttribute('data-stop-id');

        const m = markers[id];

        if (!m) return;

        const dx = Number(m.dx) || 0;

        const dy = Number(m.dy) || 0;

        if (!dx && !dy) return;

        const match = (g.getAttribute('transform') || '').match(/translate\(([-\d.]+)[ ,]+([\-\d.]+)\)/);

        const cx = match ? Number(match[1]) : 0;

        const cy = match ? Number(match[2]) : 0;

        g.setAttribute('transform', `translate(${cx + dx} ${cy + dy})`);

    });

}


function loadEditedState() {

    try {

        const stored = localStorage.getItem('metroEditedScheme');

        if (stored) {

            const data = JSON.parse(stored);

            S.editMode = data.editMode || false;

            S.editedSvg = data.editedSvg || null;

            S.selectedStop = data.selectedStop || null;

            S.editedMarkers = data.editedMarkers || {};

        }

    } catch (e) {

        console.warn('[schemes] Failed to load edited scheme:', e);

    }

}


function saveEditedState() {

    try {

        const data = {

            editMode: S.editMode,

            editedSvg: S.editedSvg,

            selectedStop: S.selectedStop,

            editedMarkers: S.editedMarkers,

        };

        localStorage.setItem('metroEditedScheme', JSON.stringify(data));

    } catch (e) {

        console.warn('[schemes] Failed to save edited scheme:', e);

    }

}



export function mountSchemesTab() {

    const controls = document.getElementById('schemeControls');

    if (!controls) return;

    if (!S.mounted) {

        controls.innerHTML = controlsHtml();

        S.mounted = true;

        wireEvents();

    }

    renderThermoOptions();

    renderStopOptions();

    loadEditedState();

    syncVisibility();

    render();

}

if (typeof window !== 'undefined') {

    window.__schemesDebug = { state: S, render, mountSchemesTab };

}



function builderOptions(extra = {}) {

    return {

        title: '',

        fontFamily: effectiveFont(),

        fontSize: S.fontSize,

        bold: S.bold,

        labelRotation: S.labelRotation,

        stripParen: S.mode === 'metro' ? false : S.stripParen,

        showBadges: { ...S.showBadges },

        showMarks: { ...S.showMarks },

        sheetSize: S.sheetSize,

        manual: S.manual,

        ...extra,

    };

}

// Canonical stops for the stubbed local metro layout, in first-appearance

// order over the current entries. Only stops the entries use are listed;

// waypoints get no node, as in buildGeographic.

function metroCanonicalNodes(entries) {

    try {

        const canonical = buildCanonicalStops(metroPrepareWorkspace());

        const nodes = [];

        const seen = new Set();

        const pushRef = (r) => {

            if (!r || !r.id || r.isWaypoint) return;

            const cid = canonical.stopToCanonical[String(r.id)];

            if (!cid || seen.has(cid)) return;

            const c = canonical.byId.get(cid);

            if (!c || c.waypoint) return;

            seen.add(cid);

            nodes.push({ key: c.id, label: c.label });

        };

        for (const entry of entries || []) {

            const refs = Array.isArray(entry.slices) && entry.slices.length

                ? entry.slices.flatMap((x) => x.refs || [])

                : (entry.refs || []);

            for (const r of refs) pushRef(r);

        }

        return nodes;

    } catch (e) {

        console.warn('[schemes] canonical stops unavailable:', e);

        return [];

    }

}

function buildCurrent({ withBg = true } = {}) {

    const ctx = buildCtx();

    const rows = allRouteRows();

    const byKey = new Map(rows.map((r) => [r.key, r]));

    let result = null;

    let entries = [];

    if (S.mode === 'thermometer') {

        if (!S.thermoKey || !byKey.has(S.thermoKey)) {

            const active = state.activeOperatorName && state.activeRouteName

                ? `${state.activeOperatorName}||${state.activeRouteName}` : null;

            S.thermoKey = (active && byKey.has(active)) ? active : (rows[0] ? rows[0].key : null);

        }

        if (!S.thermoKey) return { result: null, entries: [], ctx };

        const entry = buildEntry(byKey.get(S.thermoKey), ctx);

        entries = [entry];

        result = buildThermometer(entry, ctx, builderOptions({ collapse: S.collapse }));

        return { result, entries, ctx };

    }

    entries = [...S.checked].filter((k) => byKey.has(k)).map((k) => buildEntry(byKey.get(k), ctx));

    if (S.selMode === 'stop' && S.focalStopId) {

        const all = rows.map((r) => buildEntry(r, ctx));

        const legs = legsForStop(all, S.focalStopId, ctx, {

            includeOpposite: S.includeOpposite,

            firstN: S.firstNEnabled ? S.firstN : null,

        });

        const legMap = new Map();

        for (const x of legs) {

            if (!legMap.has(x.entry.key)) legMap.set(x.entry.key, []);

            legMap.get(x.entry.key).push(x.leg);

        }

        entries = entries.map((e) => ({ ...e, slices: legMap.get(e.key) || [] })).filter((e) => e.slices.length);

    }

    if (!entries.length) return { result: null, entries, ctx };

    const bg = withBg && S.mode === 'geographic' && S.osm && S.osmCache.dataUrl

        ? { href: S.osmCache.dataUrl, x: 0, y: 0, width: 10, height: 10, opacity: 1 } : null;

    const opts = builderOptions({

        deLoop: S.mode === 'metro' && S.selMode !== 'stop',

        hubStopId: S.mode === 'metro' && S.selMode === 'stop' ? S.focalStopId : null,

        backgroundImage: bg,

    });

    result = S.mode === 'geographic' ? buildGeographic(entries, ctx, opts) : buildMetro(entries, ctx, opts);

    // buildMetro is stubbed: keep its SVG, but give the result the canonical stops

    // of the current entries so the stop list and manual marks work without a solver.

    if (S.mode === 'metro' && result && !(result.nodes && result.nodes.length)) {

        result.nodes = metroCanonicalNodes(entries);

    }

    return { result, entries, ctx };

}

function setStatus(text, isError = false) {

    const el = document.getElementById('schemeStatus');

    if (el) {

        el.textContent = text || '';

        el.className = isError ? 'scheme-osm-note' : 'scheme-note';

    }

}

function showMetroBusy(host, text) {

    if (!host) return;

    let el = host.querySelector('.metro-busy');

    if (!el) {

        el = document.createElement('div');

        el.className = 'metro-busy';

        el.innerHTML = '<div class="metro-busy-box"><span class="metro-spinner" aria-hidden="true"></span><span class="metro-busy-text"></span></div>';

        host.appendChild(el);

    }

    const t = el.querySelector('.metro-busy-text');

    if (t) t.textContent = text || 'Rebuilding Metro scheme\u2026';

}

function controlsHtml() {

    const fontOpts = FONTS.map((f) => `<option value="${esc(f)}"${f === S.fontFamily ? ' selected' : ''}>${esc(f)}</option>`).join('');

    return `

    <div class="scheme-field"><span class="scheme-field-label">Scheme type</span>

      <select id="schemeModeSel" aria-label="Scheme type">

        <option value="thermometer">Thermometer (single route)</option>

        <option value="geographic">Geographic (real geometry)</option>

        <option value="metro">Топологическая схема (45°/90°)</option>

      </select></div>

    <div id="schemeThermoRow" class="scheme-field"><span class="scheme-field-label">Route</span>

      <select id="schemeThermoSel" aria-label="Thermometer route"></select>

      <label><input type="checkbox" id="schemeCollapse" checked> Collapse same-place stops, line limited to end stops</label></div>

    <div id="schemeGeoRow" style="display:none; flex-direction:column; gap:10px;">

      <div class="scheme-field"><span class="scheme-field-label">Selection</span>

        <select id="schemeSelModeSel" aria-label="Selection mode">

          <option value="routes">Selected routes</option>

          <option value="stop">Onward routes from a stop</option>

        </select></div>

      <div id="schemeRoutesBox">

        <div class="scheme-field"><span class="scheme-field-label">Routes</span>

          <input type="search" id="schemeRouteFilter" placeholder="Search routes…" aria-label="Search routes">

          <div class="scheme-btn-row">

            <button type="button" class="scenario-btn" id="schemeSelectAll">Select all</button>

            <button type="button" class="scenario-btn" id="schemeClear">Clear</button>

          </div>

          <div id="schemeRouteList" class="scheme-checklist"></div>

        </div>

      </div>

      <div id="schemeStopBox" style="display:none; flex-direction:column; gap:8px;">

        <div class="scheme-field"><span class="scheme-field-label">Focal stop (exact platform)</span>

          <input type="search" id="schemeStopFilter" placeholder="Search stops…" aria-label="Search stops">

          <select id="schemeStopSel" aria-label="Focal stop" size="6"></select></div>

        <label><input type="checkbox" id="schemeIncludeOpp"> Include opposite-side / same-Place stops</label>

        <label><input type="checkbox" id="schemeFirstNToggle"> First N stops only</label>

        <div class="scheme-field"><span class="scheme-field-label">N onward stops: <span id="schemeFirstNVal">${S.firstN}</span></span>

          <input type="range" id="schemeFirstN" min="3" max="15" step="1" value="${S.firstN}" aria-label="Onward stops"></div>

        <div class="scheme-note">Routes are auto-checked from the focal stop; uncheck or recolor any of them below.</div>

        <div id="schemeRouteListB" class="scheme-checklist"></div>

      </div>

      <div id="schemeSheetRow" class="scheme-field" style="display:none;">

        <span class="scheme-field-label">Sheet size</span>

        <select id="schemeSheetSel" aria-label="Sheet size">

          <option value="A0">A0</option>

          <option value="A1">A1</option>

          <option value="A2" selected>A2</option>

          <option value="A3">A3</option>

          <option value="A4">A4</option>

        </select></div>

    <!-- Subview navigation: Build / Edit -->

    <div style="display:flex; gap:4px; margin-top:4px; margin-bottom:8px; background:#f8f9fa; padding:6px; border-radius:6px;">
      <button class="subview-btn is-active" data-subview="build" style="padding:4px 8px; font-size:11px; cursor:pointer;" ${S.editMode ? '' : 'background:#e2e6ea'}; aria-pressed="false">Build</button>
      <button class="subview-btn" data-subview="edit" style="padding:4px 8px; font-size:11px; cursor:pointer;" ${S.editMode ? 'background:#e2e6ea' : ''}; aria-pressed="true">Edit</button>
    </div>

    <div id="schemeEditPanel" style="display:${S.editMode ? 'block' : 'none'}; background:#fff; padding:12px; border:1px solid #dee2e6; border-radius:6px; margin-top:8px; min-height:200px;">
      <div style="margin-bottom:12px; display:flex; gap:8px; align-items:center;">
        <button id="editModeBtn" style="padding:4px 8px; font-size:12px; cursor:pointer;" ${S.editMode ? 'background:#ffc107' : 'background:#e2e6ea'};>
          ${S.editMode ? 'Exit Edit Mode' : 'Enter Edit Mode'}
        </button>
        <button id="schemeUndoBtn" style="padding:2px 6px; font-size:11px; cursor:pointer;" ${S.undoStack.length === 0 ? 'disabled' : ''}>Undo</button>
        <button id="schemeRedoBtn" style="padding:2px 6px; font-size:11px; cursor:pointer;" ${S.redoStack.length === 0 ? 'disabled' : ''}>Redo</button>
        <span style="color:#6c757d; font-size:11px;">Ctrl+click anchor stop to fix, drag moves others grid-snapped</span>
      </div>
      <div id="schemeEditContent" style="margin-top:12px;"></div>
    </div>

      <div id="schemeLineSpacingRow" class="scheme-field" style="display:none;">

        <span class="scheme-field-label">Line spacing (meters): <span id="schemeLineSpacingVal">${S.lineSpacing === 0 ? 'Off' : S.lineSpacing + ' m'}</span></span>

        <input type="range" id="schemeLineSpacing" min="0" max="300" step="5" value="${S.lineSpacing}" aria-label="Line spacing">

        <div class="scheme-note">0 disables offset entirely.</div></div>

      <div id="schemeRouteOrderRow" class="scheme-field" style="display:none;">

        <span class="scheme-field-label">Route order (parallel segments):</span>

        <div id="schemeRouteOrderList" style="max-height:200px; overflow:auto; border:1px solid #dee2e6; border-radius:6px; padding:4px; margin-top:4px;"></div>

        <div class="scheme-note">Drag routes by the handle (☰) to change their stacking order in parallel segments.</div></div>

      <div id="schemeLayoutOptionsRow" class="scheme-field" style="display:none;">

        <span class="scheme-field-label" title="Adjust how the backend lays out routes and branches.">Layout options <span aria-hidden="true" title="Adjust how the backend lays out routes and branches.">ⓘ</span></span>

        <label style="display:flex; flex-direction:column; gap:4px;" title="Lower maxAggrDist keeps parallel branches apart. Higher maxAggrDist merges nearby parallel segments into one corridor.">maxAggrDist (m): <span id="schemeMaxAggrDistVal">${S.layoutOptions.maxAggrDist}</span>

          <input type="range" id="schemeMaxAggrDist" min="0" max="1000" step="5" value="${S.layoutOptions.maxAggrDist}" title="Lower maxAggrDist keeps parallel branches apart. Higher maxAggrDist merges nearby parallel segments into one corridor." aria-label="maxAggrDist"></label>

        <label style="display:flex; flex-direction:column; gap:4px;" title="Higher geoPen keeps lines closer to their real course. Lower geoPen lets octilinear snapping move lines more. 0 turns this off.">geoPen: <span id="schemeGeoPenVal">${S.layoutOptions.geoPen}</span>

          <input type="range" id="schemeGeoPen" min="0" max="100" step="1" value="${S.layoutOptions.geoPen}" title="Higher geoPen keeps lines closer to their real course. Lower geoPen lets octilinear snapping move lines more. 0 turns this off." aria-label="geoPen"></label>

        <div class="scheme-note">Hover a slider to see how changing it affects the layout.</div></div>

      <div id="schemeGroupRow" class="scheme-field" style="display:none;">

        <label><input type="checkbox" id="schemeGroupCheckToggle"> Check grouped stops (which stops share one canonical stop, and which do not)</label>

        <div id="schemeGroupCheck" class="scheme-note"></div>

      </div>

      <div id="schemeEditGroupRow" class="scheme-field" style="display:none;">

        <button type="button" class="scenario-btn" id="schemeEditGroupsBtn">Edit groups</button>

        <div id="schemeEditGroupModal" class="editor-overlay show" style="display:none;">

          <div class="editor-body" style="max-width:500px; padding:16px;">

            <h3 style="margin:0 0 8px;">Edit stop groups</h3>

            <div style="max-height:420px; overflow:auto; border:1px solid #dee2e6; border-radius:6px; padding:8px; margin:8px 0;">

              <div id="editGroupList"></div>

            </div>

            <div class="editor-btn-row" style="justify-content:flex-end; gap:8px;">

              <button type="button" class="editor-cancel" data-cancel-edit-group="1" style="min-width:80px;">Cancel</button>

              <button type="button" class="editor-save" data-save-edit-group="1" style="min-width:80px;">Save</button>

            </div>

            <p class="editor-note" style="font-size:12px; color:#6c757d; margin:8px 0 0;">Groups stay on other routes. Ungrouped stops stay separate. Cancel discards changes.</p>

          </div>

        </div>

      </div>

      <div id="schemeOsmRow" class="scheme-field" style="display:none;">

        <label><input type="checkbox" id="schemeOsmToggle"> OSM map background</label>

        <label><input type="checkbox" id="schemeOsmEmbed" checked> Embed OSM snapshot in downloaded SVG</label>

        <div id="schemeOsmNote" class="scheme-note"></div>

      </div>

    </div>

    <div class="scheme-field"><span class="scheme-field-label">Font</span>

      <select id="schemeFontSel" aria-label="Font family">${fontOpts}</select>

      <input type="text" id="schemeFontCustom" placeholder="Custom font name…" aria-label="Custom font">

      <div class="scheme-field"><span class="scheme-field-label">Size: <span id="schemeFontSizeVal">${S.fontSize}</span></span>

        <input type="range" id="schemeFontSize" min="9" max="28" step="1" value="${S.fontSize}" aria-label="Font size"></div>

      <label><input type="checkbox" id="schemeBold"> Bold</label>

      <div class="scheme-field"><span class="scheme-field-label">Label rotation: <span id="schemeLabelRotationVal">${S.labelRotation}°</span></span>

        <input type="range" id="schemeLabelRotation" min="0" max="345" step="15" value="${S.labelRotation}" aria-label="Label rotation"></div>

      <span id="schemeParenRow"><label><input type="checkbox" id="schemeStripParen"> Remove parenthetical text from stop names</label></span>

    </div>

    <div class="scheme-field"><span class="scheme-field-label">Marks</span>

      <label><input type="checkbox" id="schemeBadgeSE" checked> S / E badges</label>

      <label><input type="checkbox" id="schemeBadgeRelief" checked> Relief badges</label>

      <label><input type="checkbox" id="schemeMarkEnds" checked> End-stop squares</label>

      <label><input type="checkbox" id="schemeMarkTicks" checked> One-way stop triangles</label>

      <label><input type="checkbox" id="schemeMarkInterchange" checked> Interchange marks &amp; route pills</label>

    </div>

    <div class="scheme-field"><span class="scheme-field-label">Export</span>

      <div class="scheme-btn-row">

        <button type="button" class="scenario-btn is-primary" id="schemeDownloadSvg">Download .svg</button>

        <button type="button" class="scenario-btn" id="schemeDownloadPng">Download .png</button>

      </div>

      <div id="schemeStatus" class="scheme-note"></div>

      <div class="scheme-note">PNG renders with locally installed fonts. Manual marks (tag, label side, hide, highlight) are session-only in this version.</div>

    </div>`;

}

function renderRouteChecklists() {

    const filter = (document.getElementById('schemeRouteFilter')?.value || '').toLowerCase();

    const rows = allRouteRows().filter((r) => !filter || r.name.toLowerCase().includes(filter) || r.key.toLowerCase().includes(filter));

    let destByKey = {};

    if (S.selMode === 'stop' && S.focalStopId && S.lastEntries) {

        for (const e of S.lastEntries) {

            if (e.slices && e.slices.length) {

                destByKey[e.key] = [...new Set(e.slices.map((s) => s.destinationName))].join(', ');

            }

        }

    }

    const html = rows.map((r) => `

      <div class="scheme-route-row">

        <label style="flex:1 1 auto;"><input type="checkbox" data-scheme-route="${esc(r.key)}"${S.checked.has(r.key) ? ' checked' : ''}> ${esc(r.op)} · <b>${esc(r.name)}</b></label>

        ${destByKey[r.key] ? `<span class="scheme-dest">→ ${esc(destByKey[r.key])}</span>` : ''}

        <input type="color" data-scheme-color="${esc(r.key)}" value="#${esc(String(r.color).replace(/^#/, ''))}" aria-label="Route colour ${esc(r.name)}">

      </div>`).join('') || '<div class="scheme-note">No routes match.</div>';

    for (const id of ['schemeRouteList', 'schemeRouteListB']) {

        const el = document.getElementById(id);

        if (!el) continue;

        if (id === 'schemeRouteListB' && S.selMode !== 'stop') { el.innerHTML = ''; continue; }

        if (id === 'schemeRouteList' && S.selMode === 'stop') { el.innerHTML = ''; continue; }

        el.innerHTML = html;

    }

}

function renderStopOptions() {

    const sel = document.getElementById('schemeStopSel');

    if (!sel) return;

    const q = (document.getElementById('schemeStopFilter')?.value || '').toLowerCase();

    const stops = Object.entries(state.stopDatabase || {})

        .filter(([, s]) => s && !s.isWaypoint)

        .map(([id, s]) => ({ id, name: s.name || id }))

        .filter((x) => !q || x.name.toLowerCase().includes(q))

        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

    const keep = S.focalStopId;

    sel.innerHTML = stops.slice(0, 400).map((x) => `<option value="${esc(x.id)}"${x.id === keep ? ' selected' : ''}>${esc(x.name)}</option>`).join('')

        || '<option value="">— no stops —</option>';

    if (keep && stops.some((x) => x.id === keep)) sel.value = keep;

}

function renderThermoOptions() {

    const sel = document.getElementById('schemeThermoSel');

    if (!sel) return;

    const rows = allRouteRows();

    if (!S.thermoKey && rows.length) {

        const active = state.activeOperatorName && state.activeRouteName

            ? `${state.activeOperatorName}||${state.activeRouteName}` : null;

        S.thermoKey = rows.some((r) => r.key === active) ? active : rows[0].key;

    }

    sel.innerHTML = rows.map((r) => `<option value="${esc(r.key)}"${r.key === S.thermoKey ? ' selected' : ''}>${esc(r.op)} · ${esc(r.name)}</option>`).join('');

    if (S.thermoKey) sel.value = S.thermoKey;

}

const SIDES = ['auto', 'right', 'left', 'above', 'below'];

function allHiddenState() {

    const nodes = (S.lastResult && S.lastResult.nodes) || [];

    if (!nodes.length) return { checked: false, indeterminate: false };

    let hidden = 0;

    for (const n of nodes) {

        const m = S.manual[n.key] || {};

        if (m.hiddenLabel) hidden++;

    }

    if (hidden === 0) return { checked: false, indeterminate: false };

    if (hidden === nodes.length) return { checked: true, indeterminate: false };

    return { checked: false, indeterminate: true };

}

// Metro mode only: which stops share one canonical (cs_…) stop, and which

// stand alone. Uses the full workspace stop database (buildCanonicalStops

// clusters every stop in it), so an ungrouped stop is one whose canonical

// stop has only itself as a member and which no explicit group claims.

function renderGroupCheck() {

    const host = document.getElementById('schemeGroupCheck');

    if (!host) return;

    if (!S.showGroupCheck || S.mode !== 'metro') { host.innerHTML = ''; return; }

    try {

        const canonical = buildCanonicalStops(metroPrepareWorkspace());

        const explicit = new Set();

        for (const g of state.stationGroups || []) for (const id of g.stopIds || []) explicit.add(String(id));

        const nameOf = (id) => ((state.stopDatabase || {})[id] || {}).name || id;

        const grouped = [];

        const solo = [];

        for (const c of canonical.stops || []) {

            if (c.waypoint) continue;

            if (c.members.length > 1 || c.explicitGroup) {

                grouped.push({

                    id: c.id,

                    label: c.label || c.members.map(nameOf).join(' / '),

                    source: c.explicitGroup ? 'explicit group' : 'auto-cluster',

                    members: c.members.map((id) => `${nameOf(id)} (${id})`),

                });

            } else if (c.members.length === 1) {

                solo.push(`${nameOf(c.members[0])} (${c.members[0]}) → ${c.id}`);

            }

        }

        grouped.sort((a, b) => String(a.label).localeCompare(String(b.label)));

        solo.sort();

        const groupHtml = grouped.length

            ? grouped.map((g) => `<div><b>${esc(g.label)}</b> <span style="opacity:.7">[${esc(g.id)} · ${esc(g.source)}]</span><br>${g.members.map(esc).join('<br>')}</div>`).join('')

            : '<div>No stops are grouped into a shared canonical stop.</div>';

        const soloHtml = solo.length ? solo.map(esc).join('<br>') : '<div>None.</div>';

        const explicitCount = (state.stationGroups || []).length;

        const unmergedCount = (state.unmergedStops || []).length;

        host.innerHTML = `<div style="max-height:240px; overflow:auto; border:1px solid #dee2e6; border-radius:6px; padding:8px; margin-top:6px;">

          <div><b>Grouped</b> (${grouped.length} canonical stops from ${explicitCount} explicit group${explicitCount === 1 ? '' : 's'}; ${unmergedCount} stop${unmergedCount === 1 ? '' : 's'} marked unmerged):</div>${groupHtml}

          <div style="margin-top:8px;"><b>Not grouped — each is its own canonical stop</b> (${solo.length}):</div>${soloHtml}

        </div>`;

    } catch (e) {

        host.textContent = `Grouped-stop check unavailable: ${e.message || e}`;

    }

}

function schemeStopMap() {

    const ws = metroPrepareWorkspace();

    const stops = [];

    for (const id of Object.keys(ws.stopDatabase || {})) {

        const s = ws.stopDatabase[id];

        if (!s || s.isWaypoint) continue;

        stops.push({ id: String(id), name: s.name || String(id) });

    }

    stops.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

    return stops;

}

function buildGroupDraft() {

    const schemeIds = new Set(schemeStopMap().map((s) => s.id));

    const groups = [];

    const legacyIds = new Map();

    const now = Date.now().toString(36);

    (state.stationGroups || []).forEach((g, idx) => {

        if (!g) return;

        const stopIds = (g.stopIds || []).map(String).filter((id) => (state.stopDatabase || {})[id]);

        if (!stopIds.length) return;

        // Only touch groups that have a stop in this scheme. Others stay as they are.

        if (!stopIds.some((id) => schemeIds.has(id))) return;

        let id = String(g.id || '');

        if (!id) { id = `group_${now}_${idx + 1}`; legacyIds.set(idx, id); }

        groups.push({ id, label: String(g.label || ''), stopIds, isNew: false });

    });

    return {

        groups, removedIds: new Set(), newStopIds: new Set(), newName: '', filter: '', legacyIds,

        unmerged: new Set((state.unmergedStops || []).map(String)),

    };

}

// Explicit groups as they would be after saving the current draft.

function draftStationGroups() {

    const d = S.groupDraft;

    if (!d) return (state.stationGroups || []).map((g) => ({ ...g, stopIds: (g.stopIds || []).map(String) }));

    const draftById = new Map(d.groups.map((g) => [String(g.id), g]));

    const out = [];

    (state.stationGroups || []).forEach((g, idx) => {

        if (!g) return;

        const origId = String(g.id || '');

        const draftId = origId || d.legacyIds.get(idx) || '';

        if (draftId && d.removedIds.has(draftId)) return;

        const ng = draftId ? draftById.get(draftId) : null;

        if (ng) {

            draftById.delete(draftId);

            out.push({ id: draftId, label: ng.label || '', stopIds: (ng.stopIds || []).map(String) });

        } else {

            out.push({ ...g, stopIds: (g.stopIds || []).map(String) });

        }

    });

    for (const ng of d.groups) {

        if (!draftById.has(String(ng.id))) continue;

        out.push({ id: String(ng.id), label: ng.label || '', stopIds: (ng.stopIds || []).map(String) });

    }

    return out;

}

// Groups Metro makes by itself (normalized name + distance), for stops in this scheme.

function draftAutoGroups() {

    const d = S.groupDraft;

    const ws = metroPrepareWorkspace();

    ws.stationGroups = draftStationGroups();

    ws.unmergedStops = d ? [...d.unmerged] : (state.unmergedStops || []).map(String);

    const canonical = buildCanonicalStops(ws);

    const nameOf = (id) => ((state.stopDatabase || {})[id] || {}).name || id;

    return (canonical.stops || [])

        .filter((c) => !c.waypoint && !c.explicitGroup && c.members.length > 1)

        .map((c) => ({

            id: c.id,

            label: c.label || c.members.map(nameOf).join(' / '),

            members: c.members.slice().sort(),

        }));

}

function collectGroupDraft() {

    const d = S.groupDraft;

    const host = document.getElementById('editGroupList');

    if (!d || !host) return;

    const schemeIds = new Set(schemeStopMap().map((s) => s.id));

    for (const row of host.querySelectorAll('.edit-group-row')) {

        const id = String(row.dataset.groupId || '');

        const g = d.groups.find((x) => x.id === id);

        if (!g) continue;

        const labelEl = row.querySelector('.edit-group-label');

        if (labelEl) g.label = labelEl.value.trim();

        const kept = [];

        for (const inp of row.querySelectorAll('input[data-stop-id]')) {

            if (inp.checked) kept.push(String(inp.dataset.stopId));

        }

        // Stops of an explicit group that are not on this scheme stay in the group.

        for (const sid of g.stopIds) {

            if (!schemeIds.has(sid) && (state.stopDatabase || {})[sid]) kept.push(sid);

        }

        g.stopIds = [...new Set(kept)];

    }

    const visibleNew = new Set();

    const sel = new Set();

    for (const id of d.newStopIds) sel.add(id);

    for (const inp of host.querySelectorAll('input[data-new-stop-id]')) {

        const sid = String(inp.dataset.newStopId);

        visibleNew.add(sid);

        if (inp.checked) sel.add(sid); else sel.delete(sid);

    }

    d.newStopIds = sel;

    const nameEl = document.getElementById('editGroupNewName');

    if (nameEl) d.newName = nameEl.value;

    const f = document.getElementById('editGroupNewFilter');

    if (f) d.filter = f.value;

}

function renderEditGroupList() {

    const host = document.getElementById('editGroupList');

    if (!host) return;

    try {

        if (!S.groupDraft) S.groupDraft = buildGroupDraft();

        const d = S.groupDraft;

        const stops = schemeStopMap();

        const byId = new Map(stops.map((s) => [s.id, s]));

        const nameOf = (id) => (byId.get(id) || {}).name || ((state.stopDatabase || {})[id] || {}).name || id;

        const inAnyGroup = new Set();

        for (const g of d.groups) for (const id of g.stopIds) inAnyGroup.add(id);

        let html = '<div><b>Your groups in this scheme</b> — change the name or untick a stop to remove it.</div>';

        if (d.groups.length) {

            html += d.groups.map((g) => {

                const inScheme = g.stopIds.filter((id) => byId.has(id));

                const outside = g.stopIds.filter((id) => !byId.has(id));

                const label = g.label || inScheme.map(nameOf).join(' / ') || 'Unnamed group';

                return `<div class="edit-group-row" data-group-id="${esc(g.id)}" style="margin:8px 0; padding:6px; border:1px solid #dee2e6; border-radius:6px;">

                  <input type="text" class="edit-group-label" value="${esc(label)}" aria-label="Group name" style="width:100%; margin-bottom:4px;">

                  ${inScheme.map((id) => `<label style="display:block;"><input type="checkbox" data-stop-id="${esc(id)}" value="${esc(id)}" checked> ${esc(nameOf(id))} (${esc(id)})</label>`).join('')}

                  ${outside.length ? `<div style="font-size:11px; color:#6c757d;">Also has ${outside.length} stop${outside.length === 1 ? '' : 's'} on other routes (kept).</div>` : ''}

                  <button type="button" class="scenario-btn" data-remove-edit-group="${esc(g.id)}" style="margin-top:4px;">Remove group</button>

                </div>`;

            }).join('');

        } else {

            html += '<div style="color:#6c757d;">No groups for the stops in this scheme yet.</div>';

        }

        const autoGroups = draftAutoGroups();

        html += `<div style="margin-top:12px; padding-top:8px; border-top:1px solid #dee2e6;"><b>Automatic groups in this scheme</b> — stops that Metro joins by normalized name (text in parentheses is ignored). Ungroup keeps each stop separate.</div>`;

        if (autoGroups.length) {

            html += autoGroups.map((g) => `<div class="edit-auto-group-row" data-auto-group-id="${esc(g.id)}" style="margin:8px 0; padding:6px; border:1px dashed #ced4da; border-radius:6px;">

              <b>${esc(g.label)}</b>

              ${g.members.map((id) => `<div style="font-size:12px;">• ${esc(nameOf(id))} (${esc(id)})</div>`).join('')}

              <button type="button" class="scenario-btn" data-ungroup-auto="${esc(g.id)}" style="margin-top:4px;">Ungroup</button>

            </div>`).join('');

        } else {

            html += '<div style="color:#6c757d;">No automatic groups for the stops in this scheme.</div>';

        }

        html += `<div style="margin-top:12px; padding-top:8px; border-top:1px solid #dee2e6;"><b>Create a group</b> — tick two or more stops from the checked routes.</div>

          <input type="text" id="editGroupNewName" placeholder="Group name" value="${esc(d.newName || '')}" style="width:100%; margin:6px 0;">

          <input type="text" id="editGroupNewFilter" placeholder="Filter stops…" value="${esc(d.filter || '')}" style="width:100%; margin-bottom:4px;">

          <div style="max-height:180px; overflow:auto; border:1px solid #dee2e6; border-radius:6px; padding:6px;">`;

        const q = (d.filter || '').toLowerCase();

        const candidates = stops.filter((s) => !inAnyGroup.has(s.id) && (!q || s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)));

        if (candidates.length) {

            html += candidates.map((s) => `<label style="display:block;"><input type="checkbox" data-new-stop-id="${esc(s.id)}"${d.newStopIds.has(s.id) ? ' checked' : ''}> ${esc(s.name)} (${esc(s.id)})</label>`).join('');

        } else {

            html += `<div style="color:#6c757d;">${stops.length ? 'No stops match.' : 'No stops from the checked routes.'}</div>`;

        }

        html += `</div>

          <button type="button" class="scenario-btn is-primary" data-create-edit-group="1" style="margin-top:8px;">Create group from checked stops</button>

          <div id="editGroupNewMsg" style="font-size:12px; color:#c92a2a; margin-top:4px;"></div>`;

        host.innerHTML = html;

    } catch (e) {

        host.textContent = `Failed to load groups: ${e.message || e}`;

    }

}

function createEditGroup() {

    collectGroupDraft();

    const d = S.groupDraft;

    if (!d) return;

    const ids = [...d.newStopIds].filter((id) => (state.stopDatabase || {})[id]);

    const msg = document.getElementById('editGroupNewMsg');

    if (ids.length < 2) {

        if (msg) msg.textContent = 'Tick at least two stops to make a group.';

        return;

    }

    const nameOf = (id) => ((state.stopDatabase || {})[id] || {}).name || id;

    const label = (d.newName || '').trim() || ids.map(nameOf).join(' / ');

    const id = `group_${Date.now().toString(36)}_${d.groups.length + 1}`;

    d.groups.push({ id, label, stopIds: ids.slice(), isNew: true });

    d.newStopIds.clear();

    d.newName = '';

    d.filter = '';

    renderEditGroupList();

}

function removeEditGroup(id) {

    collectGroupDraft();

    const d = S.groupDraft;

    if (!d || !id) return;

    d.removedIds.add(String(id));

    d.groups = d.groups.filter((g) => g.id !== String(id));

    renderEditGroupList();

}

function ungroupAutoGroup(id) {

    collectGroupDraft();

    const d = S.groupDraft;

    if (!d || !id) return;

    const g = draftAutoGroups().find((x) => x.id === String(id));

    if (!g) return;

    for (const sid of g.members) d.unmerged.add(String(sid));

    renderEditGroupList();

}

function saveEditGroups() {

    const modal = document.getElementById('schemeEditGroupModal');

    const host = document.getElementById('editGroupList');

    if (!modal || !host) return;

    collectGroupDraft();

    const d = S.groupDraft;

    if (!d) { modal.style.display = 'none'; return; }

    const valid = state.stopDatabase || {};

    const nameOf = (id) => (valid[id] || {}).name || id;

    const draftById = new Map(d.groups.map((g) => [g.id, g]));

    const merged = [];

    (state.stationGroups || []).forEach((g, idx) => {

        if (!g) return;

        const origId = String(g.id || '');

        const draftId = origId || d.legacyIds.get(idx) || '';

        if (draftId && d.removedIds.has(draftId)) return;

        if (draftId && draftById.has(draftId)) {

            const ng = draftById.get(draftId);

            draftById.delete(draftId);

            const stopIds = (ng.stopIds || []).map(String).filter((sid) => valid[sid]);

            if (!stopIds.length) return;

            merged.push({ id: draftId, label: (ng.label || '').trim() || stopIds.map(nameOf).join(' / '), stopIds });

        } else {

            // Untouched group: keep it, even if none of its stops are on this scheme.

            merged.push(g);

        }

    });

    for (const ng of d.groups) {

        if (!draftById.has(ng.id)) continue;

        const stopIds = (ng.stopIds || []).map(String).filter((sid) => valid[sid]);

        if (!stopIds.length) continue;

        merged.push({ id: ng.id, label: (ng.label || '').trim() || stopIds.map(nameOf).join(' / '), stopIds });

    }

    state.stationGroups = merged;

    state.unmergedStops = [...d.unmerged].map(String).filter((id) => valid[id]);

    modal.style.display = 'none';

    S.groupDraft = null;

    S.metroKey = null;

    if (S.mode === 'metro' && S.selMode === 'routes') {

        S.metroRevision = (S.metroRevision || 0) + 1;

        S.metroError = null;

        S.metroBusy = true;

        setStatus('Groups saved. Rebuilding Metro scheme\u2026');

    }

    window.saveState?.();

    render();

}

function renderStopList() {

    const host = document.getElementById('schemeStopList');

    if (!host) return;

    const nodes = (S.lastResult && S.lastResult.nodes) || [];

    if (!nodes.length) { host.innerHTML = '<div class="scheme-note">No stops in the current scheme.</div>'; return; }

    const state = allHiddenState();

    const header = `<div class="scheme-stop-row scheme-stop-all" style="font-weight:600; border-bottom:1px solid #dee2e6; padding-bottom:6px; margin-bottom:6px;">

      <label><input type="checkbox" id="schemeHideAll"${state.checked ? ' checked' : ''}${state.indeterminate ? ' data-indeterminate="1"' : ''}> hide all labels</label>

    </div>`;

    host.innerHTML = header + nodes.map((n) => {

        const m = S.manual[n.key] || {};

        const sides = SIDES.map((s) => `<option value="${s}"${(m.side || 'auto') === s ? ' selected' : ''}>${s}</option>`).join('');

        const rots = ['auto', ...Array.from({ length: 24 }, (_, k) => String(k * 15))];

        const rotOpts = rots.map((r) => {

            const v = m.rotation == null ? 'auto' : String(m.rotation);

            return `<option value="${r}"${v === r ? ' selected' : ''}>${r === 'auto' ? 'auto°' : r + '°'}</option>`;

        }).join('');

        const sel = S.selectedNodeKey === n.key ? ' is-selected' : '';

        return `<div class="scheme-stop-row${sel}" data-stop-row="${esc(n.key)}">

          <label><input type="checkbox" data-manual="highlight" data-node-key="${esc(n.key)}"${m.highlight ? ' checked' : ''}> pin</label>

          <b>${esc(n.label)}</b>

          <input type="text" data-manual="tag" data-node-key="${esc(n.key)}" value="${esc(m.tag || '')}" placeholder="tag e.g. Ж/Д" style="width:90px;">

          <select data-manual="side" data-node-key="${esc(n.key)}" aria-label="Label side">${sides}</select>

          <select data-manual="rotation" data-node-key="${esc(n.key)}" aria-label="Label rotation" title="Label rotation">${rotOpts}</select>

          <label><input type="checkbox" data-manual="hiddenLabel" data-node-key="${esc(n.key)}"${m.hiddenLabel ? ' checked' : ''}> hide label</label>

          <button type="button" class="scenario-btn" data-manual="clear" data-node-key="${esc(n.key)}">Clear mark</button>

        </div>`;

    }).join('');

    const cb = document.getElementById('schemeHideAll');

    if (cb) {

        cb.indeterminate = allHiddenState().indeterminate;

    }

}

function applyView() {

    const svg = document.querySelector('#schemePreview svg');

    if (!svg || !S.view) return;

    svg.setAttribute('viewBox', `${S.view.x} ${S.view.y} ${S.view.w} ${S.view.h}`);

}

