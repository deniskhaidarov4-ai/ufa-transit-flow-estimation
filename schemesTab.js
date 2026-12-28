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
import { t } from './i18n.js';
import { routeTitle, normalizeRouteNumber, normalizeRouteName } from './routeIdentity.js';

import { buildRouteProfile, routeSpeed } from './routeProfile.js';

import { getSegmentGeometry } from './api.js';
import { isCustomGeometryMode, normalizeMode, modeLabel, modePillHtml } from './transitModes.js';
import { bindRouteSelectModePill } from './routeModePill.js';
import { customRoutePathResolver } from './trackCurves.js';

import { computePlaces } from './places.js';

import { normalizeRules, restStopsInForce } from './duties.js';
import { dutyRulesForMode } from './modeDutyRules.js';

import { escapeHtml } from './utils.js';

const esc = escapeHtml;
const tr = (key, params) => t(key, params);

import {

    buildThermometer, buildGeographic, buildMetro, legsForStop, osmTilePlan,

} from './routeSchematic.js';

import { workspaceToLoomGeoJSON, buildCanonicalStops } from './metroAdapter.js';

import { getMetroRouter } from './metroBackend.js';

import { getLayoutOptions } from './metroConfig.js';

import { renderMetro } from './metroView.js';
import {
    DEFAULT_LINE_STYLE_OPTIONS, LINE_STYLES, ROUTE_LINE_STYLES, sanitizeLineStyleState, sanitizeLineStyleOptions, segmentKey,
    colorContrastRatio, readableTextColor,
} from './schemeStyles.js';
import {
    applyEditsToSvg, shiftStopLive, setSelectedMarker, setAnchorMarker, markerPositions,
    markerBaseCenter, markerIsWaypoint, markerDisplayName, routeMarkerShapeKind, snapMarkerDelta, schemeEditsKey, sanitizeMarkerEdits, sanitizeEditorWorkEdits,
    sheetWidthOf, offsetPxFromShare, offsetShareFromPx,
    capsuleRotationSnap,
    editorOctilinearPlan,
    installEditorGrid, captureDragGuides, clearDragGuides, stopsBetweenMarkers,
    moveMarkerSlot, metroMarkerLayout, markerCurrentPositions,
    buildEditorWork, parseEditorWork,
    renderAlignmentGuides, clearAlignmentGuides, updateDragGuideAngles,
    renderLineAlignmentGuide, clearLineAlignGuide,
    renderAngleAlignGuide, clearAngleAlignGuide,
    sanitizeTransferLinks, transferLinkKey, transferLinkClickAction, renderTransferLinks,
    sanitizeDirectionArrows, directionArrowKey, renderDirectionArrows,
    sanitizeRoutePills, routePillFromEdgeHit, routePillShapeForMode, renderRoutePills,
    routePillPointAtFraction, routePillFractionFromNearest,
    sanitizeEndStopPills, sanitizeEndStopLists, renderEndStopLists, endStopRouteIds,
    sanitizeSheetExtras, sheetExtrasState, renderSheetExtras, sheetOverflowElements, measureSvgOverflow,
    stampChangesNewestFirst,
    normalizeRouteColor, routeColorEditsAfter, metroRoutesKeyFor, recolorMetroGeojson,
} from './schemeEditor.js';
import { canEditRole } from './globalRoles.js';
import { saveWorkspace, hasSaveHandler } from './persistence.js';
import { rememberSchemes } from './pendingSchemes.js';
import { routeUidOf, newSchemeId, normalizeSchemeLibrary, mergeEditorWorkEdits, editorWorkOverride, routeRefFor, addSchemeRouteRef, refreshSchemeRouteRefs, anchorFromMetroGeojson, anchorAddRoute, anchorRemoveRoute, anchorPlaceStop, metroGeojsonFromAnchor } from './schemeLibrary.js';
import {
    buildChainGraph, findChainPath, defaultChainBorders, chainKeyOf, chainRoutes,
    nodeBaseOrder, nodeRouteIds, mergeNodeOrder, applyNodeOrdersToGeojson,
} from './routeOrder.js';
import {
    emptyGeometryEdits, geometryEditsEmpty, sanitizeGeometryEdits, buildEditorGeometry,
    addGeometryWaypoint, deleteGeometryVertex, canRemoveWaypoint, snapGeometryPoint, waypointIdsBetweenStops,
    beginGeometryEdgeMove, updateGeometryEdgeMove, routeConnectivityIssues, pruneGeometryEdits,
    alignmentTargets, snapAxisAlignment, snapLineAlignment, snapRelativeAngle,
    equalizeStopsAlongLine, autoPlaceRouteStops,
} from './schemeGeometry.js';



const FONTS = ['PT Sans', 'Golos Text', 'Manrope', 'Roboto', 'Segoe UI', 'Arial', 'Bahnschrift'];

const PALETTE = ['0d6efd', 'e03131', '2b8a3e', 'f08c00', '7048e8', '0ca678', 'd6336c', '1971c2', 'e8590c', '5f3dc4'];



const S = {

    mode: 'thermometer',

    thermoKey: null,

    selMode: 'routes',               // 'routes' (A) | 'stop' (B)

    checked: new Set(),              // Schemes-only checklist; starts empty on purpose

    colors: {},

    colorEdits: {},

    focalStopId: null,

    includeOpposite: false,

    firstNEnabled: false,

    firstN: 8,

    fontFamily: 'PT Sans',

    fontCustom: '',

    fontSize: 13,

    bold: false,

    labelRotation: 60,
    labelAngle: null,
    labelDx: 0,
    labelDy: 0,

    stripParen: false,
    showSegmentLabels: true,

    collapse: true,

    sheetSize: 'A2',

    sheetOrientation: 'landscape',

    showBadges: { se: true, relief: true },

    showMarks: { ends: true, ticks: true, interchange: true },

    osm: false,

    osmEmbed: true,

    activeSubview: 'build',

        selectedStop: null,
    selectedRouteMarker: null,
    selectedTransferLink: null,
    anchorStopId: null,
    showGuides: true,
    alignEnabled: true,
    alignX: true,
    alignY: true,
    showAngles: true,
    octilinearMode: false,

    editedMarkers: {},

    geometryEdits: emptyGeometryEdits(),
    editorGeometryMeta: null,
    editorProject: null,
    editorUnproject: null,
    waypointAddMode: false,
    segmentMoveMode: false,
    equalizeMode: false,
    equalizeFrom: null,
    selectedSegmentEdges: [],
    selectedSegmentNodes: [],
    segmentSelectionAnchor: null,
    reorderMarkersMode: false,
    angleAlignMode: false,
    routeAngleMode: false,
    angleRef: null,
    selectedWaypoints: [],
    selectedStopEndpoints: [],

    editSchemeKey: null,
    openSchemeId: 'master',
    schemeSelectorOpen: false,
    addRoutePickerOpen: false,
    removeRoutePickerOpen: false,
    dragMissingStopId: null,

    editHistory: { undo: [], redo: [] },

    editorView: null,

    editorBounds: null,

    nodeOrders: {},

    chainBorders: null,

    activeChain: null,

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
    expandedRoutes: new Set(), // Build route rows whose colour/style settings are open
    routeStyles: {},           // routeKey -> 'dashed' | 'outline'
    perSegment: {},            // routeKey -> true when segments override the route style
    segmentStyles: {},         // routeKey -> { segmentId: 'full' | 'dashed' | 'outline' | 'track' | 'halo' }
    transferLinks: [],         // editor-only manual links: { id, from, to, style: 'connector' | 'dotted' }
    transferMode: false,
    transferStyle: 'connector',
    transferFrom: null,
    directionArrowMode: false,
    directionArrowDir: 'forward',
    directionArrows: [],         // editor-only segment arrows: { id, edgeId, from, to, direction }
    routePillMode: false,
    routePills: [],              // editor-only mid-route number pills: { id, routeId, edgeId, from, to, t, x, y, angle }
    endStopListMode: false,
    endStopPills: {},            // stop key -> { dx, dy } offset of its pill group from the default place
    endStopLists: [],            // end-stop route tables: { id, stopId, dx, dy } from stop centroid to table centre
    sheetExtras: {},             // sparse title block / legend overrides: showTitle, showLegend, title, subtitle, offsets
    selectedSheetItem: null,     // selected draggable sheet item: { kind, id }
    schemeCheckIssues: null,     // last "Check scheme" result

    outlineWidth: DEFAULT_LINE_STYLE_OPTIONS.outlineWidth,
    haloWidth: DEFAULT_LINE_STYLE_OPTIONS.haloWidth,
    markerOutlineWidth: DEFAULT_LINE_STYLE_OPTIONS.markerOutlineWidth,
    dashLength: DEFAULT_LINE_STYLE_OPTIONS.dashLength,
    dashGap: DEFAULT_LINE_STYLE_OPTIONS.dashGap,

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

// Load persisted line styles from localStorage
try {
    const raw = JSON.parse(localStorage.getItem('schemeLineStyles.v1') || 'null');
    if (raw && typeof raw === 'object') {
        const clean = sanitizeLineStyleState(raw);
        S.routeStyles = clean.routeStyles;
        S.perSegment = clean.perSegment;
        S.segmentStyles = clean.segmentStyles;
        S.outlineWidth = clean.options.outlineWidth;
        S.haloWidth = clean.options.haloWidth;
        S.markerOutlineWidth = clean.options.markerOutlineWidth;
        S.dashLength = clean.options.dashLength;
        S.dashGap = clean.options.dashGap;
    }
} catch (e) {}

// Load the previous-segment guide preference from localStorage
try {
    if (localStorage.getItem('schemeShowGuides') === '0') S.showGuides = false;
} catch (e) {}

// Load alignment helper preferences from localStorage
try {
    const raw = JSON.parse(localStorage.getItem('schemeAlignPrefs') || 'null');
    if (raw && typeof raw === 'object') {
        if (raw.enabled === false) S.alignEnabled = false;
        if (raw.alignX === false) S.alignX = false;
        if (raw.alignY === false) S.alignY = false;
        if (raw.showAngles === false) S.showAngles = false;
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

        const customMode = isCustomGeometryMode(route.mode);
        const custom = customMode
            ? customRoutePathResolver(route, state.stopDatabase, state.trackLines, state.curveRules, routeSpeed(route).speedKmH)
            : null;
        const pathOf = customMode
            ? (fromId, toId) => (custom ? custom.pathBetween(fromId, toId) : null)
            : (fromId, toId) => (getSegmentGeometry(fromId, toId) || null);

        links = buildRouteProfile(route).links.map((l) => ({

            fromStopId: l.fromStopId, toStopId: l.toStopId, km: l.km, minutes: l.minutes,

            geom: pathOf(l.fromStopId, l.toStopId),

        }));

    } catch (e) {

        console.warn('[schemes] route profile failed for', row.key, e);

    }

    if (!links.length && refs.length > 1) {

        links = refs.slice(1).map((r, i) => ({ fromStopId: refs[i].id, toStopId: r.id, km: null, minutes: null, geom: null }));

    }

    const relief = new Set();

    try {

        const rules = normalizeRules(dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, route.mode));

        const here = new Set(refs.map((r) => r.id));

        for (const id of rules.reliefStops || []) if (here.has(String(id))) relief.add(String(id));

    } catch (e) { /* default: none */ }

    let rests = new Set();

    try { rests = new Set(restStopsInForce(route, dutyRulesForMode(state.dutyRules, state.dutyRulesByMode, route.mode), row.key).map(String)); } catch (e) { /* none */ }

    return {

        key: row.key, name: row.name, title: routeTitle(route, row.name), color: row.color, refs, links,

        startIds: new Set((route.startBoundaries || []).map(String)),

        endIds: new Set((route.endBoundaries || []).map(String)),

        reliefIds: relief, restIds: rests,

        slices: undefined,

    };

}

function buildCtx() {

    return { stopsById: state.stopDatabase || {}, placeOfStop: placeMap() };

}

function chainNodeLabel(graph, id) {
    const node = graph && graph.nodes ? graph.nodes.get(String(id)) : null;
    return node ? node.label : String(id || '');
}

function markActiveChain(root) {
    if (!root || !S.activeChain || !Array.isArray(S.activeChain.edgeIds) || !S.activeChain.edgeIds.length) return;
    const edgeIds = new Set(S.activeChain.edgeIds.map(String));
    const borderIds = new Set([S.activeChain.startId, S.activeChain.endId].filter(Boolean).map(String));
    for (const poly of root.querySelectorAll('polyline.metro-edge')) {
        const eid = poly.getAttribute('data-edge-id') || `seg_${poly.getAttribute('data-from') || ''}__${poly.getAttribute('data-to') || ''}`;
        const baseEid = poly.getAttribute('data-base-edge-id') || '';
        if (edgeIds.has(eid) || (baseEid && edgeIds.has(baseEid))) poly.classList.add('chain-edge');
    }
    for (const stop of root.querySelectorAll('.metro-stop')) {
        const sid = stop.getAttribute('data-stop-id') || '';
        if (borderIds.has(sid)) stop.classList.add('chain-border');
    }
}

function clearNodeMarkerSlots(nodeIds) {
    if (!canEditScheme()) return;
    if (!Array.isArray(nodeIds) || !nodeIds.length) return;
    let changed = false;
    for (const rawId of nodeIds) {
        const id = String(rawId);
        const edit = S.editedMarkers && S.editedMarkers[id];
        if (!edit || !edit.markerSlots) continue;
        delete edit.markerSlots;
        if (!Object.keys(edit).length) delete S.editedMarkers[id];
        changed = true;
    }
    if (changed) saveCurrentEdits();
}

function resetActiveChainOrder() {
    if (!canEditScheme()) return;
    const chain = S.activeChain;
    if (!chain || !Array.isArray(chain.nodeIds)) return;
    const hasOverride = chain.nodeIds.some((id) => (Array.isArray(S.nodeOrders[id]) && S.nodeOrders[id].length)
        || !!(S.editedMarkers?.[id]?.markerSlots && Object.keys(S.editedMarkers[id].markerSlots).length));
    if (!hasOverride) return;
    for (const id of chain.nodeIds) delete S.nodeOrders[id];
    clearNodeMarkerSlots(chain.nodeIds);
    saveNodeOrders();
    render();
}

function renderSavedChainList(graph, activeKey = null) {
    const host = document.getElementById('schemeChainSavedList');
    if (!host) return;
    const targets = new Map();
    host._chainOrderTargets = targets;
    if (!graph) { host.innerHTML = ''; return; }
    const rows = [];
    for (const nodeId of graph.capsuleIds || []) {
        const id = String(nodeId);
        const custom = S.nodeOrders && S.nodeOrders[id];
        if (!Array.isArray(custom) || custom.length < 2) continue;
        const base = nodeBaseOrder(graph, id, S.routeOrder);
        const order = mergeNodeOrder(base, custom);
        if (order.length < 2) continue;
        let partner = null;
        let path = null;
        for (const other of graph.capsuleIds || []) {
            const oid = String(other);
            if (oid === id) continue;
            const p = findChainPath(graph, id, oid);
            if (p && p.edgeIds.length) { partner = oid; path = p; break; }
        }
        if (!partner || !path) continue;
        const key = chainKeyOf(id, partner, path.edgeIds);
        if (targets.has(key)) continue;
        targets.set(key, { start: id, end: partner });
        const from = chainNodeLabel(graph, id);
        const to = chainNodeLabel(graph, partner);
        const names = order.map((routeKey) => {
            const route = findRouteByKey(routeKey);
            return routeTitle(route, routeKey);
        });
        const active = activeKey != null && String(key) === String(activeKey);
        rows.push(`<button type="button" class="scheme-chain-saved-item${active ? ' is-active' : ''}" data-chain-key="${esc(key)}" title="Select this marker order">
            <span class="scheme-chain-saved-title">${esc(from)} — ${esc(to)}</span>
            <span class="scheme-chain-saved-order">${esc(names.join(' → '))}</span>
        </button>`);
    }
    host.innerHTML = rows.length ? rows.join('') : '<div class="scheme-note">No custom marker orders yet. Drag routes in a chain to save the marker order on its stops.</div>';
}

function populateRouteOrderList() {
    const container = document.getElementById('schemeRouteOrderList');
    if (!container) return;
    if (container._sortable) { try { container._sortable.destroy(); } catch (e) {} container._sortable = null; }
    const startSel = document.getElementById('schemeChainStart');
    const endSel = document.getElementById('schemeChainEnd');
    const resetBtn = document.getElementById('schemeChainResetBtn');
    const note = document.getElementById('schemeChainNote');
    const setControls = (enabled) => {
        if (startSel) startSel.disabled = !enabled;
        if (endSel) endSel.disabled = !enabled;
        if (resetBtn) resetBtn.disabled = true;
    };
    const showEmpty = (text) => {
        S.activeChain = null;
        container.innerHTML = '<div class="scheme-note">No route chain selected.</div>';
        if (note) note.textContent = text || '';
        setControls(false);
    };

    const checked = [...S.checked];
    if (S.routeOrder.length === 0 || !checked.every((k) => S.routeOrder.includes(k))) {
        S.routeOrder = [...checked];
    } else {
        S.routeOrder = S.routeOrder.filter((k) => checked.includes(k));
        for (const k of checked) if (!S.routeOrder.includes(k)) S.routeOrder.push(k);
    }

    const graph = S.metroGeojson ? buildChainGraph(S.metroGeojson) : null;
    if (!graph) {
        renderSavedChainList(null);
        showEmpty('Build a Metro layout to choose a chain of segments between capsules.');
        return;
    }

    let pruned = false;
    for (const [nid, order] of Object.entries(S.nodeOrders || {})) {
        const validRoutes = graph.nodes.has(String(nid)) ? nodeRouteIds(graph, nid) : [];
        if (!Array.isArray(order) || !validRoutes.length) {
            delete S.nodeOrders[nid];
            pruned = true;
            continue;
        }
        const clean = order.map(String).filter((rid, i, all) => validRoutes.includes(rid) && all.indexOf(rid) === i);
        if (!clean.length) {
            delete S.nodeOrders[nid];
            pruned = true;
        } else if (clean.length !== order.length) {
            S.nodeOrders[nid] = clean;
            pruned = true;
        }
    }
    if (pruned) saveNodeOrders();
    renderSavedChainList(graph, null);

    const capsuleIds = graph.capsuleIds || [];
    if (!capsuleIds.length || !graph.parallelEdgeIds.length) {
        showEmpty('No parallel chain between capsules to reorder. Check two or more routes that share stops.');
        return;
    }

    const options = capsuleIds
        .map((id) => ({ id, label: chainNodeLabel(graph, id) }))
        .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    if (startSel) {
        startSel.innerHTML = options.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('');
        startSel.disabled = false;
    }
    if (endSel) {
        endSel.innerHTML = options.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('');
        endSel.disabled = false;
    }

    let borders = null;
    if (S.chainBorders && capsuleIds.includes(String(S.chainBorders.start)) && capsuleIds.includes(String(S.chainBorders.end))) {
        borders = { start: String(S.chainBorders.start), end: String(S.chainBorders.end) };
    } else {
        borders = defaultChainBorders(graph);
    }
    if (!borders) {
        showEmpty('No connected chain between capsules. Check two routes that share a segment between capsules.');
        return;
    }
    S.chainBorders = { start: borders.start, end: borders.end };
    if (startSel) startSel.value = borders.start;
    if (endSel) endSel.value = borders.end;
    if (borders.start === borders.end) {
        S.activeChain = null;
        container.innerHTML = '<div class="scheme-note">Choose two different border capsules.</div>';
        if (note) note.textContent = 'The start and end border must be different capsules.';
        return;
    }
    const path = findChainPath(graph, borders.start, borders.end);
    if (!path || !path.edgeIds.length) {
        S.activeChain = null;
        container.innerHTML = '<div class="scheme-note">No chain connects these border capsules.</div>';
        if (note) note.textContent = 'Choose two border capsules on the same parallel corridor.';
        return;
    }

    const chainKey = chainKeyOf(borders.start, borders.end, path.edgeIds);
    const baseRoutes = chainRoutes(graph, path.edgeIds, S.routeOrder);
    const nodeIds = path.nodeIds.map(String);
    let routeKeys = null;
    for (const nid of nodeIds) {
        const custom = Array.isArray(S.nodeOrders[nid]) && S.nodeOrders[nid].length ? S.nodeOrders[nid] : null;
        if (!custom) continue;
        const full = mergeNodeOrder(nodeBaseOrder(graph, nid, S.routeOrder), custom);
        const chainOrder = full.filter((rid) => baseRoutes.includes(rid));
        const order = [...chainOrder, ...baseRoutes.filter((rid) => !chainOrder.includes(rid))];
        if (order.length >= 2) { routeKeys = order; break; }
    }
    if (!routeKeys) routeKeys = baseRoutes;
    const hasOverride = nodeIds.some((nid) => (Array.isArray(S.nodeOrders[nid]) && S.nodeOrders[nid].length)
        || !!(S.editedMarkers?.[nid]?.markerSlots && Object.keys(S.editedMarkers[nid].markerSlots).length));
    S.activeChain = {
        key: chainKey,
        startId: borders.start,
        endId: borders.end,
        edgeIds: [...path.edgeIds],
        nodeIds: [...nodeIds],
        routeKeys: [...routeKeys],
        hasOverride,
    };
    renderSavedChainList(graph, chainKey);

    const rows = routeKeys.map((key) => {
        const route = findRouteByKey(key);
        const name = routeTitle(route, key);
        const rawColor = String((route && route.color) || '0d6efd');
        const color = rawColor.startsWith('#') ? rawColor : `#${rawColor.replace(/^#/, '')}`;
        return `<div data-route-key="${esc(key)}" class="route-order-item">
            <span class="route-order-handle" title="Drag to reorder route markers">☰</span>
            <span style="width:12px; height:12px; background:${esc(color)}; border-radius:2px; display:inline-block;"></span>
            <span style="flex:1; font-size:12px;">${esc(name)}</span>
        </div>`;
    }).join('');
    container.innerHTML = rows || '<div class="scheme-note">No routes on this chain.</div>';
    if (resetBtn) resetBtn.disabled = !hasOverride;
    if (note) {
        const from = chainNodeLabel(graph, borders.start);
        const to = chainNodeLabel(graph, borders.end);
        note.textContent = `Chain: ${from} — ${to} · ${path.edgeIds.length} segment${path.edgeIds.length === 1 ? '' : 's'}. The order is saved on the stops of this chain, so a neighboring chain keeps it too.`;
    }

    if (window.Sortable && routeKeys.length > 1 && S.activeChain) {
        const chain = S.activeChain;
        container._sortable = new Sortable(container, {
            handle: '.route-order-handle',
            animation: 150,
            ghostClass: 'sortable-ghost',
            onEnd: function () {
                if (!canEditScheme()) return;
                const items = container.querySelectorAll('.route-order-item');
                const order = Array.from(items).map((el) => el.getAttribute('data-route-key'));
                for (const nid of chain.nodeIds) {
                    const full = mergeNodeOrder(nodeBaseOrder(graph, nid, S.routeOrder), S.nodeOrders[nid]);
                    S.nodeOrders[nid] = mergeNodeOrder(full, order);
                }
                clearNodeMarkerSlots(chain.nodeIds);
                S.chainBorders = { start: chain.startId, end: chain.endId };
                saveNodeOrders();
                render();
            },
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

    return metroRoutesKeyFor(S.mode, S.checked);

}

function metroColorMap() {

    const out = {};

    for (const op of Object.keys(state.operators || {})) {

        const routes = (state.operators[op] || {}).routes || {};

        for (const name of Object.keys(routes)) {

            const key = `${op}||${name}`;

            const route = routes[name];

            const color = normalizeRouteColor((S.colors && S.colors[key]) || (route && route.color) || '');

            if (color) out[key] = color;

        }

    }

    return out;

}

function recolorMetro(geojson) {

    return recolorMetroGeojson(geojson, metroColorMap());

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
            ...(route.mode ? { mode: route.mode } : {}),
            ...(route.scope ? { scope: route.scope } : {}),
            ...(route.number ? { number: route.number } : {}),
            ...(route.name ? { name: route.name } : {}),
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

    if (!canEditScheme()) return;
    const v = Number(raw);

    S.lineSpacing = Number.isFinite(v) ? Math.max(0, Math.min(300, v)) : 100;

    const valEl = document.getElementById('schemeLineSpacingVal');

    if (valEl) valEl.textContent = S.lineSpacing === 0 ? 'Off' : S.lineSpacing + ' m';

    try { localStorage.setItem('metroLineSpacing', String(S.lineSpacing)); } catch (e) {}

    // Spacing is applied when the SVG is drawn, so a redraw is enough.

    render();

}

function currentLineStyleState() {
    return {
        routeStyles: S.routeStyles || {},
        perSegment: S.perSegment || {},
        segmentStyles: S.segmentStyles || {},
    };
}

function currentLineStyleOptions() {
    return sanitizeLineStyleOptions({
        outlineWidth: S.outlineWidth,
        haloWidth: S.haloWidth,
        markerOutlineWidth: S.markerOutlineWidth,
        dashLength: S.dashLength,
        dashGap: S.dashGap,
    });
}

function lineStyleRenderOptions() {
    return { ...currentLineStyleState(), ...currentLineStyleOptions() };
}

function saveLineStyles() {
    saveCurrentEdits();
}

function syncLineStyleLabels() {
    const opts = currentLineStyleOptions();
    for (const el of document.querySelectorAll('[data-line-style-val]')) {
        const key = el.dataset.lineStyleVal;
        if (key && Object.prototype.hasOwnProperty.call(opts, key)) el.textContent = `${opts[key]} px`;
    }
    for (const el of document.querySelectorAll('[data-line-style-option]')) {
        const key = el.dataset.lineStyleOption;
        if (key && Object.prototype.hasOwnProperty.call(opts, key)) el.value = String(opts[key]);
    }
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    const setInput = (id, value) => { const el = document.getElementById(id); if (el) el.value = String(value); };
    set('schemeOutlineWidthVal', `${opts.outlineWidth} px`);
    set('schemeHaloWidthVal', `${opts.haloWidth} px`);
    set('schemeMarkerOutlineWidthVal', `${opts.markerOutlineWidth} px`);
    set('schemeDashLengthVal', `${opts.dashLength} px`);
    set('schemeDashGapVal', `${opts.dashGap} px`);
    setInput('schemeOutlineWidth', opts.outlineWidth);
    setInput('schemeHaloWidth', opts.haloWidth);
    setInput('schemeMarkerOutlineWidth', opts.markerOutlineWidth);
    setInput('schemeDashLength', opts.dashLength);
    setInput('schemeDashGap', opts.dashGap);
}

function setRouteStyle(routeKey, value) {
    if (!canEditScheme() || !routeKey) return;
    const style = ROUTE_LINE_STYLES.includes(value) ? value : 'full';
    if (!S.routeStyles) S.routeStyles = {};
    if (style === 'full') delete S.routeStyles[String(routeKey)];
    else S.routeStyles[String(routeKey)] = style;
    saveLineStyles();
    render();
}

function setPerSegment(routeKey, enabled) {
    if (!canEditScheme() || !routeKey) return;
    if (!S.perSegment) S.perSegment = {};
    if (enabled) S.perSegment[String(routeKey)] = true;
    else delete S.perSegment[String(routeKey)];
    saveLineStyles();
    render();
}

function setSegmentStyle(routeKey, segId, value) {
    if (!canEditScheme() || !routeKey || !segId) return;
    if (!S.segmentStyles) S.segmentStyles = {};
    const rk = String(routeKey);
    const map = { ...(S.segmentStyles[rk] || {}) };
    const style = LINE_STYLES.includes(value) ? value : '';
    if (style) map[String(segId)] = style;
    else delete map[String(segId)];
    if (Object.keys(map).length) S.segmentStyles[rk] = map;
    else delete S.segmentStyles[rk];
    saveLineStyles();
    render();
}

function applyLineStyleOption(key, raw) {
    if (!canEditScheme()) return;
    const limits = {
        outlineWidth: [0.5, 3, DEFAULT_LINE_STYLE_OPTIONS.outlineWidth],
        haloWidth: [0.5, 3, DEFAULT_LINE_STYLE_OPTIONS.haloWidth],
        markerOutlineWidth: [0.2, 1, DEFAULT_LINE_STYLE_OPTIONS.markerOutlineWidth],
        dashLength: [2, 24, DEFAULT_LINE_STYLE_OPTIONS.dashLength],
        dashGap: [2, 24, DEFAULT_LINE_STYLE_OPTIONS.dashGap],
    };
    const spec = limits[key];
    if (!spec) return;
    const n = Number(raw);
    const value = Number.isFinite(n) ? Math.max(spec[0], Math.min(spec[1], n)) : spec[2];
    S[key] = key === 'dashLength' || key === 'dashGap' ? Math.round(value) : Math.round(value * 10) / 10;
    syncLineStyleLabels();
    saveLineStyles();
    render();
}

let layoutOptionsTimer = null;

function updateLayoutOption(id, rawValue, normalizeInput) {

    if (!canEditScheme()) return;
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

    switchSchemeEdits();
    renderSchemeSelector();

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

        syncEditUi();

        if (S.activeSubview === 'editor') renderEditorCanvas();

        return;

    }

    // Metro backend path (routes mode only; stop mode + Geographic unchanged).

    if (S.mode === 'metro' && S.selMode === 'routes') {

        const curKey = metroCurrentKey();

        const routesKey = metroRoutesKey();

        if (S.metroGeojson && S.metroKey === curKey) {

            populateRouteOrderList();

            const orderedGeojson = recolorMetro(applyNodeOrdersToGeojson(S.metroGeojson, S.routeOrder, S.nodeOrders));

            const renderResult = renderMetro(host, orderedGeojson, {

                fontFamily: effectiveFont(), fontSize: S.fontSize, bold: S.bold,

                labelRotation: S.labelRotation, labelAngle: S.labelAngle,
                labelDx: S.labelDx, labelDy: S.labelDy,
                manual: S.manual, sheetSize: S.sheetSize,
                sheetOrientation: S.sheetOrientation,

                showMarks: S.showMarks, lineSpacing: S.lineSpacing,
                ...lineStyleRenderOptions(),
                maxAggrDist: S.layoutOptions.maxAggrDist, geoPen: S.layoutOptions.geoPen,

            });

            if (renderResult) {

                markActiveChain(host);

                S.metroShownKey = routesKey;

                S.view = { x: 0, y: 0, w: renderResult.width, h: renderResult.height };

                S._viewMode = S.mode;

                applyView();

            }

            if (S.metroError) setStatus('');

            if (S.metroBusy) { S.metroBusy = false; setStatus(''); }

            renderRouteChecklists();

            renderStopList();

            if (S.activeSubview === 'editor') renderEditorCanvas();

            return;

        }

        if (S.metroError && S.metroKey === curKey) {

            S.metroBusy = false;

            setStatus(t('ui.schemes.status14', { code: S.metroError.code || S.metroError.message || 'error' }), true);

        } else if (entries.length) {

            if (S.metroGeojson && S.metroShownKey === routesKey) {

                // Same route selection is already drawn: keep it visible while the new layout builds.

                S.metroBusy = true;

                setStatus(t('ui.schemes.status00'));

                showMetroBusy(host, 'Rebuilding Metro scheme\u2026');

                void ensureMetroLayout();

                renderRouteChecklists();

                renderStopList();

                if (S.activeSubview === 'editor') renderEditorCanvas();

                return;

            }

            S.metroBusy = true;

            setStatus(t('ui.schemes.status01'));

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

    if (S.activeSubview === 'editor') renderEditorCanvas();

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

function syncSheetSelects() {

    const size = S.sheetSize || 'A2';

    const orientation = S.sheetOrientation === 'portrait' ? 'portrait' : 'landscape';

    for (const id of ['schemeSheetSel', 'editorSheetSizeSel']) {

        const el = document.getElementById(id);

        if (el) el.value = size;

    }

    for (const id of ['schemeSheetOrientationSel', 'editorSheetOrientationSel']) {

        const el = document.getElementById(id);

        if (el) el.value = orientation;

    }

}

const SCHEME_SETTING_IDS = new Set([
    'schemeModeSel', 'schemeThermoSel', 'schemeCollapse', 'schemeSelModeSel', 'schemeStopSel',
    'schemeIncludeOpp', 'schemeFirstNToggle', 'schemeFirstN', 'schemeFontSel', 'schemeFontCustom',
    'schemeFontSize', 'schemeBold', 'schemeStripParen', 'schemeSegmentLabels', 'schemeLabelAngleAuto',
    'schemeLabelAngle', 'schemeLabelRotation', 'schemeLabelDx', 'schemeLabelDy', 'schemeBadgeSE',
    'schemeBadgeRelief', 'schemeMarkEnds', 'schemeMarkTicks', 'schemeMarkInterchange', 'schemeSheetSel',
    'schemeSheetOrientationSel', 'editorSheetSizeSel', 'editorSheetOrientationSel', 'schemeLineSpacing',
    'schemeMaxAggrDist', 'schemeGeoPen', 'schemeOsmToggle', 'schemeOsmEmbed', 'schemeShowGuides',
    'schemeAlignEnabled', 'schemeAlignX', 'schemeAlignY', 'schemeShowAngles', 'schemeOctilinearMode',
]);

function isSchemeSettingControl(el) {
    if (!el) return false;
    if (el.id && SCHEME_SETTING_IDS.has(el.id)) return true;
    return el.dataset ? el.dataset.schemeRoute !== undefined : false;
}

function syncSchemeSettingControls() {
    const id = (x) => document.getElementById(x);
    const setVal = (x, v) => { const el = id(x); if (el) el.value = String(v); };
    const setChk = (x, v) => { const el = id(x); if (el) el.checked = !!v; };
    const setTxt = (x, v) => { const el = id(x); if (el) el.textContent = String(v); };
    setVal('schemeModeSel', S.mode);
    setVal('schemeThermoSel', S.thermoKey || '');
    setChk('schemeCollapse', S.collapse !== false);
    setVal('schemeSelModeSel', S.selMode);
    setVal('schemeStopSel', S.focalStopId || '');
    setChk('schemeIncludeOpp', S.includeOpposite);
    setChk('schemeFirstNToggle', S.firstNEnabled);
    setVal('schemeFirstN', S.firstN);
    setTxt('schemeFirstNVal', S.firstN);
    setVal('schemeFontSel', S.fontFamily);
    setVal('schemeFontCustom', S.fontCustom || '');
    setVal('schemeFontSize', S.fontSize);
    setTxt('schemeFontSizeVal', S.fontSize);
    setChk('schemeBold', S.bold);
    setChk('schemeStripParen', S.stripParen);
    setChk('schemeSegmentLabels', S.showSegmentLabels !== false);
    setChk('schemeLabelAngleAuto', S.labelAngle == null);
    setVal('schemeLabelAngle', S.labelAngle == null ? 0 : S.labelAngle);
    setTxt('schemeLabelAngleVal', S.labelAngle == null ? 'auto' : `${S.labelAngle}°`);
    setVal('schemeLabelRotation', S.labelRotation);
    setTxt('schemeLabelRotationVal', `${S.labelRotation}°`);
    setVal('schemeLabelDx', S.labelDx);
    setVal('schemeLabelDy', S.labelDy);
    setTxt('schemeLabelDxVal', `${S.labelDx} px`);
    setTxt('schemeLabelDyVal', `${S.labelDy} px`);
    const badges = S.showBadges || {};
    setChk('schemeBadgeSE', badges.se !== false);
    setChk('schemeBadgeRelief', badges.relief !== false);
    const marks = S.showMarks || {};
    setChk('schemeMarkEnds', marks.ends !== false);
    setChk('schemeMarkTicks', marks.ticks !== false);
    setChk('schemeMarkInterchange', marks.interchange !== false);
    setVal('schemeSheetSel', S.sheetSize);
    setVal('schemeSheetOrientationSel', S.sheetOrientation);
    setVal('editorSheetSizeSel', S.sheetSize);
    setVal('editorSheetOrientationSel', S.sheetOrientation);
    setVal('schemeLineSpacing', S.lineSpacing);
    const layout = getLayoutOptions();
    setVal('schemeMaxAggrDist', layout.maxAggrDist);
    setTxt('schemeMaxAggrDistVal', layout.maxAggrDist);
    setVal('schemeGeoPen', layout.geoPen);
    setTxt('schemeGeoPenVal', layout.geoPen);
    setChk('schemeOsmToggle', S.osm);
    setChk('schemeOsmEmbed', S.osmEmbed !== false);
    setChk('schemeShowGuides', S.showGuides !== false);
    setChk('schemeAlignEnabled', S.alignEnabled !== false);
    setChk('schemeAlignX', S.alignX !== false);
    setChk('schemeAlignY', S.alignY !== false);
    setChk('schemeShowAngles', S.showAngles !== false);
    setChk('schemeOctilinearMode', S.octilinearMode === true);
}

let schemeReadOnlyDisabled = new Set();
const SCHEME_READONLY_ALLOW = new Set([
    'schemeDownloadSvg', 'schemeDownloadPng', 'schemeEditorDownloadSvg',
    'schemeEditorDownloadPng', 'schemeEditorExportWorkBtn',
    'schemeRouteFilter', 'schemeStopFilter', 'schemeEditorRouteFilter',
]);

function applySchemeReadOnly() {
    const editable = canEditScheme();
    if (editable) {
        for (const el of schemeReadOnlyDisabled) {
            if (el && el.isConnected) el.disabled = false;
        }
        schemeReadOnlyDisabled = new Set();
        const canvas = document.getElementById('schemeEditCanvas');
        if (canvas) canvas.style.pointerEvents = '';
        return;
    }
    for (const rootId of ['schemeControls', 'schemeEditorControls', 'schemeEditorToolbar']) {
        const root = document.getElementById(rootId);
        if (!root || typeof root.querySelectorAll !== 'function') continue;
        for (const el of root.querySelectorAll('input, select, textarea, button')) {
            if (el.id && SCHEME_READONLY_ALLOW.has(el.id)) continue;
            if (!el.disabled) {
                el.disabled = true;
                schemeReadOnlyDisabled.add(el);
            }
        }
    }
    const canvas = document.getElementById('schemeEditCanvas');
    if (canvas) canvas.style.pointerEvents = 'none';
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

    show('schemeSectionRoutes', mode !== 'thermometer', false);

    show('schemeRoutesBox', S.selMode === 'routes', false);

    show('schemeStopBox', S.selMode === 'stop', true);

    show('schemeOsmRow', mode === 'geographic', false);

    show('schemeGroupRow', mode === 'metro', false);

    show('schemeEditGroupRow', mode === 'metro', false);

    show('schemeEditorEditGroupRow', mode === 'metro', false);

    if (mode !== 'metro') {
        S.waypointAddMode = false;
        S.segmentMoveMode = false;
        S.selectedSegmentEdges = [];
        S.selectedSegmentNodes = [];
        S.segmentSelectionAnchor = null;
        S.reorderMarkersMode = false;
        S.angleAlignMode = false;
        S.routeAngleMode = false;
        S.angleRef = null;
        S.directionArrowMode = false;
    }
    if (mode === 'thermometer') {
        S.equalizeMode = false;
        S.equalizeFrom = null;
    }

    show('schemeSectionLineStyles', mode === 'geographic' || mode === 'metro', false);

    show('schemeSectionLayout', mode === 'geographic' || mode === 'metro', false);

    show('schemeSectionBackground', mode === 'geographic', false);

    show('schemeSheetRow', mode === 'geographic' || mode === 'metro', false);

    show('schemeEditorSectionRoutes', mode !== 'thermometer' && !!openSchemeItem(), false);

    show('schemeEditorSectionSheet', mode === 'geographic' || mode === 'metro', false);

    show('schemeLineSpacingRow', mode === 'metro', false);

    show('schemeLineStylesRow', mode === 'geographic' || mode === 'metro', true);

    show('schemeRouteOrderRow', mode === 'metro' && S.selMode === 'routes', false);

    show('schemeLayoutOptionsRow', mode === 'metro', false);

    const selMode = document.getElementById('schemeSelModeSel');

    if (selMode) selMode.value = S.selMode;

    const osmT = document.getElementById('schemeOsmToggle');

    if (osmT) osmT.checked = S.osm;

    syncSheetSelects();

    const collapseT = document.getElementById('schemeCollapse');

    if (collapseT) collapseT.checked = S.collapse;

    const segmentLabelsT = document.getElementById('schemeSegmentLabels');
    if (segmentLabelsT) segmentLabelsT.checked = S.showSegmentLabels !== false;
    const labelAngleAuto = document.getElementById('schemeLabelAngleAuto');
    const labelAngleSlider = document.getElementById('schemeLabelAngle');
    const labelAngleVal = document.getElementById('schemeLabelAngleVal');
    const globalLabelAngle = S.labelAngle != null && Number.isFinite(Number(S.labelAngle))
        ? ((Number(S.labelAngle) % 360) + 360) % 360 : null;
    if (labelAngleAuto) labelAngleAuto.checked = globalLabelAngle == null;
    if (labelAngleSlider) labelAngleSlider.value = String(globalLabelAngle == null ? 0 : globalLabelAngle);
    if (labelAngleVal) labelAngleVal.textContent = globalLabelAngle == null ? 'auto' : `${globalLabelAngle}°`;
    const labelDxEl = document.getElementById('schemeLabelDx');
    const labelDyEl = document.getElementById('schemeLabelDy');
    const labelDxVal = document.getElementById('schemeLabelDxVal');
    const labelDyVal = document.getElementById('schemeLabelDyVal');
    if (labelDxEl) labelDxEl.value = String(Number(S.labelDx) || 0);
    if (labelDyEl) labelDyEl.value = String(Number(S.labelDy) || 0);
    if (labelDxVal) labelDxVal.textContent = `${Number(S.labelDx) || 0} px`;
    if (labelDyVal) labelDyVal.textContent = `${Number(S.labelDy) || 0} px`;

    const osmE = document.getElementById('schemeOsmEmbed');

    if (osmE) osmE.checked = S.osmEmbed;

    show('schemeParenRow', mode !== 'metro', false);

    syncSchemeSettingControls();
    syncEditUi();
    applySchemeReadOnly();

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
    const name = openSchemeItem() ? openSchemeItem().name : currentSchemeLabel();
    const safe = String(name || 'scheme').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'scheme';
    return `${safe}-${d}`;

}

function currentSchemeLabel() {
    if (S.mode === 'thermometer') {
        const route = findRouteByKey(S.thermoKey);
        return route ? `Thermometer: ${routeTitle(route, S.thermoKey)}` : 'Thermometer';
    }
    const names = [...(S.checked || [])].map((key) => {
        const route = findRouteByKey(key);
        return routeTitle(route, key);
    });
    const kind = S.mode === 'metro' ? 'Metro' : 'Geographic';
    return `${kind}: ${names.length ? names.join(', ') : 'no routes'}`;
}

function exportEditorWork() {
    switchSchemeEdits();
    const payload = buildEditorWork({
        schemeKey: openSchemeKey(),
        mode: S.mode,
        label: currentSchemeLabel(),
        markers: S.editedMarkers,
        anchorStopId: S.anchorStopId,
        geometryEdits: S.geometryEdits,
        nodeOrders: S.nodeOrders,
        chainBorders: S.chainBorders,
        manual: S.manual,
        lineStyles: { ...currentLineStyleState(), options: currentLineStyleOptions() },
        transferLinks: S.transferLinks,
        directionArrows: S.directionArrows,
        routePills: S.routePills,
        endStopPills: S.endStopPills,
        endStopLists: S.endStopLists,
        sheetExtras: S.sheetExtras,
    });
    const filename = `editor-work-${slug()}.json`;
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
    setStatus(t('ui.schemes.status02', { filename }));
}

async function importEditorWorkFile(file) {
    if (!file || !canEditScheme()) return;
    let raw;
    try {
        raw = JSON.parse(await file.text());
    } catch (e) {
        setStatus(t('ui.schemes.status03'), true);
        return;
    }
    let parsed;
    try {
        parsed = parseEditorWork(raw);
    } catch (e) {
        setStatus(t('ui.schemes.status04', { msg: e.message }), true);
        return;
    }
    switchSchemeEdits();
    const currentKey = openSchemeKey();
    const keyMatch = !parsed.schemeKey || parsed.schemeKey === currentKey;
    const changes = collectEditorChanges();
    const notes = [];
    if (!keyMatch) {
        notes.push(t('ui.schemes.otherScheme', { label: parsed.schemeLabel || t('ui.schemes.unknownScheme') }));
    }
    if (changes.length) {
        notes.push(changes.length === 1 ? t('ui.schemes.oneChange') : t('ui.schemes.manyChanges', { count: changes.length }));
    }
    if (notes.length && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        const ok = window.confirm(`${notes.join(' ')} ${t('ui.schemes.importReplace')}`);
        if (!ok) {
            setStatus(t('ui.schemes.importCancelled'));
            return;
        }
    }
    pushEditHistory();
    const edits = parsed.edits || {};
    S.editedMarkers = JSON.parse(JSON.stringify(edits.markers || {}));
    S.geometryEdits = sanitizeGeometryEdits(edits.geometryEdits);
    S.editorGeometryMeta = null;
    S.anchorStopId = edits.anchorStopId || null;
    S.nodeOrders = JSON.parse(JSON.stringify(edits.nodeOrders || {}));
    S.chainBorders = edits.chainBorders ? { ...edits.chainBorders } : null;
    S.manual = JSON.parse(JSON.stringify(edits.manual || {}));
    S.transferLinks = sanitizeTransferLinks(edits.transferLinks);
    S.directionArrows = sanitizeDirectionArrows(edits.directionArrows);
    S.routePills = sanitizeRoutePills(edits.routePills);
    S.endStopPills = sanitizeEndStopPills(edits.endStopPills);
    S.endStopLists = sanitizeEndStopLists(edits.endStopLists);
    S.sheetExtras = sanitizeSheetExtras(edits.sheetExtras);
    S.selectedSheetItem = null;
    S.transferMode = false;
    S.transferFrom = null;
    S.angleAlignMode = false;
    S.routeAngleMode = false;
    S.routePillMode = false;
    S.endStopListMode = false;
    S.angleRef = null;
    S.directionArrowMode = false;
    S.segmentMoveMode = false;
    S.equalizeMode = false;
    S.equalizeFrom = null;
    S.selectedSegmentEdges = [];
    S.selectedSegmentNodes = [];
    S.segmentSelectionAnchor = null;
    const importedStyles = sanitizeLineStyleState(edits.lineStyles);
    S.routeStyles = importedStyles.routeStyles;
    S.perSegment = importedStyles.perSegment;
    S.segmentStyles = importedStyles.segmentStyles;
    S.outlineWidth = importedStyles.options.outlineWidth;
    S.haloWidth = importedStyles.options.haloWidth;
    S.markerOutlineWidth = importedStyles.options.markerOutlineWidth;
    S.dashLength = importedStyles.options.dashLength;
    S.dashGap = importedStyles.options.dashGap;
    saveLineStyles();
    syncLineStyleLabels();
    S.selectedStop = null;
    S.selectedRouteMarker = null;
    S.selectedTransferLink = null;
    S.selectedWaypoints = [];
    S.selectedStopEndpoints = [];
    S.activeChain = null;
    saveCurrentEdits();
    render();
    setStatus(t('ui.schemes.status05', { name: file.name || 'file' }));
}

function markerSlotsByStop(edits = S.editedMarkers) {
    const out = {};
    for (const [stopKey, edit] of Object.entries(edits || {})) {
        if (!edit || !edit.markerSlots || typeof edit.markerSlots !== 'object') continue;
        const slots = {};
        for (const [rid, slot] of Object.entries(edit.markerSlots)) {
            const n = Number(slot);
            if (Number.isFinite(n)) slots[String(rid)] = Math.round(n);
        }
        if (Object.keys(slots).length) out[String(stopKey)] = slots;
    }
    return out;
}

function markerRowsByStop(edits = S.editedMarkers) {
    const out = {};
    for (const [stopKey, edit] of Object.entries(edits || {})) {
        const rows = Number(edit && edit.markerRows);
        if (Number.isFinite(rows) && rows > 1) out[String(stopKey)] = Math.min(8, Math.round(rows));
    }
    return out;
}

const EDITOR_EXPORT_SELECTOR = '.metro-waypoint, .scheme-editor-only, .scheme-anchor, .scheme-selected, .scheme-drag-guide, .scheme-drag-guides, .scheme-drag-angles, .scheme-align-guides, .scheme-line-align-guides, .scheme-angle-align-guides, #schemeEditGrid, #schemeEditGridDefs, .transfer-link-hit';
const EDITOR_EXPORT_CLASSES = ['edit-selected', 'edit-route-selected', 'edit-anchor', 'edit-transfer-selected', 'edit-transfer-from', 'edit-multi-selected', 'edit-segment-selected', 'angle-reference-edge', 'chain-edge', 'chain-border', 'is-dragging', 'scheme-item-selected'];

function stripEditorExportMarks(svg) {
    svg.removeAttribute?.('data-sheet-width');
    for (const node of svg.querySelectorAll(EDITOR_EXPORT_SELECTOR)) node.remove();
    for (const el of svg.querySelectorAll('*')) {
        if (!el.classList || !el.classList.length) continue;
        for (const name of EDITOR_EXPORT_CLASSES) el.classList.remove(name);
        if (!el.classList.length) el.removeAttribute('class');
    }
}

function editorSvgExport() {
    if (S.activeSubview !== 'editor') return null;
    const root = document.querySelector('#schemeEditCanvas svg');
    if (!root) return null;
    const bounds = S.editorBounds;
    const width = bounds && Number(bounds.width) > 0 ? bounds.width : Number(root.getAttribute('width'));
    const height = bounds && Number(bounds.height) > 0 ? bounds.height : Number(root.getAttribute('height'));
    if (!(width > 0) || !(height > 0)) return null;
    // Clone the live editor drawing so labels, geometry, styles, links and
    // arrows match what the editor shows. Only editor-only handles are removed.
    const svg = root.cloneNode(true);
    stripEditorExportMarks(svg);
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const markup = new XMLSerializer().serializeToString(svg);
    return { markup, width, height };
}

function metroSvgExport() {

    const orderedGeojson = recolorMetro(applyNodeOrdersToGeojson(S.metroGeojson, S.routeOrder, S.nodeOrders));

    const out = renderMetro(document.createElement('div'), orderedGeojson, {

        fontFamily: effectiveFont(), fontSize: S.fontSize, bold: S.bold,

        labelRotation: S.labelRotation, labelAngle: S.labelAngle,
        labelDx: S.labelDx, labelDy: S.labelDy,
        manual: S.manual, sheetSize: S.sheetSize,
        sheetOrientation: S.sheetOrientation,
        markerSlots: markerSlotsByStop(S.editedMarkers),
        markerRows: markerRowsByStop(S.editedMarkers),

        showMarks: S.showMarks, lineSpacing: S.lineSpacing,
        ...lineStyleRenderOptions(),
        maxAggrDist: S.layoutOptions.maxAggrDist, geoPen: S.layoutOptions.geoPen,

    });

    if (!out || !out.svg) return null;

    applyEditsToSvg(out.svg, S.editedMarkers, { endStopPills: S.endStopPills || {} });
    renderTransferLinks(out.svg, S.transferLinks);
    renderDirectionArrows(out.svg, S.directionArrows || []);
    renderRoutePills(out.svg, S.routePills || [], routePillOptions());
    renderEndStopLists(out.svg, S.endStopLists || [], endStopListOptions());
    renderSheetExtras(out.svg, S.sheetExtras || {}, sheetExtrasOptions({ sheetWidth: out.width, sheetHeight: out.height }));

    const svg = out.svg.cloneNode(true);

    stripEditorExportMarks(svg);

    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    svg.setAttribute('width', String(out.width));

    svg.setAttribute('height', String(out.height));

    const markup = new XMLSerializer().serializeToString(svg);

    return { markup, width: out.width, height: out.height };

}

function exportSvgMarkup(svgText) {
    try {
        const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
        const root = doc.documentElement;
        if (root && root.nodeName.toLowerCase() !== 'parsererror') {
            stripEditorExportMarks(root);
            applyEditsToSvg(root, S.editedMarkers, { endStopPills: S.endStopPills || {} });
            renderTransferLinks(root, S.transferLinks);
            renderDirectionArrows(root, S.directionArrows || []);
            renderRoutePills(root, S.routePills || [], routePillOptions());
            renderEndStopLists(root, S.endStopLists || [], endStopListOptions());
            renderSheetExtras(root, S.sheetExtras || {}, sheetExtrasOptions());
            return new XMLSerializer().serializeToString(root);
        }
    } catch (e) {
        console.warn('[schemes] Could not apply edits to export:', e);
    }
    return svgText;
}

async function downloadSvg() {

    setStatus(t('ui.schemes.status06'));

    let text, width, height;

    // In the Editor, export the live drawing so the file matches the canvas.
    const editorOut = editorSvgExport();
    // Otherwise render the Build scheme.
    if (editorOut) {
        text = `<?xml version="1.0" encoding="UTF-8"?>\n${editorOut.markup}`;
        width = editorOut.width;
        height = editorOut.height;
    } else if (S.mode === 'metro' && S.metroGeojson) {

        const out = metroSvgExport();

        if (!out) { setStatus(t('ui.schemes.status07'), true); return; }

        text = `<?xml version="1.0" encoding="UTF-8"?>\n${out.markup}`;

        width = out.width;

        height = out.height;

    } else {

        const { result } = buildCurrent({ withBg: !(S.mode === 'geographic' && S.osm && !S.osmEmbed) });

        if (!result) { setStatus(t('ui.schemes.status08'), true); return; }

        text = `<?xml version="1.0" encoding="UTF-8"?>\n${exportSvgMarkup(result.svg)}`;

        width = result.bounds.width;

        height = result.bounds.height;

    }

    const overflow = measureSvgOverflow(text, width, height);
    if (overflow.length) {
        setStatus(t('ui.schemes.statusOverflow', { count: overflow.length }), true);
        return;
    }

    const filename = `${slug()}.svg`;

    // Ask the save dialog before any await, while the click still counts as a user gesture.

    const target = await pickSaveTarget(filename, 'image/svg+xml', ['.svg']);

    if (target === 'aborted') { setStatus(''); return; }

    try {

        const blob = new Blob([text], { type: 'image/svg+xml;charset=utf-8' });

        const ok = await writeSavedFile(target, blob, filename);

        setStatus(ok ? t('ui.schemes.status09') : '');

    } catch (e) {

        console.error('[schemes] SVG export failed:', e);

        setStatus(t('ui.schemes.status10', { msg: e.message }), true);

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

    setStatus(t('ui.schemes.status11'));

    let svgText, width, height;

    // In the Editor, export the live drawing so the PNG matches the canvas.
    const editorOut = editorSvgExport();
    // Otherwise render the Build scheme.
    if (editorOut) {
        svgText = `<?xml version="1.0" encoding="UTF-8"?>\n${editorOut.markup}`;
        width = editorOut.width;
        height = editorOut.height;
    } else if (S.mode === 'metro' && S.metroGeojson) {

        const out = metroSvgExport();

        if (!out) { setStatus(t('ui.schemes.status07'), true); return; }

        svgText = `<?xml version="1.0" encoding="UTF-8"?>\n${out.markup}`;

        width = out.width;

        height = out.height;

    } else {

        const { result } = buildCurrent({ withBg: true });

        if (!result) { setStatus(t('ui.schemes.status08'), true); return; }

        svgText = `<?xml version="1.0" encoding="UTF-8"?>\n${exportSvgMarkup(result.svg)}`;

        width = result.bounds.width;

        height = result.bounds.height;

    }

    const overflow = measureSvgOverflow(svgText, width, height);
    if (overflow.length) {
        setStatus(t('ui.schemes.statusOverflow', { count: overflow.length }), true);
        return;
    }

    const filename = `${slug()}.png`;

    // Ask the save dialog before the async rasterise, while the click is a user gesture.

    const target = await pickSaveTarget(filename, 'image/png', ['.png']);

    if (target === 'aborted') { setStatus(''); return; }

    try {

        const blob = await svgToPngBlob(svgText, width, height);

        const ok = await writeSavedFile(target, blob, filename);

        setStatus(ok ? t('ui.schemes.status12') : '');

    } catch (e) {

        console.error('[schemes] PNG export failed:', e);

        setStatus(t('ui.schemes.status13', { msg: e.message }), true);

    }

}

function toggleManual(key, patch) {

    if (!canEditScheme()) return;
    const cur = { ...(S.manual[key] || {}) };

    S.manual[key] = { ...cur, ...patch };

    const m = S.manual[key];

    const empty = !m.tag && (!m.side || m.side === 'auto') && m.rotation == null && m.labelRotation == null && !m.hiddenLabel && !m.highlight;

    if (empty) delete S.manual[key];

}

function saveAlignPrefs() {
    try {
        localStorage.setItem('schemeAlignPrefs', JSON.stringify({
            enabled: S.alignEnabled !== false,
            alignX: S.alignX !== false,
            alignY: S.alignY !== false,
            showAngles: S.showAngles !== false,
        }));
    } catch (err) { /* noop */ }
}

function wireEvents() {

    const controls = document.getElementById('schemeControls');

    const preview = document.getElementById('schemePreview');

    const editorControls = document.getElementById('schemeEditorControls');
    const editorToolbar = document.getElementById('schemeEditorToolbar');
    let markerRotationPushed = false;
    let routeMarkerRotationPushed = false;
    let labelRotationPushed = false;
    let labelAnglePushed = false;
    let labelDxPushed = false;
    let labelDyPushed = false;

    const stopList = document.getElementById('schemeStopList');

    editorToolbar?.addEventListener('click', (e) => {

        const t = e.target;

        if (t.id === 'schemeUndoBtn') undoEdit();
        else if (t.id === 'schemeRedoBtn') redoEdit();
        else if (t.id === 'schemeResetAllBtn') resetAllEdits();
        else if (t.id === 'schemeEditorDownloadSvg') downloadSvg();
        else if (t.id === 'schemeEditorDownloadPng') downloadPng();
        else if (t.id === 'schemeEditorExportWorkBtn') exportEditorWork();
        else if (t.id === 'schemeEditorImportWorkBtn') { if (canEditScheme()) document.getElementById('schemeEditorImportWorkInput')?.click(); }

    });

    editorToolbar?.addEventListener('change', (e) => {

        const t = e.target;

        if (t.id === 'schemeEditorImportWorkInput') {
            const file = t.files && t.files[0];
            t.value = '';
            if (!canEditScheme()) return;
            void importEditorWorkFile(file);
        }

    });

    editorControls?.addEventListener('click', (e) => {

        if (!canEditScheme()) return;
        const t = e.target;
        const revertBtn = t.closest?.('[data-revert-kind]');
        if (revertBtn) {
            revertEditorChange(revertBtn.getAttribute('data-revert-kind'), revertBtn.getAttribute('data-revert-key'));
            return;
        }
        const focusBtn = t.closest?.('[data-check-focus-kind]');
        if (focusBtn) {
            focusSchemeIssue(focusBtn.getAttribute('data-check-focus-kind'), focusBtn.getAttribute('data-check-focus-key'));
            return;
        }
        if (t.id === 'schemeRunCheckBtn') { runSchemeCheck(); return; }
        if (t.id === 'schemeRefreshDataBtn') { refreshSchemeFromWorkspace(); return; }
        const toolBtn = t.closest?.('#schemeToolPicker [data-scheme-tool]');
        if (toolBtn) {
            if (!toolBtn.disabled) selectEditorTool(toolBtn.getAttribute('data-scheme-tool'));
            return;
        }

        if (t.id === 'schemeResetStopBtn') { resetSelectedEdit(); }
        else if (t.id === 'schemeOctilinearBtn') applyOctilinearGeometry({ history: true, render: true });
        else if (t.id === 'schemeDeleteWaypointBtn') deleteWaypointsFromSelection();
        else if (t.id === 'schemeResetMarkersBtn') resetSelectedMarkerSlots();
        else if (t.id === 'schemeSnapCapsuleBtn') snapSelectedCapsuleRotation();

        else if (t.closest?.('#schemeEditorEditGroupsBtn')) openEditGroupsModal();

        else if (t.id === 'schemeEditorSelectAllRoutes') {
            selectAllEditorRoutes();
            return;
        }
        else if (t.id === 'schemeEditorClearRoutes') {
            clearEditorRoutes();
            return;
        }
        else if (t.id === 'schemeEditorAddRouteBtn') {
            S.addRoutePickerOpen = true;
            S.removeRoutePickerOpen = false;
            renderAddRoutePicker();
            renderRemoveRoutePicker();
            return;
        }
        else if (t.id === 'schemeEditorRemoveRouteBtn') {
            S.removeRoutePickerOpen = true;
            S.addRoutePickerOpen = false;
            renderAddRoutePicker();
            renderRemoveRoutePicker();
            return;
        }
        else if (t.id === 'schemeEditorRemoveRouteCancel') {
            S.removeRoutePickerOpen = false;
            renderRemoveRoutePicker();
            return;
        }
        else if (t.id === 'schemeEditorRemoveRouteConfirm') {
            const select = document.getElementById('schemeEditorRemoveRouteSelect');
            removeSchemeRouteFromSelection(select ? select.value : '');
            return;
        }
        else if (t.id === 'schemeEditorAddRouteCancel') {
            S.addRoutePickerOpen = false;
            renderAddRoutePicker();
            return;
        }
        else if (t.id === 'schemeEditorAddRouteConfirm') {
            const select = document.getElementById('schemeEditorAddRouteSelect');
            addSchemeRouteToSelection(select ? select.value : '');
            return;
        }
        else if (t.id === 'schemeChainResetBtn') resetActiveChainOrder();
        else if (t.closest?.('#schemeChainSavedList [data-chain-key]')) {
            const btn = t.closest('[data-chain-key]');
            const key = btn ? btn.getAttribute('data-chain-key') : null;
            const host = document.getElementById('schemeChainSavedList');
            const entry = key && host && host._chainOrderTargets ? host._chainOrderTargets.get(key) : null;
            if (entry) {
                S.chainBorders = { start: String(entry.start), end: String(entry.end) };
                saveNodeOrders();
                render();
            }
        }

    });

    editorControls?.addEventListener('change', (e) => {

        if (!canEditScheme()) return;
        const t = e.target;

        if (t.id === 'sheetShowTitle' || t.id === 'sheetShowLegend') {
            const next = { ...(S.sheetExtras || {}) };
            if (t.id === 'sheetShowTitle') { if (t.checked) delete next.showTitle; else next.showTitle = false; }
            else { if (t.checked) delete next.showLegend; else next.showLegend = false; }
            pushEditHistory();
            S.sheetExtras = sanitizeSheetExtras(next);
            saveCurrentEdits();
            render();
            return;
        }
        if (t.dataset?.schemeEditorRoute) {
            const key = t.dataset.schemeEditorRoute;
            const row = allRouteRows().find((r) => r.key === key);
            if (!row) { renderEditorRouteChecklist(); return; }
            const ref = routeRefFor(row.op, row.name, row.route);
            const result = t.checked
                ? applySchemeRouteSelection({ addKeys: [key], renderNow: true })
                : applySchemeRouteSelection({ removeTargets: [ref.uid], renderNow: true });
            if (result.ok) {
                if (t.checked) setStatus(t('ui.schemes.statusRouteAdded', { name: ref.name }));
                else setStatus(t('ui.schemes.statusRouteRemoved', { name: row.name }));
            } else {
                renderEditorRouteChecklist();
            }
            return;
        }
        if (t.dataset?.schemeEditorRouteMissing) {
            if (!removeSchemeRouteFromSelection(t.dataset.schemeEditorRouteMissing)) renderEditorRouteChecklist();
            return;
        }
        if (t.dataset?.schemeColor) { changeRouteColor(t.dataset.schemeColor, t.value); return; }
        if (t.dataset?.schemeStyle) setRouteStyle(t.dataset.schemeStyle, t.value);
        else if (t.dataset?.schemePerSegment !== undefined) setPerSegment(t.dataset.schemePerSegment, t.checked);
        else if (t.dataset?.schemeSegmentStyle) setSegmentStyle(t.dataset.schemeSegmentStyle, t.dataset.segmentId, t.value);
        else if (t.id === 'schemeEditorRemoveRouteSelect') { updateRemoveRouteWarning(); return; }
        else if (t.id === 'markerShapeSelect') updateSelectedEdit({ shape: t.value === 'default' ? null : t.value });
        else if (t.id === 'markerRowsSelect') {
            const rows = Number(t.value);
            updateSelectedEdit({ markerRows: Number.isFinite(rows) && rows > 1 ? Math.min(4, Math.round(rows)) : null });
        }

        else if (t.id === 'routeMarkerSelect') { S.selectedRouteMarker = t.value || null; syncEditUi(); }
        else if (t.id === 'routeMarkerShapeSelect') {
            const key = S.selectedStop;
            const rid = S.selectedRouteMarker;
            if (!key || !rid) return;
            const cur = (S.editedMarkers || {})[key] || {};
            const map = { ...(cur.markerShapes || {}) };
            if (t.value === 'default') delete map[rid]; else map[rid] = t.value;
            updateSelectedEdit({ markerShapes: Object.keys(map).length ? map : null });
        }
        else if (t.id === 'routeMarkerRotationSlider') { routeMarkerRotationPushed = false; }
        else if (t.id === 'markerRotationSlider') { markerRotationPushed = false; }
        else if (t.id === 'editorLabelRotation') { labelRotationPushed = false; }
        else if (t.id === 'editorLabelAngle') { labelAnglePushed = false; }
        else if (t.id === 'editorLabelSide') {
            const key = S.selectedStop;
            if (key) {
                pushEditHistory();
                toggleManual(key, { side: t.value });
                render();
            }
        }
        else if (t.id === 'editorLabelRotationAuto') {
            const key = S.selectedStop;
            if (key) {
                const slider = document.getElementById('editorLabelRotation');
                const value = Number(slider ? slider.value : 0) || 0;
                pushEditHistory();
                toggleManual(key, { rotation: t.checked ? null : value });
                render();
            }
        }
        else if (t.id === 'editorLabelAngleAuto') {
            const key = S.selectedStop;
            if (key) {
                const slider = document.getElementById('editorLabelAngle');
                const value = Number(slider ? slider.value : 0) || 0;
                pushEditHistory();
                toggleManual(key, { labelRotation: t.checked ? null : value });
                render();
            }
        }

        else if (t.id === 'schemeDirectionArrowDir') {
            S.directionArrowDir = t.value === 'reverse' ? 'reverse' : 'forward';
            syncEditUi();
        }
        else if (t.id === 'schemeTransferStyle') {
            S.transferStyle = t.value === 'dotted' ? 'dotted' : 'connector';
            syncEditUi();
        }

        else if (t.id === 'schemeShowGuides') {
            S.showGuides = !!t.checked;
            try { localStorage.setItem('schemeShowGuides', S.showGuides ? '1' : '0'); } catch (err) { /* noop */ }
            if (!S.showGuides) {
                const root = document.querySelector('#schemeEditCanvas svg');
                if (root) clearDragGuides(root);
            }
        }
        else if (t.id === 'schemeAlignEnabled') {
            S.alignEnabled = !!t.checked;
            saveAlignPrefs();
            syncEditUi();
        }
        else if (t.id === 'schemeAlignX') {
            S.alignX = !!t.checked;
            saveAlignPrefs();
            syncEditUi();
        }
        else if (t.id === 'schemeAlignY') {
            S.alignY = !!t.checked;
            saveAlignPrefs();
            syncEditUi();
        }
        else if (t.id === 'schemeOctilinearMode') {
            S.octilinearMode = !!t.checked;
            syncEditUi();
            setStatus(S.octilinearMode ? tr('ui.schemes.status22') : '');
        }
        else if (t.id === 'schemeShowAngles') {
            S.showAngles = !!t.checked;
            saveAlignPrefs();
            const root = document.querySelector('#schemeEditCanvas svg');
            if (root && !S.showAngles) {
                for (const g of root.querySelectorAll('.scheme-drag-angles')) g.remove();
            }
        }

        else if (t.id === 'editorSheetSizeSel') {
            S.sheetSize = t.value; S.view = null; S.editorView = null; syncSheetSelects(); render();
        }
        else if (t.id === 'editorSheetOrientationSel') {
            S.sheetOrientation = t.value === 'portrait' ? 'portrait' : 'landscape'; S.view = null; S.editorView = null; syncSheetSelects(); render();
        }
        else if (t.id === 'schemeChainStart' || t.id === 'schemeChainEnd') {
            const startSel = document.getElementById('schemeChainStart');
            const endSel = document.getElementById('schemeChainEnd');
            const start = t.id === 'schemeChainStart' ? t.value : (startSel ? startSel.value : '');
            const end = t.id === 'schemeChainEnd' ? t.value : (endSel ? endSel.value : '');
            S.chainBorders = { start, end };
            saveNodeOrders();
            render();
        }

    });

    editorControls?.addEventListener('pointerdown', (e) => {
        if (e.target?.id === 'markerRotationSlider') markerRotationPushed = false;
        if (e.target?.id === 'routeMarkerRotationSlider') routeMarkerRotationPushed = false;
        if (e.target?.id === 'editorLabelRotation') labelRotationPushed = false;
        if (e.target?.id === 'editorLabelAngle') labelAnglePushed = false;
        if (e.target?.id === 'editorLabelDx') labelDxPushed = false;
        if (e.target?.id === 'editorLabelDy') labelDyPushed = false;
    });

    editorControls?.addEventListener('keydown', (e) => {
        if (e.target?.id === 'markerRotationSlider' && !e.repeat) markerRotationPushed = false;
        if (e.target?.id === 'routeMarkerRotationSlider' && !e.repeat) routeMarkerRotationPushed = false;
        if (e.target?.id === 'editorLabelRotation' && !e.repeat) labelRotationPushed = false;
        if (e.target?.id === 'editorLabelAngle' && !e.repeat) labelAnglePushed = false;
        if (e.target?.id === 'editorLabelDx' && !e.repeat) labelDxPushed = false;
        if (e.target?.id === 'editorLabelDy' && !e.repeat) labelDyPushed = false;
    });

    // Ctrl/Cmd+Z undoes and Ctrl/Cmd+Shift+Z (or Ctrl+Y) redoes in the editor.
    // Skip when focus is in a text field or other input so typing keeps its own undo.
    document.addEventListener('keydown', (e) => {
        if (!canEditScheme()) return;
        if (S.activeSubview !== 'editor' || !(e.ctrlKey || e.metaKey) || e.isComposing || e.altKey) return;
        const panel = document.querySelector('#tabPanel-schemes .subview-panel[data-subview="editor"]');
        if (!panel?.classList.contains('is-active') || panel.parentElement?.closest('[aria-hidden="true"]')) return;
        const key = String(e.key || '').toLowerCase();
        const redo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey);
        if (!redo && key !== 'z') return;
        const target = e.target instanceof Element ? e.target : document.activeElement;
        if (target?.matches?.('input, textarea, select') || target?.isContentEditable) return;
        const h = S.editHistory;
        if (redo ? !h?.redo.length : !h?.undo.length) return;
        e.preventDefault();
        if (redo) redoEdit();
        else undoEdit();
    });

    // Delete or Backspace removes selected waypoints, or all waypoints between
    // two Shift+clicked stops. Skip text fields and dialogs so typing is safe.
    document.addEventListener('keydown', (e) => {
        if (!canEditScheme()) return;
        if (S.activeSubview !== 'editor' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
        const keyName = String(e.key || '');
        if (keyName !== 'Delete' && keyName !== 'Backspace') return;
        const panel = document.querySelector('#tabPanel-schemes .subview-panel[data-subview="editor"]');
        if (!panel?.classList.contains('is-active') || panel.parentElement?.closest('[aria-hidden="true"]')) return;
        const target = e.target instanceof Element ? e.target : document.activeElement;
        if (target?.matches?.('input, textarea, select') || target?.isContentEditable) return;
        if (document.querySelector('.modal-backdrop, dialog[open]')) return;
        if (S.selectedSheetItem) {
            e.preventDefault();
            deleteSelectedSheetItem();
            return;
        }
        if (S.selectedTransferLink) {
            e.preventDefault();
            deleteSelectedTransferLink();
            return;
        }
        if (selectedWaypointIds().length || selectedStopRangeIds().length === 2) {
            e.preventDefault();
            deleteWaypointsFromSelection();
        }
    });

    // Tool hotkeys, Esc to Select, and arrow-key nudge for the selected sheet item.
    document.addEventListener('keydown', (e) => {
        if (!canEditScheme()) return;
        if (S.activeSubview !== 'editor' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
        const panel = document.querySelector('#tabPanel-schemes .subview-panel[data-subview="editor"]');
        if (!panel?.classList.contains('is-active') || panel.parentElement?.closest('[aria-hidden="true"]')) return;
        const target = e.target instanceof Element ? e.target : document.activeElement;
        if (target?.matches?.('input, textarea, select') || target?.isContentEditable) return;
        if (document.querySelector('.modal-backdrop, dialog[open]')) return;
        const keyName = String(e.key || '');
        if (keyName === 'Escape') {
            if (activeEditorTool() !== 'select') {
                selectEditorTool('select');
                e.preventDefault();
            } else if (S.selectedSheetItem) {
                S.selectedSheetItem = null;
                paintSelectedSheetItem(editorRootEl());
                syncEditUi();
                e.preventDefault();
            }
            return;
        }
        if (keyName.startsWith('Arrow') && S.selectedSheetItem) {
            if (nudgeSelectedSheetItem(e)) e.preventDefault();
            return;
        }
        if (keyName.length !== 1) return;
        const tool = TOOL_KEYS[keyName.toLowerCase()];
        if (!tool || editorToolUnavailable(tool)) return;
        selectEditorTool(tool);
        e.preventDefault();
    });

    editorControls?.addEventListener('input', (e) => {
        const t = e.target;
        if (t?.id === 'schemeEditorRouteFilter') {
            renderEditorRouteChecklist();
            return;
        }
        if (!canEditScheme()) return;
        if (t?.id === 'sheetTitleInput' || t?.id === 'sheetSubtitleInput') {
            const next = { ...(S.sheetExtras || {}) };
            if (t.id === 'sheetTitleInput') { if (t.value.trim()) next.title = t.value; else delete next.title; }
            else { if (t.value.trim()) next.subtitle = t.value; else delete next.subtitle; }
            S.sheetExtras = sanitizeSheetExtras(next);
            saveCurrentEdits();
            render();
            return;
        }
        if (t?.dataset?.lineStyleOption) {
            applyLineStyleOption(t.dataset.lineStyleOption, t.value);
            return;
        }
        if (t?.id === 'editorLabelDx' || t?.id === 'editorLabelDy') {
            const key = S.selectedStop;
            if (!key) return;
            const isX = t.id === 'editorLabelDx';
            const value = Number(t.value) || 0;
            const valEl = document.getElementById(isX ? 'editorLabelDxVal' : 'editorLabelDyVal');
            if (valEl) valEl.textContent = `${value} px`;
            const cur = (S.editedMarkers || {})[key] || {};
            const labelDx = isX ? (value ? value : null) : (cur.labelDx != null ? cur.labelDx : null);
            const labelDy = isX ? (cur.labelDy != null ? cur.labelDy : null) : (value ? value : null);
            if (isX) { if (!labelDxPushed) { pushEditHistory(); labelDxPushed = true; } }
            else if (!labelDyPushed) { pushEditHistory(); labelDyPushed = true; }
            updateSelectedEdit({ labelDx, labelDy }, { history: false });
            return;
        }
        if (t?.id === 'routeMarkerRotationSlider') {
            const key = S.selectedStop;
            const rid = S.selectedRouteMarker;
            if (!key || !rid) return;
            const value = ((Math.round((Number(t.value) || 0) / 15) * 15) % 360 + 360) % 360;
            const valEl = document.getElementById('routeMarkerRotationVal');
            if (valEl) valEl.textContent = `${value}°`;
            const noteEl = document.getElementById('routeMarkerRotationNote');
            if (noteEl) noteEl.textContent = value ? `Custom ${value}° for route ${rid}` : `Default 0° for route ${rid}`;
            if (!routeMarkerRotationPushed) {
                pushEditHistory();
                routeMarkerRotationPushed = true;
            }
            const cur = (S.editedMarkers || {})[key] || {};
            const map = { ...(cur.markerRotations || {}) };
            if (value) map[rid] = value; else delete map[rid];
            updateSelectedEdit({ markerRotations: Object.keys(map).length ? map : null }, { history: false });
            return;
        }
        if (t?.id === 'editorLabelAngle') {
            const key = S.selectedStop;
            if (!key) return;
            const value = Number(t.value) || 0;
            const autoEl = document.getElementById('editorLabelAngleAuto');
            if (autoEl) autoEl.checked = false;
            const valEl = document.getElementById('editorLabelAngleVal');
            if (valEl) valEl.textContent = `${value}°`;
            const noteEl = document.getElementById('editorLabelAngleNote');
            if (noteEl) noteEl.textContent = `Custom ${value}° around marker · 0° right, 90° below`;
            if (!labelAnglePushed) {
                pushEditHistory();
                labelAnglePushed = true;
            }
            toggleManual(key, { labelRotation: value });
            render();
            return;
        }
        if (t?.id === 'editorLabelRotation') {
            const key = S.selectedStop;
            if (!key) return;
            const value = Number(t.value) || 0;
            const autoEl = document.getElementById('editorLabelRotationAuto');
            if (autoEl) autoEl.checked = false;
            const valEl = document.getElementById('editorLabelRotationVal');
            if (valEl) valEl.textContent = `${value}°`;
            const noteEl = document.getElementById('editorLabelRotationNote');
            if (noteEl) noteEl.textContent = `Custom text ${value}° · global ${S.labelRotation}°`;
            if (!labelRotationPushed) {
                pushEditHistory();
                labelRotationPushed = true;
            }
            toggleManual(key, { rotation: value });
            render();
            return;
        }
        if (t?.id !== 'markerRotationSlider') return;
        const value = Number(t.value) || 0;
        const valEl = document.getElementById('markerRotationVal');
        if (valEl) valEl.textContent = `${value}°`;
        const noteEl = document.getElementById('markerRotationNote');
        if (noteEl) noteEl.textContent = `Custom ${value}° · global ${S.labelRotation}°`;
        if (!S.selectedStop) return;
        if (!markerRotationPushed) {
            pushEditHistory();
            markerRotationPushed = true;
        }
        updateSelectedEdit({ rotation: value }, { history: false });
    });

    controls?.addEventListener('change', (e) => {

        if (!canEditScheme()) return;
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

        } else if (t.id === 'schemeSegmentLabels') {
            S.showSegmentLabels = !!t.checked; render();
        } else if (t.id === 'schemeLabelAngleAuto') {
            const slider = document.getElementById('schemeLabelAngle');
            const value = ((Math.round((Number(slider ? slider.value : 0) || 0) / 15) * 15) % 360 + 360) % 360;
            S.labelAngle = t.checked ? null : value;
            const val = document.getElementById('schemeLabelAngleVal');
            if (val) val.textContent = S.labelAngle == null ? 'auto' : `${value}°`;
            render();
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

                        S.sheetSize = t.value; S.view = null; S.editorView = null; syncSheetSelects(); render();
        } else if (t.id === 'schemeSheetOrientationSel') {
            S.sheetOrientation = t.value === 'portrait' ? 'portrait' : 'landscape'; S.view = null; S.editorView = null; syncSheetSelects(); render();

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

            changeRouteColor(t.dataset.schemeColor, t.value);

        } else if (t.dataset?.schemeStyle) {
            setRouteStyle(t.dataset.schemeStyle, t.value);
        } else if (t.dataset?.schemePerSegment !== undefined) {
            setPerSegment(t.dataset.schemePerSegment, t.checked);
        } else if (t.dataset?.schemeSegmentStyle) {
            setSegmentStyle(t.dataset.schemeSegmentStyle, t.dataset.segmentId, t.value);
        } else if (t.id === 'schemeDownloadSvg') {

            downloadSvg();

        } else if (t.id === 'schemeDownloadPng') {

            downloadPng();

        }

    });

        controls?.addEventListener('input', (e) => {

        const t = e.target;
        if (t.id === 'schemeRouteFilter') { renderRouteChecklists(); return; }
        if (t.id === 'schemeStopFilter') { renderStopOptions(); return; }
        if (!canEditScheme()) return;
        if (t.id === 'schemeFontCustom') { S.fontCustom = t.value; render();         } else if (t.id === 'schemeFontSize') {

            S.fontSize = Number(t.value) || 13;

            const v = document.getElementById('schemeFontSizeVal');

            if (v) v.textContent = String(S.fontSize);

            render();

        } else if (t.id === 'schemeLineSpacing') {

            applyLineSpacing(t.value);

        } else if (t.dataset?.lineStyleOption || t.id === 'schemeOutlineWidth' || t.id === 'schemeHaloWidth' || t.id === 'schemeMarkerOutlineWidth' || t.id === 'schemeDashLength' || t.id === 'schemeDashGap') {
            const key = t.dataset?.lineStyleOption || (t.id.replace(/^scheme/, '').replace(/^./, (ch) => ch.toLowerCase()));
            applyLineStyleOption(key, t.value);
        } else if (t.id === 'schemeMaxAggrDist' || t.id === 'schemeGeoPen') {

            updateLayoutOption(t.id, t.value, false);

        }         else if (t.id === 'schemeLabelRotation') {

            S.labelRotation = Number(t.value) || 0;

            const v = document.getElementById('schemeLabelRotationVal');

            if (v) v.textContent = `${S.labelRotation}°`;

            render();

        } else if (t.id === 'schemeLabelAngle') {
            const value = ((Math.round((Number(t.value) || 0) / 15) * 15) % 360 + 360) % 360;
            S.labelAngle = value;
            const autoEl = document.getElementById('schemeLabelAngleAuto');
            if (autoEl) autoEl.checked = false;
            const v = document.getElementById('schemeLabelAngleVal');
            if (v) v.textContent = `${value}°`;
            render();
        } else if (t.id === 'schemeLabelDx' || t.id === 'schemeLabelDy') {
            const isX = t.id === 'schemeLabelDx';
            const value = Number(t.value) || 0;
            if (isX) S.labelDx = value; else S.labelDy = value;
            const v = document.getElementById(isX ? 'schemeLabelDxVal' : 'schemeLabelDyVal');
            if (v) v.textContent = `${value} px`;
            render();
        }

        else if (t.id === 'schemeFirstN') {

            S.firstN = Number(t.value) || 8;

            const v = document.getElementById('schemeFirstNVal');

            if (v) v.textContent = String(S.firstN);

            if (S.firstNEnabled) { autoSelectFromStop(); S.view = null; render(); }

        } else if (t.dataset?.schemeColor) {

            if (canEditRouteColor()) {
                const preview = normalizeRouteColor(t.value);
                if (preview) S.colors[t.dataset.schemeColor] = preview;
            }

        }

    });

    controls?.addEventListener('click', (e) => {

        const t = e.target;
        const isDownload = t.id === 'schemeDownloadSvg' || t.id === 'schemeDownloadPng';
        if (!isDownload && !canEditScheme()) return;

        if (t.id === 'schemeSelectAll') {

            if (!canEditScheme()) return;
            for (const r of filteredRouteRows()) S.checked.add(r.key);

            S.view = null; render();
            saveOpenSchemeSettings();

        } else if (t.closest?.('[data-scheme-route-toggle]')) {
            const key = t.closest('[data-scheme-route-toggle]').getAttribute('data-scheme-route-toggle');
            if (key) {
                if (!S.expandedRoutes) S.expandedRoutes = new Set();
                if (S.expandedRoutes.has(key)) S.expandedRoutes.delete(key); else S.expandedRoutes.add(key);
                renderRouteChecklists();
            }

        } else if (t.id === 'schemeClear') {

            if (!canEditScheme()) return;
            S.checked.clear(); S.view = null; render();
            saveOpenSchemeSettings();

        } else if (t.id === 'schemeDownloadSvg') downloadSvg();

        else if (t.id === 'schemeDownloadPng') downloadPng();

        else if (t.closest?.('#schemeEditGroupsBtn')) {

            openEditGroupsModal();

        }

    });

    const selectorRoot = document.getElementById('schemeSelector');
    selectorRoot?.addEventListener('click', (e) => {
        const target = e.target;
        if (target.closest?.('#schemeSelectorToggle')) {
            S.schemeSelectorOpen = !S.schemeSelectorOpen;
            renderSchemeSelector();
            return;
        }
        const pick = target.closest?.('[data-scheme-pick]');
        if (pick) {
            openSchemeById(pick.getAttribute('data-scheme-pick'));
            return;
        }
        if (target.closest?.('#schemeCreateBtn')) { createSchemeSelection(); return; }
        if (target.closest?.('#schemeRenameBtn')) { renameOpenScheme(); return; }
        if (target.closest?.('#schemeDeleteBtn')) { deleteOpenScheme(); return; }
    });

    const saveSettingsChange = (e) => {
        if (!canEditScheme() || !isSchemeSettingControl(e.target)) return;
        saveOpenSchemeSettings();
    };
    controls?.addEventListener('change', saveSettingsChange);
    editorControls?.addEventListener('change', saveSettingsChange);
    controls?.addEventListener('input', (e) => {
        if (!canEditScheme() || !isSchemeSettingControl(e.target)) return;
        const type = String(e.target.type || '').toLowerCase();
        if (type === 'checkbox' || type === 'radio' || e.target.tagName === 'SELECT') return;
        saveOpenSchemeSettings();
    });

    ensureEditGroupModalWired(document.getElementById('schemeEditGroupModal'));

    stopList?.addEventListener('change', (e) => {

        if (!canEditScheme()) return;
        const t = e.target;

        if (t.id === 'schemeHideAll') {

            const want = !!t.checked;

            const nodes = (S.lastResult && S.lastResult.nodes) || [];

            for (const n of nodes) {

                const cur = { ...(S.manual[n.key] || {}) };

                S.manual[n.key] = { ...cur, hiddenLabel: want };

                if (!want && !cur.tag && (!cur.side || cur.side === 'auto') && cur.rotation == null && cur.labelRotation == null && !cur.highlight) {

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

        if (!canEditScheme()) return;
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

            if (!canEditScheme()) return;
            delete S.manual[t.dataset.nodeKey];

            if (S.selectedNodeKey === t.dataset.nodeKey) S.selectedNodeKey = null;

            render();

            return;

        }

        const row = t.closest?.('[data-stop-row]');

        if (row && !t.dataset?.manual) {

            const key = row.dataset.stopRow;

            S.selectedNodeKey = S.selectedNodeKey === key ? null : key;

            renderStopList();

        }

    });

    function svgPointFromEvent(host, e) {
        const svg = host?.querySelector('svg');
        if (!svg) return null;
        try {
            const pt = svg.createSVGPoint();
            pt.x = e.clientX; pt.y = e.clientY;
            const ctm = svg.getScreenCTM();
            if (ctm && typeof pt.matrixTransform === 'function') {
                const q = pt.matrixTransform(ctm.inverse());
                return { x: q.x, y: q.y };
            }
        } catch (err) { /* fall through */ }
        const vb = (svg.getAttribute('viewBox') || '').split(/[ ,]+/).map(Number);
        const rect = svg.getBoundingClientRect();
        if (vb.length === 4 && rect.width && rect.height) {
            return { x: vb[0] + (e.clientX - rect.left) / rect.width * vb[2], y: vb[1] + (e.clientY - rect.top) / rect.height * vb[3] };
        }
        return null;
    }

    function wirePanZoom(host, getView, setView, apply, boundsOf, options = {}) {
        if (!host) return;
        let drag = null;
        const isMarker = (target) => !!target?.closest?.('.scheme-stop, .metro-stop');
        const isTransferLink = (target) => !!target?.closest?.('.scheme-transfer-link');
        const isControl = (target) => !!target?.closest?.('.scheme-edit-control');
        host.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 && e.button !== 1) return;
            if (isControl(e.target)) return;
            // A left click on a transfer link selects or deletes it; do not pan.
            if (e.button === 0 && isTransferLink(e.target)) return;
            // A left drag on a stop belongs to the editor's stop drag, not panning.
            if (e.button === 0 && isMarker(e.target)) return;
            const svg = host.querySelector('svg');
            const v = getView();
            if (!svg || !v) return;
            const rect = svg.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            let inv = null;
            try {
                const ctm = svg.getScreenCTM?.();
                const inverse = ctm && typeof ctm.inverse === 'function' ? ctm.inverse() : null;
                if (inverse) inv = { a: inverse.a, b: inverse.b, c: inverse.c, d: inverse.d };
            } catch (err) { /* fall back to the SVG rect */ }
            drag = {
                pointerId: e.pointerId, button: e.button,
                startX: e.clientX, startY: e.clientY,
                view: { ...v }, rectW: rect.width, rectH: rect.height,
                inv, moved: false,
            };
            try { host.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
            if (e.button === 1) e.preventDefault();
        });
        host.addEventListener('pointermove', (e) => {
            if (!drag || e.pointerId !== drag.pointerId) return;
            const dxPx = e.clientX - drag.startX;
            const dyPx = e.clientY - drag.startY;
            if (!drag.moved && Math.hypot(dxPx, dyPx) > 3) drag.moved = true;
            if (!drag.moved || !getView()) return;
            const dx = drag.inv ? drag.inv.a * dxPx + drag.inv.c * dyPx : dxPx * drag.view.w / Math.max(1, drag.rectW);
            const dy = drag.inv ? drag.inv.b * dxPx + drag.inv.d * dyPx : dyPx * drag.view.h / Math.max(1, drag.rectH);
            setView({ ...drag.view, x: drag.view.x - dx, y: drag.view.y - dy });
            apply();
            e.preventDefault();
        });
        const finishDrag = (e, cancelled) => {
            if (!drag || (e && e.pointerId !== drag.pointerId)) return;
            const was = drag;
            drag = null;
            if (!cancelled && was.button === 0 && !was.moved && typeof options.onBlankClick === 'function') {
                options.onBlankClick(e);
            }
        };
        host.addEventListener('pointerup', (e) => finishDrag(e, false));
        host.addEventListener('pointercancel', (e) => finishDrag(e, true));
        host.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
        host.addEventListener('wheel', (e) => {
            const v = getView();
            const bounds = boundsOf && boundsOf();
            if (!v || !bounds) return;
            e.preventDefault();
            const q = svgPointFromEvent(host, e);
            if (!q) return;
            const fx = (q.x - v.x) / Math.max(1e-9, v.w);
            const fy = (q.y - v.y) / Math.max(1e-9, v.h);
            const factor = e.deltaY < 0 ? 0.85 : 1.18;
            const nw = clamp(v.w * factor, 60, bounds.width * 2);
            const nh = nw * (v.h / Math.max(1, v.w));
            setView({ x: q.x - fx * nw, y: q.y - fy * nh, w: nw, h: nh });
            apply();
        }, { passive: false });
    }

    // Build preview: pan, zoom and click-for-manual-highlight. It stays the autogenerated canvas.
    if (preview) {
        wirePanZoom(preview, () => S.view, (v) => { S.view = v; }, applyView, () => (S.lastResult && S.lastResult.bounds) || null);
        preview.addEventListener('click', (e) => {
            const g = e.target.closest?.('[data-node-key]');
            if (!g || !preview.contains(g)) return;
            const key = g.getAttribute('data-node-key');
            if (!key) return;
            S.selectedNodeKey = key;
            const cur = S.manual[key] || {};
            toggleManual(key, { highlight: !cur.highlight });
            render();
        });
    }

    // Editor canvas: an independent canvas with its own viewBox and edit interactions.
    const editorCanvas = document.getElementById('schemeEditCanvas');
    if (editorCanvas) {
        let stopDrag = null;
        let markerDrag = null;
        let segmentDrag = null;
        let routePillDrag = null;
        let endStopPillDrag = null;
        let endStopListDrag = null;
        let sheetExtrasDrag = null;
        const editorSvg = () => editorCanvas.querySelector('svg');

        // Waypoint addition mode: capture a click on a line segment before the
        // pan/stop handlers run, and insert one shared vertex for all routes.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || !S.waypointAddMode || e.button !== 0) return;
            // Existing stops and waypoints stay selectable and draggable.
            if (e.target?.closest?.('.scheme-stop, .metro-stop')) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const hit = editorFindEdgeAt(editorCanvas, e, p);
            if (!hit || !hit.el) return;
            const edgeId = hit.el.getAttribute('data-edge-id') || '';
            const meta = S.editorGeometryMeta && S.editorGeometryMeta.segmentMeta ? S.editorGeometryMeta.segmentMeta[edgeId] : null;
            const edgeMeta = meta && S.editorGeometryMeta.edgeMeta ? S.editorGeometryMeta.edgeMeta[meta.baseEdgeId] : null;
            if (!meta || !edgeMeta) return;
            const u = hit.nearest ? hit.nearest.t : 0;
            const a = meta.coords[0], b = meta.coords[1];
            const coord = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
            const id = `gw:add:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 7)}`;
            pushEditHistory();
            if (!addGeometryWaypoint(S.geometryEdits, edgeMeta, meta.baseEdgeId, meta.segmentIndex, coord, id)) {
                if (S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
                return;
            }
            saveCurrentEdits();
            S.selectedStop = id;
            S.selectedWaypoints = [id];
            renderEditorCanvas();
            setStatus(t('ui.schemes.status23'));
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);

        const edgeBaseIdOfEl = (el) => {
            const base = el?.getAttribute?.('data-base-edge-id') || '';
            if (base) return String(base);
            const edgeId = el?.getAttribute?.('data-edge-id') || '';
            const meta = S.editorGeometryMeta && S.editorGeometryMeta.segmentMeta ? S.editorGeometryMeta.segmentMeta[edgeId] : null;
            return meta ? String(meta.baseEdgeId) : '';
        };
        const edgeGrabCoordNear = (root, baseEdgeId, point) => {
            const metaAll = S.editorGeometryMeta;
            if (!root || !metaAll || !point) return null;
            let best = null;
            for (const el of root.querySelectorAll('polyline.metro-edge')) {
                if (edgeBaseIdOfEl(el) !== String(baseEdgeId)) continue;
                const near = editorNearestOnPolyline(point, editorPolylinePoints(el));
                if (!near) continue;
                if (!best || near.d < best.d) best = { ...near, edgeId: el.getAttribute('data-edge-id') || '' };
            }
            if (!best) return null;
            const sm = metaAll.segmentMeta ? metaAll.segmentMeta[best.edgeId] : null;
            if (!sm || !sm.coords || sm.coords.length < 2) return null;
            const u = Math.max(0, Math.min(1, Number(best.t) || 0));
            const a = sm.coords[0], b = sm.coords[1];
            return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
        };

        const addUniqueSegment = (list, value) => {
            const id = String(value == null ? '' : value);
            if (id && !list.includes(id)) list.push(id);
        };
        const segmentGraphOf = (root) => {
            const adj = new Map();
            const edgeByPair = new Map();
            const edges = new Map();
            for (const el of root.querySelectorAll('polyline.metro-edge')) {
                const baseId = edgeBaseIdOfEl(el);
                if (!baseId) continue;
                const from = String(el.getAttribute('data-from') || '');
                const to = String(el.getAttribute('data-to') || '');
                if (!from || !to || from === to) continue;
                if (!edges.has(baseId)) edges.set(baseId, { id: baseId, from, to });
                const pair = from < to ? `${from}||${to}` : `${to}||${from}`;
                if (!edgeByPair.has(pair)) edgeByPair.set(pair, baseId);
                if (!adj.has(from)) adj.set(from, new Set());
                if (!adj.has(to)) adj.set(to, new Set());
                adj.get(from).add(to);
                adj.get(to).add(from);
            }
            return { adj, edgeByPair, edges };
        };
        const applySegmentRangeSelection = (root, anchor, picked) => {
            if (!root || !anchor || !picked) return;
            if (anchor.type === 'node' && picked.type === 'node') {
                addUniqueSegment(S.selectedSegmentNodes, anchor.key);
                for (const key of stopsBetweenMarkers(root, anchor.key, picked.key)) addUniqueSegment(S.selectedSegmentNodes, key);
                addUniqueSegment(S.selectedSegmentNodes, picked.key);
                return;
            }
            const graph = segmentGraphOf(root);
            const endpointsOf = (item) => {
                if (!item) return [];
                if (item.type === 'node') return item.key ? [String(item.key)] : [];
                const edge = graph.edges.get(String(item.baseEdgeId || ''));
                return edge ? [edge.from, edge.to].filter(Boolean) : [];
            };
            const starts = endpointsOf(anchor);
            const goals = new Set(endpointsOf(picked));
            let path = null;
            if (starts.length && goals.size) {
                const seen = new Set(starts);
                const prev = new Map();
                const queue = [...starts];
                for (const start of starts) {
                    if (goals.has(start)) { path = [start]; break; }
                }
                while (!path && queue.length) {
                    const cur = queue.shift();
                    for (const next of graph.adj.get(cur) || []) {
                        if (seen.has(next)) continue;
                        seen.add(next);
                        prev.set(next, cur);
                        if (goals.has(next)) {
                            const out = [next];
                            let walk = next;
                            while (prev.has(walk)) {
                                walk = prev.get(walk);
                                out.push(walk);
                            }
                            path = out.reverse();
                            break;
                        }
                        queue.push(next);
                    }
                }
            }
            if (path && path.length) {
                for (const key of path) addUniqueSegment(S.selectedSegmentNodes, key);
                for (let i = 1; i < path.length; i++) {
                    const a = path[i - 1];
                    const b = path[i];
                    const pair = a < b ? `${a}||${b}` : `${b}||${a}`;
                    const baseId = graph.edgeByPair.get(pair);
                    if (baseId) addUniqueSegment(S.selectedSegmentEdges, baseId);
                }
            }
            if (picked.type === 'edge') addUniqueSegment(S.selectedSegmentEdges, picked.baseEdgeId);
            else addUniqueSegment(S.selectedSegmentNodes, picked.key);
        };

        // Move segments mode: click selects one item, Ctrl+click adds or removes
        // one item, Shift+click adds the clicked item and every sequential node
        // between it and the last clicked item. Drag any selected item to move
        // the whole selection together. Relative positions stay put.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || !S.segmentMoveMode || e.button !== 0) return;
            const root = editorSvg();
            if (!root) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const markerEl = e.target?.closest?.('.scheme-stop, .metro-stop');
            let picked = null;
            if (markerEl && editorCanvas.contains(markerEl)) {
                const key = markerEl.getAttribute('data-node-key') || markerEl.getAttribute('data-stop-id');
                if (key) picked = { type: 'node', key: String(key) };
            }
            let hit = null;
            if (!picked) {
                hit = editorFindEdgeAt(editorCanvas, e, p);
                if (!hit || !hit.el) {
                    if (clearSegmentSelection(root)) {
                        syncEditUi();
                        setStatus('');
                    }
                    return;
                }
                const baseEdgeId = edgeBaseIdOfEl(hit.el);
                if (!baseEdgeId) return;
                picked = { type: 'edge', baseEdgeId, edgeId: hit.el.getAttribute('data-edge-id') || '', hit };
            }
            const isSelected = picked.type === 'edge'
                ? S.selectedSegmentEdges.includes(picked.baseEdgeId)
                : S.selectedSegmentNodes.includes(picked.key);
            const pickedAnchor = picked.type === 'edge'
                ? { type: 'edge', baseEdgeId: String(picked.baseEdgeId) }
                : { type: 'node', key: String(picked.key) };
            const anchor = S.segmentSelectionAnchor && typeof S.segmentSelectionAnchor === 'object'
                ? S.segmentSelectionAnchor : null;
            if (e.shiftKey) {
                if (anchor) {
                    applySegmentRangeSelection(root, anchor, pickedAnchor);
                } else {
                    if (picked.type === 'edge') addUniqueSegment(S.selectedSegmentEdges, picked.baseEdgeId);
                    else addUniqueSegment(S.selectedSegmentNodes, picked.key);
                    S.segmentSelectionAnchor = pickedAnchor;
                }
                if (picked.type === 'edge') addUniqueSegment(S.selectedSegmentEdges, picked.baseEdgeId);
                else addUniqueSegment(S.selectedSegmentNodes, picked.key);
                paintSegmentSelection(root);
                syncEditUi();
                setStatus(segmentSelectionStatus());
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }
            if (e.ctrlKey || e.metaKey) {
                const sameAnchor = S.segmentSelectionAnchor && S.segmentSelectionAnchor.type === pickedAnchor.type
                    && (picked.type === 'edge'
                        ? String(S.segmentSelectionAnchor.baseEdgeId || '') === pickedAnchor.baseEdgeId
                        : String(S.segmentSelectionAnchor.key || '') === pickedAnchor.key);
                if (picked.type === 'edge') {
                    toggleInList(S.selectedSegmentEdges, picked.baseEdgeId);
                    if (S.selectedSegmentEdges.includes(picked.baseEdgeId)) S.segmentSelectionAnchor = pickedAnchor;
                    else if (sameAnchor) S.segmentSelectionAnchor = null;
                } else {
                    toggleInList(S.selectedSegmentNodes, picked.key);
                    if (S.selectedSegmentNodes.includes(picked.key)) S.segmentSelectionAnchor = pickedAnchor;
                    else if (sameAnchor) S.segmentSelectionAnchor = null;
                }
                paintSegmentSelection(root);
                syncEditUi();
                setStatus(segmentSelectionStatus());
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }
            if (!isSelected) {
                S.selectedSegmentEdges = picked.type === 'edge' ? [picked.baseEdgeId] : [];
                S.selectedSegmentNodes = picked.type === 'node' ? [picked.key] : [];
                paintSegmentSelection(root);
                syncEditUi();
            }
            S.segmentSelectionAnchor = pickedAnchor;
            setStatus(segmentSelectionStatus());
            let refStart = { x: p.x, y: p.y };
            if (picked.type === 'node') {
                const center = markerCurrentPositions(root).find((m) => m.key === picked.key);
                if (center) refStart = { x: center.x, y: center.y };
            } else if (hit && hit.nearest) {
                refStart = { x: hit.nearest.x, y: hit.nearest.y };
            }
            segmentDrag = {
                pointerId: e.pointerId,
                start: p,
                refStart,
                primary: picked,
                moved: false,
                historyPushed: false,
                sheetWidth: sheetWidthOf(root),
            };
            try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);

        // Equalize lengths mode: click two stop markers; the stops between them
        // move to equal straight-line segment lengths.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || !S.equalizeMode || e.button !== 0) return;
            const root = editorSvg();
            if (!root) return;
            const el = e.target?.closest?.('.scheme-stop, .metro-stop');
            if (!el || !editorCanvas.contains(el)) {
                if (S.equalizeFrom) {
                    S.equalizeFrom = null;
                    paintSegmentSelection(root);
                    syncEditUi();
                    setStatus(t('ui.schemes.status67'));
                }
                return;
            }
            const key = el.getAttribute('data-node-key') || el.getAttribute('data-stop-id') || '';
            if (!key) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (markerIsWaypoint(root, key)) {
                setStatus(t('ui.schemes.status67'), true);
                return;
            }
            if (!S.equalizeFrom || String(S.equalizeFrom) === String(key)) {
                S.equalizeFrom = S.equalizeFrom && String(S.equalizeFrom) === String(key) ? null : String(key);
                paintSegmentSelection(root);
                syncEditUi();
                if (S.equalizeFrom) {
                    setStatus(t('ui.schemes.status68', { name: markerDisplayName(root, S.equalizeFrom) || S.equalizeFrom }));
                } else {
                    setStatus(t('ui.schemes.status67'));
                }
                return;
            }
            applyEqualizeStops(String(S.equalizeFrom), String(key));
        }, true);

        // Direction arrows mode: click a line segment to add or update its
        // grey direction triangles. Clicking with the same direction removes it.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || !S.directionArrowMode || e.button !== 0) return;
            if (e.target?.closest?.('.scheme-stop, .metro-stop')) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const hit = editorFindEdgeAt(editorCanvas, e, p);
            if (!hit || !hit.el) return;
            const edgeId = String(hit.el.getAttribute('data-edge-id') || '');
            const from = String(hit.el.getAttribute('data-from') || '');
            const to = String(hit.el.getAttribute('data-to') || '');
            const id = directionArrowKey(edgeId, from, to);
            if (!id || !from || !to) return;
            const dir = S.directionArrowDir === 'reverse' ? 'reverse' : 'forward';
            const list = sanitizeDirectionArrows(S.directionArrows || []);
            const existing = list.find((mark) => mark.id === id);
            pushEditHistory();
            if (existing && existing.direction === dir) {
                S.directionArrows = list.filter((mark) => mark.id !== id);
                setStatus(t('ui.schemes.status24'));
            } else {
                S.directionArrows = sanitizeDirectionArrows([
                    ...list.filter((mark) => mark.id !== id),
                    { id, edgeId, from, to, direction: dir },
                ]);
                setStatus(t(dir === 'reverse' ? 'ui.schemes.status25' : 'ui.schemes.status26'));
            }
            saveCurrentEdits();
            renderEditorCanvas();
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);

        // Mid-route number pill: click one route line's segment to add a pill
        // at the click point, parallel to that segment. Drag an existing pill
        // to move it along that same segment; the pill stays inside the
        // segment and never leaves it.
        const routePillLineFor = (root, pill) => {
            if (!root || !pill || typeof root.querySelectorAll !== 'function') return null;
            return [...root.querySelectorAll('polyline.metro-edge')]
                .find((el) => String(el.getAttribute('data-route-id') || '') === String(pill.routeId)
                    && String(el.getAttribute('data-edge-id') || '') === String(pill.edgeId)) || null;
        };
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || e.button !== 0) return;
            const pillEl = e.target?.closest?.('.scheme-route-pill');
            if (pillEl && editorCanvas.contains(pillEl) && (S.routePillMode || activeEditorTool() === 'select')) {
                const pillId = pillEl.getAttribute('data-pill-id') || '';
                const pill = (S.routePills || []).find((item) => String(item.id) === String(pillId));
                const root = editorSvg();
                const lineEl = pill ? routePillLineFor(root, pill) : null;
                if (pill && lineEl) {
                    S.selectedSheetItem = { kind: 'routePill', id: String(pill.id) };
                    paintSelectedSheetItem(root);
                    routePillDrag = {
                        pointerId: e.pointerId,
                        pillId: String(pill.id),
                        lineEl,
                        moved: false,
                        historyPushed: false,
                        original: JSON.parse(JSON.stringify(pill)),
                    };
                    try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    return;
                }
            }
            if (!S.routePillMode) return;
            if (e.target?.closest?.('.scheme-stop, .metro-stop')) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const hit = editorFindEdgeAt(editorCanvas, e, p);
            if (!hit || !hit.el || !hit.el.getAttribute('data-route-id')) return;
            const pill = routePillFromEdgeHit(hit.el, hit.nearest);
            if (!pill) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            pushEditHistory();
            S.routePills = sanitizeRoutePills([...(S.routePills || []), pill]);
            saveCurrentEdits();
            renderEditorCanvas();
            const info = routePillInfo(pill.routeId) || {};
            setStatus(t('ui.schemes.statusRoutePillAdded', { route: info.label || pill.routeId }));
        }, true);
        editorCanvas.addEventListener('pointermove', (e) => {
            if (!routePillDrag || e.pointerId !== routePillDrag.pointerId) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const pts = editorPolylinePoints(routePillDrag.lineEl);
            const nearest = editorNearestOnPolyline(p, pts);
            if (!nearest) return;
            const t = routePillFractionFromNearest(pts, nearest);
            const point = routePillPointAtFraction(pts, t);
            if (!point) return;
            const cur = (S.routePills || []).find((item) => String(item.id) === routePillDrag.pillId);
            if (!cur) return;
            if (!routePillDrag.historyPushed) {
                pushEditHistory();
                routePillDrag.historyPushed = true;
            }
            routePillDrag.moved = true;
            S.routePills = sanitizeRoutePills((S.routePills || []).map((item) => (
                String(item.id) === routePillDrag.pillId
                    ? { ...item, t: point.t, x: point.x, y: point.y, angle: point.angle }
                    : item
            )));
            const root = editorSvg();
            if (root) {
                const mark = root.querySelector(`.scheme-route-pill[data-pill-id="${CSS.escape ? CSS.escape(routePillDrag.pillId) : routePillDrag.pillId}"]`);
                if (mark) {
                    mark.setAttribute('transform', `translate(${point.x.toFixed(2)} ${point.y.toFixed(2)}) rotate(${Number(point.angle).toFixed(2)})`);
                    mark.classList.add('is-dragging');
                }
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointerup', (e) => {
            if (!routePillDrag || e.pointerId !== routePillDrag.pointerId) return;
            const drag = routePillDrag;
            routePillDrag = null;
            if (drag.moved) {
                saveCurrentEdits();
                renderEditorCanvas();
                const movedPill = (S.routePills || []).find((item) => String(item.id) === drag.pillId);
                const info = movedPill ? routePillInfo(movedPill.routeId) : null;
                setStatus(t('ui.schemes.statusRoutePillMoved', { route: (info && info.label) || (movedPill && movedPill.routeId) || '' }));
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointercancel', (e) => {
            if (!routePillDrag || e.pointerId !== routePillDrag.pointerId) return;
            const drag = routePillDrag;
            routePillDrag = null;
            if (drag.moved) {
                if (drag.historyPushed && S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
                S.routePills = sanitizeRoutePills((S.routePills || []).map((item) => (
                    String(item.id) === drag.pillId ? drag.original : item
                )));
                saveCurrentEdits();
                renderEditorCanvas();
            }
        }, true);

        // End-stop route pills: a separate element near each end-stop. Drag it
        // with the Select tool; its offset is stored per stop for this scheme.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || e.button !== 0 || activeEditorTool() !== 'select') return;
            const groupEl = e.target?.closest?.('.metro-route-pills');
            if (!groupEl || !editorCanvas.contains(groupEl)) return;
            const key = groupEl.getAttribute('data-stop-id') || groupEl.getAttribute('data-node-key') || '';
            if (!key) return;
            const p = svgPointFromEvent(editorCanvas, e);
            const root = editorSvg();
            if (!p || !root) return;
            const sheetWidth = sheetWidthOf(root);
            S.selectedSheetItem = { kind: 'endStopPills', id: String(key) };
            paintSelectedSheetItem(root);
            const cur = (S.endStopPills || {})[key];
            endStopPillDrag = {
                pointerId: e.pointerId, key, start: p, sheetWidth,
                startDx: offsetPxFromShare(cur && cur.dx, sheetWidth),
                startDy: offsetPxFromShare(cur && cur.dy, sheetWidth),
                moved: false, historyPushed: false,
                original: cur ? { ...cur } : null,
            };
            try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointermove', (e) => {
            if (!endStopPillDrag || e.pointerId !== endStopPillDrag.pointerId) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const dx = endStopPillDrag.startDx + (p.x - endStopPillDrag.start.x);
            const dy = endStopPillDrag.startDy + (p.y - endStopPillDrag.start.y);
            if (!endStopPillDrag.moved && Math.hypot(dx - endStopPillDrag.startDx, dy - endStopPillDrag.startDy) <= 2) return;
            if (!endStopPillDrag.historyPushed) {
                pushEditHistory();
                endStopPillDrag.historyPushed = true;
            }
            endStopPillDrag.moved = true;
            const shareX = Math.abs(dx) < 0.01 ? 0 : offsetShareFromPx(dx, endStopPillDrag.sheetWidth);
            const shareY = Math.abs(dy) < 0.01 ? 0 : offsetShareFromPx(dy, endStopPillDrag.sheetWidth);
            const next = { ...(S.endStopPills || {}) };
            if (shareX || shareY) next[endStopPillDrag.key] = { dx: shareX, dy: shareY };
            else delete next[endStopPillDrag.key];
            S.endStopPills = sanitizeEndStopPills(next);
            const root = editorSvg();
            if (root) {
                const group = [...root.querySelectorAll('.metro-route-pills')]
                    .find((el) => String(el.getAttribute('data-stop-id') || el.getAttribute('data-node-key') || '') === String(endStopPillDrag.key));
                if (group) {
                    const markerEdit = (S.editedMarkers || {})[endStopPillDrag.key] || {};
                    const mx = offsetPxFromShare(markerEdit.dx, endStopPillDrag.sheetWidth);
                    const my = offsetPxFromShare(markerEdit.dy, endStopPillDrag.sheetWidth);
                    group.setAttribute('transform', `translate(${(mx + dx).toFixed(2)} ${(my + dy).toFixed(2)})`);
                    group.classList.add('is-dragging');
                }
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointerup', (e) => {
            if (!endStopPillDrag || e.pointerId !== endStopPillDrag.pointerId) return;
            const drag = endStopPillDrag;
            endStopPillDrag = null;
            if (drag.moved) {
                saveCurrentEdits();
                renderEditorCanvas();
                const root = editorSvg();
                const name = markerDisplayName(root, drag.key) || drag.key;
                setStatus(t('ui.schemes.statusEndStopPillsMoved', { name }));
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointercancel', (e) => {
            if (!endStopPillDrag || e.pointerId !== endStopPillDrag.pointerId) return;
            const drag = endStopPillDrag;
            endStopPillDrag = null;
            if (drag.moved) {
                if (drag.historyPushed && S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
                const next = { ...(S.endStopPills || {}) };
                if (drag.original) next[drag.key] = drag.original;
                else delete next[drag.key];
                S.endStopPills = sanitizeEndStopPills(next);
                saveCurrentEdits();
                renderEditorCanvas();
            }
        }, true);

        // End-stop route list tool: click an end-stop (a stop with a square
        // marker) to place its route table. Drag a table with Select or with
        // this tool; its gray pointer line stays on the stop centroid.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || e.button !== 0) return;
            const listEl = e.target?.closest?.('.scheme-end-stop-list');
            if (listEl && editorCanvas.contains(listEl) && (activeEditorTool() === 'select' || S.endStopListMode)) {
                const id = listEl.getAttribute('data-list-id') || '';
                const list = (S.endStopLists || []).find((item) => String(item.id) === String(id));
                const root = editorSvg();
                const p = svgPointFromEvent(editorCanvas, e);
                if (list && root && p) {
                    S.selectedSheetItem = { kind: 'endStopList', id: String(list.id) };
                    paintSelectedSheetItem(root);
                    const sheetWidth = sheetWidthOf(root);
                    endStopListDrag = {
                        pointerId: e.pointerId, id: String(list.id), stopId: String(list.stopId),
                        start: p, sheetWidth,
                        startDx: offsetPxFromShare(list.dx, sheetWidth),
                        startDy: offsetPxFromShare(list.dy, sheetWidth),
                        moved: false, historyPushed: false,
                        original: { ...list },
                    };
                    try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
                    e.preventDefault();
                    e.stopImmediatePropagation();
                }
                return;
            }
            if (!S.endStopListMode) return;
            const markerEl = e.target?.closest?.('.metro-stop, .scheme-stop');
            if (!markerEl || !editorCanvas.contains(markerEl)) return;
            const key = markerEl.getAttribute('data-node-key') || markerEl.getAttribute('data-stop-id') || '';
            if (!key) return;
            const root = editorSvg();
            const name = markerDisplayName(root, key) || key;
            e.preventDefault();
            e.stopImmediatePropagation();
            const hasSquare = typeof markerEl.querySelector === 'function' && !!markerEl.querySelector('.metro-stop-square, .stop-end');
            if (!hasSquare || !endStopRouteIds(root, key).length) {
                setStatus(t('ui.schemes.statusEndStopListNotEnd'), true);
                return;
            }
            if ((S.endStopLists || []).some((item) => String(item.stopId) === String(key))) {
                setStatus(t('ui.schemes.statusEndStopListExists', { name }));
                return;
            }
            const sheetWidth = sheetWidthOf(root);
            const list = {
                id: `endstop:${key}`, stopId: String(key),
                dx: offsetShareFromPx(130, sheetWidth),
                dy: offsetShareFromPx(-40, sheetWidth),
            };
            pushEditHistory();
            S.endStopLists = sanitizeEndStopLists([...(S.endStopLists || []), list]);
            saveCurrentEdits();
            renderEditorCanvas();
            setStatus(t('ui.schemes.statusEndStopListAdded', { name }));
        }, true);
        editorCanvas.addEventListener('pointermove', (e) => {
            if (!endStopListDrag || e.pointerId !== endStopListDrag.pointerId) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const dx = endStopListDrag.startDx + (p.x - endStopListDrag.start.x);
            const dy = endStopListDrag.startDy + (p.y - endStopListDrag.start.y);
            if (!endStopListDrag.moved && Math.hypot(dx - endStopListDrag.startDx, dy - endStopListDrag.startDy) <= 2) return;
            if (!endStopListDrag.historyPushed) {
                pushEditHistory();
                endStopListDrag.historyPushed = true;
            }
            endStopListDrag.moved = true;
            S.endStopLists = sanitizeEndStopLists((S.endStopLists || []).map((item) => (
                String(item.id) === endStopListDrag.id
                    ? { ...item, dx: offsetShareFromPx(dx, endStopListDrag.sheetWidth), dy: offsetShareFromPx(dy, endStopListDrag.sheetWidth) }
                    : item
            )));
            const root = editorSvg();
            if (root) {
                const moved = [...root.querySelectorAll('.scheme-end-stop-list')]
                    .find((el) => el.getAttribute('data-list-id') === endStopListDrag.id);
                const pointer = [...root.querySelectorAll('.scheme-end-stop-pointer')]
                    .find((el) => el.getAttribute('data-list-id') === endStopListDrag.id);
                if (moved && pointer) {
                    const w = Number(moved.getAttribute('data-table-width')) || 0;
                    const h = Number(moved.getAttribute('data-table-height')) || 0;
                    const stopX = Number(pointer.getAttribute('x1')) || 0;
                    const stopY = Number(pointer.getAttribute('y1')) || 0;
                    const cx = stopX + dx, cy = stopY + dy;
                    moved.setAttribute('transform', `translate(${(cx - w / 2).toFixed(2)} ${(cy - h / 2).toFixed(2)})`);
                    moved.classList.add('is-dragging');
                    pointer.setAttribute('x2', cx.toFixed(2));
                    pointer.setAttribute('y2', cy.toFixed(2));
                } else {
                    renderEndStopLists(root, S.endStopLists, endStopListOptions());
                }
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointerup', (e) => {
            if (!endStopListDrag || e.pointerId !== endStopListDrag.pointerId) return;
            const drag = endStopListDrag;
            endStopListDrag = null;
            if (drag.moved) {
                saveCurrentEdits();
                renderEditorCanvas();
                const root = editorSvg();
                const name = markerDisplayName(root, drag.stopId) || drag.stopId;
                setStatus(t('ui.schemes.statusEndStopListMoved', { name }));
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointercancel', (e) => {
            if (!endStopListDrag || e.pointerId !== endStopListDrag.pointerId) return;
            const drag = endStopListDrag;
            endStopListDrag = null;
            if (drag.moved) {
                if (drag.historyPushed && S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
                S.endStopLists = sanitizeEndStopLists((S.endStopLists || []).map((item) => (
                    String(item.id) === drag.id ? drag.original : item
                )));
                saveCurrentEdits();
                renderEditorCanvas();
            }
        }, true);

        // Movable title block and legend on the sheet. Drag them with Select.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || e.button !== 0 || activeEditorTool() !== 'select') return;
            const extraEl = e.target?.closest?.('.scheme-sheet-title, .scheme-sheet-legend');
            if (!extraEl || !editorCanvas.contains(extraEl)) return;
            const kind = extraEl.getAttribute('data-sheet-extra') === 'legend' ? 'legend' : 'title';
            const root = editorSvg();
            const p = svgPointFromEvent(editorCanvas, e);
            if (!root || !p) return;
            const state = sheetExtrasState(S.sheetExtras);
            sheetExtrasDrag = {
                pointerId: e.pointerId, kind, start: p,
                startDx: kind === 'legend' ? state.legendDx : state.titleDx,
                startDy: kind === 'legend' ? state.legendDy : state.titleDy,
                moved: false, historyPushed: false,
                original: { ...(S.sheetExtras || {}) },
            };
            try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointermove', (e) => {
            if (!sheetExtrasDrag || e.pointerId !== sheetExtrasDrag.pointerId) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const dx = sheetExtrasDrag.startDx + (p.x - sheetExtrasDrag.start.x);
            const dy = sheetExtrasDrag.startDy + (p.y - sheetExtrasDrag.start.y);
            if (!sheetExtrasDrag.moved && Math.hypot(dx - sheetExtrasDrag.startDx, dy - sheetExtrasDrag.startDy) <= 2) return;
            if (!sheetExtrasDrag.historyPushed) {
                pushEditHistory();
                sheetExtrasDrag.historyPushed = true;
            }
            sheetExtrasDrag.moved = true;
            const root = editorSvg();
            if (!root) return;
            const sheetWidth = sheetWidthOf(root);
            const shareX = Math.abs(dx) < 0.01 ? 0 : offsetShareFromPx(dx, sheetWidth);
            const shareY = Math.abs(dy) < 0.01 ? 0 : offsetShareFromPx(dy, sheetWidth);
            const next = { ...(S.sheetExtras || {}) };
            if (sheetExtrasDrag.kind === 'legend') {
                if (shareX) next.legendDx = shareX; else delete next.legendDx;
                if (shareY) next.legendDy = shareY; else delete next.legendDy;
            } else {
                if (shareX) next.titleDx = shareX; else delete next.titleDx;
                if (shareY) next.titleDy = shareY; else delete next.titleDy;
            }
            S.sheetExtras = sanitizeSheetExtras(next);
            renderSheetExtras(root, S.sheetExtras, sheetExtrasOptions({ sheetWidth: S.editorBounds?.width, sheetHeight: S.editorBounds?.height }));
            const moved = [...root.querySelectorAll('[data-sheet-extra]')]
                .find((el) => el.getAttribute('data-sheet-extra') === sheetExtrasDrag.kind);
            if (moved) moved.classList.add('is-dragging');
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointerup', (e) => {
            if (!sheetExtrasDrag || e.pointerId !== sheetExtrasDrag.pointerId) return;
            const drag = sheetExtrasDrag;
            sheetExtrasDrag = null;
            if (drag.moved) {
                saveCurrentEdits();
                renderEditorCanvas();
                setStatus(t(drag.kind === 'legend' ? 'ui.schemes.statusLegendMoved' : 'ui.schemes.statusTitleMoved'));
            }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
        editorCanvas.addEventListener('pointercancel', (e) => {
            if (!sheetExtrasDrag || e.pointerId !== sheetExtrasDrag.pointerId) return;
            const drag = sheetExtrasDrag;
            sheetExtrasDrag = null;
            if (drag.moved) {
                if (drag.historyPushed && S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
                S.sheetExtras = sanitizeSheetExtras(drag.original);
                saveCurrentEdits();
                renderEditorCanvas();
            }
        }, true);

        const angleRefFromEdgeHit = (hit) => {
            if (!hit || !hit.el) return null;
            const pts = editorPolylinePoints(hit.el);
            const seg = hit.nearest && Number.isFinite(Number(hit.nearest.segment)) ? Number(hit.nearest.segment) : 0;
            const a = pts[seg], b = pts[seg + 1];
            if (!a || !b || Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) return null;
            const angle = Math.atan2(b.y - a.y, b.x - a.x);
            const angleDeg = (((angle * 180 / Math.PI) % 180) + 180) % 180;
            return {
                edgeId: hit.el.getAttribute('data-edge-id') || '',
                routeId: hit.el.getAttribute('data-route-id') || '',
                from: hit.el.getAttribute('data-from') || '',
                to: hit.el.getAttribute('data-to') || '',
                angle,
                angleDeg,
            };
        };

        // Angle alignment mode: click an example line segment, then drag a
        // stop or waypoint to snap its line to 45-degree steps from it.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || !S.angleAlignMode || e.button !== 0) return;
            if (e.target?.closest?.('.scheme-stop, .metro-stop')) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const hit = editorFindEdgeAt(editorCanvas, e, p);
            const ref = angleRefFromEdgeHit(hit);
            if (!ref) return;
            S.angleRef = ref;
            syncEditUi();
            setStatus(t('ui.schemes.status27', { angle: ref.angleDeg.toFixed(1) }));
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);

        // Route alignment mode: click a single route line to set the example
        // angle, then drag a multi-line segment. The whole segment group (all
        // route lines of the edge) moves together and snaps to 45-degree steps
        // from the example line. Clicking another line without dragging changes
        // the example.
        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || !S.routeAngleMode || e.button !== 0) return;
            if (e.target?.closest?.('.scheme-stop, .metro-stop')) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const root = editorSvg();
            if (!root) return;
            const hit = editorFindEdgeAt(editorCanvas, e, p);
            const ref = angleRefFromEdgeHit(hit);
            if (!ref) return;
            if (!S.angleRef) {
                S.angleRef = ref;
                syncEditUi();
                setStatus(t('ui.schemes.statusRouteAngleRef', { angle: ref.angleDeg.toFixed(1) }));
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }
            const baseEdgeId = edgeBaseIdOfEl(hit.el);
            if (!baseEdgeId) return;
            S.selectedSegmentEdges = [baseEdgeId];
            S.selectedSegmentNodes = [];
            S.segmentSelectionAnchor = { type: 'edge', baseEdgeId: String(baseEdgeId) };
            paintSegmentSelection(root);
            syncEditUi();
            segmentDrag = {
                pointerId: e.pointerId,
                start: p,
                refStart: hit.nearest ? { x: hit.nearest.x, y: hit.nearest.y } : { x: p.x, y: p.y },
                primary: { type: 'edge', baseEdgeId, edgeId: hit.el.getAttribute('data-edge-id') || '', hit },
                moved: false,
                historyPushed: false,
                sheetWidth: sheetWidthOf(root),
                routeAnglePendingRef: ref,
            };
            try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);

        wirePanZoom(editorCanvas, () => S.editorView, (v) => { S.editorView = v; }, applyEditorView, () => S.editorBounds || null, {
            onBlankClick: () => {
                const root = editorSvg();
                if ((S.segmentMoveMode || S.equalizeMode) && clearSegmentSelection(root)) {
                    syncEditUi();
                    if (S.segmentMoveMode) setStatus('');
                }
                selectSchemeStop(null);
            },
        });

        // D5: drag an entry from the Missing stops shelf onto the editor map.
        const missingShelf = document.getElementById('schemeMissingStopsShelf');
        if (missingShelf) {
            missingShelf.addEventListener('dragstart', (e) => {
                if (!canEditScheme()) { e.preventDefault(); return; }
                const entry = e.target?.closest?.('.scheme-missing-entry');
                const id = entry ? entry.getAttribute('data-missing-stop') : '';
                if (!id) { e.preventDefault(); return; }
                S.dragMissingStopId = id;
                entry.classList.add('is-dragging');
                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = 'move';
                    try { e.dataTransfer.setData('text/plain', id); } catch (err) { /* synthetic */ }
                }
            });
            missingShelf.addEventListener('dragend', (e) => {
                const entry = e.target?.closest?.('.scheme-missing-entry');
                if (entry) entry.classList.remove('is-dragging');
                S.dragMissingStopId = null;
                editorCanvas.classList.remove('is-drop-missing');
            });
        }
        editorCanvas.addEventListener('dragover', (e) => {
            if (!canEditScheme() || S.activeSubview !== 'editor') return;
            if (!S.dragMissingStopId && !(e.dataTransfer && e.dataTransfer.types && [...e.dataTransfer.types].includes('text/plain'))) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            editorCanvas.classList.add('is-drop-missing');
        });
        editorCanvas.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && editorCanvas.contains(e.relatedTarget)) return;
            editorCanvas.classList.remove('is-drop-missing');
        });
        editorCanvas.addEventListener('drop', (e) => {
            if (!canEditScheme() || S.activeSubview !== 'editor') return;
            let id = S.dragMissingStopId || '';
            if (!id && e.dataTransfer) {
                try { id = e.dataTransfer.getData('text/plain') || ''; } catch (err) { id = ''; }
            }
            if (!id) return;
            e.preventDefault();
            e.stopPropagation();
            editorCanvas.classList.remove('is-drop-missing');
            S.dragMissingStopId = null;
            placeMissingStop(id, editorSheetPointFromClientEvent(e));
        });

        editorCanvas.addEventListener('pointerdown', (e) => {
            if (!canEditScheme() || e.button !== 0) return;
            const linkEl = e.target.closest?.('.scheme-transfer-link');
            if (linkEl && editorCanvas.contains(linkEl)) {
                const id = linkEl.getAttribute('data-link-id') || '';
                if (!id) return;
                e.preventDefault();
                e.stopPropagation();
                const existingLink = (S.transferLinks || []).find((item) => item.id === id);
                if (S.transferMode) {
                    // Transfer tool click: a different style restyles the whole link;
                    // the same style removes the link at the stop that was clicked.
                    const action = transferLinkClickAction(existingLink, S.transferStyle, S.transferFrom);
                    if (!action) return;
                    const rootNow = editorSvg();
                    const label = t(action.style === 'dotted' ? 'ui.schemes.transferStyleDotted' : 'ui.schemes.transferStyleCapsule');
                    pushEditHistory();
                    if (action.action === 'restyle') {
                        S.transferLinks = sanitizeTransferLinks((S.transferLinks || []).map((item) => (
                            item.id === action.id ? { ...item, style: action.style } : item
                        )));
                        S.selectedTransferLink = action.id;
                        saveCurrentEdits();
                        renderEditorCanvas();
                        setStatus(t('ui.schemes.status62', { label }));
                    } else {
                        S.transferLinks = sanitizeTransferLinks((S.transferLinks || []).filter((item) => item.id !== action.id));
                        if (S.selectedTransferLink && String(S.selectedTransferLink) === String(action.id)) S.selectedTransferLink = null;
                        S.transferFrom = null;
                        saveCurrentEdits();
                        renderEditorCanvas();
                        setStatus(t('ui.schemes.status63'));
                    }
                    return;
                }
                if (S.selectedTransferLink && String(S.selectedTransferLink) === String(id)) {
                    deleteSelectedTransferLink();
                    return;
                }
                const rootNow = editorSvg();
                selectTransferLink(id, rootNow);
                const link = existingLink;
                if (link) {
                    const fromName = markerDisplayName(rootNow, link.from) || link.from;
                    const toName = markerDisplayName(rootNow, link.to) || link.to;
                    setStatus(t('ui.schemes.status28', { from: fromName, to: toName }));
                } else {
                    setStatus(t('ui.schemes.status29'));
                }
                return;
            }
            const el = e.target.closest?.('.scheme-stop, .metro-stop');
            const key = el?.getAttribute('data-node-key') || el?.getAttribute('data-stop-id');
            if (!el || !key || !editorCanvas.contains(el)) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const rootNow = editorSvg();
            const markerShape = e.target.closest?.('.metro-stop-dot, .metro-stop-triangle, .metro-stop-square, .metro-stop-small-shape');
            const selectedShape = markerShape && el.contains(markerShape) ? routeMarkerSelection(markerShape) : null;
            if (S.transferMode) {
                e.preventDefault();
                e.stopPropagation();
                handleTransferMarkerClick(key, rootNow);
                return;
            }
            // Shift+click waypoints selects several for one delete action.
            if (e.shiftKey && rootNow && markerIsWaypoint(rootNow, key)) {
                S.selectedStopEndpoints = [];
                const list = Array.isArray(S.selectedWaypoints) ? [...S.selectedWaypoints] : [];
                const at = list.indexOf(key);
                if (at >= 0) list.splice(at, 1); else list.push(key);
                S.selectedWaypoints = list;
                S.selectedStop = list.length ? list[list.length - 1] : null;
                setSelectedMarker(rootNow, S.selectedStop);
                paintWaypointMultiSelection(rootNow);
                syncEditUi();
                setStatus(list.length ? t(list.length === 1 ? 'ui.schemes.status30' : 'ui.schemes.status31', { n: list.length }) : '');
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            // Shift+click two stop markers selects the stops for a waypoint range.
            if (e.shiftKey && rootNow && !markerIsWaypoint(rootNow, key)) {
                const list = Array.isArray(S.selectedStopEndpoints) ? S.selectedStopEndpoints.map(String) : [];
                const at = list.indexOf(String(key));
                if (at >= 0) {
                    if (list.length > 1) list.splice(at, 1);
                } else if (list.length < 2) list.push(String(key));
                else list.splice(1, 1, String(key));
                S.selectedStopEndpoints = [...new Set(list)];
                S.selectedWaypoints = [];
                S.selectedStop = list.includes(String(key)) ? String(key) : (list[list.length - 1] || null);
                S.selectedRouteMarker = null;
                setSelectedMarker(rootNow, S.selectedStop);
                paintWaypointMultiSelection(rootNow);
                syncEditUi();
                setStatus(t(S.selectedStopEndpoints.length === 2 ? 'ui.schemes.status32' : 'ui.schemes.status33'));
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            // Ctrl+click (or Cmd+click) sets/clears the persistent anchor stop.
            if (e.ctrlKey || e.metaKey) {
                setSchemeAnchor(S.anchorStopId === key ? null : key);
                selectSchemeStop(key);
                e.preventDefault(); e.stopPropagation();
                return;
            }
            // In an already selected stop group, dragging one route marker
            // moves that marker between slots; the capsule body still moves the stop.
            if (S.reorderMarkersMode && markerShape && el.contains(markerShape)) {
                selectSchemeStop(key, selectedShape);
                const routeId = markerShape.getAttribute('data-route-id') || '';
                const layout = routeId ? metroMarkerLayout(el) : null;
                const slot = layout && layout.slots ? layout.slots[routeId] : null;
                if (layout && slot != null) {
                    const startCoord = (p.x - layout.origin.x) * layout.axis.x + (p.y - layout.origin.y) * layout.axis.y;
                    const prevEdit = (S.editedMarkers || {})[key] || {};
                    markerDrag = {
                        pointerId: e.pointerId, key, routeId, layout,
                        originalSlots: { ...layout.slots },
                        originalSlot: Number(slot),
                        startCoord, targetSlot: Number(slot),
                        historyPushed: false,
                        prevMarkerSlots: prevEdit.markerSlots ? { ...prevEdit.markerSlots } : null,
                        prevNodeOrder: Array.isArray(S.nodeOrders[key]) ? [...S.nodeOrders[key]] : null,
                    };
                    try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
                    e.preventDefault(); e.stopPropagation();
                    return;
                }
            }
            if (S.anchorStopId === key) {
                // The anchor stays fixed; a click selects it but never drags it.
                selectSchemeStop(key, selectedShape);
                e.preventDefault(); e.stopPropagation();
                return;
            }
            selectSchemeStop(key, selectedShape);
            const root = editorSvg();
            if (!root) return;
            const sheetWidth = sheetWidthOf(root);
            const positions = [];
            const seen = new Set();
            for (const m of markerPositions(root)) {
                if (seen.has(m.key)) continue;
                seen.add(m.key);
                positions.push(m);
            }
            const anchor = S.anchorStopId;
            let groupKeys;
            if (anchor) {
                const between = new Set(stopsBetweenMarkers(root, anchor, key));
                groupKeys = positions.filter((m) => between.has(String(m.key)));
            } else {
                groupKeys = positions.filter((m) => m.key === key);
            }
            const draggedBase = (positions.find((m) => m.key === key) || {}).base || markerBaseCenter(el);
            const draggedPrev = (S.editedMarkers || {})[key] || {};
            const isWaypointDrag = markerIsWaypoint(root, key);
            const snapPoints = isWaypointDrag ? markerCurrentPositions(root, key).map((m) => ({ x: m.x, y: m.y })) : [];
            const snapSegments = isWaypointDrag
                ? [...root.querySelectorAll('polyline.metro-edge')]
                    .filter((edgeEl) => edgeEl.getAttribute('data-from') !== key && edgeEl.getAttribute('data-to') !== key)
                    .map((edgeEl) => editorPolylinePoints(edgeEl))
                    .filter((pts) => pts.length >= 2)
                    .map((pts) => pts.map((q) => ({ x: q.x, y: q.y })))
                : [];
            const movedKeySet = new Set(groupKeys.map((m) => String(m.key)));
            const alignPoints = markerCurrentPositions(root)
                .filter((m) => !movedKeySet.has(String(m.key)))
                .map((m) => ({ x: m.x, y: m.y }));
            const alignSegments = [...root.querySelectorAll('polyline.metro-edge')]
                .filter((edgeEl) => !movedKeySet.has(String(edgeEl.getAttribute('data-from') || ''))
                    && !movedKeySet.has(String(edgeEl.getAttribute('data-to') || '')))
                .map((edgeEl) => editorPolylinePoints(edgeEl))
                .filter((pts) => pts.length >= 2)
                .map((pts) => pts.map((q) => ({ x: q.x, y: q.y })));
            const alignTargets = alignmentTargets(alignPoints, alignSegments);
            let angleReference = null;
            const anglePivots = [];
            if (S.angleAlignMode && S.angleRef && root) {
                const refId = String(S.angleRef.edgeId || '');
                for (const edgeEl of root.querySelectorAll('polyline.metro-edge')) {
                    if (refId && String(edgeEl.getAttribute('data-edge-id') || '') !== refId) continue;
                    const pts = editorPolylinePoints(edgeEl);
                    let longest = null;
                    for (let i = 0; i < pts.length - 1; i++) {
                        const a = pts[i], b = pts[i + 1];
                        const len = Math.hypot(b.x - a.x, b.y - a.y);
                        if (len > 1e-6 && (!longest || len > longest.len)) longest = { a, b, len };
                    }
                    if (longest) {
                        angleReference = Math.atan2(longest.b.y - longest.a.y, longest.b.x - longest.a.x);
                        break;
                    }
                }
                if (!Number.isFinite(angleReference)) angleReference = Number(S.angleRef.angle);
                if (Number.isFinite(angleReference)) {
                    const posByKey = new Map(markerCurrentPositions(root).map((m) => [String(m.key), m]));
                    const seen = new Set();
                    for (const edgeEl of root.querySelectorAll('polyline.metro-edge')) {
                        const from = String(edgeEl.getAttribute('data-from') || '');
                        const to = String(edgeEl.getAttribute('data-to') || '');
                        let nk = null;
                        if (from === String(key)) nk = to;
                        else if (to === String(key)) nk = from;
                        if (!nk || nk === String(key) || movedKeySet.has(nk) || seen.has(nk)) continue;
                        const pos = posByKey.get(nk);
                        if (pos) {
                            seen.add(nk);
                            anglePivots.push({ key: nk, x: pos.x, y: pos.y });
                        }
                    }
                }
            }
            stopDrag = {
                pointerId: e.pointerId,
                key, el, base: draggedBase, start: p,
                isWaypoint: isWaypointDrag, snapPoints, snapSegments, alignTargets,
                lineTargets: alignSegments, lineSnap: null,
                angleReference, anglePivots, angleSnap: null,
                sheetWidth,
                group: groupKeys.map((m) => {
                    const cur = (S.editedMarkers || {})[m.key] || {};
                    return {
                        key: m.key,
                        prevDx: offsetPxFromShare(cur.dx, sheetWidth),
                        prevDy: offsetPxFromShare(cur.dy, sheetWidth),
                    };
                }),
                prevDx: offsetPxFromShare(draggedPrev.dx, sheetWidth),
                prevDy: offsetPxFromShare(draggedPrev.dy, sheetWidth),
                moveDx: 0, moveDy: 0, moved: false,
            };
            if (S.showGuides !== false) captureDragGuides(root, stopDrag.group.map((g) => g.key));
            try { editorCanvas.setPointerCapture?.(e.pointerId); } catch (err) { /* synthetic / unavailable */ }
            e.preventDefault(); e.stopPropagation();
        });

        editorCanvas.addEventListener('pointermove', (e) => {
            if (!canEditScheme()) return;
            if (segmentDrag && e.pointerId === segmentDrag.pointerId) {
                const p = svgPointFromEvent(editorCanvas, e);
                if (!p) return;
                const rawDx = p.x - segmentDrag.start.x;
                const rawDy = p.y - segmentDrag.start.y;
                if (!segmentDrag.moved && Math.hypot(rawDx, rawDy) <= 2) return;
                segmentDrag.moved = true;
                let dx = rawDx;
                let dy = rawDy;
                if (!e.altKey) {
                    dx = Math.round(rawDx / 8) * 8;
                    dy = Math.round(rawDy / 8) * 8;
                }
                if (!segmentDrag.edgeSnapshots && dx === 0 && dy === 0) {
                    e.preventDefault();
                    return;
                }
                if (!segmentDrag.edgeSnapshots) {
                    const root = editorSvg();
                    const meta = S.editorGeometryMeta;
                    if (!root || !meta) return;
                    const selectedEdges = (Array.isArray(S.selectedSegmentEdges) ? S.selectedSegmentEdges : [])
                        .map(String).filter((id) => meta.edgeMeta && meta.edgeMeta[id]);
                    const knownMarkers = new Set(markerCurrentPositions(root).map((m) => m.key));
                    const selectedNodes = (Array.isArray(S.selectedSegmentNodes) ? S.selectedSegmentNodes : [])
                        .map(String).filter((key) => knownMarkers.has(key));
                    S.selectedSegmentEdges = selectedEdges;
                    S.selectedSegmentNodes = selectedNodes;
                    if (!selectedEdges.length && !selectedNodes.length) return;
                    if (!segmentDrag.historyPushed) {
                        pushEditHistory();
                        segmentDrag.historyPushed = true;
                    }
                    const selectedEdgeSet = new Set(selectedEdges);
                    const moveNodeKeys = selectedNodes.filter((key) => {
                        const wp = meta.waypointMeta && meta.waypointMeta[key];
                        if (wp && wp.type === 'vertex' && selectedEdgeSet.has(String(wp.baseEdgeId))) return false;
                        return true;
                    });
                    const edgeSnapshots = [];
                    for (const baseId of selectedEdges) {
                        const edgeMeta = meta.edgeMeta[baseId];
                        if (!edgeMeta) continue;
                        let grabCoord = null;
                        if (segmentDrag.primary && segmentDrag.primary.type === 'edge' && segmentDrag.primary.baseEdgeId === baseId) {
                            const sm = meta.segmentMeta ? meta.segmentMeta[segmentDrag.primary.edgeId] : null;
                            const near = segmentDrag.primary.hit && segmentDrag.primary.hit.nearest;
                            if (sm && sm.coords && sm.coords.length >= 2 && near) {
                                const u = Math.max(0, Math.min(1, Number(near.t) || 0));
                                const a = sm.coords[0], b = sm.coords[1];
                                grabCoord = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
                            }
                        }
                        if (!grabCoord) grabCoord = edgeGrabCoordNear(root, baseId, segmentDrag.start);
                        const bendId = `gw:seg:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 7)}`;
                        const snapshot = beginGeometryEdgeMove(S.geometryEdits, edgeMeta, baseId, grabCoord, bendId);
                        if (snapshot) edgeSnapshots.push(snapshot);
                    }
                    if (!edgeSnapshots.length && !moveNodeKeys.length) {
                        if (S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
                        segmentDrag.historyPushed = false;
                        return;
                    }
                    const baseByKey = new Map(markerPositions(root).map((m) => [String(m.key), m.base]));
                    const nodeSnapshots = moveNodeKeys.map((key) => {
                        const cur = (S.editedMarkers || {})[key] || {};
                        return {
                            key,
                            prevDx: offsetPxFromShare(cur.dx, segmentDrag.sheetWidth),
                            prevDy: offsetPxFromShare(cur.dy, segmentDrag.sheetWidth),
                            base: baseByKey.get(key) || null,
                        };
                    });
                    const movingKeys = new Set(moveNodeKeys);
                    for (const id of selectedEdges) {
                        const edgeMeta = meta.edgeMeta[id];
                        const ids = edgeMeta && Array.isArray(edgeMeta.ids) ? edgeMeta.ids : [];
                        for (let i = 1; i < ids.length - 1; i++) {
                            if (ids[i]) movingKeys.add(String(ids[i]));
                        }
                    }
                    const alignPoints = markerCurrentPositions(root)
                        .filter((m) => !movingKeys.has(String(m.key)))
                        .map((m) => ({ x: m.x, y: m.y }));
                    const alignSegments = [...root.querySelectorAll('polyline.metro-edge')]
                        .filter((el) => !selectedEdgeSet.has(edgeBaseIdOfEl(el)))
                        .filter((el) => !movingKeys.has(String(el.getAttribute('data-from') || ''))
                            && !movingKeys.has(String(el.getAttribute('data-to') || '')))
                        .map((el) => editorPolylinePoints(el))
                        .filter((pts) => pts.length >= 2)
                        .map((pts) => pts.map((q) => ({ x: q.x, y: q.y })));
                    segmentDrag.edgeSnapshots = edgeSnapshots;
                    segmentDrag.nodeSnapshots = nodeSnapshots;
                    segmentDrag.alignTargets = alignmentTargets(alignPoints, alignSegments);
                    segmentDrag.alignSegments = alignSegments;
                    if (S.routeAngleMode && S.angleRef) {
                        let angleReference = null;
                        const refId = String(S.angleRef.edgeId || '');
                        for (const edgeEl of root.querySelectorAll('polyline.metro-edge')) {
                            if (refId && String(edgeEl.getAttribute('data-edge-id') || '') !== refId) continue;
                            const pts = editorPolylinePoints(edgeEl);
                            let longest = null;
                            for (let i = 0; i < pts.length - 1; i++) {
                                const a = pts[i], b = pts[i + 1];
                                const len = Math.hypot(b.x - a.x, b.y - a.y);
                                if (len > 1e-6 && (!longest || len > longest.len)) longest = { a, b, len };
                            }
                            if (longest) {
                                angleReference = Math.atan2(longest.b.y - longest.a.y, longest.b.x - longest.a.x);
                                break;
                            }
                        }
                        if (!Number.isFinite(angleReference)) angleReference = Number(S.angleRef.angle);
                        if (Number.isFinite(angleReference)) {
                            segmentDrag.angleReference = angleReference;
                            const project = typeof S.editorProject === 'function' ? S.editorProject : null;
                            const toPx = (coord) => {
                                if (!Array.isArray(coord)) return null;
                                const q = project ? project(Number(coord[0]), Number(coord[1])) : { x: Number(coord[0]), y: Number(coord[1]) };
                                return q && Number.isFinite(q.x) && Number.isFinite(q.y) ? { x: q.x, y: q.y } : null;
                            };
                            const pivots = [];
                            for (const snapshot of edgeSnapshots) {
                                const cs = snapshot.coords || [];
                                if (cs.length < 3) continue;
                                const last = cs.length - 1;
                                const startPivot = toPx(cs[0]), firstMove = toPx(cs[1]);
                                const endPivot = toPx(cs[last]), lastMove = toPx(cs[last - 1]);
                                if (startPivot && firstMove) pivots.push({ pivot: startPivot, moving: firstMove });
                                if (endPivot && lastMove) pivots.push({ pivot: endPivot, moving: lastMove });
                            }
                            segmentDrag.anglePivots = pivots;
                        }
                    }
                }
                let angleSnap = null;
                if (S.routeAngleMode && segmentDrag.angleReference != null && (segmentDrag.anglePivots || []).length && !e.altKey) {
                    let best = null;
                    for (const item of segmentDrag.anglePivots) {
                        const cand = snapRelativeAngle(
                            { x: item.moving.x + rawDx, y: item.moving.y + rawDy },
                            {
                                pivot: item.pivot,
                                referenceAngle: segmentDrag.angleReference,
                                stepDeg: 45,
                                thresholdDeg: 10,
                            }
                        );
                        if (!cand) continue;
                        const candDx = cand.x - item.moving.x;
                        const candDy = cand.y - item.moving.y;
                        if (!best || Math.abs(cand.diffDeg) < Math.abs(best.diffDeg)) {
                            best = { ...cand, dx: candDx, dy: candDy };
                        }
                    }
                    if (best) {
                        dx = best.dx;
                        dy = best.dy;
                        angleSnap = { ...best, pivot: best.pivot, point: { x: best.x, y: best.y } };
                    }
                }
                segmentDrag.angleSnap = angleSnap;
                const rawRef = {
                    x: segmentDrag.refStart.x + dx,
                    y: segmentDrag.refStart.y + dy,
                };
                let align = null;
                let lineSnap = null;
                if (!angleSnap && !e.altKey && S.alignEnabled !== false) {
                    align = snapAxisAlignment(rawRef, {
                        targets: segmentDrag.alignTargets || [],
                        threshold: 6,
                        alignX: S.alignX !== false,
                        alignY: S.alignY !== false,
                    });
                    if (align.snappedX || align.snappedY) {
                        dx += align.x - rawRef.x;
                        dy += align.y - rawRef.y;
                    } else if ((segmentDrag.alignSegments || []).length) {
                        lineSnap = snapLineAlignment(rawRef, { segments: segmentDrag.alignSegments, threshold: 8 });
                        if (lineSnap) {
                            dx += lineSnap.x - rawRef.x;
                            dy += lineSnap.y - rawRef.y;
                        }
                    }
                }
                let geoDx = dx;
                let geoDy = dy;
                if (typeof S.editorProject === 'function') {
                    const p0 = S.editorProject(0, 0);
                    const px = S.editorProject(1, 0);
                    const py = S.editorProject(0, 1);
                    const kx = px.x - p0.x;
                    const ky = py.y - p0.y;
                    if (Number.isFinite(kx) && kx !== 0) geoDx = dx / kx;
                    if (Number.isFinite(ky) && ky !== 0) geoDy = dy / ky;
                }
                for (const snapshot of segmentDrag.edgeSnapshots || []) {
                    updateGeometryEdgeMove(S.geometryEdits, snapshot, geoDx, geoDy);
                }
                for (const ns of segmentDrag.nodeSnapshots || []) {
                    const nextDx = Math.round((ns.prevDx + dx) * 100) / 100;
                    const nextDy = Math.round((ns.prevDy + dy) * 100) / 100;
                    const cur = { ...((S.editedMarkers || {})[ns.key] || {}) };
                    delete cur.autoPlaced;
                    const shareX = Math.abs(nextDx) < 0.01 ? 0 : offsetShareFromPx(nextDx, segmentDrag.sheetWidth);
                    const shareY = Math.abs(nextDy) < 0.01 ? 0 : offsetShareFromPx(nextDy, segmentDrag.sheetWidth);
                    if (shareX) cur.dx = shareX; else delete cur.dx;
                    if (shareY) cur.dy = shareY; else delete cur.dy;
                    if (Object.keys(cur).length) S.editedMarkers[ns.key] = cur;
                    else delete S.editedMarkers[ns.key];
                }
                saveCurrentEdits();
                renderEditorCanvas();
                const rootNow = editorSvg();
                if (rootNow) {
                    if (align && (align.snappedX || align.snappedY)) {
                        renderAlignmentGuides(rootNow, {
                            x: align.snappedX ? align.targetX : null,
                            y: align.snappedY ? align.targetY : null,
                        });
                    } else {
                        clearAlignmentGuides(rootNow);
                    }
                    if (lineSnap) {
                        renderLineAlignmentGuide(rootNow, {
                            point: { x: rawRef.x + (lineSnap.x - rawRef.x), y: rawRef.y + (lineSnap.y - rawRef.y) },
                            line: lineSnap.line,
                        });
                    } else {
                        clearLineAlignGuide(rootNow);
                    }
                    if (angleSnap) {
                        renderAngleAlignGuide(rootNow, {
                            pivot: angleSnap.pivot,
                            point: angleSnap.point,
                            referenceAngle: segmentDrag.angleReference,
                            deltaDeg: angleSnap.deltaDeg,
                        });
                    } else {
                        clearAngleAlignGuide(rootNow);
                    }
                }
                e.preventDefault();
                return;
            }
            if (markerDrag && e.pointerId === markerDrag.pointerId) {
                const p = svgPointFromEvent(editorCanvas, e);
                if (!p) return;
                const { layout, originalSlot, startCoord } = markerDrag;
                let target = markerDrag.targetSlot;
                if (layout.rows > 1) {
                    // Fixed multi-row slot grid: target any cell, empty ones too.
                    const lx = (p.x - layout.origin.x) * layout.axis.x + (p.y - layout.origin.y) * layout.axis.y;
                    const ly = -(p.x - layout.origin.x) * layout.axis.y + (p.y - layout.origin.y) * layout.axis.x;
                    const cols = Math.max(1, Number(layout.cols) || Number(layout.count) || 1);
                    const spacing = Number(layout.spacing) > 0 ? Number(layout.spacing) : 8;
                    const col = Math.max(0, Math.min(cols - 1, Math.round(lx / spacing + (cols - 1) / 2)));
                    const row = Math.max(0, Math.min(layout.rows - 1, Math.round(ly / spacing)));
                    target = row * cols + col;
                } else {
                    const center = (layout.count - 1) / 2;
                    const startPos = startCoord / layout.spacing + center;
                    const curCoord = (p.x - layout.origin.x) * layout.axis.x + (p.y - layout.origin.y) * layout.axis.y;
                    const curPos = curCoord / layout.spacing + center;
                    target = originalSlot + Math.round(curPos - startPos);
                }
                if (target === markerDrag.targetSlot) return;
                markerDrag.targetSlot = target;
                if (!markerDrag.historyPushed) {
                    pushEditHistory();
                    markerDrag.historyPushed = true;
                }
                const next = moveMarkerSlot(markerDrag.originalSlots, markerDrag.routeId, target);
                const ordered = Object.entries(next)
                    .sort((a, b) => Number(a[1]) - Number(b[1]) || String(a[0]).localeCompare(String(b[0])))
                    .map(([rid]) => rid);
                if (ordered.length) {
                    S.nodeOrders[markerDrag.key] = ordered;
                    saveNodeOrders();
                }
                updateSelectedEdit({ markerSlots: next }, { history: false });
                e.preventDefault();
                return;
            }
            if (!stopDrag || e.pointerId !== stopDrag.pointerId) return;
            const p = svgPointFromEvent(editorCanvas, e);
            if (!p) return;
            const pointerDx = p.x - stopDrag.start.x;
            const pointerDy = p.y - stopDrag.start.y;
            if (Math.hypot(pointerDx, pointerDy) > 2) stopDrag.moved = true;
            if (!stopDrag.moved) return;
            const rawX = stopDrag.base.x + stopDrag.prevDx + pointerDx;
            const rawY = stopDrag.base.y + stopDrag.prevDy + pointerDy;
            const alignOn = S.alignEnabled !== false && !e.altKey;
            const alignOpts = {
                targets: stopDrag.alignTargets || [],
                threshold: 6,
                alignX: S.alignX !== false,
                alignY: S.alignY !== false,
            };
            let targetDx;
            let targetDy;
            let align = null;
            if (stopDrag.isWaypoint && !e.altKey) {
                const snappedPoint = snapGeometryPoint(
                    { x: rawX, y: rawY },
                    { gridStep: 8, points: stopDrag.snapPoints, segments: stopDrag.snapSegments, threshold: 12 }
                );
                let px = snappedPoint.x, py = snappedPoint.y;
                if (alignOn && snappedPoint.snap === 'grid') {
                    align = snapAxisAlignment({ x: rawX, y: rawY }, alignOpts);
                    if (align.snappedX) px = align.x;
                    if (align.snappedY) py = align.y;
                }
                targetDx = px - stopDrag.base.x;
                targetDy = py - stopDrag.base.y;
            } else if (stopDrag.isWaypoint) {
                targetDx = stopDrag.prevDx + pointerDx;
                targetDy = stopDrag.prevDy + pointerDy;
            } else {
                const snapped = snapMarkerDelta(stopDrag.base.x, stopDrag.base.y, stopDrag.prevDx + pointerDx, stopDrag.prevDy + pointerDy);
                targetDx = snapped.dx;
                targetDy = snapped.dy;
                if (alignOn) {
                    align = snapAxisAlignment({ x: rawX, y: rawY }, alignOpts);
                    if (align.snappedX) targetDx = align.x - stopDrag.base.x;
                    if (align.snappedY) targetDy = align.y - stopDrag.base.y;
                }
            }
            let angleSnap = null;
            if (S.angleAlignMode && stopDrag.angleReference != null && stopDrag.anglePivots && stopDrag.anglePivots.length && !e.altKey) {
                let best = null;
                for (const pivot of stopDrag.anglePivots) {
                    const cand = snapRelativeAngle({ x: rawX, y: rawY }, {
                        pivot,
                        referenceAngle: stopDrag.angleReference,
                        stepDeg: 45,
                        thresholdDeg: 10,
                    });
                    if (cand && (!best || Math.abs(cand.diffDeg) < Math.abs(best.diffDeg))) best = { ...cand, pivotKey: pivot.key };
                }
                if (best) {
                    angleSnap = best;
                    targetDx = best.x - stopDrag.base.x;
                    targetDy = best.y - stopDrag.base.y;
                    align = null;
                }
            }
            let lineSnap = null;
            if (!angleSnap && alignOn && !(align && (align.snappedX || align.snappedY)) && (stopDrag.lineTargets || []).length) {
                lineSnap = snapLineAlignment({ x: rawX, y: rawY }, { segments: stopDrag.lineTargets, threshold: 8 });
                if (lineSnap) {
                    targetDx = lineSnap.x - stopDrag.base.x;
                    targetDy = lineSnap.y - stopDrag.base.y;
                    align = null;
                }
            }
            stopDrag.angleSnap = angleSnap;
            stopDrag.lineSnap = lineSnap;
            const moveDx = targetDx - stopDrag.prevDx;
            const moveDy = targetDy - stopDrag.prevDy;
            const root = editorSvg();
            const aligned = !!(align && (align.snappedX || align.snappedY));
            if (root) {
                if (aligned) {
                    renderAlignmentGuides(root, {
                        x: align.snappedX ? align.targetX : null,
                        y: align.snappedY ? align.targetY : null,
                    });
                } else {
                    clearAlignmentGuides(root);
                }
                if (angleSnap) {
                    renderAngleAlignGuide(root, {
                        pivot: angleSnap.pivot,
                        point: { x: stopDrag.base.x + targetDx, y: stopDrag.base.y + targetDy },
                        referenceAngle: stopDrag.angleReference,
                        deltaDeg: angleSnap.deltaDeg,
                    });
                } else {
                    clearAngleAlignGuide(root);
                }
                if (lineSnap) {
                    renderLineAlignmentGuide(root, {
                        point: { x: lineSnap.x, y: lineSnap.y },
                        line: lineSnap.line,
                    });
                } else {
                    clearLineAlignGuide(root);
                }
            }
            if (moveDx === stopDrag.moveDx && moveDy === stopDrag.moveDy) return;
            if (root) {
                for (const g of stopDrag.group) {
                    const fromDx = g.prevDx + stopDrag.moveDx;
                    const fromDy = g.prevDy + stopDrag.moveDy;
                    const toDx = g.prevDx + moveDx;
                    const toDy = g.prevDy + moveDy;
                    if (fromDx !== toDx || fromDy !== toDy) {
                        shiftStopLive(root, g.key, fromDx, fromDy, toDx, toDy);
                    }
                }
                if ((S.transferLinks || []).length) renderTransferLinks(root, S.transferLinks);
                if ((S.directionArrows || []).length) renderDirectionArrows(root, S.directionArrows);
                if ((S.routePills || []).length) renderRoutePills(root, S.routePills, routePillOptions());
                if ((S.endStopLists || []).length) renderEndStopLists(root, S.endStopLists, endStopListOptions());
                if (S.showGuides !== false) {
                    updateDragGuideAngles(root, { showAngles: S.showAngles !== false });
                } else {
                    for (const g of root.querySelectorAll('.scheme-drag-angles')) g.remove();
                }
            }
            stopDrag.moveDx = moveDx;
            stopDrag.moveDy = moveDy;
        });

        editorCanvas.addEventListener('pointerup', (e) => {
            if (!canEditScheme()) return;
            if (segmentDrag && e.pointerId === segmentDrag.pointerId) {
                const sd = segmentDrag;
                segmentDrag = null;
                const root = editorSvg();
                if (root) {
                    clearAlignmentGuides(root);
                    clearLineAlignGuide(root);
                    clearDragGuides(root);
                    clearAngleAlignGuide(root);
                }
                if (sd.moved && sd.historyPushed && sd.edgeSnapshots) {
                    const baseGeo = S.editorGeometryMeta && S.editorGeometryMeta.baseGeojson;
                    S.geometryEdits = pruneGeometryEdits(baseGeo, S.geometryEdits);
                    const octiNote = S.octilinearMode
                        ? applyOctilinearGeometry({ history: false, render: false })
                        : '';
                    saveCurrentEdits();
                    renderEditorCanvas();
                    const movedNote = sd.angleSnap
                        ? t('ui.schemes.statusRouteAngleAligned', { angle: Math.round(sd.angleSnap.deltaDeg) })
                        : t('ui.schemes.status34');
                    setStatus(octiNote || movedNote, /still deviate/.test(octiNote));
                } else if (!sd.moved && sd.routeAnglePendingRef) {
                    S.angleRef = sd.routeAnglePendingRef;
                    syncEditUi();
                    setStatus(t('ui.schemes.statusRouteAngleRef', {
                        angle: (Number.isFinite(Number(S.angleRef.angleDeg)) ? Number(S.angleRef.angleDeg) : 0).toFixed(1),
                    }));
                }
                return;
            }
            if (markerDrag && e.pointerId === markerDrag.pointerId) {
                const md = markerDrag;
                markerDrag = null;
                if (md.historyPushed) {
                    saveCurrentEdits();
                    renderEditorCanvas();
                }
                return;
            }
            if (!stopDrag || e.pointerId !== stopDrag.pointerId) return;
            const sd = stopDrag;
            stopDrag = null;
            const root = editorSvg();
            if (root) {
                clearDragGuides(root);
                clearLineAlignGuide(root);
                clearAngleAlignGuide(root);
            }
            if (!sd.moved) return;
            pushEditHistory();
            for (const g of sd.group) {
                const cur = { ...((S.editedMarkers || {})[g.key] || {}) };
                delete cur.autoPlaced;
                const dx = offsetShareFromPx(g.prevDx + sd.moveDx, sd.sheetWidth);
                const dy = offsetShareFromPx(g.prevDy + sd.moveDy, sd.sheetWidth);
                if (dx || dy) { cur.dx = dx; cur.dy = dy; }
                else { delete cur.dx; delete cur.dy; }
                if (Object.keys(cur).length) S.editedMarkers[g.key] = cur;
                else delete S.editedMarkers[g.key];
            }
            const octiNote = S.octilinearMode
                ? applyOctilinearGeometry({ history: false, render: false })
                : '';
            saveCurrentEdits();
            renderEditorCanvas();
            if (octiNote) setStatus(octiNote, /still deviate/.test(octiNote));
            else if (sd.angleSnap) setStatus(t('ui.schemes.status35', { angle: Math.round(sd.angleSnap.deltaDeg) }));
        });
        editorCanvas.addEventListener('pointercancel', (e) => {
            if (!canEditScheme()) return;
            if (segmentDrag && (e.pointerId === undefined || e.pointerId === segmentDrag.pointerId)) {
                const sd = segmentDrag;
                segmentDrag = null;
                const root = editorSvg();
                if (root) {
                    clearAlignmentGuides(root);
                    clearLineAlignGuide(root);
                    clearDragGuides(root);
                    clearAngleAlignGuide(root);
                }
                if (sd.historyPushed && S.editHistory && S.editHistory.undo.length) {
                    const snap = S.editHistory.undo.pop();
                    if (snap) {
                        S.geometryEdits = sanitizeGeometryEdits(snap.geometryEdits);
                        S.editedMarkers = sanitizeMarkerEdits(snap.editedMarkers);
                    }
                    saveCurrentEdits();
                    renderEditorCanvas();
                }
                return;
            }
            if (markerDrag && (e.pointerId === undefined || e.pointerId === markerDrag.pointerId)) {
                const md = markerDrag;
                markerDrag = null;
                if (md.historyPushed) {
                    if (S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
                    const prev = md.prevMarkerSlots && Object.keys(md.prevMarkerSlots).length ? md.prevMarkerSlots : null;
                    if (md.prevNodeOrder && md.prevNodeOrder.length) S.nodeOrders[md.key] = [...md.prevNodeOrder];
                    else delete S.nodeOrders[md.key];
                    saveNodeOrders();
                    updateSelectedEdit({ markerSlots: prev }, { history: false });
                }
                return;
            }
            if (!stopDrag || e.pointerId === undefined || e.pointerId === stopDrag.pointerId) {
                stopDrag = null;
                const root = editorSvg();
                if (root) {
                    clearDragGuides(root);
                    clearLineAlignGuide(root);
                    clearAngleAlignGuide(root);
                }
            }
        });
    }
}


function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }


const EDITS_STORAGE_KEY = 'schemeEdits.v2';
let editsStore = null;

function normalizeStoreEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { markers: {}, anchorStopId: null, geometryEdits: emptyGeometryEdits(), transferLinks: [], directionArrows: [], routePills: [], endStopPills: {}, endStopLists: [] };
    }
    if (entry.markers && typeof entry.markers === 'object' && !Array.isArray(entry.markers)) {
        return {
            markers: sanitizeMarkerEdits(entry.markers),
            anchorStopId: entry.anchorStopId ? String(entry.anchorStopId) : null,
            geometryEdits: sanitizeGeometryEdits(entry.geometryEdits),
            transferLinks: sanitizeTransferLinks(entry.transferLinks),
            directionArrows: sanitizeDirectionArrows(entry.directionArrows),
            routePills: sanitizeRoutePills(entry.routePills),
            endStopPills: sanitizeEndStopPills(entry.endStopPills),
            endStopLists: sanitizeEndStopLists(entry.endStopLists),
        };
    }
    // v1 stored a bare marker map.
    return { markers: sanitizeMarkerEdits(entry), anchorStopId: null, geometryEdits: emptyGeometryEdits(), transferLinks: [], directionArrows: [], routePills: [], endStopPills: {}, endStopLists: [] };
}

function readEditsStore() {
    if (editsStore) return editsStore;
    editsStore = {};
    try {
        const raw = localStorage.getItem(EDITS_STORAGE_KEY);
        let parsed = raw ? JSON.parse(raw) : null;
        if (!parsed) {
            const legacy = localStorage.getItem('schemeEdits.v1');
            parsed = legacy ? JSON.parse(legacy) : {};
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            for (const [k, v] of Object.entries(parsed)) editsStore[k] = normalizeStoreEntry(v);
        }
    } catch (e) {
        console.warn('[schemes] Failed to load scheme edits:', e);
    }
    return editsStore;
}

const NODE_ORDERS_KEY = 'schemeNodeOrders.v1';
let nodeOrdersStore = null;

function readNodeOrdersStore() {
    if (nodeOrdersStore) return nodeOrdersStore;
    nodeOrdersStore = {};
    try {
        const parsed = JSON.parse(localStorage.getItem(NODE_ORDERS_KEY) || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) nodeOrdersStore = parsed;
    } catch (e) {
        console.warn('[schemes] Failed to load node marker orders:', e);
    }
    return nodeOrdersStore;
}

const MASTER_SCHEME_ID = 'master';
const DEFAULT_SCHEME_SETTINGS = {
    fontFamily: 'PT Sans', fontCustom: '', fontSize: 13, bold: false,
    labelRotation: 60, labelAngle: null, labelDx: 0, labelDy: 0, stripParen: false,
    showSegmentLabels: true, collapse: true, sheetSize: 'A2', sheetOrientation: 'landscape',
    showBadges: true, showMarks: true, osm: false, osmEmbed: true,
    lineSpacing: 100, layoutOptions: null,
    showGuides: true, alignEnabled: true, alignX: true, alignY: true, showAngles: true,
    octilinearMode: false,
};
const SHEET_SIZES = ['A2', 'A3', 'A4', 'A5'];

function canEditScheme() {
    if (!canEditRole(state.currentUserRole)) return false;
    if (state.isViewingShared || state.isWorkspaceLocked) return false;
    return true;
}

function clampSchemeNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function currentSchemeSettingsSnapshot() {
    const layout = getLayoutOptions();
    const angle = S.labelAngle == null || !Number.isFinite(Number(S.labelAngle)) ? null : Number(S.labelAngle);
    return {
        fontFamily: String(S.fontFamily || DEFAULT_SCHEME_SETTINGS.fontFamily),
        fontCustom: String(S.fontCustom || ''),
        fontSize: clampSchemeNumber(S.fontSize, 9, 28, DEFAULT_SCHEME_SETTINGS.fontSize),
        bold: !!S.bold,
        labelRotation: clampSchemeNumber(S.labelRotation, 0, 345, DEFAULT_SCHEME_SETTINGS.labelRotation),
        labelAngle: angle == null ? null : clampSchemeNumber(angle, 0, 345, null),
        labelDx: clampSchemeNumber(S.labelDx, -40, 40, 0),
        labelDy: clampSchemeNumber(S.labelDy, -40, 40, 0),
        stripParen: !!S.stripParen,
        showSegmentLabels: S.showSegmentLabels !== false,
        collapse: S.collapse !== false,
        sheetSize: SHEET_SIZES.includes(S.sheetSize) ? S.sheetSize : DEFAULT_SCHEME_SETTINGS.sheetSize,
        sheetOrientation: String(S.sheetOrientation || '') === 'portrait' ? 'portrait' : 'landscape',
        showBadges: {
            se: !S.showBadges || S.showBadges.se !== false,
            relief: !S.showBadges || S.showBadges.relief !== false,
        },
        showMarks: {
            ends: !S.showMarks || S.showMarks.ends !== false,
            ticks: !S.showMarks || S.showMarks.ticks !== false,
            interchange: !S.showMarks || S.showMarks.interchange !== false,
        },
        osm: !!S.osm,
        osmEmbed: S.osmEmbed !== false,
        lineSpacing: clampSchemeNumber(S.lineSpacing, 0, 300, DEFAULT_SCHEME_SETTINGS.lineSpacing),
        layoutOptions: {
            maxAggrDist: clampSchemeNumber(layout.maxAggrDist, 0, 1000, 60),
            geoPen: clampSchemeNumber(layout.geoPen, 0, 100, 12),
        },
        showGuides: S.showGuides !== false,
        alignEnabled: S.alignEnabled !== false,
        alignX: S.alignX !== false,
        alignY: S.alignY !== false,
        showAngles: S.showAngles !== false,
        octilinearMode: !!S.octilinearMode,
    };
}

function applySchemeSettings(raw) {
    const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const base = DEFAULT_SCHEME_SETTINGS;
    const layout = getLayoutOptions();
    S.fontFamily = typeof s.fontFamily === 'string' && s.fontFamily.trim() ? s.fontFamily : base.fontFamily;
    S.fontCustom = typeof s.fontCustom === 'string' ? s.fontCustom : '';
    S.fontSize = clampSchemeNumber(s.fontSize, 9, 28, base.fontSize);
    S.bold = s.bold === true;
    S.labelRotation = clampSchemeNumber(s.labelRotation, 0, 345, base.labelRotation);
    S.labelAngle = s.labelAngle == null ? null : clampSchemeNumber(s.labelAngle, 0, 345, null);
    S.labelDx = clampSchemeNumber(s.labelDx, -40, 40, 0);
    S.labelDy = clampSchemeNumber(s.labelDy, -40, 40, 0);
    S.stripParen = s.stripParen === true;
    S.showSegmentLabels = s.showSegmentLabels !== false;
    S.collapse = s.collapse !== false;
    S.sheetSize = SHEET_SIZES.includes(s.sheetSize) ? s.sheetSize : base.sheetSize;
    S.sheetOrientation = s.sheetOrientation === 'portrait' ? 'portrait' : 'landscape';
    const badges = s.showBadges && typeof s.showBadges === 'object' && !Array.isArray(s.showBadges) ? s.showBadges : {};
    S.showBadges = { ...(S.showBadges || {}), se: badges.se !== false, relief: badges.relief !== false };
    const marks = s.showMarks && typeof s.showMarks === 'object' && !Array.isArray(s.showMarks) ? s.showMarks : {};
    S.showMarks = {
        ...(S.showMarks || {}),
        ends: marks.ends !== false,
        ticks: marks.ticks !== false,
        interchange: marks.interchange !== false,
    };
    S.osm = s.osm === true;
    S.osmEmbed = s.osmEmbed !== false;
    S.lineSpacing = clampSchemeNumber(s.lineSpacing, 0, 300, base.lineSpacing);
    const lo = s.layoutOptions && typeof s.layoutOptions === 'object' && !Array.isArray(s.layoutOptions) ? s.layoutOptions : {};
    S.layoutOptions = {
        ...layout,
        maxAggrDist: clampSchemeNumber(lo.maxAggrDist, 0, 1000, clampSchemeNumber(layout.maxAggrDist, 0, 1000, 60)),
        geoPen: clampSchemeNumber(lo.geoPen, 0, 100, clampSchemeNumber(layout.geoPen, 0, 100, 12)),
    };
    S.showGuides = s.showGuides !== false;
    S.alignEnabled = s.alignEnabled !== false;
    S.alignX = s.alignX !== false;
    S.alignY = s.alignY !== false;
    S.showAngles = s.showAngles !== false;
    S.octilinearMode = s.octilinearMode === true;
}

function currentSchemeRouteRefs() {
    const keys = S.mode === 'thermometer'
        ? (S.thermoKey ? [S.thermoKey] : [])
        : [...(S.checked || [])];
    const out = [];
    const seen = new Set();
    for (const key of keys) {
        const hit = routeBySchemeKey(key);
        if (!hit) continue;
        const ref = routeRefFor(hit.op, hit.rte, hit.route);
        if (!ref.uid || seen.has(ref.uid)) continue;
        seen.add(ref.uid);
        out.push(ref);
    }
    return out;
}

function allLiveSchemeRouteRefs() {
    return allRouteRows().map((row) => routeRefFor(row.op, row.name, row.route));
}

// Refresh op and name snapshots on save. A missing route keeps its stored ref.
function refreshedSchemeRouteRefs(existingRefs) {
    const live = currentSchemeRouteRefs();
    const liveUids = new Set(live.map((ref) => ref.uid));
    const missing = [];
    for (const ref of Array.isArray(existingRefs) ? existingRefs : []) {
        if (!ref || !ref.uid || liveUids.has(ref.uid)) continue;
        if (schemeRefExists(ref)) continue;
        missing.push(ref);
    }
    return refreshSchemeRouteRefs([...live, ...missing], allLiveSchemeRouteRefs());
}

function routeKeyForSchemeRef(ref) {
    const uid = String((ref && ref.uid) || '');
    if (uid) {
        for (const [op, operator] of Object.entries(state.operators || {})) {
            for (const [rte, route] of Object.entries((operator && operator.routes) || {})) {
                if (route && route.uid === uid) return `${op}||${rte}`;
            }
        }
    }
    const key = String((ref && ref.key) || '');
    return routeBySchemeKey(key) ? key : null;
}

function currentSchemeViewSnapshot(settings) {
    return {
        selMode: S.selMode === 'stop' ? 'stop' : 'routes',
        focalStopId: S.focalStopId || null,
        includeOpposite: !!S.includeOpposite,
        firstNEnabled: !!S.firstNEnabled,
        firstN: clampSchemeNumber(S.firstN, 1, 1000, 8),
        collapse: S.collapse !== false,
        settings,
    };
}

function applySelectionSchemeState(item) {
    if (!item) return;
    if (['metro', 'geographic', 'thermometer'].includes(item.mode)) S.mode = item.mode;
    const view = item.view && typeof item.view === 'object' && !Array.isArray(item.view) ? item.view : {};
    S.selMode = view.selMode === 'stop' ? 'stop' : 'routes';
    S.focalStopId = view.focalStopId ? String(view.focalStopId) : null;
    S.includeOpposite = view.includeOpposite === true;
    S.firstNEnabled = view.firstNEnabled === true;
    S.firstN = clampSchemeNumber(view.firstN, 1, 1000, 8);
    S.collapse = view.collapse !== false;
    const keys = [];
    for (const ref of Array.isArray(item.routeRefs) ? item.routeRefs : []) {
        const key = routeKeyForSchemeRef(ref);
        if (key && !keys.includes(key)) keys.push(key);
    }
    S.checked = new Set(keys);
    if (item.mode === 'thermometer' && keys.length) S.thermoKey = keys[0];
    applySchemeSettings(view.settings);
}

function allCurrentRouteKeys() {
    const keys = [];
    for (const [op, operator] of Object.entries(state.operators || {})) {
        for (const [rte, route] of Object.entries((operator && operator.routes) || {})) {
            if (route) keys.push(`${op}||${rte}`);
        }
    }
    return keys;
}

function applyMasterSchemeState(master, options = {}) {
    if (!master) return;
    if (['metro', 'geographic', 'thermometer'].includes(master.mode)) S.mode = master.mode;
    applySchemeSettings(master.settings);
    if (options.selectAll) {
        const keys = allCurrentRouteKeys();
        S.checked = new Set(keys);
        if (S.mode === 'thermometer') {
            const active = state.activeOperatorName && state.activeRouteName
                ? `${state.activeOperatorName}||${state.activeRouteName}` : null;
            S.thermoKey = (active && keys.includes(active)) ? active : (keys[0] || null);
        }
    }
}

function openSchemeKey() {
    return S.openSchemeId || MASTER_SCHEME_ID;
}

function openSchemeItem() {
    const lib = state.schemes;
    if (!lib || !Array.isArray(lib.items)) return null;
    const id = openSchemeKey();
    if (id === MASTER_SCHEME_ID) return null;
    return lib.items.find((item) => item.id === id) || null;
}

function mergedOpenSchemeEdits() {
    const lib = state.schemes;
    if (!lib || !lib.master) return sanitizeEditorWorkEdits({});
    if (openSchemeKey() === MASTER_SCHEME_ID) return sanitizeEditorWorkEdits(lib.master.edits);
    const item = openSchemeItem();
    if (!item) return sanitizeEditorWorkEdits(lib.master.edits);
    return mergeEditorWorkEdits(lib.master.edits, item.edits);
}

function resetEditSessionState() {
    S.transferMode = false;
    S.transferFrom = null;
    S.editorGeometryMeta = null;
    S.editorProject = null;
    S.editorUnproject = null;
    S.waypointAddMode = false;
    S.segmentMoveMode = false;
    S.equalizeMode = false;
    S.equalizeFrom = null;
    S.selectedSegmentEdges = [];
    S.selectedSegmentNodes = [];
    S.segmentSelectionAnchor = null;
    S.reorderMarkersMode = false;
    S.angleAlignMode = false;
    S.routeAngleMode = false;
    S.routePillMode = false;
    S.endStopListMode = false;
    S.selectedSheetItem = null;
    S.schemeCheckIssues = null;
    S.angleRef = null;
    S.directionArrowMode = false;
    S.selectedWaypoints = [];
    S.selectedStopEndpoints = [];
    S.selectedStop = null;
    S.selectedRouteMarker = null;
    S.selectedTransferLink = null;
    S.dragMissingStopId = null;
    S.activeChain = null;
    changeOrderState = { stamps: {}, seq: 0, top: '' };
    S.editHistory = { undo: [], redo: [] };
    S.editorView = null;
}

function applyEditorWorkFields(work) {
    const clean = sanitizeEditorWorkEdits(work);
    S.editedMarkers = JSON.parse(JSON.stringify(clean.markers || {}));
    S.geometryEdits = sanitizeGeometryEdits(clean.geometryEdits);
    S.transferLinks = sanitizeTransferLinks(clean.transferLinks);
    S.directionArrows = sanitizeDirectionArrows(clean.directionArrows);
    S.routePills = sanitizeRoutePills(clean.routePills);
    S.endStopPills = sanitizeEndStopPills(clean.endStopPills);
    S.endStopLists = sanitizeEndStopLists(clean.endStopLists);
    S.sheetExtras = sanitizeSheetExtras(clean.sheetExtras);
    S.nodeOrders = JSON.parse(JSON.stringify(clean.nodeOrders || {}));
    S.chainBorders = clean.chainBorders ? { ...clean.chainBorders } : null;
    S.manual = JSON.parse(JSON.stringify(clean.manual || {}));
    const styles = sanitizeLineStyleState(clean.lineStyles);
    S.lineStyles = styles;
    S.routeStyles = styles.routeStyles;
    S.perSegment = styles.perSegment;
    S.segmentStyles = styles.segmentStyles;
    S.outlineWidth = styles.options.outlineWidth;
    S.haloWidth = styles.options.haloWidth;
    S.markerOutlineWidth = styles.options.markerOutlineWidth;
    S.dashLength = styles.options.dashLength;
    S.dashGap = styles.options.dashGap;
    S.anchorStopId = clean.anchorStopId || null;
}

function loadEditorWorkIntoState(work) {
    applyEditorWorkFields(work);
    resetEditSessionState();
}

function stampSchemeRecord(record, withCreated = false) {
    if (!record) return;
    const now = new Date().toISOString();
    if (withCreated && !record.createdAt) record.createdAt = now;
    record.updatedAt = now;
    if (state.currentUserEmail) record.updatedBy = String(state.currentUserEmail);
}

let schemeJournalTimer = null;
let schemeJournalAt = 0;

// Write the crash journal with the edit time so a completed save (captured at or after it)
// clears it, while an edit made after that capture keeps it.
function flushSchemeJournalNow() {
    if (schemeJournalTimer) { clearTimeout(schemeJournalTimer); schemeJournalTimer = null; }
    const at = schemeJournalAt;
    schemeJournalAt = 0;
    if (!at || !state.activeWorkspaceId || !state.schemes) return;
    rememberSchemes(state.activeWorkspaceId, state.schemes, at);
}

function persistWorkspace(options) {
    if (state.activeWorkspaceId && state.schemes) {
        schemeJournalAt = Date.now();
        if (options && options.immediate) {
            flushSchemeJournalNow();
        } else if (!schemeJournalTimer) {
            schemeJournalTimer = setTimeout(flushSchemeJournalNow, 120);
        }
    }
    if (hasSaveHandler()) saveWorkspace(options);
}

function ensureSchemeLibrary() {
    if (state.schemes && state.schemes.master) return state.schemes;
    const lib = normalizeSchemeLibrary({
        version: 1,
        master: { mode: S.mode, settings: currentSchemeSettingsSnapshot(), edits: {} },
        items: [],
    }) || {
        version: 1,
        master: { mode: S.mode, settings: currentSchemeSettingsSnapshot(), edits: sanitizeEditorWorkEdits({}) },
        items: [],
    };
    stampSchemeRecord(lib.master);
    state.schemes = lib;
    S.schemeLibraryRef = lib;
    return lib;
}

function saveOpenSchemeSettings() {
    if (!canEditScheme()) return;
    const lib = ensureSchemeLibrary();
    const settings = currentSchemeSettingsSnapshot();
    const item = openSchemeItem();
    if (item) {
        if (['metro', 'geographic', 'thermometer'].includes(S.mode)) item.mode = S.mode;
        item.routeRefs = refreshedSchemeRouteRefs(item.routeRefs);
        item.view = currentSchemeViewSnapshot(settings);
        stampSchemeRecord(item);
    } else {
        if (['metro', 'geographic', 'thermometer'].includes(S.mode)) lib.master.mode = S.mode;
        lib.master.settings = settings;
        stampSchemeRecord(lib.master);
    }
    S.schemeLibraryRef = lib;
    persistWorkspace();
}

// Legacy screen-state key for the one-time localStorage migration only.
// Open schemes load and save by their own id (openSchemeKey).
function currentSchemeEditsKey() {
    return schemeEditsKey({
        mode: S.mode, thermoKey: S.thermoKey, collapse: S.collapse,
        selMode: S.selMode, focalStopId: S.focalStopId, includeOpposite: S.includeOpposite,
        firstNEnabled: S.firstNEnabled, firstN: S.firstN, checked: S.checked,
    });
}

function currentRawEditorWork() {
    return {
        markers: S.editedMarkers || {},
        anchorStopId: S.anchorStopId || null,
        geometryEdits: S.geometryEdits,
        nodeOrders: S.nodeOrders || {},
        chainBorders: S.chainBorders || null,
        manual: S.manual || {},
        lineStyles: { ...currentLineStyleState(), options: currentLineStyleOptions() },
        transferLinks: S.transferLinks || [],
        directionArrows: S.directionArrows || [],
        routePills: S.routePills || [],
        endStopPills: S.endStopPills || {},
        endStopLists: S.endStopLists || [],
        sheetExtras: S.sheetExtras || {},
    };
}

function saveNodeOrders() {
    saveCurrentEdits();
}

function switchSchemeEdits() {
    const key = openSchemeKey();
    if (S.editSchemeKey === key) return;
    S.editSchemeKey = key;
    loadEditorWorkIntoState(mergedOpenSchemeEdits());
}

function saveCurrentEdits() {
    if (!canEditScheme()) return;
    const lib = ensureSchemeLibrary();
    const full = sanitizeEditorWorkEdits(currentRawEditorWork());
    const item = openSchemeItem();
    if (item) {
        item.routeRefs = refreshedSchemeRouteRefs(item.routeRefs);
        item.edits = editorWorkOverride(full, lib.master.edits);
        stampSchemeRecord(item);
    } else {
        lib.master.edits = full;
        if (['metro', 'geographic', 'thermometer'].includes(S.mode)) lib.master.mode = S.mode;
        stampSchemeRecord(lib.master);
    }
    S.schemeLibraryRef = lib;
    persistWorkspace();
}

function legacyWorkForKey(key) {
    const store = readEditsStore();
    const rawOrders = readNodeOrdersStore();
    const rawOrder = rawOrders && rawOrders[key] && typeof rawOrders[key] === 'object' && !Array.isArray(rawOrders[key])
        ? rawOrders[key] : null;
    const hasEdits = Object.prototype.hasOwnProperty.call(store, key);
    if (!hasEdits && !rawOrder) return null;
    const entry = normalizeStoreEntry(store[key]);
    const orderList = rawOrder && rawOrder.orders && typeof rawOrder.orders === 'object' && !Array.isArray(rawOrder.orders)
        ? rawOrder.orders : {};
    const orders = {};
    for (const [nodeId, order] of Object.entries(orderList)) {
        if (!Array.isArray(order)) continue;
        const clean = order.map(String).filter(Boolean);
        if (clean.length) orders[String(nodeId)] = [...new Set(clean)];
    }
    const active = rawOrder && rawOrder.active && rawOrder.active.start && rawOrder.active.end
        ? { start: String(rawOrder.active.start), end: String(rawOrder.active.end) } : null;
    return sanitizeEditorWorkEdits({
        markers: entry.markers,
        anchorStopId: entry.anchorStopId,
        geometryEdits: entry.geometryEdits,
        nodeOrders: orders,
        chainBorders: active,
        transferLinks: entry.transferLinks,
        directionArrows: entry.directionArrows,
        routePills: entry.routePills,
        endStopPills: entry.endStopPills,
        endStopLists: entry.endStopLists,
        sheetExtras: entry.sheetExtras,
    });
}

// One-time copy of the old screen-key localStorage edits into a new selection
// item. After this copy the old keys are ignored.
function migrateLegacyLocalStorage() {
    if (state.schemes) return false;
    const key = currentSchemeEditsKey();
    const work = legacyWorkForKey(key);
    if (!work) return false;
    const id = newSchemeId([]);
    const lib = normalizeSchemeLibrary({
        version: 1,
        master: { mode: S.mode, settings: {}, edits: {} },
        items: [{
            id,
            name: t('ui.schemes.recoveredScheme'),
            mode: S.mode,
            routeRefs: currentSchemeRouteRefs(),
            view: currentSchemeViewSnapshot(currentSchemeSettingsSnapshot()),
            edits: work,
        }],
    });
    if (!lib || !lib.items.length) return false;
    const item = lib.items[0];
    stampSchemeRecord(lib.master);
    stampSchemeRecord(item, true);
    state.schemes = lib;
    S.schemeLibraryRef = lib;
    S.openSchemeId = item.id;
    S.editSchemeKey = null;
    applySelectionSchemeState(item);
    loadEditorWorkIntoState(mergeEditorWorkEdits(lib.master.edits, item.edits));
    S.editSchemeKey = item.id;
    if (canEditScheme()) persistWorkspace();
    return true;
}

function syncOpenSchemeFromWorkspace() {
    if (!state.schemes || !state.schemes.master) return false;
    const normalized = normalizeSchemeLibrary(state.schemes);
    if (normalized) state.schemes = normalized;
    const lib = state.schemes;
    const keep = S.openSchemeId && S.openSchemeId !== MASTER_SCHEME_ID
        && lib.items.some((item) => item.id === S.openSchemeId);
    S.openSchemeId = keep ? S.openSchemeId : MASTER_SCHEME_ID;
    S.schemeLibraryRef = lib;
    S.editSchemeKey = null;
    if (S.openSchemeId === MASTER_SCHEME_ID) applyMasterSchemeState(lib.master, { selectAll: true });
    else applySelectionSchemeState(openSchemeItem());
    loadEditorWorkIntoState(mergedOpenSchemeEdits());
    S.editSchemeKey = S.openSchemeId;
    return true;
}

function schemeRefExists(ref) {
    const uid = String((ref && ref.uid) || '');
    if (uid) {
        for (const operator of Object.values(state.operators || {})) {
            for (const route of Object.values((operator && operator.routes) || {})) {
                if (route && route.uid === uid) return true;
            }
        }
    }
    const key = String((ref && ref.key) || '');
    return !!routeBySchemeKey(key);
}

function schemeItemMissingRoute(item) {
    return !!item && Array.isArray(item.routeRefs) && item.routeRefs.some((ref) => !schemeRefExists(ref));
}

function schemeDisplayName(id) {
    if (id === MASTER_SCHEME_ID) return t('ui.schemes.masterScheme');
    const item = state.schemes && Array.isArray(state.schemes.items)
        ? state.schemes.items.find((entry) => entry.id === id) : null;
    if (!item) return t('ui.schemes.masterScheme');
    return schemeItemMissingRoute(item)
        ? t('ui.schemes.missingRouteName', { name: item.name })
        : item.name;
}

function renderSchemeSelector() {
    const root = document.getElementById('schemeSelector');
    if (!root) return;
    const lib = state.schemes && state.schemes.master ? state.schemes : null;
    const openId = openSchemeKey();
    const openLabel = schemeDisplayName(openId);
    const editable = canEditScheme();
    const openItem = openSchemeItem();
    const rows = [];
    rows.push(`<button type="button" class="scheme-selector-item${openId === MASTER_SCHEME_ID ? ' is-open' : ''}" data-scheme-pick="${MASTER_SCHEME_ID}" aria-current="${openId === MASTER_SCHEME_ID ? 'true' : 'false'}">${esc(t('ui.schemes.masterScheme'))}</button>`);
    for (const item of lib ? lib.items : []) {
        const label = schemeItemMissingRoute(item)
            ? t('ui.schemes.missingRouteName', { name: item.name })
            : item.name;
        rows.push(`<button type="button" class="scheme-selector-item${openId === item.id ? ' is-open' : ''}" data-scheme-pick="${esc(item.id)}" aria-current="${openId === item.id ? 'true' : 'false'}">${esc(label)}</button>`);
    }
    const open = S.schemeSelectorOpen === true;
    const canRenameDelete = editable && !!openItem;
    root.innerHTML = `<button type="button" id="schemeSelectorToggle" class="scheme-selector-toggle" aria-expanded="${open ? 'true' : 'false'}" aria-controls="schemeSelectorPanel" aria-label="${esc(t('ui.schemes.schemeSelector'))}">`
        + `<span class="scheme-selector-name">${esc(openLabel)}</span>`
        + `<span class="scheme-selector-arrow" aria-hidden="true">${open ? '▾' : '▸'}</span>`
        + '</button>'
        + `<div id="schemeSelectorPanel" class="scheme-selector-panel"${open ? '' : ' hidden'}>`
        + `<div class="scheme-selector-list" role="listbox" aria-label="${esc(t('ui.schemes.schemeSelector'))}">${rows.join('')}</div>`
        + '<div class="scheme-selector-actions">'
        + `<button type="button" id="schemeCreateBtn" class="scenario-btn"${editable ? '' : ' disabled'}>${esc(t('ui.schemes.createScheme'))}</button>`
        + `<button type="button" id="schemeRenameBtn" class="scenario-btn"${canRenameDelete ? '' : ' disabled'}>${esc(t('ui.schemes.renameScheme'))}</button>`
        + `<button type="button" id="schemeDeleteBtn" class="scenario-btn"${canRenameDelete ? '' : ' disabled'}>${esc(t('ui.schemes.deleteScheme'))}</button>`
        + '</div></div>';
    renderAddRoutePicker();
    renderRemoveRoutePicker();
}

function availableAddRouteRows() {
    const item = openSchemeItem();
    if (!item) return [];
    const usedUids = new Set((item.routeRefs || []).map((ref) => String(ref && ref.uid || '')).filter(Boolean));
    const usedKeys = new Set((item.routeRefs || []).map((ref) => String(ref && ref.key || '')).filter(Boolean));
    return allRouteRows().filter((row) => {
        const ref = routeRefFor(row.op, row.name, row.route);
        return !usedUids.has(ref.uid) && !usedKeys.has(row.key);
    });
}

function renderAddRoutePicker() {
    const row = document.getElementById('schemeEditorRoutesRow');
    if (!row) return;
    const item = openSchemeItem();
    const show = !!item && S.mode !== 'thermometer';
    row.hidden = !show;
    const picker = document.getElementById('schemeEditorAddRoutePicker');
    if (!picker) return;
    if (!show) {
        picker.hidden = true;
        S.addRoutePickerOpen = false;
        return;
    }
    const open = S.addRoutePickerOpen === true;
    picker.hidden = !open;
    if (!open) return;
    const choose = availableAddRouteRows();
    const select = document.getElementById('schemeEditorAddRouteSelect');
    const confirm = document.getElementById('schemeEditorAddRouteConfirm');
    const empty = document.getElementById('schemeEditorAddRouteEmpty');
    if (select) {
        const prev = select.value;
        select.innerHTML = choose.map((r) => {
            const ref = routeRefFor(r.op, r.name, r.route);
            const mode = normalizeMode(r.route && r.route.mode);
            return `<option value="${esc(ref.uid)}" data-mode="${esc(mode)}">${esc(r.op)} · ${esc(ref.name)}</option>`;
        }).join('');
        if (choose.some((r) => routeRefFor(r.op, r.name, r.route).uid === prev)) select.value = prev;
        select.hidden = choose.length === 0;
        bindRouteSelectModePill(select, document.getElementById('schemeEditorAddRouteMode'));
    }
    if (confirm) confirm.disabled = choose.length === 0;
    if (empty) empty.hidden = choose.length > 0;
}

// D4: routes in the open selection, with a flag for refs whose workspace
// route is gone.
function selectionRouteEntries() {
    const item = openSchemeItem();
    if (!item) return [];
    const rows = allRouteRows();
    const out = [];
    const seen = new Set();
    for (const ref of Array.isArray(item.routeRefs) ? item.routeRefs : []) {
        if (!ref || !ref.uid || seen.has(ref.uid)) continue;
        seen.add(ref.uid);
        const key = routeKeyForSchemeRef(ref);
        const row = key ? rows.find((r) => r.key === key) : null;
        out.push({
            uid: ref.uid,
            key: key || ref.key || '',
            name: row ? row.name : (ref.name || ref.key || ref.uid),
            op: row ? row.op : (ref.op || ''),
            mode: row && row.route ? normalizeMode(row.route.mode) : '',
            missing: !row,
        });
    }
    return out;
}

function updateRemoveRouteWarning() {
    const select = document.getElementById('schemeEditorRemoveRouteSelect');
    const warn = document.getElementById('schemeEditorRemoveRouteWarn');
    if (!select || !warn) return;
    const entry = selectionRouteEntries().find((item) => item.uid === select.value);
    warn.hidden = !(entry && entry.missing);
}

function renderRemoveRoutePicker() {
    const row = document.getElementById('schemeEditorRoutesRow');
    if (!row) return;
    const item = openSchemeItem();
    const show = !!item && S.mode !== 'thermometer';
    if (!show) row.hidden = true;
    const picker = document.getElementById('schemeEditorRemoveRoutePicker');
    if (!picker) return;
    if (!show) {
        picker.hidden = true;
        S.removeRoutePickerOpen = false;
        return;
    }
    const open = S.removeRoutePickerOpen === true;
    picker.hidden = !open;
    if (!open) return;
    const entries = selectionRouteEntries();
    const select = document.getElementById('schemeEditorRemoveRouteSelect');
    const confirm = document.getElementById('schemeEditorRemoveRouteConfirm');
    const empty = document.getElementById('schemeEditorRemoveRouteEmpty');
    if (select) {
        const prev = select.value;
        select.innerHTML = entries.map((entry) => {
            const label = entry.missing
                ? t('ui.schemes.missingRouteOption', { name: entry.name })
                : `${entry.op ? `${entry.op} · ` : ''}${entry.name}`;
            const modeAttr = entry.mode ? ` data-mode="${esc(entry.mode)}"` : '';
            return `<option value="${esc(entry.uid)}"${modeAttr}>${esc(label)}</option>`;
        }).join('');
        if (entries.some((entry) => entry.uid === prev)) select.value = prev;
        select.hidden = entries.length === 0;
        bindRouteSelectModePill(select, document.getElementById('schemeEditorRemoveRouteMode'));
    }
    if (confirm) confirm.disabled = entries.length === 0;
    if (empty) empty.hidden = entries.length > 0;
    updateRemoveRouteWarning();
}

// D2: canonical stop sequence of one workspace route, in route order.
function routeCanonicalStopSequence(row, canonicalInput) {
    const canonical = canonicalInput || buildCanonicalStops(metroPrepareWorkspace());
    const out = [];
    let last = '';
    const refs = (row && row.route && row.route.stopRefs) || [];
    for (const rawRef of refs) {
        const raw = typeof rawRef === 'string' ? rawRef : rawRef;
        const rawId = raw && typeof raw === 'object' ? String(raw.id == null ? '' : raw.id) : String(raw == null ? '' : raw);
        if (!rawId) continue;
        if (raw && typeof raw === 'object' && raw.isWaypoint) continue;
        const cid = canonical.stopToCanonical[rawId];
        if (!cid || cid === last) continue;
        const c = canonical.byId.get(cid);
        if (!c || c.waypoint) continue;
        last = cid;
        out.push({ id: cid, lat: c.lat, lon: c.lon });
    }
    return out;
}

// D2: place the missing stops of one added route on the open metro canvas.
// Each placed stop is marked auto-placed in the open editor session until the
// user moves it.
function autoPlaceNewRouteStops(rowOrKey, options = {}) {
    if (!canEditScheme()) return null;
    if (S.mode !== 'metro' || S.selMode !== 'routes') return null;
    const rows = allRouteRows();
    const wanted = String(rowOrKey == null ? '' : (typeof rowOrKey === 'string' ? rowOrKey : rowOrKey.key || ''));
    if (!wanted) return null;
    const row = typeof rowOrKey === 'object' && rowOrKey ? rowOrKey : rows.find((r) => {
        if (r.key === wanted) return true;
        const ref = routeRefFor(r.op, r.name, r.route);
        return ref.uid === wanted;
    });
    if (!row || !row.route) return null;
    const root = document.querySelector('#schemeEditCanvas svg');
    const project = typeof S.editorProject === 'function' ? S.editorProject : null;
    if (!root || !project) return null;
    const seq = routeCanonicalStopSequence(row, options.canonical);
    if (seq.length < 2) return null;
    const placedPositions = {};
    for (const c of markerCurrentPositions(root)) {
        if (c && c.key) placedPositions[String(c.key)] = { x: c.x, y: c.y };
    }
    for (const [id, p] of Object.entries(options.extraPlaced || {})) {
        if (id && p && !placedPositions[id] && Number.isFinite(p.x) && Number.isFinite(p.y)) {
            placedPositions[id] = { x: p.x, y: p.y };
        }
    }
    const mapPositions = {};
    for (const stop of seq) {
        const p = project(stop.lon, stop.lat);
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) mapPositions[stop.id] = { x: p.x, y: p.y };
    }
    const result = autoPlaceRouteStops({ routeStops: seq.map((s) => s.id), placedPositions, mapPositions });
    const unproject = typeof S.editorUnproject === 'function' ? S.editorUnproject : null;
    if (unproject) {
        result.placedGeo = {};
        for (const [id, p] of Object.entries(result.placed)) {
            const g = unproject(p.x, p.y);
            if (g && Number.isFinite(g.lon) && Number.isFinite(g.lat)) result.placedGeo[id] = [g.lon, g.lat];
        }
    }
    if (!S.editedMarkers || typeof S.editedMarkers !== 'object') S.editedMarkers = {};
    for (const id of Object.keys(result.placed)) {
        const cur = S.editedMarkers[id] || {};
        if (cur.dx || cur.dy) continue;
        S.editedMarkers[id] = { ...cur, autoPlaced: true };
    }
    return result;
}

// D3: layout anchor helpers for a metro selection.
function schemeRouteUidMap() {
    const map = {};
    for (const [opKey, operator] of Object.entries(state.operators || {})) {
        for (const [routeKey, route] of Object.entries((operator && operator.routes) || {})) {
            if (!route) continue;
            const ref = routeRefFor(opKey, routeKey, route);
            if (ref.uid) map[`${opKey}||${routeKey}`] = ref.uid;
        }
    }
    return map;
}

function anchorCanonicalContext(canonicalInput) {
    const canonical = canonicalInput || buildCanonicalStops(metroPrepareWorkspace());
    const context = {};
    for (const c of canonical.stops || []) {
        if (!c || c.waypoint || !c.id) continue;
        context[c.id] = c;
    }
    return context;
}

function anchorRouteContext() {
    const out = {};
    for (const row of allRouteRows()) {
        const ref = routeRefFor(row.op, row.name, row.route);
        if (!ref.uid) continue;
        out[ref.uid] = {
            key: row.key,
            label: routeTitle(row.route, row.name),
            color: row.color,
        };
    }
    return out;
}

function anchoredGeojsonFromAnchor(anchor, contexts = {}) {
    if (!anchor) return null;
    return metroGeojsonFromAnchor(anchor, {
        canonicalById: contexts.canonicalById || anchorCanonicalContext(),
        routesByUid: contexts.routesByUid || anchorRouteContext(),
    });
}

// Open a metro selection from its stored layout anchor. The layout builder is
// not called.
function applyAnchoredSchemeLayout(item) {
    if (!item || !item.anchor) return false;
    if (S.mode !== 'metro' || S.selMode !== 'routes') return false;
    const geojson = anchoredGeojsonFromAnchor(item.anchor);
    if (!geojson) return false;
    S.metroGeojson = geojson;
    S.metroKey = metroCurrentKey();
    S.metroShownKey = metroRoutesKey();
    S.metroError = null;
    S.metroPendingKey = null;
    S.metroBusy = false;
    S.metroLoading = false;
    return true;
}

// D1/D4: add or remove routes in an open selection only. All changes in one
// call save once and redraw once. In metro mode the layout anchor is used,
// and is made from the current canvas first when the selection has none, so
// adding or removing routes keeps stop positions and edits.
function applySchemeRouteSelection(options = {}) {
    if (!canEditScheme()) return { ok: false, reason: 'denied', added: [], removed: [] };
    const item = openSchemeItem();
    if (!item) return { ok: false, reason: 'master', added: [], removed: [] };
    const rows = allRouteRows();
    const addPlanned = [];
    for (const key of Array.isArray(options.addKeys) ? options.addKeys : []) {
        const row = rows.find((r) => r.key === key);
        if (!row) continue;
        const ref = routeRefFor(row.op, row.name, row.route);
        if (!ref.uid) continue;
        if ((item.routeRefs || []).some((entry) => entry && entry.uid === ref.uid)) continue;
        addPlanned.push({ row, ref });
    }
    const removePlanned = [];
    for (const target of Array.isArray(options.removeTargets) ? options.removeTargets : []) {
        const wanted = String(target || '');
        if (!wanted) continue;
        const ref = (item.routeRefs || []).find((entry) => entry && (entry.uid === wanted || entry.key === wanted));
        if (ref && !removePlanned.includes(ref.uid)) removePlanned.push(ref.uid);
    }
    if (!addPlanned.length && !removePlanned.length) {
        return { ok: false, reason: 'none', added: [], removed: [] };
    }
    saveOpenSchemeSettings();
    saveCurrentEdits();
    const current = openSchemeItem();
    if (!current) return { ok: false, reason: 'master', added: [], removed: [] };
    const oldMetroKey = metroCurrentKey();
    const metro = S.mode === 'metro' && S.selMode === 'routes';
    if (!S.checked) S.checked = new Set();
    let workingCanonical = null;
    const ensureCanonical = () => {
        if (!metro) return null;
        if (!workingCanonical) {
            try { workingCanonical = buildCanonicalStops(metroPrepareWorkspace()); } catch (err) { workingCanonical = null; }
        }
        return workingCanonical;
    };
    const canAnchor = metro && !!S.metroGeojson && S.metroKey === oldMetroKey;
    if (canAnchor && !current.anchor) {
        const baseAnchor = anchorFromMetroGeojson(S.metroGeojson, schemeRouteUidMap());
        if (baseAnchor) current.anchor = baseAnchor;
    }
    const hasAnchor = !!(canAnchor && current.anchor);
    const removed = [];
    for (const uid of removePlanned) {
        const ref = (current.routeRefs || []).find((entry) => entry && entry.uid === uid);
        if (!ref) continue;
        const before = current.routeRefs.length;
        current.routeRefs = current.routeRefs.filter((entry) => !entry || entry.uid !== ref.uid);
        if (current.routeRefs.length === before) continue;
        const liveKey = routeKeyForSchemeRef(ref);
        const liveRow = liveKey ? rows.find((r) => r.key === liveKey) : null;
        const name = liveRow ? liveRow.name : (ref.name || ref.key || ref.uid);
        if (liveKey) S.checked.delete(liveKey);
        workingCanonical = null;
        if (hasAnchor) {
            const nextAnchor = anchorRemoveRoute(current.anchor, ref.uid);
            if (nextAnchor) current.anchor = nextAnchor;
        }
        removed.push({ uid: ref.uid, ref, key: liveKey, name });
    }
    const added = [];
    const extraPlaced = {};
    for (const entry of addPlanned) {
        const { row, ref } = entry;
        current.routeRefs = addSchemeRouteRef(current.routeRefs, ref);
        if (!current.routeRefs.some((itemRef) => itemRef.uid === ref.uid)) continue;
        S.checked.add(row.key);
        workingCanonical = null;
        const canonical = metro ? ensureCanonical() : null;
        const placement = autoPlaceNewRouteStops(row, { canonical, extraPlaced });
        for (const [id, p] of Object.entries((placement && placement.placed) || {})) {
            if (id && p && Number.isFinite(p.x) && Number.isFinite(p.y)) extraPlaced[id] = { x: p.x, y: p.y };
        }
        if (hasAnchor) {
            const routeStops = routeCanonicalStopSequence(row, canonical).map((s) => s.id);
            const nextAnchor = anchorAddRoute(current.anchor, {
                routeStops,
                uid: ref.uid,
                placedNodes: placement && placement.placedGeo ? placement.placedGeo : null,
                keepAnchor: current.anchor,
            });
            if (nextAnchor) current.anchor = nextAnchor;
        }
        added.push({ row, ref });
    }
    if (!added.length && !removed.length) {
        return { ok: false, reason: 'none', added: [], removed: [] };
    }
    let anchored = false;
    if (hasAnchor && current.anchor) {
        const finalCanonical = ensureCanonical();
        const contexts = {
            canonicalById: finalCanonical ? anchorCanonicalContext(finalCanonical) : {},
            routesByUid: anchorRouteContext(),
        };
        const geojson = anchoredGeojsonFromAnchor(current.anchor, contexts);
        S.metroGeojson = geojson;
        S.metroKey = geojson ? metroCurrentKey() : null;
        S.metroShownKey = geojson ? metroRoutesKey() : null;
        S.metroError = null;
        S.metroPendingKey = null;
        S.metroBusy = false;
        S.metroLoading = false;
        anchored = !!geojson;
    }
    saveCurrentEdits();
    stampSchemeRecord(current);
    S.schemeLibraryRef = state.schemes;
    persistWorkspace({ immediate: true });
    S.addRoutePickerOpen = false;
    S.removeRoutePickerOpen = false;
    renderSchemeSelector();
    renderRouteChecklists();
    renderAddRoutePicker();
    renderRemoveRoutePicker();
    syncEditUi();
    const renderNow = options.renderNow === true || (options.renderNow !== false && anchored);
    if (renderNow) render();
    return { ok: true, added, removed, anchored };
}

function addSchemeRouteToSelection(uidOrKey) {
    if (!canEditScheme()) return false;
    if (!openSchemeItem()) return false;
    const wanted = String(uidOrKey || '');
    if (!wanted) return false;
    const row = allRouteRows().find((r) => {
        const ref = routeRefFor(r.op, r.name, r.route);
        return ref.uid === wanted || r.key === wanted;
    });
    if (!row) return false;
    const result = applySchemeRouteSelection({ addKeys: [row.key] });
    if (!result.ok) return false;
    setStatus(t('ui.schemes.statusRouteAdded', { name: result.added[0].ref.name }));
    return true;
}

function removeSchemeRouteFromSelection(uidOrKey) {
    if (!canEditScheme()) return false;
    const item = openSchemeItem();
    if (!item) return false;
    const wanted = String(uidOrKey || '');
    if (!wanted) return false;
    const findRef = (list) => (Array.isArray(list) ? list : []).find((ref) => ref && (ref.uid === wanted || ref.key === wanted));
    const first = findRef(item.routeRefs);
    if (!first) return false;
    const missing = !schemeRefExists(first);
    const liveKey0 = routeKeyForSchemeRef(first);
    const liveRow0 = liveKey0 ? allRouteRows().find((r) => r.key === liveKey0) : null;
    const displayName = liveRow0 ? liveRow0.name : (first.name || first.key || first.uid);
    if (missing && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        if (!window.confirm(t('ui.schemes.removeMissingWarn'))) return false;
    }
    const result = applySchemeRouteSelection({ removeTargets: [first.uid], renderNow: true });
    if (!result.ok) return false;
    setStatus(t('ui.schemes.statusRouteRemoved', { name: displayName }));
    return true;
}

// D5: missing stops shelf. An anchored metro selection stores stop positions
// in its anchor. Scheme stops that the anchor has no node for wait on the
// shelf until the user drops them on the map.
function anchoredSchemeItem() {
    const item = openSchemeItem();
    if (!item || !item.anchor) return null;
    if (S.mode !== 'metro' || S.selMode !== 'routes') return null;
    return item;
}

function missingStopEntries() {
    const item = anchoredSchemeItem();
    if (!item) return [];
    const placed = new Set(Object.keys(item.anchor.nodes || {}));
    const rows = allRouteRows().filter((row) => row && row.route && S.checked && S.checked.has(row.key));
    if (!rows.length) return [];
    let canonical = null;
    try { canonical = buildCanonicalStops(metroPrepareWorkspace()); } catch (err) { canonical = null; }
    const byId = new Map();
    for (const row of rows) {
        const seq = routeCanonicalStopSequence(row);
        if (!seq.length) continue;
        const ref = routeRefFor(row.op, row.name, row.route);
        const routeInfo = {
            key: row.key,
            uid: ref.uid,
            label: routeTitle(row.route, row.name),
            color: normalizeRouteColor(row.color) || '0d6efd',
        };
        for (const stop of seq) {
            if (placed.has(stop.id)) continue;
            let entry = byId.get(stop.id);
            if (!entry) {
                const c = canonical && canonical.byId ? canonical.byId.get(stop.id) : null;
                const names = c && Array.isArray(c.members)
                    ? c.members.map((mid) => (state.stopDatabase || {})[mid]?.name).filter(Boolean)
                    : [];
                const label = (c && c.label) || names.join(' / ') || stop.id;
                entry = { id: stop.id, label, routes: [] };
                byId.set(stop.id, entry);
            }
            if (!entry.routes.some((route) => route.key === row.key)) entry.routes.push(routeInfo);
        }
    }
    return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

function missingStopPreviewSvg(entry, edit) {
    const routes = entry.routes;
    const count = Math.max(1, routes.length);
    const slotVals = routes.map((route, idx) => {
        const parsed = Number(edit.markerSlots && edit.markerSlots[route.key]);
        return Number.isFinite(parsed) ? parsed : idx;
    });
    const minSlot = slotVals.length ? Math.min(...slotVals) : 0;
    const maxSlot = slotVals.length ? Math.max(...slotVals) : 0;
    const center = (minSlot + maxSlot) / 2;
    const rows = Number(edit.markerRows) > 1 ? Math.min(4, Math.round(Number(edit.markerRows))) : 1;
    const gap = 8;
    const marks = [];
    routes.forEach((route, idx) => {
        const x = (slotVals[idx] - center) * gap;
        const y = rows > 1 ? ((idx % rows) - (rows - 1) / 2) * gap : 0;
        const shape = (edit.markerShapes && edit.markerShapes[route.key]) || edit.shape || 'dot';
        const color = `#${route.color || '0d6efd'}`;
        if (shape === 'square') marks.push(`<rect x="${x - 3.5}" y="${y - 3.5}" width="7" height="7" rx="1" fill="${esc(color)}"/>`);
        else if (shape === 'triangle') marks.push(`<polygon points="${x},${y - 4.5} ${x + 4},${y + 3.5} ${x - 4},${y + 3.5}" fill="${esc(color)}"/>`);
        else marks.push(`<circle cx="${x}" cy="${y}" r="4" fill="${esc(color)}"/>`);
    });
    return `<svg class="scheme-missing-preview" viewBox="-18 -18 36 36" width="36" height="36" aria-hidden="true" data-preview-shape="${esc(edit.shape || 'dot')}" data-preview-rows="${rows}" data-preview-count="${count}">${marks.join('')}</svg>`;
}

function missingStopEntryHtml(entry) {
    const edit = (S.editedMarkers || {})[entry.id] || {};
    const shape = edit.shape || 'dot';
    const rows = Number(edit.markerRows) > 1 ? Math.min(4, Math.round(Number(edit.markerRows))) : 1;
    const slots = {};
    entry.routes.forEach((route, idx) => {
        const parsed = Number(edit.markerSlots && edit.markerSlots[route.key]);
        slots[route.key] = Number.isFinite(parsed) ? parsed : idx;
    });
    const pills = entry.routes.map((route) => `<span class="scheme-missing-pill" data-missing-route="${esc(route.key)}"><span class="scheme-missing-dot" style="background:#${esc(route.color || '0d6efd')}"></span>${esc(route.label || route.key)}</span>`).join('');
    return `<div class="scheme-missing-entry" draggable="true" data-missing-stop="${esc(entry.id)}" data-marker-shape="${esc(shape)}" data-marker-rows="${rows}" data-marker-slots="${esc(JSON.stringify(slots))}" aria-label="${esc(t('ui.schemes.missingStopEntryAria', { name: entry.label }))}" title="${esc(t('ui.schemes.missingStopsHint'))}">`
        + missingStopPreviewSvg(entry, edit)
        + `<div class="scheme-missing-body"><b class="scheme-missing-name">${esc(entry.label)}</b><span class="scheme-missing-routes">${pills}</span></div></div>`;
}

function renderMissingStopsShelf() {
    const shelf = document.getElementById('schemeMissingStopsShelf');
    const list = document.getElementById('schemeMissingStopsList');
    if (!shelf || !list) return;
    const show = S.activeSubview === 'editor' && !!anchoredSchemeItem();
    const entries = show ? missingStopEntries() : [];
    if (!entries.length) {
        shelf.hidden = true;
        list.innerHTML = '';
        return;
    }
    shelf.hidden = false;
    list.innerHTML = entries.map(missingStopEntryHtml).join('');
}

function placeMissingStop(stopId, point) {
    if (!canEditScheme()) return false;
    const item = anchoredSchemeItem();
    if (!item) return false;
    const id = String(stopId || '');
    if (!id) return false;
    const entry = missingStopEntries().find((itemEntry) => itemEntry.id === id);
    if (!entry) return false;
    const anchor = item.anchor;
    const placed = new Set(Object.keys(anchor.nodes || {}));
    const rowsByKey = new Map(allRouteRows().map((row) => [row.key, row]));
    const plans = [];
    let anchorPrev = '';
    let anchorNext = '';
    for (const routeInfo of entry.routes) {
        const row = rowsByKey.get(routeInfo.key);
        if (!row) continue;
        const seq = routeCanonicalStopSequence(row).map((stop) => stop.id);
        const at = seq.indexOf(id);
        if (at < 0) continue;
        let prev = '';
        for (let i = at - 1; i >= 0; i--) { if (placed.has(seq[i])) { prev = seq[i]; break; } }
        let next = '';
        for (let i = at + 1; i < seq.length; i++) { if (placed.has(seq[i])) { next = seq[i]; break; } }
        const ref = routeRefFor(row.op, row.name, row.route);
        if (ref.uid) plans.push({ uid: ref.uid, prevId: prev, nextId: next });
        if (!anchorPrev && prev) anchorPrev = prev;
        if (!anchorNext && next) anchorNext = next;
    }
    let finalPoint = null;
    if (anchorPrev && anchorNext && anchor.nodes[anchorPrev] && anchor.nodes[anchorNext]) {
        const a = anchor.nodes[anchorPrev];
        const b = anchor.nodes[anchorNext];
        finalPoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    } else {
        const unproject = typeof S.editorUnproject === 'function' ? S.editorUnproject : null;
        const g = point && unproject ? unproject(point.x, point.y) : null;
        if (!g || !Number.isFinite(g.lon) || !Number.isFinite(g.lat)) return false;
        finalPoint = [g.lon, g.lat];
    }
    const nextAnchor = anchorPlaceStop(anchor, { stopId: id, point: finalPoint, routes: plans });
    if (!nextAnchor) return false;
    item.anchor = nextAnchor;
    const geojson = anchoredGeojsonFromAnchor(nextAnchor);
    if (geojson) {
        S.metroGeojson = geojson;
        S.metroKey = metroCurrentKey();
        S.metroShownKey = metroRoutesKey();
        S.metroError = null;
        S.metroPendingKey = null;
        S.metroBusy = false;
        S.metroLoading = false;
    }
    saveCurrentEdits();
    stampSchemeRecord(item);
    S.schemeLibraryRef = state.schemes;
    persistWorkspace({ immediate: true });
    S.selectedStop = id;
    S.selectedNodeKey = id;
    render();
    setStatus(t('ui.schemes.statusMissingStopPlaced', { name: entry.label }));
    return true;
}

function editorSheetPointFromClientEvent(e) {
    const svg = document.querySelector('#schemeEditCanvas svg');
    if (!svg || e.clientX == null || e.clientY == null) return null;
    try {
        const pt = svg.createSVGPoint();
        pt.x = e.clientX; pt.y = e.clientY;
        const ctm = svg.getScreenCTM();
        if (ctm && typeof pt.matrixTransform === 'function') {
            const q = pt.matrixTransform(ctm.inverse());
            if (Number.isFinite(q.x) && Number.isFinite(q.y)) return { x: q.x, y: q.y };
        }
    } catch (err) { /* fall through */ }
    const vb = (svg.getAttribute('viewBox') || '').split(/[ ,]+/).map(Number);
    const rect = svg.getBoundingClientRect();
    if (vb.length === 4 && rect.width && rect.height) {
        return {
            x: vb[0] + (e.clientX - rect.left) / rect.width * vb[2],
            y: vb[1] + (e.clientY - rect.top) / rect.height * vb[3],
        };
    }
    return null;
}

function nextSchemeName(items) {
    const used = new Set((items || []).map((item) => String(item.name || '')));
    let n = (items || []).length + 1;
    let name = t('ui.schemes.newSchemeName', { n });
    while (used.has(name)) {
        n += 1;
        name = t('ui.schemes.newSchemeName', { n });
    }
    return name;
}

function showSchemeState(id) {
    if (!state.schemes || !state.schemes.master) return false;
    const wanted = id === MASTER_SCHEME_ID
        ? MASTER_SCHEME_ID
        : (state.schemes.items.some((item) => item.id === id) ? id : MASTER_SCHEME_ID);
    S.openSchemeId = wanted;
    S.editSchemeKey = null;
    if (wanted === MASTER_SCHEME_ID) applyMasterSchemeState(state.schemes.master, { selectAll: true });
    else applySelectionSchemeState(openSchemeItem());
    loadEditorWorkIntoState(mergedOpenSchemeEdits());
    S.editSchemeKey = wanted;
    S.view = null;
    S.metroGeojson = null;
    S.metroKey = null;
    S.metroError = null;
    S.metroPendingKey = null;
    S.metroShownKey = null;
    S.metroBusy = false;
    S.metroLoading = false;
    if (wanted !== MASTER_SCHEME_ID) {
        const anchorItem = openSchemeItem();
        if (anchorItem && anchorItem.anchor) applyAnchoredSchemeLayout(anchorItem);
    }
    if (S.mounted) {
        syncVisibility();
        render();
    } else {
        renderSchemeSelector();
    }
    return true;
}

function openSchemeById(id) {
    if (!state.schemes || !state.schemes.master) return false;
    const wanted = id === MASTER_SCHEME_ID
        ? MASTER_SCHEME_ID
        : (state.schemes.items.some((item) => item.id === id) ? id : MASTER_SCHEME_ID);
    if (wanted === openSchemeKey()) {
        renderSchemeSelector();
        return true;
    }
    if (canEditScheme()) {
        saveOpenSchemeSettings();
        saveCurrentEdits();
        persistWorkspace({ immediate: true });
    }
    return showSchemeState(wanted);
}

function createSchemeSelection() {
    if (!canEditScheme()) return false;
    saveOpenSchemeSettings();
    saveCurrentEdits();
    const lib = ensureSchemeLibrary();
    const id = newSchemeId(lib.items);
    const settings = currentSchemeSettingsSnapshot();
    const item = {
        id,
        name: nextSchemeName(lib.items),
        mode: ['metro', 'geographic', 'thermometer'].includes(S.mode) ? S.mode : 'thermometer',
        routeRefs: currentSchemeRouteRefs(),
        view: currentSchemeViewSnapshot(settings),
        anchor: null,
        edits: sanitizeEditorWorkEdits({}),
    };
    stampSchemeRecord(item, true);
    lib.items.push(item);
    S.schemeLibraryRef = lib;
    persistWorkspace({ immediate: true });
    showSchemeState(id);
    return true;
}

function renameOpenScheme() {
    if (!canEditScheme()) return false;
    const item = openSchemeItem();
    if (!item) return false;
    if (typeof window === 'undefined' || typeof window.prompt !== 'function') return false;
    const raw = window.prompt(t('ui.schemes.renamePrompt'), item.name);
    if (raw == null) return false;
    const name = String(raw).trim();
    if (!name || name === item.name) return false;
    item.name = name;
    stampSchemeRecord(item);
    persistWorkspace({ immediate: true });
    renderSchemeSelector();
    setStatus(t('ui.schemes.statusSchemeRenamed', { name }));
    return true;
}

function deleteOpenScheme() {
    if (!canEditScheme()) return false;
    const item = openSchemeItem();
    if (!item || !state.schemes) return false;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        if (!window.confirm(t('ui.schemes.deleteConfirm', { name: item.name }))) return false;
    }
    const name = item.name;
    state.schemes.items = state.schemes.items.filter((entry) => entry.id !== item.id);
    S.openSchemeId = MASTER_SCHEME_ID;
    S.editSchemeKey = null;
    S.schemeLibraryRef = state.schemes;
    persistWorkspace({ immediate: true });
    showSchemeState(MASTER_SCHEME_ID);
    setStatus(t('ui.schemes.statusSchemeDeleted', { name }));
    return true;
}

// Route colour (item 11). The colour is a workspace field (route.color), not a scheme edit.
// S.colors follows it so the open scheme redraws at once.
function routeBySchemeKey(key) {
    const s = String(key == null ? '' : key);
    const sep = s.indexOf('||');
    if (sep < 0) return null;
    const op = s.slice(0, sep);
    const rte = s.slice(sep + 2);
    const route = (((state.operators || {})[op] || {}).routes || {})[rte];
    if (!route) return null;
    return { op, rte, route };
}

// Route info used by mid-route number pills: the route number, the route colour
// and the route mode. The mode picks the pill shape at every render, so a mode
// or colour edit shows on the next redraw.
function routePillInfo(routeId) {
    const id = String(routeId == null ? '' : routeId);
    const hit = routeBySchemeKey(id);
    if (!hit) return null;
    const route = hit.route || {};
    const label = normalizeRouteNumber(route.number, hit.rte) || hit.rte || id;
    const color = '#' + (normalizeRouteColor((S.colors && S.colors[id]) || route.color || '') || '0d6efd');
    return { label, color, mode: normalizeMode(route.mode), name: normalizeRouteName(route.name) };
}

function routePillOptions() {
    return {
        fontFamily: effectiveFont(),
        fontSize: S.fontSize,
        resolveRoute: (routeId) => routePillInfo(routeId),
    };
}

function endStopListOptions() {
    return {
        fontFamily: effectiveFont(),
        fontSize: S.fontSize,
        resolveRoute: (routeId) => routePillInfo(routeId),
        modeLabel: (mode) => modeLabel(mode),
    };
}

function schemeLegendItems() {
    const keys = S.mode === 'thermometer'
        ? (S.thermoKey ? [S.thermoKey] : [])
        : [...(S.checked || [])];
    const byKey = new Map(allRouteRows().map((row) => [row.key, row]));
    const out = [];
    for (const key of keys) {
        const row = byKey.get(key);
        if (!row || !row.route) continue;
        const color = '#' + (normalizeRouteColor((S.colors && S.colors[key]) || row.route.color || '') || '0d6efd');
        out.push({
            routeKey: key,
            label: routeTitle(row.route, row.name),
            color,
            modeText: modeLabel(normalizeMode(row.route.mode)),
        });
    }
    return out;
}

function sheetExtrasOptions(extra = {}) {
    const item = openSchemeItem();
    const fallbackTitle = item && item.name ? item.name : currentSchemeLabel();
    return {
        fontFamily: effectiveFont(),
        fontSize: S.fontSize,
        title: fallbackTitle,
        subtitle: '',
        date: new Date().toISOString().slice(0, 10),
        legendItems: schemeLegendItems(),
        ...extra,
    };
}

function canEditRouteColor() {
    if (!canEditRole(state.currentUserRole)) return false;
    if (state.isViewingShared || state.isWorkspaceLocked) return false;
    return true;
}

function applyRouteColorValue(key, color) {
    const hit = routeBySchemeKey(key);
    if (!hit) return false;
    const clean = normalizeRouteColor(color);
    if (clean) { hit.route.color = clean; S.colors[key] = clean; }
    else { delete hit.route.color; delete S.colors[key]; }
    return true;
}

function saveRouteColorWorkspace() {
    saveWorkspace();
    try {
        if (typeof window !== 'undefined') { window.updateUI?.(); window.drawAllRoutes?.(); }
    } catch (err) { /* the map is not on this page */ }
}

function changeRouteColor(key, value) {
    if (!canEditRouteColor()) return false;
    const hit = routeBySchemeKey(key);
    if (!hit) return false;
    const after = normalizeRouteColor(value);
    if (!after) return false;
    const before = typeof hit.route.color === 'string' ? hit.route.color : '';
    if (after === normalizeRouteColor(before)) return false;
    pushEditHistory();
    S.colorEdits = routeColorEditsAfter(S.colorEdits, key, before, after);
    applyRouteColorValue(key, after);
    saveRouteColorWorkspace();
    render();
    return true;
}

function revertColorEdit(key) {
    const entry = S.colorEdits && S.colorEdits[key];
    if (!entry) return false;
    const next = { ...(S.colorEdits || {}) };
    delete next[key];
    S.colorEdits = next;
    applyRouteColorValue(key, entry.from || '');
    saveRouteColorWorkspace();
    return true;
}

// A click on a line in the Editor selects that route and opens its colour picker.
function focusEditorRouteColor(key) {
    if (!key) return;
    if (!routeBySchemeKey(key)) return;
    const section = document.getElementById('schemeEditorSectionLineStyles');
    if (section) section.open = true;
    S.colorFocusKey = key;
    renderRouteChecklists();
    const host = document.getElementById('schemeEditorLineStyleList');
    let input = null;
    if (host) {
        for (const el of host.querySelectorAll('[data-scheme-color]')) {
            if (el.getAttribute('data-scheme-color') === key) { input = el; break; }
        }
    }
    if (input) {
        try { input.scrollIntoView({ block: 'nearest' }); } catch (err) { /* noop */ }
        if (!input.disabled) {
            try { input.focus({ preventScroll: true }); } catch (err) { /* noop */ }
            try { input.showPicker?.(); } catch (err) { /* noop */ }
        }
    }
}

function editHistorySnapshot() {

    return {

        editedMarkers: JSON.parse(JSON.stringify(S.editedMarkers || {})),

        selectedStop: S.selectedStop,

        manual: JSON.parse(JSON.stringify(S.manual || {})),

        nodeOrders: JSON.parse(JSON.stringify(S.nodeOrders || {})),
        geometryEdits: sanitizeGeometryEdits(S.geometryEdits),
        transferLinks: JSON.parse(JSON.stringify(S.transferLinks || [])),
        directionArrows: JSON.parse(JSON.stringify(S.directionArrows || [])),
        routePills: JSON.parse(JSON.stringify(S.routePills || [])),
        endStopPills: JSON.parse(JSON.stringify(S.endStopPills || {})),
        endStopLists: JSON.parse(JSON.stringify(S.endStopLists || [])),
        sheetExtras: JSON.parse(JSON.stringify(S.sheetExtras || {})),
        colorEdits: JSON.parse(JSON.stringify(S.colorEdits || {})),

    };

}

function pushEditHistory() {
    if (!S.editHistory) S.editHistory = { undo: [], redo: [] };
    S.editHistory.undo.push(editHistorySnapshot());
    if (S.editHistory.undo.length > 100) S.editHistory.undo.shift();
    S.editHistory.redo = [];
}

function restoreEditSnapshot(snap) {
    S.editedMarkers = sanitizeMarkerEdits(snap && snap.editedMarkers ? JSON.parse(JSON.stringify(snap.editedMarkers)) : {});
    S.selectedStop = snap && snap.selectedStop ? snap.selectedStop : null;
    S.selectedRouteMarker = null;
    S.selectedTransferLink = null;
    if (snap && snap.manual && typeof snap.manual === 'object') {
        S.manual = JSON.parse(JSON.stringify(snap.manual));
    }
    if (snap && snap.nodeOrders && typeof snap.nodeOrders === 'object') {
        S.nodeOrders = JSON.parse(JSON.stringify(snap.nodeOrders));
    }
    S.geometryEdits = sanitizeGeometryEdits(snap && snap.geometryEdits);
    S.transferLinks = sanitizeTransferLinks(snap && snap.transferLinks);
    S.directionArrows = sanitizeDirectionArrows(snap && snap.directionArrows);
    S.routePills = sanitizeRoutePills(snap && snap.routePills);
    S.endStopPills = sanitizeEndStopPills(snap && snap.endStopPills);
    S.endStopLists = sanitizeEndStopLists(snap && snap.endStopLists);
    S.sheetExtras = sanitizeSheetExtras(snap && snap.sheetExtras);
    S.selectedSheetItem = null;
    S.selectedSheetItem = null;
    const previousColorEdits = S.colorEdits && typeof S.colorEdits === 'object' ? S.colorEdits : {};
    const targetColorEdits = snap && snap.colorEdits && typeof snap.colorEdits === 'object' ? JSON.parse(JSON.stringify(snap.colorEdits)) : {};
    const colorKeys = new Set([...Object.keys(previousColorEdits), ...Object.keys(targetColorEdits)]);
    let routeColorsChanged = false;
    for (const colorKey of colorKeys) {
        const entry = targetColorEdits[colorKey];
        if (entry) routeColorsChanged = applyRouteColorValue(colorKey, entry.to) || routeColorsChanged;
        else if (previousColorEdits[colorKey]) routeColorsChanged = applyRouteColorValue(colorKey, previousColorEdits[colorKey].from || '') || routeColorsChanged;
    }
    S.colorEdits = targetColorEdits;
    if (routeColorsChanged) saveRouteColorWorkspace();
    S.selectedStopEndpoints = [];
    S.transferFrom = null;
    saveCurrentEdits();
    saveNodeOrders();
    render();
}

function undoEdit() {
    if (!canEditScheme()) return;
    const h = S.editHistory;
    if (!h || !h.undo.length) return;
    h.redo.push(editHistorySnapshot());
    restoreEditSnapshot(h.undo.pop());
}

function redoEdit() {
    if (!canEditScheme()) return;
    const h = S.editHistory;
    if (!h || !h.redo.length) return;
    h.undo.push(editHistorySnapshot());
    restoreEditSnapshot(h.redo.pop());
}

function setSchemeAnchor(key) {
    if (!canEditScheme()) return;
    S.anchorStopId = key || null;
    const root = document.querySelector('#schemeEditCanvas svg');
    if (root) setAnchorMarker(root, S.anchorStopId);
    saveCurrentEdits();
    syncEditUi();
    if (S.anchorStopId) setStatus(t('ui.schemes.status36'));
    else setStatus('');
}

function paintWaypointMultiSelection(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('.edit-multi-selected')) el.classList.remove('edit-multi-selected');
    const ids = new Set((Array.isArray(S.selectedWaypoints) ? S.selectedWaypoints : []).map(String));
    if (ids.size) {
        for (const el of root.querySelectorAll('.metro-waypoint')) {
            const k = el.getAttribute('data-node-key') || el.getAttribute('data-stop-id');
            if (k && ids.has(String(k))) el.classList.add('edit-multi-selected');
        }
    }
    const stops = new Set((Array.isArray(S.selectedStopEndpoints) ? S.selectedStopEndpoints : []).map(String));
    if (stops.size < 2) return;
    for (const el of root.querySelectorAll('.scheme-stop, .metro-stop')) {
        const k = el.getAttribute('data-node-key') || el.getAttribute('data-stop-id') || '';
        if (k && stops.has(String(k)) && !markerIsWaypoint(root, k)) el.classList.add('edit-multi-selected');
    }
}

function toggleInList(list, value) {
    const id = String(value);
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    else list.push(id);
}

function segmentSelectionCount() {
    return (Array.isArray(S.selectedSegmentEdges) ? S.selectedSegmentEdges.length : 0)
        + (Array.isArray(S.selectedSegmentNodes) ? S.selectedSegmentNodes.length : 0);
}

function segmentSelectionStatus() {
    const n = segmentSelectionCount();
    return n ? t('ui.schemes.status66', { n }) : '';
}

function paintSegmentSelection(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('.edit-segment-selected')) el.classList.remove('edit-segment-selected');
    const edges = new Set((Array.isArray(S.selectedSegmentEdges) ? S.selectedSegmentEdges : []).map(String));
    if (edges.size) {
        for (const el of root.querySelectorAll('polyline.metro-edge')) {
            const baseId = el.getAttribute('data-base-edge-id') || '';
            if (baseId && edges.has(String(baseId))) el.classList.add('edit-segment-selected');
        }
    }
    const nodes = new Set((Array.isArray(S.selectedSegmentNodes) ? S.selectedSegmentNodes : []).map(String));
    if (S.equalizeFrom) nodes.add(String(S.equalizeFrom));
    if (nodes.size) {
        for (const el of root.querySelectorAll('.scheme-stop, .metro-stop')) {
            const k = el.getAttribute('data-node-key') || el.getAttribute('data-stop-id') || '';
            if (k && nodes.has(String(k))) el.classList.add('edit-segment-selected');
        }
    }
}

function clearSegmentSelection(root) {
    const had = segmentSelectionCount() > 0 || !!S.equalizeFrom;
    S.selectedSegmentEdges = [];
    S.selectedSegmentNodes = [];
    S.segmentSelectionAnchor = null;
    S.equalizeFrom = null;
    if (root) paintSegmentSelection(root);
    return had;
}

function applyEqualizeStops(fromKey, toKey) {
    if (!canEditScheme()) return false;
    const root = document.querySelector('#schemeEditCanvas svg');
    if (!root) return false;
    const path = [String(fromKey), ...stopsBetweenMarkers(root, fromKey, toKey)];
    const stopKeys = [];
    const seen = new Set();
    for (const key of path.map(String)) {
        if (!key || seen.has(key) || markerIsWaypoint(root, key)) continue;
        seen.add(key);
        stopKeys.push(key);
    }
    if (stopKeys.length < 2 || stopKeys[stopKeys.length - 1] !== String(toKey)) {
        setStatus(t('ui.schemes.status71'), true);
        return false;
    }
    const middle = stopKeys.slice(1, -1);
    if (!middle.length) {
        setStatus(t('ui.schemes.status70'), true);
        return false;
    }
    const current = new Map(markerCurrentPositions(root).map((m) => [String(m.key), m]));
    const baseByKey = new Map(markerPositions(root).map((m) => [String(m.key), m.base]));
    const plan = equalizeStopsAlongLine(current.get(String(fromKey)), current.get(String(toKey)), middle);
    if (!plan) {
        setStatus(t('ui.schemes.status71'), true);
        return false;
    }
    pushEditHistory();
    const sheetWidth = sheetWidthOf(root);
    for (const key of middle) {
        const base = baseByKey.get(key);
        const target = plan.positions[key];
        if (!base || !target) continue;
        const dxPx = Math.round((target.x - base.x) * 100) / 100;
        const dyPx = Math.round((target.y - base.y) * 100) / 100;
        const cur = { ...((S.editedMarkers || {})[key] || {}) };
        delete cur.autoPlaced;
        if (Math.abs(dxPx) < 0.01) delete cur.dx;
        else cur.dx = offsetShareFromPx(dxPx, sheetWidth);
        if (Math.abs(dyPx) < 0.01) delete cur.dy;
        else cur.dy = offsetShareFromPx(dyPx, sheetWidth);
        if (Object.keys(cur).length) S.editedMarkers[key] = cur;
        else delete S.editedMarkers[key];
    }
    S.equalizeFrom = null;
    saveCurrentEdits();
    renderEditorCanvas();
    setStatus(t('ui.schemes.status69', { n: middle.length }));
    return true;
}

function selectedStopRangeIds() {
    const root = document.querySelector('#schemeEditCanvas svg');
    const ids = [];
    for (const k of Array.isArray(S.selectedStopEndpoints) ? S.selectedStopEndpoints : []) {
        const key = String(k == null ? '' : k);
        if (!key || ids.includes(key)) continue;
        if (root && markerIsWaypoint(root, key)) continue;
        ids.push(key);
    }
    return ids;
}

function selectedWaypointIds() {
    const root = document.querySelector('#schemeEditCanvas svg');
    const ids = [];
    const add = (k) => {
        if (k && markerIsWaypoint(root, k) && !ids.includes(String(k))) ids.push(String(k));
    };
    for (const k of Array.isArray(S.selectedWaypoints) ? S.selectedWaypoints : []) add(k);
    add(S.selectedStop);
    return ids;
}

function routeMarkerSelection(shape) {
    if (!shape) return null;
    const kind = routeMarkerShapeKind(shape);
    const routeId = shape.getAttribute?.('data-route-id') || '';
    return kind && routeId ? { routeId, kind } : null;
}

function routeMarkersForStop(root, key) {
    if (!root || typeof root.querySelectorAll !== 'function' || !key) return [];
    let marker = null;
    for (const el of root.querySelectorAll('.scheme-stop, .metro-stop')) {
        if (String(el.getAttribute('data-stop-id') || el.getAttribute('data-node-key') || '') === String(key)) {
            marker = el;
            break;
        }
    }
    if (!marker || typeof marker.querySelectorAll !== 'function') return [];
    const out = [];
    const seen = new Set();
    for (const shape of marker.querySelectorAll('[data-route-id]')) {
        const sel = routeMarkerSelection(shape);
        if (!sel || seen.has(sel.routeId)) continue;
        seen.add(sel.routeId);
        out.push(sel);
    }
    return out;
}

function paintSelectedRouteMarker(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('.edit-route-selected')) el.classList.remove('edit-route-selected');
    const key = S.selectedStop;
    const rid = S.selectedRouteMarker;
    if (!key || !rid) return;
    for (const el of root.querySelectorAll('.scheme-stop, .metro-stop')) {
        if (String(el.getAttribute('data-stop-id') || el.getAttribute('data-node-key') || '') !== String(key)) continue;
        if (typeof el.querySelectorAll !== 'function') continue;
        for (const shape of el.querySelectorAll('[data-route-id]')) {
            if (shape.getAttribute('data-route-id') === String(rid) && routeMarkerSelection(shape)) {
                shape.classList.add('edit-route-selected');
            }
        }
    }
}

function paintSelectedTransferLink(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const id = S.selectedTransferLink ? String(S.selectedTransferLink) : '';
    for (const el of root.querySelectorAll('.scheme-transfer-link')) {
        el.classList.toggle('edit-transfer-selected', !!id && String(el.getAttribute('data-link-id') || '') === id);
    }
}

function selectTransferLink(id, root) {
    const next = id ? String(id) : null;
    S.selectedTransferLink = next;
    if (next) {
        S.selectedSheetItem = null;
        S.selectedStop = null;
        S.selectedRouteMarker = null;
        S.selectedWaypoints = [];
        S.selectedStopEndpoints = [];
        if (root) {
            setSelectedMarker(root, null);
            paintWaypointMultiSelection(root);
        }
    }
    paintSelectedTransferLink(root);
    syncEditUi();
}

function deleteSelectedTransferLink() {
    if (!canEditScheme()) return;
    const id = S.selectedTransferLink ? String(S.selectedTransferLink) : '';
    if (!id) return;
    const links = S.transferLinks || [];
    if (!links.some((link) => link.id === id)) {
        S.selectedTransferLink = null;
        syncEditUi();
        return;
    }
    pushEditHistory();
    S.transferLinks = sanitizeTransferLinks(links.filter((link) => link.id !== id));
    S.selectedTransferLink = null;
    S.transferFrom = null;
    saveCurrentEdits();
    renderEditorCanvas();
    setStatus(t('ui.schemes.status37'));
}

function selectSchemeStop(key, routeMarker) {
    const next = key || null;
    const changed = String(next ?? '') !== String(S.selectedStop ?? '');
    S.selectedSheetItem = null;
    S.selectedTransferLink = null;
    S.selectedStop = next;
    if (!next || changed || routeMarker === null) S.selectedRouteMarker = null;
    if (next && routeMarker && routeMarker.routeId) S.selectedRouteMarker = routeMarker.routeId;
    const root = document.querySelector('#schemeEditCanvas svg');
    if (!key) {
        S.selectedWaypoints = [];
        S.selectedStopEndpoints = [];
    } else if (root && markerIsWaypoint(root, key)) {
        S.selectedWaypoints = [String(key)];
        S.selectedStopEndpoints = [];
    } else {
        S.selectedWaypoints = [];
        S.selectedStopEndpoints = [String(key)];
    }
    setSelectedMarker(root, S.selectedStop);
    paintWaypointMultiSelection(root);
    paintSelectedTransferLink(root);
    paintSelectedSheetItem(root);
    syncEditUi();
}

function handleTransferMarkerClick(key, root) {
    if (!key || !canEditScheme()) return;
    S.selectedTransferLink = null;
    paintSelectedTransferLink(root);
    if (root && markerIsWaypoint(root, key)) {
        setStatus(t('ui.schemes.status38'), true);
        return;
    }
    if (!S.transferFrom) {
        S.transferFrom = String(key);
        syncEditUi();
        setStatus(t('ui.schemes.status39', { name: markerDisplayName(root, key) || key }));
        return;
    }
    if (String(S.transferFrom) === String(key)) {
        S.transferFrom = null;
        syncEditUi();
        setStatus(t('ui.schemes.status40'));
        return;
    }
    const from = String(S.transferFrom);
    const to = String(key);
    const style = S.transferStyle === 'dotted' ? 'dotted' : 'connector';
    const id = transferLinkKey(from, to);
    const existing = (S.transferLinks || []).find((link) => link.id === id);
    if (existing && existing.style === style) {
        S.transferFrom = null;
        syncEditUi();
        setStatus(t('ui.schemes.status41'));
        return;
    }
    pushEditHistory();
    S.transferLinks = sanitizeTransferLinks([
        ...(S.transferLinks || []).filter((link) => link.id !== id),
        { id, from, to, style },
    ]);
    S.transferFrom = null;
    saveCurrentEdits();
    renderEditorCanvas();
    setStatus(t(style === 'dotted' ? 'ui.schemes.status42' : 'ui.schemes.status43', {
        from: markerDisplayName(root, from) || from,
        to: markerDisplayName(root, to) || to,
    }));
}

function updateSelectedEdit(patch, options = {}) {
    if (!canEditScheme()) return;
    const key = S.selectedStop;
    if (!key) return;
    if (options.history !== false) pushEditHistory();
    const cur = { ...((S.editedMarkers || {})[key] || {}) };
    for (const [k, v] of Object.entries(patch || {})) {
        if (v === null || v === undefined || v === '') delete cur[k];
        else cur[k] = v;
    }
    if (patch && ('dx' in patch || 'dy' in patch)) delete cur.autoPlaced;
    if (Object.keys(cur).length) S.editedMarkers[key] = cur;
    else delete S.editedMarkers[key];
    saveCurrentEdits();
    renderEditorCanvas();
}

function resetSelectedEdit() {
    if (!canEditScheme()) return;
    const key = S.selectedStop;
    if (!key) return;
    const hasMarkerEdit = !!(S.editedMarkers || {})[key];
    const hasNodeOrder = Array.isArray(S.nodeOrders?.[key]) && S.nodeOrders[key].length > 0;
    const manual = (S.manual && S.manual[key]) || {};
    const hasLabelEdit = !!(manual.side && manual.side !== 'auto') || manual.rotation != null || manual.labelRotation != null;
    if (!hasMarkerEdit && !hasNodeOrder && !hasLabelEdit) return;
    pushEditHistory();
    if (hasMarkerEdit) delete S.editedMarkers[key];
    if (hasNodeOrder) { delete S.nodeOrders[key]; saveNodeOrders(); }
    if (hasLabelEdit) {
        const rest = { ...manual };
        delete rest.side;
        delete rest.rotation;
        delete rest.labelRotation;
        if (Object.keys(rest).length) S.manual[key] = rest;
        else delete S.manual[key];
    }
    saveCurrentEdits();
    render();
}

function selectedCapsuleSnap(root, key, edit) {
    const el = root ? [...root.querySelectorAll('.scheme-stop, .metro-stop')]
        .find((node) => (node.getAttribute('data-node-key') || node.getAttribute('data-stop-id') || '') === String(key)) : null;
    const pill = el && typeof el.querySelector === 'function'
        ? el.querySelector('rect.metro-stop-pill, .metro-stop-pill-group') : null;
    const baseDeg = el ? Number(el.getAttribute('data-slot-axis')) : NaN;
    if (!pill || !Number.isFinite(baseDeg)) return null;
    return capsuleRotationSnap(baseDeg, edit && edit.rotation);
}

function snapSelectedCapsuleRotation() {
    if (!canEditScheme()) return;
    const key = S.selectedStop;
    if (!key) return;
    const root = document.querySelector('#schemeEditCanvas svg');
    const snap = selectedCapsuleSnap(root, key, (S.editedMarkers || {})[key] || {});
    if (!snap) return;
    if (!snap.changed) {
        setStatus(t('ui.schemes.status64'));
        return;
    }
    updateSelectedEdit({ rotation: snap.editDeg });
    setStatus(t('ui.schemes.status65', { from: snap.currentDeg.toFixed(1), to: snap.snappedDeg.toFixed(1) }));
}

function resetSelectedMarkerSlots() {
    if (!canEditScheme()) return;
    const key = S.selectedStop;
    const edit = key ? (S.editedMarkers || {})[key] : null;
    if (!edit || !edit.markerSlots) return;
    pushEditHistory();
    if (S.nodeOrders && Object.prototype.hasOwnProperty.call(S.nodeOrders, key)) {
        delete S.nodeOrders[key];
        saveNodeOrders();
    }
    updateSelectedEdit({ markerSlots: null }, { history: false });
}

function resetAllEdits() {
    if (!canEditScheme()) return;
    const changes = collectEditorChanges();
    if (!changes.length) return;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        const ok = window.confirm(changes.length === 1
            ? t('ui.schemes.discardOne')
            : t('ui.schemes.discardMany', { count: changes.length }));
        if (!ok) return;
    }
    const selection = openSchemeItem();
    const masterWork = selection && state.schemes && state.schemes.master
        ? sanitizeEditorWorkEdits(state.schemes.master.edits) : null;
    pushEditHistory();
    S.selectedWaypoints = [];
    S.selectedStopEndpoints = [];
    S.selectedRouteMarker = null;
    S.selectedTransferLink = null;
    S.transferMode = false;
    S.transferFrom = null;
    if (selection) {
        // A selection clears only its own overrides. Master edits return at once.
        applyEditorWorkFields(masterWork);
        S.editorGeometryMeta = null;
    } else {
        S.editedMarkers = {};
        S.manual = {};
        S.nodeOrders = {};
        S.geometryEdits = emptyGeometryEdits();
        S.editorGeometryMeta = null;
        S.transferLinks = [];
        S.directionArrows = [];
        S.routePills = [];
        S.endStopPills = {};
        S.endStopLists = [];
        S.sheetExtras = {};
    }
    S.selectedSheetItem = null;
    S.schemeCheckIssues = null;
    const colorEdits = S.colorEdits && typeof S.colorEdits === 'object' ? S.colorEdits : {};
    if (Object.keys(colorEdits).length) {
        for (const [colorKey, entry] of Object.entries(colorEdits)) {
            if (entry) applyRouteColorValue(colorKey, entry.from || '');
        }
        S.colorEdits = {};
        saveRouteColorWorkspace();
    }
    saveCurrentEdits();
    render();
    setStatus(t('ui.schemes.status44'));
}

function shortId(id) {
    const s = String(id == null ? '' : id);
    return s.length > 16 ? s.slice(0, 13) + '…' : s;
}

function collectEditorChanges() {
    const root = document.querySelector('#schemeEditCanvas svg');
    const sheetWidth = sheetWidthOf(root);
    const changes = [];
    const edits = S.editedMarkers || {};
    const nameOf = (key) => markerDisplayName(root, key) || shortId(key);
    for (const [key, entry] of Object.entries(S.colorEdits || {})) {
        if (!entry || !entry.to) continue;
        const row = allRouteRows().find((r) => r.key === key);
        changes.push({
            kind: 'color', key,
            label: t('ui.schemes.changeColorLabel', { route: row ? `${row.op} · ${row.name}` : key }),
            detail: t('ui.schemes.changeColorDetail', { to: entry.to, from: entry.from ? `#${entry.from}` : '—' }),
        });
    }
    for (const [key, edit] of Object.entries(edits)) {
        if (!edit || typeof edit !== 'object' || !Object.keys(edit).length) continue;
        const isWp = markerIsWaypoint(root, key) || !!(S.editorGeometryMeta && S.editorGeometryMeta.waypointMeta && S.editorGeometryMeta.waypointMeta[key]);
        const parts = [];
        if (edit.dx || edit.dy) {
            const dxPx = Math.round(offsetPxFromShare(edit.dx, sheetWidth));
            const dyPx = Math.round(offsetPxFromShare(edit.dy, sheetWidth));
            parts.push(`moved ${dxPx}, ${dyPx} px`);
        }
        if (edit.shape) parts.push(`shape ${edit.shape}`);
        if (edit.markerRows > 1) parts.push(`${edit.markerRows} marker rows`);
        if (edit.rotation != null) parts.push(`rotation ${edit.rotation}°`);
        if (edit.labelDx || edit.labelDy) parts.push(`label nudge ${Math.round(Number(edit.labelDx) || 0)}, ${Math.round(Number(edit.labelDy) || 0)} px`);
        if (edit.markerSlots && Object.keys(edit.markerSlots).length) parts.push('marker order');
        if (edit.markerRotations && Object.keys(edit.markerRotations).length) {
            parts.push('marker rotation ' + Object.entries(edit.markerRotations)
                .map(([rid, deg]) => `${rid} ${Math.round(Number(deg) || 0)}°`).join(', '));
        }
        if (edit.markerShapes && Object.keys(edit.markerShapes).length) {
            parts.push('marker shape ' + Object.entries(edit.markerShapes)
                .map(([rid, shapeName]) => `${rid} ${shapeName}`).join(', '));
        }
        changes.push({
            kind: 'marker', key,
            label: isWp ? `Waypoint ${shortId(key)}` : `Stop ${nameOf(key)}`,
            detail: parts.join(' · ') || 'edited',
        });
    }
    for (const key of Object.keys(S.nodeOrders || {})) {
        if (edits[key] && edits[key].markerSlots) continue;
        if (!Array.isArray(S.nodeOrders[key]) || !S.nodeOrders[key].length) continue;
        changes.push({
            kind: 'order', key,
            label: `Marker order · ${markerIsWaypoint(root, key) ? shortId(key) : nameOf(key)}`,
            detail: `${S.nodeOrders[key].length} routes`,
        });
    }
    for (const [key, m] of Object.entries(S.manual || {})) {
        if (!m || typeof m !== 'object' || !Object.keys(m).length) continue;
        const parts = [];
        if (m.side && m.side !== 'auto') parts.push(`side ${m.side}`);
        if (m.labelRotation != null) parts.push(`label angle ${m.labelRotation}°`);
        if (m.rotation != null) parts.push(`text rotation ${m.rotation}°`);
        if (m.tag) parts.push(`tag "${m.tag}"`);
        if (m.hiddenLabel) parts.push('hidden');
        if (m.highlight) parts.push('highlight');
        if (!parts.length) continue;
        changes.push({ kind: 'manual', key, label: `Label · ${nameOf(key)}`, detail: parts.join(' · ') });
    }
    const edges = S.geometryEdits && S.geometryEdits.edges ? S.geometryEdits.edges : {};
    for (const baseId of Object.keys(edges)) {
        const entry = edges[baseId] || {};
        const meta = S.editorGeometryMeta && S.editorGeometryMeta.edgeMeta ? S.editorGeometryMeta.edgeMeta[baseId] : null;
        const coords = Array.isArray(entry.coords) ? entry.coords : [];
        changes.push({
            kind: 'edge', key: baseId,
            label: meta ? `Line ${shortId(meta.from)} → ${shortId(meta.to)}` : `Line ${shortId(baseId)}`,
            detail: `${coords.length} point${coords.length === 1 ? '' : 's'}`,
        });
    }
    const removed = S.geometryEdits && Array.isArray(S.geometryEdits.removedWaypoints) ? S.geometryEdits.removedWaypoints : [];
    for (const wid of removed) {
        changes.push({ kind: 'removedWp', key: wid, label: `Removed waypoint ${shortId(wid)}`, detail: 'line joined straight' });
    }
    for (const link of S.transferLinks || []) {
        const styleText = link.style === 'dotted' ? 'dotted walking link' : 'capsule connector';
        changes.push({
            kind: 'transfer', key: link.id,
            label: `Transfer link · ${nameOf(link.from)} ↔ ${nameOf(link.to)}`,
            detail: styleText,
        });
    }
    for (const mark of S.directionArrows || []) {
        const reverse = mark.direction === 'reverse';
        changes.push({
            kind: 'direction', key: mark.id,
            label: `Direction arrows · ${nameOf(reverse ? mark.to : mark.from)} → ${nameOf(reverse ? mark.from : mark.to)}`,
            detail: reverse ? 'reverse (line end → start)' : 'forward (line start → end)',
        });
    }
    for (const pill of S.routePills || []) {
        const info = routePillInfo(pill.routeId) || {};
        const routeLabel = info.label || pill.routeId;
        changes.push({
            kind: 'routePill', key: pill.id,
            label: `Route number pill · ${routeLabel}`,
            detail: `${routePillShapeForMode(info.mode)} shape · on ${nameOf(pill.from)} → ${nameOf(pill.to)}`,
        });
    }
    for (const [key, entry] of Object.entries(S.endStopPills || {})) {
        if (!entry || (!entry.dx && !entry.dy)) continue;
        const dxPx = Math.round(offsetPxFromShare(entry.dx, sheetWidth));
        const dyPx = Math.round(offsetPxFromShare(entry.dy, sheetWidth));
        changes.push({
            kind: 'endStopPills', key,
            label: `End-stop route pills · ${nameOf(key)}`,
            detail: `moved ${dxPx}, ${dyPx} px`,
        });
    }
    for (const list of S.endStopLists || []) {
        changes.push({
            kind: 'endStopList', key: list.id,
            label: `End-stop route list · ${nameOf(list.stopId)}`,
            detail: 'table linked to the stop centroid',
        });
    }
    const sheetExtras = sanitizeSheetExtras(S.sheetExtras);
    if (Object.keys(sheetExtras).length) {
        const parts = [];
        if (sheetExtras.showTitle === false) parts.push('title hidden');
        if (sheetExtras.showLegend === false) parts.push('legend hidden');
        if (sheetExtras.title) parts.push(`title "${sheetExtras.title}"`);
        if (sheetExtras.subtitle) parts.push(`subtitle "${sheetExtras.subtitle}"`);
        if (sheetExtras.titleDx || sheetExtras.titleDy) parts.push('title moved');
        if (sheetExtras.legendDx || sheetExtras.legendDy) parts.push('legend moved');
        changes.push({
            kind: 'sheetExtras', key: 'sheetExtras',
            label: t('ui.schemes.changeSheetExtras'),
            detail: parts.join(' · ') || 'edited',
        });
    }
    return changes;
}

// Order of the Changes list: newest change first. The stamps survive renders,
// so a row keeps its place until its content changes again.
let changeOrderState = { stamps: {}, seq: 0, top: '' };

function renderChangesList() {
    const host = document.getElementById('schemeChangesList');
    if (!host) return;
    const scrollTop = host.scrollTop || 0;
    const prevTop = changeOrderState.top;
    const ordered = stampChangesNewestFirst(collectEditorChanges(), changeOrderState);
    const changes = ordered.changes;
    const topChange = changes[0];
    const topStamp = topChange ? ordered.stamps[`${topChange.kind}:${topChange.key}`] : null;
    const top = topStamp ? `${topChange.kind}:${topChange.key}#${topStamp.seq}` : '';
    changeOrderState = { stamps: ordered.stamps, seq: ordered.seq, top };
    if (!changes.length) {
        host.innerHTML = '<div class="scheme-note">No changes yet.</div>';
        return;
    }
    host.innerHTML = changes.map((c) => `<div class="scheme-change-row">`
        + `<div class="scheme-change-text"><b>${esc(c.label)}</b><span>${esc(c.detail || '')}</span></div>`
        + `<button type="button" class="scenario-btn" data-revert-kind="${esc(c.kind)}" data-revert-key="${esc(c.key)}" title="Revert this change">Revert</button>`
        + `</div>`).join('');
    // A new or changed top row scrolls into view; otherwise keep the list where it was.
    host.scrollTop = top !== prevTop ? 0 : scrollTop;
}

function revertEditorChange(kind, key) {
    if (!kind || key == null || !canEditScheme()) return;
    const k = String(key);
    pushEditHistory();
    if (kind === 'marker') {
        if (S.editedMarkers) delete S.editedMarkers[k];
        if (S.nodeOrders && Object.prototype.hasOwnProperty.call(S.nodeOrders, k)) {
            delete S.nodeOrders[k];
            saveNodeOrders();
        }
    } else if (kind === 'order') {
        if (S.nodeOrders) delete S.nodeOrders[k];
        saveNodeOrders();
    } else if (kind === 'manual') {
        if (S.manual) delete S.manual[k];
    } else if (kind === 'edge') {
        if (S.geometryEdits && S.geometryEdits.edges) delete S.geometryEdits.edges[k];
    } else if (kind === 'removedWp') {
        if (S.geometryEdits && Array.isArray(S.geometryEdits.removedWaypoints)) {
            S.geometryEdits.removedWaypoints = S.geometryEdits.removedWaypoints.filter((id) => String(id) !== k);
        }
    } else if (kind === 'transfer') {
        S.transferLinks = sanitizeTransferLinks((S.transferLinks || []).filter((link) => link.id !== k));
        if (S.selectedTransferLink && String(S.selectedTransferLink) === String(k)) S.selectedTransferLink = null;
    } else if (kind === 'direction') {
        S.directionArrows = sanitizeDirectionArrows((S.directionArrows || []).filter((mark) => mark.id !== k));
    } else if (kind === 'routePill') {
        S.routePills = sanitizeRoutePills((S.routePills || []).filter((pill) => pill.id !== k));
    } else if (kind === 'endStopPills') {
        const next = { ...(S.endStopPills || {}) };
        delete next[k];
        S.endStopPills = sanitizeEndStopPills(next);
    } else if (kind === 'endStopList') {
        S.endStopLists = sanitizeEndStopLists((S.endStopLists || []).filter((list) => list.id !== k));
        if (S.selectedSheetItem && S.selectedSheetItem.kind === 'endStopList' && String(S.selectedSheetItem.id) === k) S.selectedSheetItem = null;
    } else if (kind === 'sheetExtras') {
        S.sheetExtras = {};
    } else if (kind === 'color') {
        if (!revertColorEdit(k)) {
            if (S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
            return;
        }
    } else {
        if (S.editHistory && S.editHistory.undo.length) S.editHistory.undo.pop();
        return;
    }
    saveCurrentEdits();
    render();
    setStatus(t('ui.schemes.status45'));
}

function editorRootEl() {
    return document.querySelector('#schemeEditCanvas svg');
}

function markerKeysInRoot(root) {
    const keys = new Set();
    if (!root || typeof root.querySelectorAll !== 'function') return keys;
    for (const el of root.querySelectorAll('.scheme-stop, .metro-stop')) {
        const key = el.getAttribute('data-node-key') || el.getAttribute('data-stop-id') || '';
        if (key) keys.add(String(key));
    }
    return keys;
}

function elementBox(el) {
    if (!el) return null;
    if (typeof el.getBBox === 'function') {
        try {
            const b = el.getBBox();
            if (b && (b.width || b.height)) return { x: Number(b.x) || 0, y: Number(b.y) || 0, width: Number(b.width) || 0, height: Number(b.height) || 0 };
        } catch (e) { /* fall back */ }
    }
    if (el.getAttribute && el.getAttribute('data-table-width')) {
        const tr = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(String(el.getAttribute('transform') || ''));
        if (tr) return {
            x: Number(tr[1]) || 0, y: Number(tr[2]) || 0,
            width: Number(el.getAttribute('data-table-width')) || 0,
            height: Number(el.getAttribute('data-table-height')) || 0,
        };
    }
    return null;
}

function collectSchemeIssues() {
    const root = editorRootEl();
    const issues = [];
    if (!root) return issues;
    const bounds = S.editorBounds || {
        x: 0, y: 0, width: sheetWidthOf(root),
        height: Number(root.getAttribute('height')) || Number(root.getAttribute('viewBox')?.split(/\s+/)[3]) || 1,
    };
    const add = (type, message, focusKind = null, focusKey = null) => {
        issues.push({ id: `${type}:${focusKey || ''}:${issues.length}`, type, message, focusKind, focusKey: focusKey == null ? null : String(focusKey) });
    };
    const overflow = sheetOverflowElements(root, bounds);
    if (overflow.length) add('overflow', t('ui.schemes.issueOverflow', { count: overflow.length }), 'overflow', '0');
    const keys = markerKeysInRoot(root);
    const nameOf = (key) => markerDisplayName(root, key) || shortId(key);

    const tables = [];
    for (const el of root.querySelectorAll('.scheme-end-stop-list')) {
        const box = elementBox(el);
        if (box) tables.push({ el, box, id: el.getAttribute('data-list-id') || '' });
    }
    for (let i = 0; i < tables.length; i++) {
        for (let j = i + 1; j < tables.length; j++) {
            const a = tables[i], b = tables[j];
            const ox = Math.min(a.box.x + a.box.width, b.box.x + b.box.width) - Math.max(a.box.x, b.box.x);
            const oy = Math.min(a.box.y + a.box.height, b.box.y + b.box.height) - Math.max(a.box.y, b.box.y);
            if (ox > 1 && oy > 1) {
                const nameA = markerDisplayName(root, a.el.getAttribute('data-stop-id')) || a.id;
                const nameB = markerDisplayName(root, b.el.getAttribute('data-stop-id')) || b.id;
                add('overlap', t('ui.schemes.issueTableOverlap', { a: nameA, b: nameB }), 'list', b.id);
            }
        }
    }

    for (const list of S.endStopLists || []) {
        const stopKey = String(list.stopId);
        const name = nameOf(stopKey);
        if (!keys.has(stopKey)) {
            add('missingStopList', t('ui.schemes.issueMissingStopList', { name }), null, null);
            continue;
        }
        const routeIds = endStopRouteIds(root, stopKey);
        if (!routeIds.length) {
            add('emptyList', t('ui.schemes.issueEmptyList', { name }), 'list', list.id);
            continue;
        }
        for (const rid of routeIds) {
            const info = routePillInfo(rid);
            if (!info) add('missingListRoute', t('ui.schemes.issueMissingListRoute', { name, route: shortId(rid) }), 'list', list.id);
            else if (!info.name) add('emptyRouteName', t('ui.schemes.issueEmptyRouteName', { name, route: info.label || shortId(rid) }), 'list', list.id);
        }
    }
    for (const key of Object.keys(S.endStopPills || {})) {
        if (!keys.has(String(key))) add('missingStopPills', t('ui.schemes.issueMissingEndPills', { name: shortId(key) }));
    }
    for (const pill of S.routePills || []) {
        if (!routePillInfo(pill.routeId)) {
            add('missingRoutePill', t('ui.schemes.issueMissingRoutePill', { route: shortId(pill.routeId), name: nameOf(pill.from) }), 'pill', pill.id);
        }
    }
    const item = openSchemeItem();
    const missingRefs = item && Array.isArray(item.routeRefs) ? item.routeRefs.filter((ref) => !schemeRefExists(ref)) : [];
    if (missingRefs.length) add('missingRefs', t(missingRefs.length === 1 ? 'ui.schemes.issueMissingRefOne' : 'ui.schemes.issueMissingRefMany', { count: missingRefs.length }));
    if (S.mode !== 'thermometer') {
        const missingSelected = [...(S.checked || [])].filter((key) => !routeBySchemeKey(key));
        if (missingSelected.length) add('missingSelected', t('ui.schemes.issueMissingSelected', { count: missingSelected.length }));
    }
    const seenContrast = new Set();
    for (const it of schemeLegendItems()) {
        if (seenContrast.has(it.routeKey)) continue;
        seenContrast.add(it.routeKey);
        const ratio = colorContrastRatio(it.color, '#ffffff');
        if (ratio < 2) add('contrast', t('ui.schemes.issueContrast', { route: it.label, ratio: ratio.toFixed(1) }));
    }
    return issues;
}

function renderSchemeCheckList() {
    const host = document.getElementById('schemeCheckList');
    if (!host) return;
    const issues = Array.isArray(S.schemeCheckIssues) ? S.schemeCheckIssues : null;
    if (!issues) {
        host.innerHTML = `<div class="scheme-note">${esc(t('ui.schemes.checkHint'))}</div>`;
        return;
    }
    if (!issues.length) {
        host.innerHTML = `<div class="scheme-note">${esc(t('ui.schemes.checkClean'))}</div>`;
        return;
    }
    host.innerHTML = issues.map((issue) => `<div class="scheme-change-row">`
        + `<div class="scheme-change-text"><b>${esc(issue.message)}</b></div>`
        + (issue.focusKind ? `<button type="button" class="scenario-btn" data-check-focus-kind="${esc(issue.focusKind)}" data-check-focus-key="${esc(issue.focusKey || '')}">${esc(t('ui.schemes.checkLocate'))}</button>` : '')
        + `</div>`).join('');
}

function runSchemeCheck() {
    if (!canEditScheme()) return;
    S.schemeCheckIssues = collectSchemeIssues();
    renderSchemeCheckList();
    const n = S.schemeCheckIssues.length;
    setStatus(n ? t('ui.schemes.statusCheckFound', { count: n }) : t('ui.schemes.statusCheckClean'), n > 0);
}

function screenBoxInRoot(root, el) {
    if (!root || !el) return null;
    try {
        if (typeof el.getBoundingClientRect === 'function' && typeof root.getScreenCTM === 'function') {
            const ctm = root.getScreenCTM();
            const inv = ctm && typeof ctm.inverse === 'function' ? ctm.inverse() : null;
            if (inv) {
                const r = el.getBoundingClientRect();
                const corners = [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]];
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const [px, py] of corners) {
                    const x = inv.a * px + inv.c * py + inv.e;
                    const y = inv.b * px + inv.d * py + inv.f;
                    if (x < minX) minX = x; if (x > maxX) maxX = x;
                    if (y < minY) minY = y; if (y > maxY) maxY = y;
                }
                if (maxX > minX || maxY > minY) return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
            }
        }
    } catch (e) { /* fall back */ }
    return elementBox(el);
}

function focusSchemeIssue(kind, key) {
    const root = editorRootEl();
    if (!root || !kind) return;
    let el = null;
    if (kind === 'marker') {
        el = [...root.querySelectorAll('.scheme-stop, .metro-stop')]
            .find((node) => (node.getAttribute('data-node-key') || node.getAttribute('data-stop-id') || '') === String(key)) || null;
    } else if (kind === 'list') {
        el = [...root.querySelectorAll('.scheme-end-stop-list')]
            .find((node) => node.getAttribute('data-list-id') === String(key)) || null;
    } else if (kind === 'pill') {
        el = [...root.querySelectorAll('.scheme-route-pill')]
            .find((node) => node.getAttribute('data-pill-id') === String(key)) || null;
    } else if (kind === 'extra') {
        el = [...root.querySelectorAll('[data-sheet-extra]')]
            .find((node) => node.getAttribute('data-sheet-extra') === String(key)) || null;
    } else if (kind === 'overflow') {
        const bounds = S.editorBounds || { x: 0, y: 0, width: sheetWidthOf(root), height: Number(root.getAttribute('height')) || 1 };
        const overflow = sheetOverflowElements(root, bounds);
        const hit = overflow[Number(key) || 0];
        el = hit && hit.node ? hit.node : null;
        if (el) {
            const b = screenBoxInRoot(root, el);
            if (b) {
                const view = S.editorView || { x: 0, y: 0, w: bounds.width, h: bounds.height };
                S.editorView = { x: b.x + b.width / 2 - view.w / 2, y: b.y + b.height / 2 - view.h / 2, w: view.w, h: view.h };
                applyEditorView();
                setStatus(t('ui.schemes.statusCheckLocated'));
                return;
            }
        }
    }
    const box = elementBox(el);
    if (!box) return;
    const bounds = S.editorBounds || { x: 0, y: 0, width: sheetWidthOf(root), height: Number(root.getAttribute('height')) || 1 };
    const view = S.editorView || { x: 0, y: 0, w: bounds.width, h: bounds.height };
    S.editorView = { x: box.x + box.width / 2 - view.w / 2, y: box.y + box.height / 2 - view.h / 2, w: view.w, h: view.h };
    applyEditorView();
    if (kind === 'marker') selectSchemeStop(String(key));
    setStatus(t('ui.schemes.statusCheckLocated'));
}

function refreshSchemeFromWorkspace() {
    if (!canEditScheme()) return;
    const root = editorRootEl();
    if (!root) return;
    const keys = markerKeysInRoot(root);
    const nextEndStopPills = {};
    for (const [key, value] of Object.entries(S.endStopPills || {})) {
        if (keys.has(String(key))) nextEndStopPills[key] = value;
    }
    const nextEndStopLists = (S.endStopLists || []).filter((list) => {
        if (!keys.has(String(list.stopId))) return false;
        return endStopRouteIds(root, String(list.stopId)).some((rid) => routeBySchemeKey(rid));
    });
    const nextRoutePills = (S.routePills || []).filter((pill) => !!routeBySchemeKey(pill.routeId));
    const removed = (Object.keys(S.endStopPills || {}).length - Object.keys(nextEndStopPills).length)
        + ((S.endStopLists || []).length - nextEndStopLists.length)
        + ((S.routePills || []).length - nextRoutePills.length);
    const item = openSchemeItem();
    if (removed) {
        pushEditHistory();
        S.endStopPills = sanitizeEndStopPills(nextEndStopPills);
        S.endStopLists = sanitizeEndStopLists(nextEndStopLists);
        S.routePills = sanitizeRoutePills(nextRoutePills);
        S.selectedSheetItem = null;
    }
    if (item) item.routeRefs = refreshedSchemeRouteRefs(item.routeRefs);
    saveCurrentEdits();
    render();
    S.schemeCheckIssues = collectSchemeIssues();
    renderSchemeCheckList();
    setStatus(t(removed ? 'ui.schemes.statusRefreshedRemoved' : 'ui.schemes.statusRefreshed', { count: removed }));
}

function deleteSelectedSheetItem() {
    if (!canEditScheme()) return false;
    const item = S.selectedSheetItem;
    if (!item) return false;
    const id = String(item.id || '');
    let changed = false;
    if (item.kind === 'endStopList') {
        const next = (S.endStopLists || []).filter((list) => String(list.id) !== id);
        changed = next.length !== (S.endStopLists || []).length;
        if (changed) pushEditHistory();
        S.endStopLists = sanitizeEndStopLists(next);
    } else if (item.kind === 'routePill') {
        const next = (S.routePills || []).filter((pill) => String(pill.id) !== id);
        changed = next.length !== (S.routePills || []).length;
        if (changed) pushEditHistory();
        S.routePills = sanitizeRoutePills(next);
    } else if (item.kind === 'endStopPills') {
        if (S.endStopPills && Object.prototype.hasOwnProperty.call(S.endStopPills, id)) {
            pushEditHistory();
            const next = { ...(S.endStopPills || {}) };
            delete next[id];
            S.endStopPills = sanitizeEndStopPills(next);
            changed = true;
        }
    }
    if (!changed) { S.selectedSheetItem = null; return false; }
    S.selectedSheetItem = null;
    saveCurrentEdits();
    renderEditorCanvas();
    setStatus(t('ui.schemes.statusItemDeleted'));
    return true;
}

function nudgeSelectedSheetItem(e) {
    const item = S.selectedSheetItem;
    if (!item) return false;
    const root = editorRootEl();
    if (!root) return false;
    const step = e.shiftKey ? 10 : 1;
    const key = String(e.key || '');
    const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
    const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
    if (!dx && !dy) return false;
    const id = String(item.id || '');
    const sheetWidth = sheetWidthOf(root);
    if (item.kind === 'endStopList' || item.kind === 'endStopPills') {
        pushEditHistory();
        if (item.kind === 'endStopList') {
            const list = (S.endStopLists || []).find((row) => String(row.id) === id);
            if (!list) { S.editHistory.undo.pop(); return false; }
            const nextDx = offsetPxFromShare(list.dx, sheetWidth) + dx;
            const nextDy = offsetPxFromShare(list.dy, sheetWidth) + dy;
            S.endStopLists = sanitizeEndStopLists((S.endStopLists || []).map((row) => (
                String(row.id) === id ? { ...row, dx: offsetShareFromPx(nextDx, sheetWidth), dy: offsetShareFromPx(nextDy, sheetWidth) } : row
            )));
        } else {
            const cur = (S.endStopPills || {})[id];
            if (!cur) { S.editHistory.undo.pop(); return false; }
            const nextDx = offsetPxFromShare(cur.dx, sheetWidth) + dx;
            const nextDy = offsetPxFromShare(cur.dy, sheetWidth) + dy;
            const next = { ...(S.endStopPills || {}) };
            const shareX = Math.abs(nextDx) < 0.01 ? 0 : offsetShareFromPx(nextDx, sheetWidth);
            const shareY = Math.abs(nextDy) < 0.01 ? 0 : offsetShareFromPx(nextDy, sheetWidth);
            if (shareX || shareY) next[id] = { dx: shareX, dy: shareY }; else delete next[id];
            S.endStopPills = sanitizeEndStopPills(next);
        }
    } else if (item.kind === 'routePill') {
        const pill = (S.routePills || []).find((row) => String(row.id) === id);
        if (!pill) return false;
        const lineEl = [...root.querySelectorAll('polyline.metro-edge')]
            .find((el) => String(el.getAttribute('data-route-id') || '') === String(pill.routeId)
                && String(el.getAttribute('data-edge-id') || '') === String(pill.edgeId));
        if (!lineEl) return false;
        const pts = editorPolylinePoints(lineEl);
        const total = pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0);
        if (!(total > 1e-6)) return false;
        const delta = (dx || dy) > 0 ? step : -step;
        const t = Math.max(0, Math.min(1, Number(pill.t || 0) + delta / total));
        const point = routePillPointAtFraction(pts, t);
        if (!point) return false;
        pushEditHistory();
        S.routePills = sanitizeRoutePills((S.routePills || []).map((row) => (
            String(row.id) === id ? { ...row, t, x: point.x, y: point.y, angle: point.angle } : row
        )));
    } else {
        return false;
    }
    saveCurrentEdits();
    renderEditorCanvas();
    setStatus(t('ui.schemes.statusItemNudged'));
    return true;
}

function deleteWaypointsFromSelection() {
    if (selectedWaypointIds().length) {
        deleteSelectedWaypoint();
        return;
    }
    deleteWaypointsBetweenSelectedStops();
}

function deleteWaypointsBetweenSelectedStops() {
    if (!canEditScheme()) return;
    const stops = selectedStopRangeIds();
    if (stops.length !== 2) return;
    const meta = S.editorGeometryMeta;
    const ids = waypointIdsBetweenStops(meta && meta.edgeMeta, meta && meta.waypointMeta, stops[0], stops[1]);
    if (!ids.length) {
        setStatus(t('ui.schemes.status46'), true);
        return;
    }
    deleteWaypointIds(ids, { betweenStops: true });
}

function deleteSelectedWaypoint() {
    if (!canEditScheme()) return;
    const ids = selectedWaypointIds();
    if (!ids.length) return;
    deleteWaypointIds(ids, { betweenStops: false });
}

function deleteWaypointIds(ids, options = {}) {
    if (!canEditScheme() || !ids.length) return;
    const metaAll = S.editorGeometryMeta && S.editorGeometryMeta.waypointMeta ? S.editorGeometryMeta.waypointMeta : null;
    if (!metaAll) { setStatus(t('ui.schemes.status47'), true); return; }
    const prospective = sanitizeGeometryEdits(JSON.parse(JSON.stringify(S.geometryEdits || {})));
    if (!Array.isArray(prospective.removedWaypoints)) prospective.removedWaypoints = [];
    const vertexJobs = new Map();
    let removedAny = false;
    for (const id of ids) {
        const meta = metaAll[id];
        if (!meta) continue;
        if (meta.type === 'vertex') {
            const baseId = String(meta.baseEdgeId);
            if (!vertexJobs.has(baseId)) vertexJobs.set(baseId, []);
            vertexJobs.get(baseId).push({ index: meta.vertexIndex, id });
        } else if (meta.type === 'point') {
            if (!canRemoveWaypoint(S.editorGeometryMeta.baseGeojson, id)) continue;
            if (!prospective.removedWaypoints.includes(id)) prospective.removedWaypoints.push(id);
            removedAny = true;
        }
    }
    for (const [baseId, jobs] of vertexJobs) {
        const edgeMeta = S.editorGeometryMeta.edgeMeta ? S.editorGeometryMeta.edgeMeta[baseId] : null;
        if (!edgeMeta) continue;
        jobs.sort((a, b) => b.index - a.index);
        for (const job of jobs) {
            if (deleteGeometryVertex(prospective, edgeMeta, baseId, job.index, job.id)) removedAny = true;
        }
    }
    if (!removedAny) {
        setStatus(t('ui.schemes.status48'), true);
        return;
    }
    const broken = routeConnectivityIssues(S.editorGeometryMeta.baseGeojson, prospective);
    if (broken.length) {
        setStatus(t(broken.length === 1 ? 'ui.schemes.status49' : 'ui.schemes.status50', { list: broken.join(', ') }), true);
        return;
    }
    pushEditHistory();
    S.geometryEdits = pruneGeometryEdits(S.editorGeometryMeta.baseGeojson, prospective);
    if (S.editedMarkers) for (const id of ids) delete S.editedMarkers[id];
    saveCurrentEdits();
    S.selectedStop = null;
    S.selectedWaypoints = [];
    S.selectedStopEndpoints = [];
    renderEditorCanvas();
    if (options.betweenStops) {
        setStatus(t(ids.length === 1 ? 'ui.schemes.status51' : 'ui.schemes.status52', { n: ids.length }));
    } else {
        setStatus(ids.length > 1 ? t('ui.schemes.status53', { n: ids.length }) : t('ui.schemes.status54'));
    }
}

function editorPolylinePoints(el) {
    return (el.getAttribute('points') || '').trim().split(/\s+/).map((pair) => {
        const [x, y] = pair.split(',').map(Number);
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    }).filter(Boolean);
}

function editorNearestOnPolyline(p, pts) {
    if (!p || !pts || pts.length < 2) return null;
    let best = null;
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b.x - a.x, dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
        const x = a.x + dx * t, y = a.y + dy * t;
        const d = Math.hypot(p.x - x, p.y - y);
        if (!best || d < best.d) best = { x, y, t, d, segment: i };
    }
    return best;
}

function editorFindEdgeAt(host, e, p) {
    if (!host || !p || typeof host.querySelectorAll !== 'function') return null;
    const direct = e && e.target && e.target.closest ? e.target.closest('polyline.metro-edge') : null;
    if (direct && host.contains(direct)) {
        const nearest = editorNearestOnPolyline(p, editorPolylinePoints(direct));
        if (nearest) return { el: direct, nearest };
    }
    let best = null;
    const threshold = 18;
    for (const el of host.querySelectorAll('polyline.metro-edge')) {
        const nearest = editorNearestOnPolyline(p, editorPolylinePoints(el));
        if (nearest && nearest.d < threshold && (!best || nearest.d < best.nearest.d)) best = { el, nearest };
    }
    return best;
}

function applyEditorView() {
    const svg = document.querySelector('#schemeEditCanvas svg');
    if (!svg || !S.editorView) return;
    svg.setAttribute('viewBox', `${S.editorView.x} ${S.editorView.y} ${S.editorView.w} ${S.editorView.h}`);
}

function paintSelectedSheetItem(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('.scheme-end-stop-list, .scheme-route-pill, .metro-route-pills, .scheme-sheet-title, .scheme-sheet-legend')) {
        el.classList.remove('scheme-item-selected');
    }
    const item = S.selectedSheetItem;
    if (!item) return;
    let el = null;
    if (item.kind === 'endStopList') {
        el = [...root.querySelectorAll('.scheme-end-stop-list')]
            .find((node) => node.getAttribute('data-list-id') === String(item.id)) || null;
    } else if (item.kind === 'routePill') {
        el = [...root.querySelectorAll('.scheme-route-pill')]
            .find((node) => node.getAttribute('data-pill-id') === String(item.id)) || null;
    } else if (item.kind === 'endStopPills') {
        el = [...root.querySelectorAll('.metro-route-pills')]
            .find((node) => (node.getAttribute('data-stop-id') || node.getAttribute('data-node-key') || '') === String(item.id)) || null;
    }
    if (el) el.classList.add('scheme-item-selected');
}

function applyOctilinearGeometry({ history = true, render = true } = {}) {
    if (!canEditScheme()) return '';
    const root = document.querySelector('#schemeEditCanvas svg');
    if (!root) return '';
    const plan = editorOctilinearPlan(root, { anchorKey: S.anchorStopId });
    if (!plan) return '';
    const hasEdges = !!(plan.edges && plan.edges.length);
    const changed = new Set(plan.changedKeys || []);
    if (!hasEdges || !changed.size) {
        const note = hasEdges ? t('ui.schemes.status55') : t('ui.schemes.status56');
        if (render) setStatus(note);
        return note;
    }
    if (history) pushEditHistory();
    if (!S.editedMarkers || typeof S.editedMarkers !== 'object') S.editedMarkers = {};
    const sheetWidth = sheetWidthOf(root);
    for (const node of plan.nodes) {
        if (!changed.has(node.key)) continue;
        const target = plan.positions[node.key];
        if (!target) continue;
        const cur = { ...(S.editedMarkers[node.key] || {}) };
        delete cur.autoPlaced;
        const dxPx = Math.round((target.x - node.base.x) * 100) / 100;
        const dyPx = Math.round((target.y - node.base.y) * 100) / 100;
        const dx = Math.abs(dxPx) < 0.01 ? 0 : offsetShareFromPx(dxPx, sheetWidth);
        const dy = Math.abs(dyPx) < 0.01 ? 0 : offsetShareFromPx(dyPx, sheetWidth);
        if (!dx) delete cur.dx; else cur.dx = dx;
        if (!dy) delete cur.dy; else cur.dy = dy;
        if (Object.keys(cur).length) S.editedMarkers[node.key] = cur;
        else delete S.editedMarkers[node.key];
    }
    if (render) {
        saveCurrentEdits();
        renderEditorCanvas();
    }
    const dev = Number.isFinite(plan.maxDeviationAfter) ? plan.maxDeviationAfter : 0;
    const moved = changed.size;
    const note = dev > 0.05
        ? t(moved === 1 ? 'ui.schemes.status57' : 'ui.schemes.status58', { moved, dev: dev.toFixed(1) })
        : t(moved === 1 ? 'ui.schemes.status59' : 'ui.schemes.status60', { moved });
    if (render) setStatus(note, dev > 0.05);
    return note;
}

function finishEditorCanvas(root, bounds) {
    S.editorBounds = bounds;
    root.setAttribute('data-sheet-width', String(bounds.width));
    if (!S.editorView) S.editorView = { x: 0, y: 0, w: bounds.width, h: bounds.height };
    applyEditorView();
    applyEditsToSvg(root, S.editedMarkers || {}, { sheetWidth: bounds.width, endStopPills: S.endStopPills || {} });
    renderTransferLinks(root, S.transferLinks || []);
    renderDirectionArrows(root, S.directionArrows || []);
    renderRoutePills(root, S.routePills || [], routePillOptions());
    renderEndStopLists(root, S.endStopLists || [], endStopListOptions());
    renderSheetExtras(root, S.sheetExtras || {}, sheetExtrasOptions({ sheetWidth: bounds.width, sheetHeight: bounds.height }));
    setSelectedMarker(root, S.selectedStop);
    paintWaypointMultiSelection(root);
    paintSegmentSelection(root);
    paintSelectedTransferLink(root);
    setAnchorMarker(root, S.anchorStopId);
    markActiveChain(root);
    installEditorGrid(root);
    paintSelectedSheetItem(root);
}

function renderEditorCanvas() {
    renderEditorCanvasBody();
    renderMissingStopsShelf();
}

function renderEditorCanvasBody() {
    if (S.activeSubview !== 'editor') { syncEditUi(); return; }
    const host = document.getElementById('schemeEditCanvas');
    if (!host) return;
    switchSchemeEdits();
    if (S.mode === 'metro' && S.selMode === 'routes') {
        const curKey = metroCurrentKey();
        S.editorGeometryMeta = null;
        if (S.metroGeojson && S.metroKey === curKey) {
            const orderedGeojson = recolorMetro(applyNodeOrdersToGeojson(S.metroGeojson, S.routeOrder, S.nodeOrders));
            const built = buildEditorGeometry(orderedGeojson, S.geometryEdits);
            S.editorGeometryMeta = {
                segmentMeta: built.segmentMeta,
                waypointMeta: built.waypointMeta,
                edgeMeta: built.edgeMeta,
                baseGeojson: orderedGeojson,
            };
            const rr = renderMetro(host, built.geojson, builderOptions({
                markerSlots: markerSlotsByStop(S.editedMarkers), markerRows: markerRowsByStop(S.editedMarkers),
                showWaypoints: true, editorGeometry: true,
                onRouteClick: (routeId) => { if (activeEditorTool() === 'select') focusEditorRouteColor(routeId); },
            }));
            if (rr) {
                S.editorProject = typeof rr.project === 'function' ? rr.project : null;
                S.editorUnproject = typeof rr.unproject === 'function' ? rr.unproject : null;
                finishEditorCanvas(rr.svg, { width: rr.width, height: rr.height });
                syncEditUi();
                return;
            }
        }
        if (S.metroError && S.metroKey === curKey) {
            host.innerHTML = '<div class="scheme-note" style="padding:16px;">Metro layout failed. Return to Build and try again.</div>';
            S.editorBounds = null;
            syncEditUi();
            return;
        }
        host.innerHTML = '<div class="metro-busy" style="position:static;"><div class="metro-busy-box"><span class="metro-spinner" aria-hidden="true"></span><span>Building Metro layout…</span></div></div>';
        S.editorBounds = null;
        if (!S.metroBusy) { S.metroBusy = true; void ensureMetroLayout(); }
        syncEditUi();
        return;
    }
    const { result } = buildCurrent({ withBg: true });
    if (!result) {
        host.innerHTML = '<div class="scheme-note" style="padding:16px;">Select a route (thermometer) or check routes / pick a focal stop to build a scheme.</div>';
        S.editorView = null;
        S.editorBounds = null;
        syncEditUi();
        return;
    }
    host.innerHTML = result.svg;
    const root = host.querySelector('svg');
    if (root) finishEditorCanvas(root, result.bounds);
    syncEditUi();
}

const EDITOR_TOOL_IDS = ['select', 'waypoint', 'segment', 'equalize', 'reorder', 'transfer', 'arrows', 'angle', 'routeAngle', 'routePill', 'endStopList'];
const METRO_ONLY_EDITOR_TOOLS = new Set(['waypoint', 'segment', 'reorder', 'arrows', 'angle', 'routeAngle', 'routePill']);
const TOOL_HOTKEYS = { select: 'v', waypoint: 'w', segment: 'm', equalize: 'e', reorder: 'r', transfer: 't', arrows: 'd', angle: 'a', routeAngle: 'l', routePill: 'p', endStopList: 'k' };
const TOOL_KEYS = Object.fromEntries(Object.entries(TOOL_HOTKEYS).map(([tool, key]) => [key, tool]));

function editorToolUnavailable(toolId) {
    if (METRO_ONLY_EDITOR_TOOLS.has(toolId)) return S.mode !== 'metro';
    if (toolId === 'equalize') return S.mode === 'thermometer';
    return false;
}

function activeEditorTool() {
    if (S.waypointAddMode) return 'waypoint';
    if (S.segmentMoveMode) return 'segment';
    if (S.equalizeMode) return 'equalize';
    if (S.reorderMarkersMode) return 'reorder';
    if (S.transferMode) return 'transfer';
    if (S.directionArrowMode) return 'arrows';
    if (S.angleAlignMode) return 'angle';
    if (S.routeAngleMode) return 'routeAngle';
    if (S.routePillMode) return 'routePill';
    if (S.endStopListMode) return 'endStopList';
    return 'select';
}

function selectEditorTool(tool) {
    if (!canEditScheme()) return;
    const next = EDITOR_TOOL_IDS.includes(tool) ? tool : 'select';
    if (editorToolUnavailable(next)) return;
    if (next !== 'segment') {
        S.selectedSegmentEdges = [];
        S.selectedSegmentNodes = [];
        S.segmentSelectionAnchor = null;
    }
    if (next !== 'equalize') S.equalizeFrom = null;
    if (next !== 'select' && S.selectedSheetItem) {
        S.selectedSheetItem = null;
        const currentRoot = document.querySelector('#schemeEditCanvas svg');
        if (currentRoot) paintSelectedSheetItem(currentRoot);
    }
    S.waypointAddMode = next === 'waypoint';
    S.segmentMoveMode = next === 'segment';
    S.equalizeMode = next === 'equalize';
    S.reorderMarkersMode = next === 'reorder';
    S.transferMode = next === 'transfer';
    S.directionArrowMode = next === 'arrows';
    S.angleAlignMode = next === 'angle';
    S.routeAngleMode = next === 'routeAngle';
    S.routePillMode = next === 'routePill';
    S.endStopListMode = next === 'endStopList';
    S.transferFrom = null;
    if (next !== 'angle' && next !== 'routeAngle') {
        S.angleRef = null;
        const root = document.querySelector('#schemeEditCanvas svg');
        if (root) clearAngleAlignGuide(root);
    }
    syncEditUi();
    if (next === 'waypoint') setStatus(t('ui.schemes.status15'));
    else if (next === 'segment') setStatus(t('ui.schemes.status16'));
    else if (next === 'equalize') setStatus(t('ui.schemes.status67'));
    else if (next === 'reorder') setStatus(t('ui.schemes.status17'));
    else if (next === 'transfer') setStatus(t('ui.schemes.status18'));
    else if (next === 'arrows') setStatus(t('ui.schemes.status21'));
    else if (next === 'angle') setStatus(t(S.angleRef ? 'ui.schemes.status19' : 'ui.schemes.status20'));
    else if (next === 'routeAngle') setStatus(t(S.angleRef ? 'ui.schemes.statusRouteAngleRef' : 'ui.schemes.statusRouteAnglePick', S.angleRef ? { angle: (Number(S.angleRef.angleDeg) || 0).toFixed(1) } : undefined));
    else if (next === 'routePill') setStatus(t('ui.schemes.routePillNoteStatic'));
    else if (next === 'endStopList') setStatus(t('ui.schemes.endStopListNoteStatic'));
    else setStatus('');
}

function syncEditUi() {
    const root = document.querySelector('#schemeEditCanvas svg');
    const hist = S.editHistory || { undo: [], redo: [] };
    const undoBtn = document.getElementById('schemeUndoBtn');
    if (undoBtn) undoBtn.disabled = !hist.undo.length;
    const redoBtn = document.getElementById('schemeRedoBtn');
    if (redoBtn) redoBtn.disabled = !hist.redo.length;
    const changes = collectEditorChanges();
    const resetAllBtn = document.getElementById('schemeResetAllBtn');
    if (resetAllBtn) {
        resetAllBtn.disabled = !changes.length;
        resetAllBtn.textContent = changes.length ? t('ui.schemes.resetAllCount', { count: changes.length }) : t('ui.resetAll');
        resetAllBtn.title = changes.length
            ? t(changes.length === 1 ? 'ui.schemes.resetAllTitleOne' : 'ui.schemes.resetAllTitleMany', { count: changes.length })
            : t('ui.schemes.resetAllNone');
    }
    const deleteWpBtn = document.getElementById('schemeDeleteWaypointBtn');
    const selectedWps = selectedWaypointIds();
    const rangeStops = selectedStopRangeIds();
    if (deleteWpBtn) {
        const between = !selectedWps.length && rangeStops.length === 2;
        deleteWpBtn.style.display = selectedWps.length || between ? '' : 'none';
        deleteWpBtn.disabled = !selectedWps.length && !between;
        deleteWpBtn.textContent = selectedWps.length > 1
            ? t('ui.schemes.deleteWaypointsCount', { count: selectedWps.length })
            : between ? t('ui.schemes.deleteWaypointsBetween') : t('ui.deleteWaypoint');
        deleteWpBtn.title = between
            ? t('ui.schemes.deleteBetweenTitle')
            : t('ui.schemes.deleteSelectedTitle');
    }
    const octiModeEl = document.getElementById('schemeOctilinearMode');
    if (octiModeEl) octiModeEl.checked = !!S.octilinearMode;
    const editorTool = activeEditorTool();
    for (const btn of document.querySelectorAll('#schemeToolPicker [data-scheme-tool]')) {
        const toolId = btn.getAttribute('data-scheme-tool') || 'select';
        const unavailable = editorToolUnavailable(toolId);
        btn.disabled = unavailable;
        const hotkey = TOOL_HOTKEYS[toolId] ? TOOL_HOTKEYS[toolId].toUpperCase() : '';
        btn.title = unavailable ? t('ui.schemes.toolUnavailable') : (hotkey ? t('ui.schemes.toolHotkey', { key: hotkey }) : '');
        if (hotkey) btn.setAttribute('aria-keyshortcuts', hotkey); else btn.removeAttribute('aria-keyshortcuts');
        const active = toolId === editorTool;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const toolHintEl = document.getElementById('schemeEditorToolHint');
    if (toolHintEl) {
        const hints = {
            select: t('ui.schemes.toolSelectHint'),
            waypoint: t('ui.schemes.toolWaypointHint'),
            segment: t('ui.schemes.toolSegmentHint'),
            equalize: t('ui.schemes.toolEqualizeHint'),
            reorder: t('ui.schemes.toolReorderHint'),
        };
        toolHintEl.textContent = hints[editorTool] || '';
        toolHintEl.style.display = hints[editorTool] ? '' : 'none';
    }
    const transferRowEl = document.getElementById('schemeTransferRow');
    if (transferRowEl) transferRowEl.style.display = S.transferMode ? 'flex' : 'none';
    const transferStyleEl = document.getElementById('schemeTransferStyle');
    if (transferStyleEl) transferStyleEl.value = S.transferStyle === 'dotted' ? 'dotted' : 'connector';
    const transferNoteEl = document.getElementById('schemeTransferNote');
    if (transferNoteEl) {
        transferNoteEl.textContent = S.transferFrom
            ? t('ui.schemes.transferNoteFirst')
            : t('ui.schemes.transferNoteIdle');
    }
    const directionRowEl = document.getElementById('schemeDirectionArrowRow');
    if (directionRowEl) directionRowEl.style.display = S.directionArrowMode ? 'flex' : 'none';
    const directionDirEl = document.getElementById('schemeDirectionArrowDir');
    if (directionDirEl) directionDirEl.value = S.directionArrowDir === 'reverse' ? 'reverse' : 'forward';
    const directionNoteEl = document.getElementById('schemeDirectionArrowNote');
    if (directionNoteEl) {
        directionNoteEl.textContent = t(S.directionArrowDir === 'reverse'
            ? 'ui.schemes.directionNoteReverse'
            : 'ui.schemes.directionNoteForward');
    }
    const angleRowEl = document.getElementById('schemeAngleAlignRow');
    if (angleRowEl) angleRowEl.style.display = S.angleAlignMode ? 'flex' : 'none';
    const angleNoteEl = document.getElementById('schemeAngleAlignNote');
    if (angleNoteEl) {
        if (!S.angleRef) {
            angleNoteEl.textContent = t('ui.schemes.angleNotePick');
        } else {
            const deg = Number.isFinite(Number(S.angleRef.angleDeg)) ? Number(S.angleRef.angleDeg) : 0;
            angleNoteEl.textContent = t('ui.schemes.angleNoteRef', { angle: deg.toFixed(1) });
        }
    }
    const routeAngleRowEl = document.getElementById('schemeRouteAlignRow');
    if (routeAngleRowEl) routeAngleRowEl.style.display = S.routeAngleMode ? 'flex' : 'none';
    const routePillRowEl = document.getElementById('schemeRoutePillRow');
    if (routePillRowEl) routePillRowEl.style.display = S.routePillMode ? 'flex' : 'none';
    const endStopListRowEl = document.getElementById('schemeEndStopListRow');
    if (endStopListRowEl) endStopListRowEl.style.display = S.endStopListMode ? 'flex' : 'none';
    const routeAngleNoteEl = document.getElementById('schemeRouteAlignNote');
    if (routeAngleNoteEl) {
        if (!S.angleRef) {
            routeAngleNoteEl.textContent = t('ui.schemes.routeAngleNotePick');
        } else {
            const deg = Number.isFinite(Number(S.angleRef.angleDeg)) ? Number(S.angleRef.angleDeg) : 0;
            routeAngleNoteEl.textContent = t('ui.schemes.routeAngleNoteRef', { angle: deg.toFixed(1) });
        }
    }
    const editorCanvasEl = document.getElementById('schemeEditCanvas');
    if (editorCanvasEl) {
        editorCanvasEl.classList.toggle('is-adding-waypoints', !!S.waypointAddMode);
        editorCanvasEl.classList.toggle('is-moving-segments', !!S.segmentMoveMode);
        editorCanvasEl.classList.toggle('is-equalizing-segments', !!S.equalizeMode);
        editorCanvasEl.classList.toggle('is-reordering-markers', !!S.reorderMarkersMode);
        editorCanvasEl.classList.toggle('is-adding-transfer-links', !!S.transferMode);
        editorCanvasEl.classList.toggle('is-angle-aligning', !!S.angleAlignMode || !!S.routeAngleMode);
        editorCanvasEl.classList.toggle('is-route-angle-aligning', !!S.routeAngleMode);
        editorCanvasEl.classList.toggle('is-direction-arrows', !!S.directionArrowMode);
        editorCanvasEl.classList.toggle('is-adding-route-pills', !!S.routePillMode);
        editorCanvasEl.classList.toggle('is-adding-end-stop-list', !!S.endStopListMode);
    }
    if (root && typeof root.querySelectorAll === 'function') {
        const refId = (S.angleAlignMode || S.routeAngleMode) && S.angleRef ? String(S.angleRef.edgeId || '') : '';
        for (const edgeEl of root.querySelectorAll('polyline.metro-edge')) {
            const match = !!refId && String(edgeEl.getAttribute('data-edge-id') || '') === refId;
            edgeEl.classList.toggle('angle-reference-edge', match);
        }
    }
    renderChangesList();
    paintWaypointMultiSelection(root);
    paintSegmentSelection(root);
    paintSelectedTransferLink(root);
    paintSelectedRouteMarker(root);
    if (root && typeof root.querySelectorAll === 'function') {
        for (const el of root.querySelectorAll('.scheme-stop, .metro-stop')) {
            const k = el.getAttribute('data-node-key') || el.getAttribute('data-stop-id') || '';
            el.classList.toggle('edit-transfer-from', !!S.transferFrom && String(k) === String(S.transferFrom));
        }
    }
    const extraState = sheetExtrasState(S.sheetExtras);
    const sheetTitleInput = document.getElementById('sheetTitleInput');
    const sheetSubtitleInput = document.getElementById('sheetSubtitleInput');
    const sheetShowTitle = document.getElementById('sheetShowTitle');
    const sheetShowLegend = document.getElementById('sheetShowLegend');
    if (sheetTitleInput) sheetTitleInput.value = extraState.title;
    if (sheetSubtitleInput) sheetSubtitleInput.value = extraState.subtitle;
    if (sheetShowTitle) sheetShowTitle.checked = extraState.showTitle;
    if (sheetShowLegend) sheetShowLegend.checked = extraState.showLegend;
    if (S.schemeCheckIssues !== null) renderSchemeCheckList();
    const guidesToggle = document.getElementById('schemeShowGuides');
    if (guidesToggle) guidesToggle.checked = S.showGuides !== false;
    const alignToggle = document.getElementById('schemeAlignEnabled');
    if (alignToggle) alignToggle.checked = S.alignEnabled !== false;
    const alignXToggle = document.getElementById('schemeAlignX');
    const alignYToggle = document.getElementById('schemeAlignY');
    if (alignXToggle) { alignXToggle.checked = S.alignX !== false; alignXToggle.disabled = S.alignEnabled === false; }
    if (alignYToggle) { alignYToggle.checked = S.alignY !== false; alignYToggle.disabled = S.alignEnabled === false; }
    const anglesToggle = document.getElementById('schemeShowAngles');
    if (anglesToggle) anglesToggle.checked = S.showAngles !== false;
    applySchemeReadOnly();
    const anchorEl = document.getElementById('schemeAnchorStatus');
    if (anchorEl) {
        anchorEl.textContent = S.anchorStopId
            ? t('ui.schemes.anchorSet', { name: markerDisplayName(root, S.anchorStopId) || S.anchorStopId })
            : t('ui.noAnchor');
    }
    const selInfo = document.getElementById('schemeEditSelectionText');
    const fields = document.getElementById('schemeEditMarkerFields');
    const resetStopBtn = document.getElementById('schemeResetStopBtn');
    const resetMarkersBtn = document.getElementById('schemeResetMarkersBtn');
    const snapCapsuleBtn = document.getElementById('schemeSnapCapsuleBtn');
    const key = S.selectedStop;
    const edit = key ? ((S.editedMarkers || {})[key] || {}) : null;
    if (!fields) return;
    if (!key) {
        fields.style.display = 'none';
        if (selInfo) selInfo.textContent = 'Click a stop on the canvas to select it.';
        return;
    }
    fields.style.display = 'flex';
    if (selInfo) selInfo.textContent = markerDisplayName(root, key) || String(key);
    const shapeSelect = document.getElementById('markerShapeSelect');
    const shapeRow = document.getElementById('schemeEditShapeRow');
    if (shapeRow) shapeRow.style.display = '';
    if (shapeSelect) shapeSelect.value = edit && edit.shape ? edit.shape : 'default';
    const markerRowsRow = document.getElementById('schemeEditMarkerRowsRow');
    const markerRowsSelect = document.getElementById('markerRowsSelect');
    let selectedGroupEl = null;
    if (root && typeof root.querySelectorAll === 'function') {
        selectedGroupEl = [...root.querySelectorAll('.scheme-stop, .metro-stop')]
            .find((node) => String(node.getAttribute('data-node-key') || node.getAttribute('data-stop-id') || '') === String(key)) || null;
    }
    const isCapsuleStop = !markerIsWaypoint(root, key) && !!selectedGroupEl
        && typeof selectedGroupEl.querySelector === 'function'
        && !!selectedGroupEl.querySelector('rect.metro-stop-pill, .metro-stop-pill-group');
    if (markerRowsRow) markerRowsRow.style.display = isCapsuleStop ? '' : 'none';
    if (markerRowsSelect) markerRowsSelect.value = edit && edit.markerRows > 1 ? String(Math.min(4, Math.round(edit.markerRows))) : '1';
    const rotSlider = document.getElementById('markerRotationSlider');
    const rotVal = document.getElementById('markerRotationVal');
    const rotNote = document.getElementById('markerRotationNote');
    const customRot = !!(edit && edit.rotation != null);
    const globalRot = ((Math.round((Number(S.labelRotation) || 0) / 15) * 15) % 360 + 360) % 360;
    const rotValue = customRot ? Number(edit.rotation) || 0 : globalRot;
    if (rotSlider) rotSlider.value = String(rotValue);
    if (rotVal) rotVal.textContent = `${rotValue}°`;
    if (rotNote) rotNote.textContent = customRot ? `Custom ${rotValue}° · global ${globalRot}°` : `Global ${globalRot}°`;
    const routeMarkers = routeMarkersForStop(root, key);
    const routeIds = new Set(routeMarkers.map((m) => m.routeId));
    if (S.selectedRouteMarker && !routeIds.has(S.selectedRouteMarker)) S.selectedRouteMarker = null;
    const routeMarkerRow = document.getElementById('schemeEditRouteMarkerRow');
    const routeMarkerSelect = document.getElementById('routeMarkerSelect');
    const routeMarkerSlider = document.getElementById('routeMarkerRotationSlider');
    const routeMarkerVal = document.getElementById('routeMarkerRotationVal');
    const routeMarkerNote = document.getElementById('routeMarkerRotationNote');
    if (routeMarkerRow) routeMarkerRow.style.display = routeMarkers.length ? 'flex' : 'none';
    if (routeMarkerSelect) {
        const options = ['<option value="">Select a route marker</option>']
            .concat(routeMarkers.map((m) => `<option value="${esc(m.routeId)}">${esc(m.routeId)} (${m.kind})</option>`)).join('');
        if (routeMarkerSelect.innerHTML !== options) routeMarkerSelect.innerHTML = options;
        routeMarkerSelect.value = S.selectedRouteMarker || '';
    }
    const selectedKind = (routeMarkers.find((m) => m.routeId === S.selectedRouteMarker) || {}).kind || null;
    const routeShapeSelect = document.getElementById('routeMarkerShapeSelect');
    if (routeShapeSelect) {
        routeShapeSelect.disabled = !S.selectedRouteMarker;
        const routeShape = S.selectedRouteMarker && edit && edit.markerShapes ? edit.markerShapes[S.selectedRouteMarker] : null;
        routeShapeSelect.value = routeShape || 'default';
    }
    const canRotate = selectedKind === 'square' || selectedKind === 'triangle';
    const routeRot = S.selectedRouteMarker && edit && edit.markerRotations ? edit.markerRotations[S.selectedRouteMarker] : null;
    const routeRotValue = routeRot != null && Number.isFinite(Number(routeRot)) ? ((Math.round(Number(routeRot) / 15) * 15) % 360 + 360) % 360 : 0;
    if (routeMarkerSlider) {
        routeMarkerSlider.disabled = !S.selectedRouteMarker || !canRotate;
        routeMarkerSlider.value = String(routeRotValue);
    }
    if (routeMarkerVal) routeMarkerVal.textContent = S.selectedRouteMarker ? `${routeRotValue}°` : '—';
    if (routeMarkerNote) {
        if (!S.selectedRouteMarker) routeMarkerNote.textContent = 'Select a route marker to change its shape or rotation.';
        else if (!canRotate) routeMarkerNote.textContent = `Route ${S.selectedRouteMarker} is a circle. Set its shape to square or triangle to rotate it.`;
        else routeMarkerNote.textContent = routeRotValue ? `Custom ${routeRotValue}° for route ${S.selectedRouteMarker}` : `Default 0° for route ${S.selectedRouteMarker}`;
    }
    const manual = (S.manual && S.manual[key]) || {};
    const labelSideEl = document.getElementById('editorLabelSide');
    if (labelSideEl) {
        labelSideEl.value = ['right', 'left', 'above', 'below'].includes(manual.side) ? manual.side : 'auto';
    }
    const manualLabelAngle = manual.labelRotation != null && Number.isFinite(Number(manual.labelRotation)) ? ((Math.round(Number(manual.labelRotation) / 15) * 15) % 360 + 360) % 360 : null;
    const labelAngleValue = manualLabelAngle != null ? manualLabelAngle : 0;
    const labelAngleSlider = document.getElementById('editorLabelAngle');
    const labelAngleAuto = document.getElementById('editorLabelAngleAuto');
    const labelAngleVal = document.getElementById('editorLabelAngleVal');
    const labelAngleNote = document.getElementById('editorLabelAngleNote');
    if (labelAngleSlider) labelAngleSlider.value = String(labelAngleValue);
    if (labelAngleAuto) labelAngleAuto.checked = manualLabelAngle == null;
    if (labelAngleVal) labelAngleVal.textContent = manualLabelAngle == null ? 'auto' : `${labelAngleValue}°`;
    if (labelAngleNote) {
        labelAngleNote.textContent = manualLabelAngle == null
            ? 'Uses label position (auto or chosen side).'
            : `Custom ${labelAngleValue}° around marker · 0° right, 90° below.`;
    }
    const manualLabelRot = manual.rotation != null && Number.isFinite(Number(manual.rotation)) ? Number(manual.rotation) : null;
    const labelRotValue = manualLabelRot != null ? manualLabelRot : globalRot;
    const labelSlider = document.getElementById('editorLabelRotation');
    const labelAuto = document.getElementById('editorLabelRotationAuto');
    const labelVal = document.getElementById('editorLabelRotationVal');
    const labelNote = document.getElementById('editorLabelRotationNote');
    if (labelSlider) labelSlider.value = String(labelRotValue);
    if (labelAuto) labelAuto.checked = manualLabelRot == null;
    if (labelVal) labelVal.textContent = manualLabelRot == null ? `auto (${globalRot}°)` : `${labelRotValue}°`;
    if (labelNote) {
        labelNote.textContent = manualLabelRot == null
            ? `Using global ${globalRot}°`
            : `Custom text ${labelRotValue}° · global ${globalRot}°`;
    }
    const labelDx = Math.round(Number(edit && edit.labelDx) || 0);
    const labelDy = Math.round(Number(edit && edit.labelDy) || 0);
    const labelDxEl = document.getElementById('editorLabelDx');
    const labelDyEl = document.getElementById('editorLabelDy');
    const labelDxVal = document.getElementById('editorLabelDxVal');
    const labelDyVal = document.getElementById('editorLabelDyVal');
    if (labelDxEl) labelDxEl.value = String(labelDx);
    if (labelDyEl) labelDyEl.value = String(labelDy);
    if (labelDxVal) labelDxVal.textContent = `${labelDx} px`;
    if (labelDyVal) labelDyVal.textContent = `${labelDy} px`;
    const offsetEl = document.getElementById('schemeEditOffsetText');
    if (offsetEl) {
        const sheetWidth = sheetWidthOf(root);
        const dxPx = Math.round(offsetPxFromShare(edit && edit.dx, sheetWidth));
        const dyPx = Math.round(offsetPxFromShare(edit && edit.dy, sheetWidth));
        offsetEl.textContent = 'Offset: ' + dxPx + ', ' + dyPx + ' px';
    }
    const hasLabelReset = !!(manual.side && manual.side !== 'auto') || manual.rotation != null || manual.labelRotation != null;
    const hasNodeOrder = Array.isArray(S.nodeOrders?.[key]) && S.nodeOrders[key].length > 0;
    if (resetStopBtn) resetStopBtn.disabled = !((edit && Object.keys(edit).length) || hasLabelReset || hasNodeOrder);
    if (resetMarkersBtn) resetMarkersBtn.disabled = !(edit && edit.markerSlots && Object.keys(edit.markerSlots).length);
    if (snapCapsuleBtn) {
        const snap = selectedCapsuleSnap(root, key, edit);
        snapCapsuleBtn.disabled = !snap || !snap.changed;
        snapCapsuleBtn.title = snap
            ? (snap.changed
                ? `Round capsule rotation from ${snap.currentDeg.toFixed(1)}° to ${snap.snappedDeg.toFixed(1)}°`
                : 'Capsule rotation is already on a 15° step')
            : 'Select a capsule to reset its rotation';
    }
}

export function setSchemesSubview(view) {
    const next = view === 'editor' ? 'editor' : 'build';
    if (S.activeSubview === next) {
        if (next === 'editor') renderEditorCanvas(); else syncEditUi();
        return;
    }
    S.activeSubview = next;
    if (next === 'editor') renderEditorCanvas();
    else syncEditUi();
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

    if (!state.schemes) migrateLegacyLocalStorage();
    if (state.schemes && S.schemeLibraryRef !== state.schemes) syncOpenSchemeFromWorkspace();

    const activePanel = document.querySelector('#tabPanel-schemes .subview-panel.is-active');
    S.activeSubview = activePanel && activePanel.dataset.subview === 'editor' ? 'editor' : 'build';

    syncVisibility();

    render();

}

if (typeof window !== 'undefined') {

    window.__flushSchemesJournal = flushSchemeJournalNow;
    window.__schemesDebug = { state: S, render, mountSchemesTab, openSchemeById, saveOpenSchemeSettings, saveCurrentEdits, canEditScheme, renderSchemeSelector, createSchemeSelection, renameOpenScheme, deleteOpenScheme, addSchemeRouteToSelection, removeSchemeRouteFromSelection, autoPlaceNewRouteStops, applyAnchoredSchemeLayout, currentMetroKey: metroCurrentKey, renderAddRoutePicker, renderRemoveRoutePicker, availableAddRouteRows, selectionRouteEntries, missingStopEntries, renderMissingStopsShelf, placeMissingStop };

}



function builderOptions(extra = {}) {

    return {

        title: '',

        fontFamily: effectiveFont(),

        fontSize: S.fontSize,

        bold: S.bold,

        labelRotation: S.labelRotation,
        labelAngle: S.labelAngle,
        labelDx: S.labelDx,
        labelDy: S.labelDy,
        showSegmentLabels: S.showSegmentLabels !== false,

        stripParen: S.mode === 'metro' ? false : S.stripParen,

        showBadges: { ...S.showBadges },

        showMarks: { ...S.showMarks },

        sheetSize: S.sheetSize,
        sheetOrientation: S.sheetOrientation,

        lineSpacing: S.lineSpacing,
        ...lineStyleRenderOptions(),

        maxAggrDist: S.layoutOptions.maxAggrDist,

        geoPen: S.layoutOptions.geoPen,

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

    for (const id of ['schemeStatus', 'schemeEditorStatus']) {

        const el = document.getElementById(id);

        if (!el) continue;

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

    <div class="scheme-controls-body">

    <details class="scheme-section" id="schemeSectionScheme" open>
      <summary>Scheme</summary>
      <div class="scheme-section-body">

    <div class="scheme-field"><span class="scheme-field-label">Scheme type</span>

      <select id="schemeModeSel" aria-label="Scheme type">

        <option value="thermometer">Thermometer (single route)</option>

        <option value="geographic">Geographic (real geometry)</option>

        <option value="metro">Топологическая схема (45°/90°)</option>

      </select></div>

    <div id="schemeThermoRow" class="scheme-field"><span class="scheme-field-label">Route</span>

      <div class="route-select-line"><select id="schemeThermoSel" aria-label="Thermometer route"></select><span id="schemeThermoMode" class="route-select-mode" hidden></span></div>

      <label><input type="checkbox" id="schemeCollapse" checked> Collapse same-place stops, line limited to end stops</label>

      <label><input type="checkbox" id="schemeSegmentLabels" checked> Show segment duration and length</label></div>

    <div id="schemeGeoRow" style="display:none; flex-direction:column; gap:10px;">

      <div class="scheme-field"><span class="scheme-field-label">Selection</span>

        <select id="schemeSelModeSel" aria-label="Selection mode">

          <option value="routes">Selected routes</option>

          <option value="stop">Onward routes from a stop</option>

        </select></div>

      </div>
      </div>
    </details>

    <details class="scheme-section" id="schemeSectionRoutes" open>
      <summary>Routes</summary>
      <div class="scheme-section-body">

      <div id="schemeRouteCount" class="scheme-route-count scheme-note"></div>

      <div id="schemeRoutesBox">

        <div class="scheme-field"><span class="scheme-field-label">Routes</span>

          <input type="search" id="schemeRouteFilter" placeholder="Search routes or operators…" aria-label="Search routes or operators">

          <div class="scheme-btn-row">

            <button type="button" class="scenario-btn" id="schemeSelectAll" title="Select all routes shown by the current search">Select all</button>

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

      </div>
    </details>

    <details class="scheme-section" id="schemeSectionStyle">
      <summary>Style</summary>
      <div class="scheme-section-body">

    <div class="scheme-field"><span class="scheme-field-label">Font</span>

      <select id="schemeFontSel" aria-label="Font family">${fontOpts}</select>

      <input type="text" id="schemeFontCustom" placeholder="Custom font name…" aria-label="Custom font">

      <div class="scheme-field"><span class="scheme-field-label">Size: <span id="schemeFontSizeVal">${S.fontSize}</span></span>

        <input type="range" id="schemeFontSize" min="9" max="28" step="1" value="${S.fontSize}" aria-label="Font size"></div>

      <label><input type="checkbox" id="schemeBold"> Bold</label>

      <div class="scheme-field"><span class="scheme-field-label">Text rotation inside labels: <span id="schemeLabelRotationVal">${S.labelRotation}°</span></span>

        <input type="range" id="schemeLabelRotation" min="0" max="345" step="15" value="${S.labelRotation}" aria-label="Text rotation inside labels"></div>

      <div class="scheme-field"><span class="scheme-field-label">Labels (all stops)</span>
        <div class="scheme-note">Label angle, text rotation and nudges below apply to every stop in the scheme. Per-stop settings in the Editor tab override the angle and text rotation.</div>
        <div class="scheme-field"><span class="scheme-field-label">Label rotation around markers: <span id="schemeLabelAngleVal">${S.labelAngle == null ? 'auto' : `${S.labelAngle}°`}</span></span>
          <input type="range" id="schemeLabelAngle" min="0" max="345" step="15" value="${S.labelAngle == null ? 0 : S.labelAngle}" aria-label="Label rotation around markers for all stops">
          <label><input type="checkbox" id="schemeLabelAngleAuto"${S.labelAngle == null ? ' checked' : ''}> Auto-place labels by side</label>
        </div>
        <div class="scheme-field"><span class="scheme-field-label">Label nudge X (all stops): <span id="schemeLabelDxVal">${S.labelDx} px</span></span>
          <input type="range" id="schemeLabelDx" min="-40" max="40" step="2" value="${S.labelDx}" aria-label="Label nudge X for all stops"></div>
        <div class="scheme-field"><span class="scheme-field-label">Label nudge Y (all stops): <span id="schemeLabelDyVal">${S.labelDy} px</span></span>
          <input type="range" id="schemeLabelDy" min="-40" max="40" step="2" value="${S.labelDy}" aria-label="Label nudge Y for all stops"></div>
      </div>

      <span id="schemeParenRow"><label><input type="checkbox" id="schemeStripParen"> Remove parenthetical text from stop names</label></span>

    </div>

    <div class="scheme-field"><span class="scheme-field-label">Marks</span>

      <label><input type="checkbox" id="schemeBadgeSE" checked> S / E badges</label>

      <label><input type="checkbox" id="schemeBadgeRelief" checked> Relief badges</label>

      <label><input type="checkbox" id="schemeMarkEnds" checked> End-stop squares</label>

      <label><input type="checkbox" id="schemeMarkTicks" checked> One-way stop triangles</label>

      <label><input type="checkbox" id="schemeMarkInterchange" checked> Interchange marks &amp; route pills</label>

    </div>

      </div>
    </details>

    <details class="scheme-section" id="schemeSectionLineStyles">
      <summary>Line styles</summary>
      <div class="scheme-section-body">

      <div id="schemeLineStylesRow" class="scheme-field" style="display:none;">
        <span class="scheme-field-label">Line style settings</span>
        <label style="display:flex; flex-direction:column; gap:4px;">Outline width (px): <span id="schemeOutlineWidthVal" data-line-style-val="outlineWidth">${S.outlineWidth} px</span>
          <input type="range" id="schemeOutlineWidth" data-line-style-option="outlineWidth" min="0.5" max="3" step="0.5" value="${S.outlineWidth}" aria-label="Outline width"></label>
        <label style="display:flex; flex-direction:column; gap:4px;">Halo width (px): <span id="schemeHaloWidthVal" data-line-style-val="haloWidth">${S.haloWidth} px</span>
          <input type="range" id="schemeHaloWidth" data-line-style-option="haloWidth" min="0.5" max="3" step="0.5" value="${S.haloWidth}" aria-label="Halo width"></label>
        <label style="display:flex; flex-direction:column; gap:4px;">Stop marker outline (px, max 1): <span id="schemeMarkerOutlineWidthVal" data-line-style-val="markerOutlineWidth">${S.markerOutlineWidth} px</span>
          <input type="range" id="schemeMarkerOutlineWidth" data-line-style-option="markerOutlineWidth" min="0.2" max="1" step="0.1" value="${S.markerOutlineWidth}" aria-label="Stop marker outline width"></label>
        <label style="display:flex; flex-direction:column; gap:4px;">Dash length (px): <span id="schemeDashLengthVal" data-line-style-val="dashLength">${S.dashLength} px</span>
          <input type="range" id="schemeDashLength" data-line-style-option="dashLength" min="2" max="24" step="1" value="${S.dashLength}" aria-label="Dash length"></label>
        <label style="display:flex; flex-direction:column; gap:4px;">Dash gap (px): <span id="schemeDashGapVal" data-line-style-val="dashGap">${S.dashGap} px</span>
          <input type="range" id="schemeDashGap" data-line-style-option="dashGap" min="2" max="24" step="1" value="${S.dashGap}" aria-label="Dash gap"></label>
        <div class="scheme-note">Set each route's style in the route list: Full color, Dashed, Outline (colored border, white inside), Track (colored border, white inside, colored center dashes), or Halo (solid same-color outer casing with a translucent same-color core inside). Turn on Per segment to style one segment differently. Outline and Track also make that route's stop markers white with a colored outline.</div>
      </div>

      </div>
    </details>

    <details class="scheme-section" id="schemeSectionLayout">
      <summary>Layout</summary>
      <div class="scheme-section-body">

      <div id="schemeSheetRow" class="scheme-field" style="display:none;">

        <span class="scheme-field-label" data-i18n="ui.schemes.sheetSize">${esc(t('ui.schemes.sheetSize'))}</span>

        <select id="schemeSheetSel" aria-label="${esc(t('ui.schemes.sheetSize'))}" data-i18n-aria-label="ui.schemes.sheetSize">

          <option value="A0">A0</option>

          <option value="A1">A1</option>

          <option value="A2" selected>A2</option>

          <option value="A3">A3</option>

          <option value="A4">A4</option>

        </select>

        <span class="scheme-field-label" data-i18n="ui.schemes.sheetOrientation">${esc(t('ui.schemes.sheetOrientation'))}</span>

        <select id="schemeSheetOrientationSel" aria-label="Orientation" data-i18n-aria-label="ui.schemes.sheetOrientation">

          <option value="landscape" selected data-i18n="ui.schemes.sheetLandscape">${esc(t('ui.schemes.sheetLandscape'))}</option>

          <option value="portrait" data-i18n="ui.schemes.sheetPortrait">${esc(t('ui.schemes.sheetPortrait'))}</option>

        </select></div>

      <div id="schemeLineSpacingRow" class="scheme-field" style="display:none;">

        <span class="scheme-field-label">Line spacing (meters): <span id="schemeLineSpacingVal">${S.lineSpacing === 0 ? 'Off' : S.lineSpacing + ' m'}</span></span>

        <input type="range" id="schemeLineSpacing" min="0" max="300" step="5" value="${S.lineSpacing}" aria-label="Line spacing">

        <div class="scheme-note">0 disables offset entirely.</div></div>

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

      </div>
    </details>

    <details class="scheme-section" id="schemeSectionBackground">
      <summary>Background</summary>
      <div class="scheme-section-body">

      <div id="schemeOsmRow" class="scheme-field" style="display:none;">

        <label><input type="checkbox" id="schemeOsmToggle"> OSM map background</label>

        <label><input type="checkbox" id="schemeOsmEmbed" checked> Embed OSM snapshot in downloaded SVG</label>

        <div id="schemeOsmNote" class="scheme-note"></div>

      </div>

      </div>
    </details>

    </div>

    <details class="scheme-section scheme-export-section" id="schemeSectionExport" open>
      <summary>Export</summary>
      <div class="scheme-section-body">

      <div class="scheme-field">

      <div class="scheme-btn-row">

        <button type="button" class="scenario-btn is-primary" id="schemeDownloadSvg">Download .svg</button>

        <button type="button" class="scenario-btn" id="schemeDownloadPng">Download .png</button>

      </div>

      <div id="schemeStatus" class="scheme-note"></div>

      <div class="scheme-note">PNG renders with locally installed fonts. Manual marks (tag, label side, hide, highlight) are session-only in this version.</div>

      </div>

      </div>
    </details>`;

}

function segmentEndpointName(id) {
    const key = String(id || '');
    const stop = (state.stopDatabase || {})[key];
    return (stop && stop.name) || key;
}

function segmentsForRoute(key) {
    const out = [];
    const seen = new Set();
    const add = (id, fromId, toId, fromName, toName) => {
        const sid = String(id || '');
        if (!sid || seen.has(sid)) return;
        seen.add(sid);
        out.push({
            id: sid,
            fromId: String(fromId || ''),
            toId: String(toId || ''),
            fromName: fromName || segmentEndpointName(fromId),
            toName: toName || segmentEndpointName(toId),
        });
    };
    if (S.mode === 'metro' && S.selMode === 'routes' && S.metroGeojson) {
        const labels = new Map();
        for (const f of S.metroGeojson.features || []) {
            if (!f || !f.geometry || f.geometry.type !== 'Point') continue;
            const p = f.properties || {};
            const id = String(p.station_id || p.id || '');
            if (id) labels.set(id, p.station_label || p.label || (p.waypoint ? 'Waypoint' : id));
        }
        for (const f of S.metroGeojson.features || []) {
            if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
            const p = f.properties || {};
            const hasRoute = Array.isArray(p.lines) && p.lines.some((l) => String((l && l.id) || '') === String(key));
            if (!hasRoute) continue;
            const segId = String(p.editorBaseEdgeId || p.id || `seg_${p.from || ''}__${p.to || ''}`);
            add(segId, p.from, p.to,
                labels.get(String(p.from)) || String(p.from || ''),
                labels.get(String(p.to)) || String(p.to || ''));
        }
        if (out.length) return out;
    }
    const entry = (S.lastEntries || []).find((e) => e && e.key === key);
    if (!entry) return out;
    const refs = Array.isArray(entry.slices) && entry.slices.length
        ? entry.slices.flatMap((s) => s.refs || [])
        : (entry.refs || []);
    const stops = refs.filter((r) => r && r.id && !r.isWaypoint);
    for (let i = 1; i < stops.length; i++) {
        const a = stops[i - 1].id;
        const b = stops[i].id;
        const id = segmentKey(a, b);
        if (!id) continue;
        add(id, a, b, segmentEndpointName(a), segmentEndpointName(b));
    }
    return out;
}

const LINE_STYLE_LABELS = { full: 'Full color', dashed: 'Dashed', outline: 'Outline', track: 'Track', halo: 'Halo' };

function routeStyleControlHtml(r) {
    const routeStyle = S.routeStyles && S.routeStyles[r.key] ? S.routeStyles[r.key] : 'full';
    const perSegment = !!(S.perSegment && S.perSegment[r.key]);
    const segMap = (S.segmentStyles && S.segmentStyles[r.key]) || {};
    const opt = (value, label, current) => `<option value="${value}"${current === value ? ' selected' : ''}>${label}</option>`;
    const styleOpts = (current) => LINE_STYLES.map((value) => opt(value, LINE_STYLE_LABELS[value] || value, current)).join('');
    const segmentStyleOpts = (current) => opt('', 'Route style', current) + styleOpts(current);
    const segments = perSegment ? segmentsForRoute(r.key) : [];
    const segmentHtml = perSegment ? `<div class="scheme-route-segments">${
        segments.length
            ? segments.map((seg) => {
                const current = segMap[seg.id] || '';
                const title = `${seg.fromName} → ${seg.toName}`;
                return `<div class="scheme-segment-row">`
                    + `<span class="scheme-segment-name" title="${esc(title)}">${esc(title)}</span>`
                    + `<select data-scheme-segment-style="${esc(r.key)}" data-segment-id="${esc(seg.id)}" aria-label="Segment style ${esc(title)}">`
                    + segmentStyleOpts(current)
                    + `</select></div>`;
            }).join('')
            : '<div class="scheme-note">No segments loaded yet. They appear after the scheme builds.</div>'
    }</div>` : '';
    return `
        <select class="scheme-route-style-select" data-scheme-style="${esc(r.key)}" title="Line style for ${esc(r.name)}" aria-label="Line style for ${esc(r.name)}">
          ${styleOpts(routeStyle)}
        </select>
        <label class="scheme-route-per-segment" title="Apply line styles to individual segments"><input type="checkbox" data-scheme-per-segment="${esc(r.key)}"${perSegment ? ' checked' : ''}> Per segment</label>
        ${segmentHtml}`;
}

function editorLineStyleRowsHtml() {
    const rows = allRouteRows();
    const active = S.mode === 'thermometer'
        ? rows.filter((r) => r.key === S.thermoKey)
        : rows.filter((r) => S.checked.has(r.key));
    if (!active.length) return '<div class="scheme-note">No routes in this scheme yet.</div>';
    const locked = canEditRouteColor() ? '' : ` disabled title="${esc(t('ui.schemes.colorLocked'))}"`;
    return active.map((r) => {
        const color = normalizeRouteColor(r.color) || '0d6efd';
        const picked = S.colorFocusKey === r.key ? ' is-color-target' : '';
        return `<div class="scheme-route-row${picked}" data-editor-route-row="${esc(r.key)}">`
            + `<span class="scheme-route-name"><b>${esc(r.op)} · ${esc(r.name)}</b>${modePillHtml(r.route && r.route.mode)}</span>`
            + `<label class="scheme-route-color-label"><span>${esc(t('ui.schemes.color'))}</span>`
            + `<input type="color" data-scheme-color="${esc(r.key)}" value="#${esc(color)}" aria-label="${esc(t('ui.schemes.routeColorAria', { name: r.name }))}"${locked}></label>`
            + `${routeStyleControlHtml(r)}</div>`;
    }).join('');
}

function editorRouteFilterValue() {
    return (document.getElementById('schemeEditorRouteFilter')?.value || '').trim().toLowerCase();
}

function editorRouteMatchesFilter(r, filter) {
    if (!filter) return true;
    return [r.op, r.name, r.key, r.route?.number, r.route?.name]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(filter));
}

function renderEditorRouteChecklist() {
    const row = document.getElementById('schemeEditorRoutesRow');
    const item = openSchemeItem();
    const show = !!item && S.mode !== 'thermometer';
    if (row) row.hidden = !show;
    const host = document.getElementById('schemeEditorRouteList');
    const countEl = document.getElementById('schemeEditorRouteCount');
    if (!show) {
        if (host) host.innerHTML = '';
        if (countEl) countEl.textContent = '';
        return;
    }
    const filter = editorRouteFilterValue();
    const selectedRefs = Array.isArray(item.routeRefs) ? item.routeRefs : [];
    const selectedUids = new Set(selectedRefs.map((ref) => String((ref && ref.uid) || '')).filter(Boolean));
    const selectedKeys = new Set(selectedRefs.map((ref) => routeKeyForSchemeRef(ref)).filter(Boolean));
    const rows = allRouteRows();
    const missingAll = selectionRouteEntries().filter((entry) => entry.missing);
    const live = rows.filter((r) => editorRouteMatchesFilter(r, filter));
    const missing = missingAll.filter((entry) => !filter || [entry.op, entry.name, entry.key, entry.uid]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(filter)));
    if (countEl) {
        const total = rows.length + missingAll.length;
        countEl.textContent = `${selectedRefs.length} of ${total} selected`
            + (filter ? ` · ${live.length + missing.length} shown` : '');
    }
    if (!host) return;
    const disabled = canEditScheme() ? '' : ' disabled';
    const liveHtml = live.map((r) => {
        const ref = routeRefFor(r.op, r.name, r.route);
        const checked = selectedUids.has(ref.uid) || selectedKeys.has(r.key);
        const color = normalizeRouteColor(r.color) || '0d6efd';
        return `<div class="scheme-route-row" data-editor-route-row="${esc(r.key)}">`
            + `<span class="scheme-route-swatch" style="background:#${esc(color)}" aria-hidden="true"></span>`
            + `<label class="scheme-route-name"><input type="checkbox" data-scheme-editor-route="${esc(r.key)}"${checked ? ' checked' : ''}${disabled} aria-label="Select ${esc(r.op)} · ${esc(r.name)}"> ${esc(r.op)} · <b>${esc(r.name)}</b>${modePillHtml(r.route && r.route.mode)}</label></div>`;
    }).join('');
    const missingHtml = missing.map((entry) => {
        const label = t('ui.schemes.missingRouteOption', { name: entry.op ? `${entry.op} · ${entry.name}` : entry.name });
        return `<div class="scheme-route-row is-missing" data-editor-route-missing-row="${esc(entry.uid)}">`
            + `<label class="scheme-route-name"><input type="checkbox" data-scheme-editor-route-missing="${esc(entry.uid)}" checked${disabled} aria-label="${esc(label)}"> ${esc(label)}</label></div>`;
    }).join('');
    host.innerHTML = liveHtml + missingHtml || '<div class="scheme-note">No routes match.</div>';
}

function selectAllEditorRoutes() {
    if (!canEditScheme()) return false;
    const item = openSchemeItem();
    if (!item) return false;
    const filter = editorRouteFilterValue();
    const addKeys = allRouteRows().filter((r) => editorRouteMatchesFilter(r, filter)).map((r) => r.key);
    const result = applySchemeRouteSelection({ addKeys, renderNow: true });
    if (!result.ok) return false;
    const count = result.added.length;
    if (count === 1) setStatus(t('ui.schemes.statusRouteAdded', { name: result.added[0].ref.name }));
    else setStatus(t('ui.schemes.statusRoutesAdded', { count }));
    return true;
}

function clearEditorRoutes() {
    if (!canEditScheme()) return false;
    const item = openSchemeItem();
    if (!item) return false;
    const filter = editorRouteFilterValue();
    const liveKeys = new Set(allRouteRows().filter((r) => editorRouteMatchesFilter(r, filter)).map((r) => r.key));
    const removeTargets = [];
    let missingCount = 0;
    for (const ref of Array.isArray(item.routeRefs) ? item.routeRefs : []) {
        if (!ref || !ref.uid) continue;
        const key = routeKeyForSchemeRef(ref);
        if (key) {
            if (liveKeys.has(key)) removeTargets.push(ref.uid);
            continue;
        }
        const label = [ref.op, ref.name, ref.key].filter(Boolean).join(' ').toLowerCase();
        if (!filter || label.includes(filter)) {
            removeTargets.push(ref.uid);
            missingCount += 1;
        }
    }
    if (!removeTargets.length) return false;
    if (missingCount && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        if (!window.confirm(t('ui.schemes.removeMissingWarn'))) return false;
    }
    const result = applySchemeRouteSelection({ removeTargets, renderNow: true });
    if (!result.ok) return false;
    const count = result.removed.length;
    if (count === 1) setStatus(t('ui.schemes.statusRouteRemoved', { name: result.removed[0].name }));
    else setStatus(t('ui.schemes.statusRoutesRemoved', { count }));
    return true;
}

function routeFilterValue() {

    return (document.getElementById('schemeRouteFilter')?.value || '').trim().toLowerCase();

}

function routeMatchesFilter(r, filter) {

    if (!filter) return true;

    return [r.op, r.name, r.key, r.route?.number, r.route?.name]

        .filter(Boolean)

        .some((value) => String(value).toLowerCase().includes(filter));

}

function filteredRouteRows() {

    const filter = routeFilterValue();

    return allRouteRows().filter((r) => routeMatchesFilter(r, filter));

}

function routeRowHtml(r, destByKey) {
    const routeStyle = S.routeStyles && S.routeStyles[r.key] ? S.routeStyles[r.key] : 'full';
    const perSegment = !!(S.perSegment && S.perSegment[r.key]);
    const styleLabel = LINE_STYLE_LABELS[routeStyle] || routeStyle;
    const expanded = !!(S.expandedRoutes && S.expandedRoutes.has(r.key));
    const color = String(r.color).replace(/^#/, '');
    return `
      <div class="scheme-route-row${expanded ? ' is-expanded' : ''}" data-scheme-route-row="${esc(r.key)}">
        <span class="scheme-route-swatch" style="background:#${esc(color)}" aria-hidden="true"></span>
        <div class="scheme-route-summary">
          <label class="scheme-route-name"><input type="checkbox" data-scheme-route="${esc(r.key)}"${S.checked.has(r.key) ? ' checked' : ''} aria-label="Select ${esc(r.op)} · ${esc(r.name)}"> ${esc(r.op)} · <b>${esc(r.name)}</b>${modePillHtml(r.route && r.route.mode)}</label>
          ${destByKey[r.key] ? `<span class="scheme-dest">→ ${esc(destByKey[r.key])}</span>` : ''}
        </div>
        <span class="scheme-route-style-label">${esc(styleLabel)}${perSegment ? ' · split' : ''}</span>
        <button type="button" class="scheme-route-edit-btn" data-scheme-route-toggle="${esc(r.key)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-label="Color and line style for ${esc(r.op)} · ${esc(r.name)}" title="Color and line style">⚙</button>
        <div class="scheme-route-settings" data-scheme-route-settings="${esc(r.key)}"${expanded ? '' : ' hidden'}>
          <label class="scheme-route-color-label"><span>${esc(t('ui.schemes.color'))}</span><input type="color" data-scheme-color="${esc(r.key)}" value="#${esc(normalizeRouteColor(color) || '0d6efd')}" aria-label="${esc(t('ui.schemes.routeColorAria', { name: r.name }))}"${canEditRouteColor() ? '' : ` disabled title="${esc(t('ui.schemes.colorLocked'))}"`}></label>
          ${routeStyleControlHtml(r)}
        </div>
      </div>`;
}

function renderRouteChecklists() {

    const rows = filteredRouteRows();

    let destByKey = {};

    if (S.selMode === 'stop' && S.focalStopId && S.lastEntries) {

        for (const e of S.lastEntries) {

            if (e.slices && e.slices.length) {

                destByKey[e.key] = [...new Set(e.slices.map((s) => s.destinationName))].join(', ');

            }

        }

    }

    const countEl = document.getElementById('schemeRouteCount');

    if (countEl) {

        const allRows = allRouteRows();

        const selected = allRows.filter((r) => S.checked.has(r.key)).length;

        countEl.textContent = `${selected} of ${allRows.length} selected` + (rows.length !== allRows.length ? ` · ${rows.length} shown` : '');

    }

    const html = rows.map((r) => routeRowHtml(r, destByKey)).join('') || '<div class="scheme-note">No routes match.</div>';

    for (const id of ['schemeRouteList', 'schemeRouteListB']) {

        const el = document.getElementById(id);

        if (!el) continue;

        if (id === 'schemeRouteListB' && S.selMode !== 'stop') { el.innerHTML = ''; continue; }

        if (id === 'schemeRouteList' && S.selMode === 'stop') { el.innerHTML = ''; continue; }

        el.innerHTML = html;

    }

    const editorList = document.getElementById('schemeEditorLineStyleList');
    if (editorList) editorList.innerHTML = editorLineStyleRowsHtml();
    renderEditorRouteChecklist();
    syncLineStyleLabels();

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

    sel.innerHTML = rows.map((r) => {
        const mode = normalizeMode(r.route && r.route.mode);
        return `<option value="${esc(r.key)}" data-mode="${esc(mode)}"${r.key === S.thermoKey ? ' selected' : ''}>${esc(r.op)} · ${esc(r.name)}</option>`;
    }).join('');

    if (S.thermoKey) sel.value = S.thermoKey;
    bindRouteSelectModePill(sel, document.getElementById('schemeThermoMode'));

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

function ensureEditGroupModalWired(modal) {
    if (!modal || modal.dataset.groupsWired === '1') return;
    modal.dataset.groupsWired = '1';
    modal.addEventListener('input', (e) => {
        const t = e.target;
        if (t?.id !== 'editGroupNewFilter') return;
        collectGroupDraft();
        renderEditGroupList();
        const f = document.getElementById('editGroupNewFilter');
        if (f) { f.focus(); try { f.setSelectionRange(f.value.length, f.value.length); } catch (err) { /* noop */ } }
    });
    modal.addEventListener('click', (e) => {
        const t = e.target;
        if (t.closest?.('[data-cancel-edit-group]')) {
            modal.style.display = 'none';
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
}

function openEditGroupsModal() {
    if (!canEditScheme()) return;
    const modal = document.getElementById('schemeEditGroupModal');
    if (!modal) return;
    if (modal.parentNode !== document.body) document.body.appendChild(modal);
    ensureEditGroupModalWired(modal);
    S.groupDraft = null;
    modal.style.display = 'block';
    renderEditGroupList();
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

    if (!canEditScheme()) return;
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

    if (!canEditScheme()) return;
    collectGroupDraft();

    const d = S.groupDraft;

    if (!d || !id) return;

    d.removedIds.add(String(id));

    d.groups = d.groups.filter((g) => g.id !== String(id));

    renderEditGroupList();

}

function ungroupAutoGroup(id) {

    if (!canEditScheme()) return;
    collectGroupDraft();

    const d = S.groupDraft;

    if (!d || !id) return;

    const g = draftAutoGroups().find((x) => x.id === String(id));

    if (!g) return;

    for (const sid of g.members) d.unmerged.add(String(sid));

    renderEditGroupList();

}

function saveEditGroups() {

    if (!canEditScheme()) return;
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

        setStatus(t('ui.schemes.status61'));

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

        const selected = S.selectedNodeKey === n.key;

        const meta = [];

        if (m.highlight) meta.push('Highlight');

        if (m.hiddenLabel) meta.push('Hidden');

        if (m.tag) meta.push(`Tag: ${m.tag}`);

        if (m.side && m.side !== 'auto') meta.push(m.side);

        if (m.rotation != null) meta.push(`${m.rotation}°`);

        const summary = `<button type="button" class="scheme-stop-toggle" data-stop-toggle="${esc(n.key)}" aria-expanded="${selected}">

          <span class="scheme-stop-chevron" aria-hidden="true">${selected ? '▾' : '▸'}</span>

          <b>${esc(n.label)}</b>

          ${meta.length ? `<span class="scheme-stop-marks">${esc(meta.join(' · '))}</span>` : ''}

        </button>`;

        if (!selected) return `<div class="scheme-stop-row" data-stop-row="${esc(n.key)}">${summary}</div>`;

        const sides = SIDES.map((s) => `<option value="${s}"${(m.side || 'auto') === s ? ' selected' : ''}>${s}</option>`).join('');

        const rots = ['auto', ...Array.from({ length: 24 }, (_, k) => String(k * 15))];

        const rotOpts = rots.map((r) => {

            const v = m.rotation == null ? 'auto' : String(m.rotation);

            return `<option value="${r}"${v === r ? ' selected' : ''}>${r === 'auto' ? 'auto°' : r + '°'}</option>`;

        }).join('');

        return `<div class="scheme-stop-row is-selected" data-stop-row="${esc(n.key)}">

          ${summary}

          <div class="scheme-stop-settings">

            <div class="scheme-stop-checks">

              <label class="scheme-stop-check"><input type="checkbox" data-manual="highlight" data-node-key="${esc(n.key)}"${m.highlight ? ' checked' : ''}> Highlight</label>

              <label class="scheme-stop-check"><input type="checkbox" data-manual="hiddenLabel" data-node-key="${esc(n.key)}"${m.hiddenLabel ? ' checked' : ''}> Hide label</label>

            </div>

            <div class="scheme-stop-grid">

              <label class="scheme-stop-field scheme-stop-field-wide"><span>Tag</span><input type="text" data-manual="tag" data-node-key="${esc(n.key)}" value="${esc(m.tag || '')}" placeholder="e.g. Ж/Д"></label>

              <label class="scheme-stop-field"><span>Side</span><select data-manual="side" data-node-key="${esc(n.key)}" aria-label="Label side">${sides}</select></label>

              <label class="scheme-stop-field"><span>Rotation</span><select data-manual="rotation" data-node-key="${esc(n.key)}" aria-label="Label rotation" title="Label rotation">${rotOpts}</select></label>

              <button type="button" class="scenario-btn scheme-stop-clear" data-manual="clear" data-node-key="${esc(n.key)}">Clear mark</button>

            </div>

          </div>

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

if (typeof window !== 'undefined') {

    window.addEventListener('languageChanged', () => {

        if (S.mounted) {
            syncEditUi();
            renderSchemeSelector();
        }

    });

}

