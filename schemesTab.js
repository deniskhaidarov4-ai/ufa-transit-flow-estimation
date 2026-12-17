// schemesTab.js — the Schemes tab UI: Thermometer / Geographic / Topological

// (45°/90°) SVG schemes with route and stop-focused selection, an optional OSM tile
// background (stitched client-side, never a Leaflet screenshot), fonts,
// manual stop marks, pan/zoom preview and .svg/.png download.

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

    manual: {},

    selectedNodeKey: null,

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
};


// Load persisted line spacing from localStorage
try {

    const stored = localStorage.getItem('metroLineSpacing');

    if (stored !== null) {

        const v = Number(stored);

        if (Number.isFinite(v)) S.lineSpacing = Math.max(0, Math.min(300, v));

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


            const renderResult = renderMetro(host, S.metroGeojson, {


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

            return;

        }


        if (S.metroError && S.metroKey === curKey) {

            S.metroBusy = false;

            setStatus(`Metro layout failed (${S.metroError.code || S.metroError.message || 'error'}). Showing the simple local layout.`, true);

        } else if (entries.length) {

            if (S.metroGeojson && S.metroShownKey === routesKey) {

                // Same route selection is already drawn: keep it visible while the new layout builds.

                S.metroBusy = true;

                setStatus('Rebuilding Metro scheme\\u2026');

                showMetroBusy(host, 'Rebuilding Metro scheme\\u2026');

                void ensureMetroLayout();

                renderRouteChecklists();

                renderStopList();

                return;

            }

            S.metroBusy = true;

            setStatus('Building Metro layout\\u2026');

            void ensureMetroLayout();

        }


        // fall through to local buildMetro while loading / on fatal error

    }


    const hadView = S.view && S.mode === S._viewMode;

    host.innerHTML = result.svg;

    if (S.mode === 'metro' && S.selMode === 'routes' && S.metroBusy) {

        showMetroBusy(host, 'Building Metro layout\\u2026');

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

    if (S.mode === 'geographic' && S.osm && result.boundsLatLon && (result.dataRect || result.plotRect)) {

        ensureOsm(result.boundsLatLon, result.dataRect || result.plotRect, seq);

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

}


function downloadBlob(blob, filename) {

    const url = URL.createObjectURL(blob);

    // Chrome blocks a second anchor download from the same page. A hidden

    // same-origin iframe with sandbox=\"allow-downloads\" keeps each download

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


        text = `<?xml version="1.0" encoding="UTF-8"?>\\n${out.markup}`;


    } else {


        const { result } = buildCurrent({ withBg: !(S.mode === 'geographic' && S.osm && !S.osmEmbed) });


        if (!result) { setStatus('Nothing to download — build a scheme first.', true); return; }


        text = `<?xml version="1.0" encoding="UTF-8"?>\\n${result.svg}`;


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


        svgText = `<?xml version="1.0" encoding="UTF-8"?>\\n${out.markup}`;


        width = out.width;


        height = out.height;


    } else {


        const { result } = buildCurrent({ withBg: true });


        if (!result) { setStatus('Nothing to download — build a scheme first.', true); return; }


        svgText = `<?xml version="1.0" encoding="UTF-8"?>\\n${result.svg}`;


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


        else if (kind === 'rotation') toggleManual(key, { rotation: t.value === 'auto' ? null : Number(t.value) })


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


        preview.addEventListener('pointerdown', (e) => {


            drag = { x: e.clientX, y: e.clientY, moved: false, view: S.view ? { ...S.view } : null };


            preview.setPointerCapture?.(e.pointerId);


        });


        preview.addEventListener('pointermove', (e) => {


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


            const wasDrag = drag;


            drag = null;


            if (!wasDrag) return;


            if (wasDrag.moved) return;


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


    syncVisibility();


    render();


}


if (typeof window !== 'undefined') {


    window.__schemesDebug = { state: S, render, mountSchemesTab };


}
