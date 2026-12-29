// trackEditor.js — the custom track editor panel.
//
// A line is an ordered chain of nodes on the final centreline and explicit straight/curve
// segments. Map clicks add the next node: a point along the current heading extends a straight,
// and a point to one side adds a curve tangent to the line at the last node. Curves obey the
// mode's minimum radius and speed rules. The segment table lets the planner change a segment
// between straight and curve and edit a curve radius. Nodes drag on the map with a live preview;
// the prefix keeps its shape and the suffix follows the new tangent. An invalid edit is refused
// and the previous shape is restored. Click the line to add a point on it; double-click a point
// to remove it. The editor never saves until Save line or Save as blueprint is pressed. A
// blueprint line may keep open ends and routes can use it.
//
// Add Stop and Move Stop toggles switch map clicks from adding points to placing orphan stops of
// the editor's mode or dragging stops. Other lines of the same mode show as pale dashed lines;
// hovering one highlights it and shows the connection point that a click places. Another line
// is chosen for editing only through the Line selector.
//
// Ferry is schematic: there are no radius rules and sharp corners are allowed.
import { state } from './state.js';
import { saveState } from './firebase.js';
import { invalidate, KINDS } from './invalidation.js';
import { map } from './leaflet.js';
import { normalizeMode, modeLabel } from './transitModes.js';
import { t } from './i18n.js';
import { canEditRole } from './globalRoles.js';
import {
    TRACK_MODES, RULE_MODES, validateCurveRule, normalizeCurveRules,
    defaultCurveRules, newTrackLineId, newTrackNodeId, newTrackSegmentId,
    normalizeRouteStopPositions, normalizeTrackLines, normalizeLineStops, lineStopOf, routeDesignSpeedKmH,
    trackDraftSnapshot, applyTrackDraftSnapshot, connectionSideRule, connectionWithSide
} from './trackModel.js';
import {
    buildTrackGeometry, pointAtChainage, projectStopOnLine, projectPointOnAxis, validateDependentLines, lineClosureProblems,
    lineTrackPolylines, isLoopGeometry, lineIsClosedLoop, lineEndLoopsOf, lineEndConnectorPolylines, lineCrossoverPolylines,
    lineEndLoopHandle, lineCrossoverHandle, dragEndLoopHandle, dragCrossoverHandle,
    DOUBLE_TRACK_LOOP_DEPTH_M, DOUBLE_TRACK_LOOP_FLARE_M, DOUBLE_TRACK_LOOP_OFFSET_M, DOUBLE_TRACK_CROSSOVER_LENGTH_M,
    cleanEndLoopConfig, cleanCrossoverList,
    moveNodeInLine, insertNodeOnLine, solveCurveRadiusForTangentPoint, curveEndpointFromStart,
    profileCurveEndpointFromStart, scaleProfileCurvatures, cleanCurveProfile, defaultSpiralM,
    MAX_CURVE_RADIUS_M, routeLineSequenceOf, routeStopPositionsOf, routeSwitchProblems,
    syncRouteStopsWithLines
} from './trackCurves.js';

const MODE_COLORS = { tram: '#dc3545', railroad: '#6f42c1', subway: '#0d6efd', ferry: '#0ca678' };
const PREVIEW_PANE = 'tePreviewPane';
const VERTEX_PANE = 'teVertexPane';
const METERS_PER_DEG_LAT = 111320;

let editor = null;
let previewLayer = null;
let vertexLayer = null;
let nodeMarkers = [];
let connectorMarkers = [];
let connectorDragState = null;
let connectorDragFrame = null;
let dragState = null;
let dragFrame = null;
let suppressVertexClickUntil = 0;
let lastVertexClick = { index: -1, time: 0 };
const POINT1_CLOSE_RADIUS_PX = 26;
let point1HoverActive = false;

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function isPointToolActive() {
    return !!editor && editor.tool === 'point';
}

function isConnectorToolActive() {
    return !!editor && editor.tool === 'connectors';
}

// A click near point 1 counts as a click on point 1. The radius is screen-space so it stays the
// same target size at every zoom level.
function isEditorLoopClosed() {
    return !!(editor && isLoopGeometry({ nodes: editor.nodes, segments: editor.segments }));
}

function isNearFirstPoint(latlng) {
    if (!editor || !Array.isArray(editor.nodes) || editor.nodes.length < 2) return false;
    if (!latlng || !map || typeof map.latLngToContainerPoint !== 'function') return false;
    const first = editor.nodes[0];
    const lat = Number(latlng.lat);
    const lon = Number(latlng.lng != null ? latlng.lng : latlng.lon);
    if (!first || !Number.isFinite(lat) || !Number.isFinite(lon)
        || !Number.isFinite(Number(first.lat)) || !Number.isFinite(Number(first.lon))) return false;
    try {
        const clickPt = map.latLngToContainerPoint([lat, lon]);
        const firstPt = map.latLngToContainerPoint([Number(first.lat), Number(first.lon)]);
        return Math.hypot(clickPt.x - firstPt.x, clickPt.y - firstPt.y) <= POINT1_CLOSE_RADIUS_PX;
    } catch (_) { return false; }
}

function setPoint1Hover(active) {
    point1HoverActive = !!(active && isPointToolActive() && editor.nodes.length >= 2 && !isEditorLoopClosed());
    const marker = nodeMarkers[0];
    const markerEl = marker && typeof marker.getElement === 'function' ? marker.getElement() : null;
    if (markerEl) markerEl.classList.toggle('te-close-ready', point1HoverActive);
    const mapEl = map && typeof map.getContainer === 'function' ? map.getContainer() : null;
    if (mapEl) mapEl.classList.toggle('te-close-ready-cursor', point1HoverActive);
}

function ruleFor(mode) {
    if (!RULE_MODES.includes(mode)) return null;
    const rules = normalizeCurveRules(state.curveRules);
    return clone(rules[mode] || defaultCurveRules()[mode]);
}

// Default design speed for a line of this mode. The geometry editor is workspace-wide, not
// route-specific, so the model's speed is the fallback and a matching active route is only a hint.
function defaultSpeed(mode) {
    const op = state.operators && state.operators[state.activeOperatorName];
    const route = op && op.routes && op.routes[state.activeRouteName];
    if (route && normalizeMode(route.mode) === mode) {
        return routeDesignSpeedKmH(route, state.modelConstants && state.modelConstants.speedKmH);
    }
    const fallback = Number(state.modelConstants && state.modelConstants.speedKmH);
    return Number.isFinite(fallback) && fallback > 0 ? fallback : 20;
}

function modeColor(mode) {
    return MODE_COLORS[normalizeMode(mode)] || '#0d6efd';
}

function ensurePreviewLayer() {
    if (!map.getPane(PREVIEW_PANE)) {
        const pane = map.createPane(PREVIEW_PANE);
        pane.style.zIndex = '450';
    }
    if (!map.getPane(VERTEX_PANE)) {
        const pane = map.createPane(VERTEX_PANE);
        pane.style.zIndex = '640';
    }
    if (!previewLayer) previewLayer = L.layerGroup().addTo(map);
    if (!vertexLayer) vertexLayer = L.layerGroup().addTo(map);
    return previewLayer;
}

function refreshMapMarkers() {
    if (typeof window.drawAllRoutes === 'function') {
        window.drawAllRoutes();
        return;
    }
    import('./mapLayers.js').then(m => {
        try { m.drawAllRoutes && m.drawAllRoutes(); } catch (_) {}
    }).catch(() => {});
}

const EDITOR_TOOLS = ['point', 'stop', 'move', 'connectors'];
const pointToolHint = () => t('ui.geom.pointToolHint');

function syncEditorToolToggle() {
    const tool = editor && EDITOR_TOOLS.includes(editor.tool) ? editor.tool : 'point';
    document.querySelectorAll('#trackEditorModal [data-te-tool]').forEach(btn => {
        const active = btn.getAttribute('data-te-tool') === tool;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    state._geometryEditorMoveStops = !!(editor && tool === 'move');
    const hint = document.getElementById('te_map_hint');
    if (hint && editor) {
        if (tool === 'stop') hint.innerText = t('ui.geom.stopToolHint', { mode: modeLabel(editor.mode) });
        else if (tool === 'move') hint.innerText = t('ui.geom.moveToolHint');
        else if (tool === 'connectors') hint.innerText = editor.doubleTrack === true
            ? t('ui.geom.connectorToolHint')
            : t('ui.geom.connectorNeedsDoubleTrack');
        else hint.innerText = pointToolHint();
    }
}

function setEditorTool(tool) {
    if (!editor) return;
    editor.tool = EDITOR_TOOLS.includes(tool) ? tool : 'point';
    setPoint1Hover(false);
    syncEditorToolToggle();
    syncDoubleTrackControls();
    refreshPreview();
    refreshMapMarkers();
}

function esc(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function trackEditorModalHtml() {
    return `
            <div class="modal-content te-panel">
              <h3 id="te_title">${t('ui.geom.title')}</h3>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <div style="flex:1 1 140px;"><label style="font-size:11px; font-weight:bold; display:block;">${t('ui.geom.modeLabel')}</label><select id="te_mode" style="width:100%;"></select></div>
                <div style="flex:1 1 200px;"><label style="font-size:11px; font-weight:bold; display:block;">${t('ui.geom.lineLabel')}</label><select id="te_line" style="width:100%;"></select></div>
              </div>
              <div class="hint small" id="te_mode_label"></div>
              <div class="te-map-tools" role="group" aria-label="${t('ui.geom.mapClickTool')}">
                <button type="button" class="te-tool-btn" id="te_tool_point" data-te-tool="point" aria-pressed="true">${t('ui.geom.toolPoint')}</button>
                <button type="button" class="te-tool-btn" id="te_tool_stop" data-te-tool="stop" aria-pressed="false">${t('ui.geom.toolStop')}</button>
                <button type="button" class="te-tool-btn" id="te_tool_move" data-te-tool="move" aria-pressed="false">${t('ui.geom.toolMove')}</button>
                <button type="button" class="te-tool-btn" id="te_tool_connectors" data-te-tool="connectors" aria-pressed="false">${t('ui.geom.toolConnectors')}</button>
              </div>
              <div class="hint small" id="te_map_hint">${pointToolHint()}</div>
              <div style="display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap;">
                <div style="flex:1 1 170px;"><label style="font-size:11px; font-weight:bold; display:block;">${t('ui.geom.lineName')}</label><input id="te_name" type="text" style="width:100%;"></div>
                <div style="flex:0 0 120px;"><label style="font-size:11px; font-weight:bold; display:block;">${t('ui.geom.designSpeed')}</label><input id="te_speed" type="number" min="1" max="250" step="1" style="width:100%;"></div>
                <button id="te_remove_corner" class="cancel-btn" type="button">${t('ui.geom.removeLastPoint')}</button>
                <button id="te_undo" class="cancel-btn" type="button" disabled>${t('ui.undo')}</button>
              </div>
              <label style="font-size:12px; display:flex; align-items:center; gap:6px; cursor:pointer;"><input id="te_double" type="checkbox"> ${t('ui.geom.doubleTrackLabel')}</label>
              <div id="te_loops_row" style="display:none; gap:10px; flex-wrap:wrap; align-items:center; font-size:12px;">
                <label style="display:flex; align-items:center; gap:4px;"><input id="te_loop_start" type="checkbox"> ${t('ui.geom.loopStart')}</label>
                <label style="display:flex; align-items:center; gap:4px;">${t('ui.geom.loopDepth')} <input id="te_loop_start_depth" type="number" min="1" step="1" style="width:60px">${t('ui.geom.unitM')}</label>
                <label style="display:flex; align-items:center; gap:4px;">${t('ui.geom.loopFlare')} <input id="te_loop_start_flare" type="number" min="0" step="1" style="width:60px">${t('ui.geom.unitM')}</label>
                <label style="display:flex; align-items:center; gap:4px;">${t('ui.geom.loopOffset')} <input id="te_loop_start_offset" type="number" step="1" style="width:60px">${t('ui.geom.unitM')}</label>
                <span style="width:10px"></span>
                <label style="display:flex; align-items:center; gap:4px;"><input id="te_loop_end" type="checkbox"> ${t('ui.geom.loopEnd')}</label>
                <label style="display:flex; align-items:center; gap:4px;">${t('ui.geom.loopDepth')} <input id="te_loop_end_depth" type="number" min="1" step="1" style="width:60px">${t('ui.geom.unitM')}</label>
                <label style="display:flex; align-items:center; gap:4px;">${t('ui.geom.loopFlare')} <input id="te_loop_end_flare" type="number" min="0" step="1" style="width:60px">${t('ui.geom.unitM')}</label>
                <label style="display:flex; align-items:center; gap:4px;">${t('ui.geom.loopOffset')} <input id="te_loop_end_offset" type="number" step="1" style="width:60px">${t('ui.geom.unitM')}</label>
              </div>
              <div id="te_crossovers_row" style="display:none; gap:8px; flex-wrap:wrap; align-items:center; font-size:12px;">
                <span>${t('ui.geom.crossovers')}</span>
                <span id="te_crossover_list" style="display:inline-flex; gap:10px; flex-wrap:wrap; align-items:center;"></span>
                <button id="te_crossover_add" type="button" class="cancel-btn" style="padding:2px 8px;">${t('ui.geom.addCrossover')}</button>
              </div>
              <div id="te_corner_table"></div>
              <div id="te_segment_table"></div>
              <div id="te_rules"></div>
              <div id="te_status" style="font-size:12px; white-space:pre-line;"></div>
              <div id="te_summary" style="font-size:12px; color:#495057;"></div>
              <div class="modal-actions">
                <button id="te_delete_line" class="cancel-btn" type="button" style="color:#c92a2a; display:none;">${t('ui.geom.deleteLine')}</button>
                <button id="te_cancel" class="cancel-btn" type="button">${t('ui.geom.cancel')}</button>
                <button id="te_save_blueprint" class="cancel-btn" type="button" title="${t('ui.geom.saveBlueprintTitle')}">${t('ui.geom.saveBlueprint')}</button>
                <button id="te_save" class="confirm-btn" type="button">${t('ui.geom.saveLine')}</button>
              </div>
            </div>`;
}

function ensureModal() {
    let modal = document.getElementById('trackEditorModal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'trackEditorModal';
        modal.className = 'modal-overlay';
        modal.innerHTML = trackEditorModalHtml();
        document.body.appendChild(modal);
    }
    return modal;
}

if (typeof window !== 'undefined') {
    window.addEventListener('languageChanged', () => {
        const modal = document.getElementById('trackEditorModal');
        if (!modal) return;
        modal.innerHTML = trackEditorModalHtml();
        if (!editor) return;
        const title = document.getElementById('te_title');
        if (title) title.innerText = editor.lineId ? t('ui.track.editTitle') : t('ui.track.createTitle');
        syncDraftControls();
        renderTables();
        renderRules();
        refreshPreview();
    });
}

function currentRule() {
    if (!editor || !RULE_MODES.includes(editor.mode)) return null;
    return editor.rules;
}

function lineShape() {
    return { id: editor.lineId || 'draft', name: editor.name, mode: editor.mode, nodes: editor.nodes, segments: editor.segments };
}

// Stops attached to the edited line with a stored chainage. Their lat/lon stays at its saved
// place while the draft shape changes, so the editor draws a see-through line at a straight
// angle from each attached stop to the nearest point on the draft geometry.
function attachedStopConnectorSegments(geometry = null) {
    if (!editor) return [];
    const mode = normalizeMode(editor.mode);
    const shape = lineShape();
    const rule = currentRule();
    const speed = editor.speedKmH;
    const built = geometry && geometry.ok ? geometry : geometryNow();
    if (!built || !built.ok) return [];
    const seen = new Set();
    const segments = [];
    const addStop = (stopId) => {
        if (!stopId || seen.has(stopId)) return;
        const stop = state.stopDatabase && state.stopDatabase[stopId];
        if (!stop || !Number.isFinite(Number(stop.lat)) || !Number.isFinite(Number(stop.lon))) return;
        const lat = Number(stop.lat), lon = Number(stop.lon);
        const snap = projectStopOnLine(shape, rule, lat, lon, speed, built);
        if (!snap.ok || snap.distanceM < 0.05) return;
        seen.add(stopId);
        segments.push([[lat, lon], [snap.lat, snap.lon]]);
    };
    // Stops placed by the editor on this line (draft or saved) attach directly to the line.
    for (const row of Array.isArray(editor.stops) ? editor.stops : []) addStop(row && row.id);
    if (editor.lineId) {
        for (const op of Object.values(state.operators || {})) {
            for (const route of Object.values((op && op.routes) || {})) {
                if (!route || normalizeMode(route.mode) !== mode) continue;
                if (!routeLineSequenceOf(route).some(item => item.lineId === editor.lineId)) continue;
                const positions = routeStopPositionsOf(route);
                for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
                    const stopId = ref && ref.id;
                    const row = stopId ? positions[stopId] : null;
                    if (!row || row.lineId !== editor.lineId) continue;
                    addStop(stopId);
                }
            }
        }
    }
    return segments;
}

function geometryNow() {
    return buildTrackGeometry(lineShape(), currentRule(), editor.speedKmH);
}

function lineGeometryFor(line) {
    const mode = normalizeMode(line.mode);
    return buildTrackGeometry({ nodes: line.nodes || [], segments: line.segments || [] }, ruleFor(mode), defaultSpeed(mode));
}

function otherLinesOfMode() {
    if (!editor) return [];
    return (Array.isArray(state.trackLines) ? state.trackLines : [])
        .filter(line => line && line.id !== editor.lineId && normalizeMode(line.mode) === editor.mode);
}

function findTrackLine(id) {
    return (Array.isArray(state.trackLines) ? state.trackLines : []).find(line => line && line.id === id) || null;
}

// Stop ids the map must show while the editor is open: every stop attached to the edited line,
// so a newly placed stop is visible even with the inventory layer off.
function syncEditorStopIds() {
    const ids = new Set();
    if (editor) {
        for (const row of Array.isArray(editor.stops) ? editor.stops : []) {
            if (row && row.id) ids.add(row.id);
        }
    }
    state._geometryEditorStopIds = ids;
}

// Copy the line's attached stops into every route that runs on this line and already lists the
// stop. The route keeps its line sequence and the stop position points at this line.
function syncLineStopsIntoRoutes(targetLine) {
    if (!targetLine || !Array.isArray(targetLine.stops) || !targetLine.stops.length) return 0;
    let touchedRoutes = 0;
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey] && state.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || typeof route !== 'object') continue;
            const sequence = routeLineSequenceOf(route);
            if (!sequence.some(item => item.lineId === targetLine.id)) continue;
            const positions = routeStopPositionsOf(route);
            let touched = false;
            for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
                const stopId = ref && ref.id;
                const row = stopId ? lineStopOf(targetLine, stopId) : null;
                if (!row) continue;
                const existing = positions[stopId];
                if (existing && existing.lineId !== targetLine.id) continue;
                if (!existing || existing.chainageM !== row.chainageM) {
                    positions[stopId] = { lineId: targetLine.id, chainageM: row.chainageM };
                    touched = true;
                }
            }
            if (!touched) continue;
            route.lines = sequence.map(item => ({ ...item }));
            route.stopPositions = positions;
            delete route.lineId;
            delete route.stopChainage;
            touchedRoutes++;
        }
    }
    return touchedRoutes;
}

// Put every attached stop's chainage back on the line from its own map position, so the
// connector stays a straight angle to the track after the shape changes.
function refreshLineStopChainages(targetLine) {
    if (!targetLine || !Array.isArray(targetLine.stops)) return;
    const mode = normalizeMode(targetLine.mode);
    const rule = RULE_MODES.includes(mode) ? ruleFor(mode) : null;
    const speed = defaultSpeed(mode);
    for (const row of targetLine.stops) {
        const stop = row && state.stopDatabase && state.stopDatabase[row.id];
        if (!stop) continue;
        const snap = projectStopOnLine(targetLine, rule, stop.lat, stop.lon, speed);
        if (snap.ok) row.chainageM = snap.chainageM;
    }
}

function cleanConnection(connection, selfId = null, mode = null, selfDoubleTrack = false) {
    if (!connection || typeof connection !== 'object') return null;
    const lineId = typeof connection.lineId === 'string' ? connection.lineId.trim() : '';
    if (!lineId || lineId === selfId) return null;
    const target = findTrackLine(lineId);
    if (!target) return null;
    if (mode && normalizeMode(target.mode) !== mode) return null;
    const at = connection.at === 'start' || connection.at === 'end' || connection.at === 'interior'
        ? connection.at : null;
    const chainageM = Number(connection.chainageM);
    if (!at || !Number.isFinite(chainageM) || chainageM < 0) return null;
    const out = { lineId, at, chainageM };
    // 2026-12-23 rule: a side belongs to a single-track line on a double-track host.
    // Two double-track lines join axis to axis; a single-track host has no side.
    if (connectionSideRule(selfDoubleTrack === true, target.doubleTrack === true) === 'side'
        && (connection.side === 1 || connection.side === -1)) out.side = connection.side;
    return out;
}

// The shared point comes from the other line's current geometry, not from a stored near copy.
function connectionPoint(connection, targetLine = null, activeDoubleTrack = false) {
    const target = targetLine || (connection && findTrackLine(connection.lineId));
    if (!connection || !target) return null;
    const mode = normalizeMode(target.mode);
    const rule = RULE_MODES.includes(mode) ? ruleFor(mode) : null;
    const sideRule = connectionSideRule(activeDoubleTrack === true, target.doubleTrack === true);
    const side = sideRule === 'side' && (connection.side === 1 || connection.side === -1) ? connection.side : 0;
    // A track-to-track connection on a double track target keeps its track side.
    if (side !== 0) {
        const chainageM = connection.at === 'start' ? 0
            : connection.at === 'end' ? Number.MAX_SAFE_INTEGER : connection.chainageM;
        const moved = pointAtChainage(target, rule, chainageM, defaultSpeed(mode), side);
        return moved.ok ? { lat: moved.lat, lon: moved.lon } : null;
    }
    const nodes = Array.isArray(target.nodes) ? target.nodes : [];
    if (connection.at === 'start' && nodes[0]) {
        return { lat: Number(nodes[0].lat), lon: Number(nodes[0].lon) };
    }
    if (connection.at === 'end' && nodes.length) {
        const n = nodes[nodes.length - 1];
        return { lat: Number(n.lat), lon: Number(n.lon) };
    }
    const moved = pointAtChainage(target, rule, connection.chainageM, defaultSpeed(mode));
    return moved.ok ? { lat: moved.lat, lon: moved.lon } : null;
}

function clearMovedConnections(beforeNodes, nextNodes) {
    if (!Array.isArray(beforeNodes) || !Array.isArray(nextNodes)) return;
    for (let i = 0; i < nextNodes.length; i++) {
        const a = beforeNodes[i];
        const b = nextNodes[i];
        if (!a || !b || !b.connection) continue;
        if (Math.abs(Number(a.lat) - Number(b.lat)) > 1e-12 || Math.abs(Number(a.lon) - Number(b.lon)) > 1e-12) {
            delete b.connection;
        }
    }
}

// When a host line moves, every connected point on another line follows the same point on the
// host. The dependent line is solved like a dragged node so its tangent chain stays valid.
// A host save with a dependent that cannot follow is rejected and rolled back.
function syncConnectedLines(hostLine) {
    if (!hostLine || !Array.isArray(state.trackLines)) return { changed: 0, failed: [] };
    let changed = 0;
    const failed = [];
    for (const other of state.trackLines) {
        if (!other || other.id === hostLine.id || !Array.isArray(other.nodes) || !Array.isArray(other.segments)) continue;
        const otherMode = normalizeMode(other.mode);
        if (otherMode !== normalizeMode(hostLine.mode)) continue;
        const rule = RULE_MODES.includes(otherMode) ? ruleFor(otherMode) : null;
        const speed = defaultSpeed(otherMode);
        for (let i = 0; i < other.nodes.length; i++) {
            const node = other.nodes[i];
            if (!node || !node.connection) continue;
            const cleaned = cleanConnection(node.connection, other.id, otherMode, other.doubleTrack === true);
            if (!cleaned) { delete node.connection; continue; }
            if (cleaned.lineId !== hostLine.id) continue;
            const pt = connectionPoint(cleaned, hostLine, other.doubleTrack === true);
            if (!pt) { delete node.connection; continue; }
            const coordsChanged = Number(node.lat) !== pt.lat || Number(node.lon) !== pt.lon;
            node.connection = cleaned;
            if (!coordsChanged) continue;
            const beforeNodes = clone(other.nodes);
            const moved = moveNodeInLine({ nodes: other.nodes, segments: other.segments }, i, pt.lat, pt.lon, rule, speed);
            if (!moved.line || !moved.ok) {
                failed.push({ lineId: other.id, name: other.name || other.id, reason: moved.reason || 'the new point does not fit' });
                continue;
            }
            const landed = moved.line.nodes[i];
            if (!landed || Math.abs(Number(landed.lat) - pt.lat) > 1e-9 || Math.abs(Number(landed.lon) - pt.lon) > 1e-9) {
                failed.push({ lineId: other.id, name: other.name || other.id,
                    reason: 'the connected point cannot reach the host point while its straight segment stays smooth' });
                continue;
            }
            let extraConnected = false;
            for (let j = 0; j < beforeNodes.length; j++) {
                if (j === i || !beforeNodes[j].connection) continue;
                const b = moved.line.nodes[j];
                if (!b) continue;
                if (Math.abs(Number(beforeNodes[j].lat) - Number(b.lat)) > 1e-12
                    || Math.abs(Number(beforeNodes[j].lon) - Number(b.lon)) > 1e-12) {
                    extraConnected = true;
                    break;
                }
            }
            if (extraConnected) {
                failed.push({ lineId: other.id, name: other.name || other.id,
                    reason: 'another connected point of this line would move' });
                continue;
            }
            clearMovedConnections(beforeNodes, moved.line.nodes);
            moved.line.nodes[i].connection = cleaned;
            other.nodes = moved.line.nodes;
            other.segments = moved.line.segments;
            changed++;
        }
    }
    return { changed, failed };
}

function otherLineConnectionAt(node) {
    if (!node || !node.connection) return null;
    const connection = node.connection;
    const target = findTrackLine(connection.lineId);
    if (!target || target.id === editor.lineId || normalizeMode(target.mode) !== editor.mode) return null;
    return { line: target, which: connection.at };
}

// Keep a node at the same point on another line when the editor loads.
function alignLoadedConnections(nodes, segments, selfId, mode, selfDoubleTrack = false) {
    const rule = RULE_MODES.includes(mode) ? ruleFor(mode) : null;
    const speed = defaultSpeed(mode);
    let line = { nodes, segments };
    for (let i = 0; i < line.nodes.length; i++) {
        const node = line.nodes[i];
        if (!node.connection) continue;
        const cleaned = cleanConnection(node.connection, selfId, mode, selfDoubleTrack);
        if (!cleaned) { delete node.connection; continue; }
        const pt = connectionPoint(cleaned, null, selfDoubleTrack);
        if (!pt) { delete node.connection; continue; }
        line.nodes[i].connection = cleaned;
        if (Math.abs(Number(node.lat) - pt.lat) < 1e-12 && Math.abs(Number(node.lon) - pt.lon) < 1e-12) continue;
        const moved = moveNodeInLine(line, i, pt.lat, pt.lon, rule, speed);
        if (moved.line && moved.ok) {
            moved.line.nodes[i].connection = cleaned;
            line = { nodes: moved.line.nodes, segments: moved.line.segments };
        }
    }
    return line;
}

// Snap a map click to the nearest point of another line of the same mode when it is within
// 16 screen pixels and 150 m. This joins two lines at an endpoint or a T-junction without a
// visible gap and stores a real connection to the other line.
function findLineSnap(lat, lon) {
    if (!map || typeof map.latLngToContainerPoint !== 'function') return null;
    let clickPt;
    try { clickPt = map.latLngToContainerPoint([lat, lon]); } catch (_) { return null; }
    const mPerLon = METERS_PER_DEG_LAT * Math.cos(lat * Math.PI / 180);
    let bestVertex = null;
    let bestSegment = null;
    for (const line of otherLinesOfMode()) {
        const geometry = lineGeometryFor(line);
        const pts = geometry.ok && geometry.polyline.length >= 2
            ? geometry.polyline
            : (line.nodes || []).map(n => [Number(n.lat), Number(n.lon)]);
        let prev = null;
        for (let pi = 0; pi < pts.length; pi++) {
            const p = pts[pi];
            if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) { prev = null; continue; }
            const pt = map.latLngToContainerPoint(p);
            const vertexDist = Math.hypot(clickPt.x - pt.x, clickPt.y - pt.y);
            const vertexMeters = Math.hypot((Number(p[1]) - lon) * mPerLon, (Number(p[0]) - lat) * METERS_PER_DEG_LAT);
            if (vertexDist <= 16 && vertexMeters <= 150 && (!bestVertex || vertexDist < bestVertex.dist)) {
                const which = pi === 0 ? 'start' : pi === pts.length - 1 ? 'end' : 'interior';
                bestVertex = { dist: vertexDist, lat: Number(p[0]), lon: Number(p[1]), line, which };
            }
            if (prev) {
                const dx = pt.x - prev.x, dy = pt.y - prev.y;
                const len2 = dx * dx + dy * dy;
                if (len2 > 1e-9) {
                    const t = Math.max(0, Math.min(1, ((clickPt.x - prev.x) * dx + (clickPt.y - prev.y) * dy) / len2));
                    const qx = prev.x + dx * t, qy = prev.y + dy * t;
                    const dist = Math.hypot(clickPt.x - qx, clickPt.y - qy);
                    if (dist <= 16 && (!bestSegment || dist < bestSegment.dist)) {
                        const ll = map.containerPointToLatLng([qx, qy]);
                        const meters = Math.hypot((ll.lng - lon) * mPerLon, (ll.lat - lat) * METERS_PER_DEG_LAT);
                        if (meters <= 150) bestSegment = { dist, lat: ll.lat, lon: ll.lng, line, which: 'interior' };
                    }
                }
            }
            prev = pt;
        }
    }
    const best = bestVertex || bestSegment;
    if (!best) return null;
    const mode = normalizeMode(best.line.mode);
    const rule = RULE_MODES.includes(mode) ? ruleFor(mode) : null;
    // Two double track lines join axis to axis (between their tracks). When either line is a
    // single track, the join stays track to track.
    const useAxis = !!(editor && editor.doubleTrack === true && best.line.doubleTrack === true);
    const snap = useAxis
        ? projectPointOnAxis(best.line, rule, best.lat, best.lon, defaultSpeed(mode))
        : projectStopOnLine(best.line, rule, best.lat, best.lon, defaultSpeed(mode));
    const pointLat = snap.ok ? snap.lat : best.lat;
    const pointLon = snap.ok ? snap.lon : best.lon;
    const chainageM = snap.ok ? snap.chainageM : 0;
    const side = snap.ok && !useAxis && (snap.side === 1 || snap.side === -1) ? snap.side : 0;
    return {
        dist: best.dist,
        lat: pointLat,
        lon: pointLon,
        line: best.line,
        connection: { lineId: best.line.id, at: best.which, chainageM, ...(side ? { side } : {}) }
    };
}

function setStatusText(text, color) {
    const status = document.getElementById('te_status');
    if (!status) return;
    status.style.color = color;
    status.innerText = text;
}

function makeLocalProjection(points) {
    const lat0 = points.reduce((sum, p) => sum + Number(p.lat), 0) / points.length;
    const lon0 = Number(points[0].lon);
    const mPerDegLon = METERS_PER_DEG_LAT * Math.max(0.01, Math.cos(lat0 * Math.PI / 180));
    return {
        toM: (lat, lon) => ({ x: (Number(lon) - lon0) * mPerDegLon, y: (Number(lat) - lat0) * METERS_PER_DEG_LAT }),
        toLatLon: (p) => [lat0 + p.y / METERS_PER_DEG_LAT, lon0 + p.x / mPerDegLon]
    };
}

function lineSnapshot() {
    return trackDraftSnapshot(editor);
}

function restoreSnapshot(snapshot) {
    if (!snapshot || !editor) return;
    applyTrackDraftSnapshot(editor, snapshot);
}

// After Undo the form shows the restored draft again.
function syncDraftControls() {
    if (!editor) return;
    const nameInput = document.getElementById('te_name');
    if (nameInput) nameInput.value = editor.name || '';
    const speedInput = document.getElementById('te_speed');
    if (speedInput) speedInput.value = editor.speedKmH;
    const doubleInput = document.getElementById('te_double');
    if (doubleInput) doubleInput.checked = editor.doubleTrack === true;
    syncEditorToolToggle();
    syncDoubleTrackControls();
}

// The double-track toggle pushes one Undo step per real change (the checkbox
// fires both input and change, so the second call is a no-op).
function setDoubleTrack(on) {
    if (!editor || (editor.doubleTrack === true) === !!on) return false;
    pushUndo(lineSnapshot());
    fieldUndo = null;
    editor.doubleTrack = !!on;
    syncEditorToolToggle();
    syncDoubleTrackControls();
    refreshPreview();
    return true;
}

function connectorControlsVisible() {
    return !!editor && editor.doubleTrack === true && editor.tool === 'connectors';
}

function editorConnectorLine() {
    return {
        ...lineShape(), doubleTrack: editor.doubleTrack === true,
        endLoops: editor.endLoops || null, crossovers: editor.crossovers || []
    };
}

function syncLoopControls() {
    if (!editor) return;
    const row = document.getElementById('te_loops_row');
    if (row) row.style.display = connectorControlsVisible() ? 'flex' : 'none';
    for (const end of ['start', 'end']) {
        const cfg = editor.endLoops[end] || null;
        const check = document.getElementById(`te_loop_${end}`);
        const depth = document.getElementById(`te_loop_${end}_depth`);
        const flare = document.getElementById(`te_loop_${end}_flare`);
        const offset = document.getElementById(`te_loop_${end}_offset`);
        if (check) check.checked = !!cfg;
        if (depth) { depth.disabled = !cfg; depth.value = cfg ? cfg.depthM : DOUBLE_TRACK_LOOP_DEPTH_M; }
        if (flare) { flare.disabled = !cfg; flare.value = cfg ? cfg.flareM : DOUBLE_TRACK_LOOP_FLARE_M; }
        if (offset) { offset.disabled = !cfg; offset.value = cfg ? cfg.offsetM : DOUBLE_TRACK_LOOP_OFFSET_M; }
    }
}

function toggleLoop(end, on) {
    if (!editor) return false;
    if (on && lineIsClosedLoop(lineShape())) {
        setStatusText(t('ui.geom.closedLineLoop'), '#856404');
        syncLoopControls();
        return false;
    }
    pushUndo(lineSnapshot());
    fieldUndo = null;
    if (!on) {
        editor.endLoops[end] = null;
    } else {
        const depthEl = document.getElementById(`te_loop_${end}_depth`);
        const flareEl = document.getElementById(`te_loop_${end}_flare`);
        const offsetEl = document.getElementById(`te_loop_${end}_offset`);
        editor.endLoops[end] = cleanEndLoopConfig({
            depthM: Number(depthEl && depthEl.value),
            flareM: Number(flareEl && flareEl.value),
            offsetM: Number(offsetEl && offsetEl.value)
        });
    }
    syncLoopControls();
    refreshPreview();
    return true;
}

function changeLoopField(end, field, value) {
    if (!editor || !editor.endLoops || !editor.endLoops[end]) return;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    if (field === 'depthM' && !(n > 0)) return;
    if (field === 'flareM' && n < 0) return;
    pushFieldUndo(`loop:${end}:${field}`);
    editor.endLoops[end][field] = n;
    refreshPreview();
}

function cleanEditorEndLoops() {
    if (!editor || editor.doubleTrack !== true) return null;
    const start = cleanEndLoopConfig(editor.endLoops && editor.endLoops.start);
    const end = cleanEndLoopConfig(editor.endLoops && editor.endLoops.end);
    if (!start && !end) return null;
    const out = {};
    if (start) out.start = start;
    if (end) out.end = end;
    return out;
}

function syncCrossoverControls() {
    if (!editor) return;
    const row = document.getElementById('te_crossovers_row');
    if (row) row.style.display = connectorControlsVisible() ? 'flex' : 'none';
    const list = document.getElementById('te_crossover_list');
    if (!list) return;
    const items = Array.isArray(editor.crossovers) ? editor.crossovers : [];
    list.innerHTML = items.map((item, i) => `<span style="display:inline-flex; gap:4px; align-items:center;">
        ${t('ui.geom.crossoverChainage')} <input type="number" data-cross-field="chainageM" data-cross-index="${i}" min="0" step="1" value="${item.chainageM}" style="width:70px">${t('ui.geom.unitM')}
        ${t('ui.geom.crossoverLength')} <input type="number" data-cross-field="lengthM" data-cross-index="${i}" min="1" step="1" value="${item.lengthM}" style="width:60px">${t('ui.geom.unitM')}
        <button type="button" class="cancel-btn" data-cross-remove="${i}" style="padding:2px 7px;">${t('ui.roles.remove')}</button>
    </span>`).join('');
}

function syncDeleteLineButton() {
    const btn = document.getElementById('te_delete_line');
    if (btn) btn.style.display = editor && editor.lineId ? '' : 'none';
}

function syncDoubleTrackControls() {
    syncLoopControls();
    syncCrossoverControls();
}

function addCrossover() {
    if (!editor) return;
    const geometry = buildTrackGeometry({ nodes: editor.nodes, segments: editor.segments }, editor.rules, editor.speedKmH);
    if (!geometry.ok) {
        setStatusText(t('ui.geom.addCrossoverNoShape'), '#c92a2a');
        return;
    }
    const chainageM = Math.round(geometry.lengthM / 2);
    const lengthM = Math.min(DOUBLE_TRACK_CROSSOVER_LENGTH_M, Math.floor(2 * Math.min(chainageM, geometry.lengthM - chainageM)));
    if (!(lengthM >= 1)) {
        setStatusText(t('ui.geom.crossoverLineTooShort'), '#c92a2a');
        return;
    }
    pushUndo(lineSnapshot());
    fieldUndo = null;
    if (!Array.isArray(editor.crossovers)) editor.crossovers = [];
    editor.crossovers = cleanCrossoverList(editor.crossovers.concat([{ chainageM, lengthM }]));
    syncCrossoverControls();
    refreshPreview();
    setStatusText(t('ui.geom.crossoverAdded', { chainage: chainageM }), '#2b8a3e');
}

function changeCrossoverField(index, field, value) {
    if (!editor || !Array.isArray(editor.crossovers) || !editor.crossovers[index]) return;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    if (field === 'chainageM' && n < 0) return;
    if (field === 'lengthM' && !(n > 0)) return;
    pushFieldUndo(`cross:${index}:${field}`);
    editor.crossovers[index][field] = n;
    refreshPreview();
}

function cleanEditorCrossovers() {
    if (!editor || editor.doubleTrack !== true) return [];
    return cleanCrossoverList(editor.crossovers);
}

function draftSignature() {
    if (!editor) return '';
    return JSON.stringify({
        mode: editor.mode, name: editor.name, nodes: editor.nodes, segments: editor.segments,
        rules: editor.rules, speedKmH: editor.speedKmH, doubleTrack: editor.doubleTrack === true,
        endLoops: editor.endLoops || null, crossovers: editor.crossovers || []
    });
}

function commitDraftBaseline() {
    if (editor) editor.baseline = draftSignature();
    if (editor) editor.undo = [];
    fieldUndo = null;
}

function isDraftDirty() {
    return !!editor && draftSignature() !== editor.baseline;
}

// Item 8: the page-leave guard in app.js asks this, so a reload cannot throw
// away a track draft the planner has not saved.
export function hasUnsavedTrackDraft() {
    return isDraftDirty();
}

function confirmDiscardDraft() {
    if (!isDraftDirty()) return true;
    return window.confirm(t('ui.geom.confirmDiscard'));
}

// A typed field pushes ONE Undo step per edit, not one per keystroke: the first
// change records the draft as it was before typing. The step closes when the
// field commits (change) or loses focus.
let fieldUndo = null;
function pushFieldUndo(key) {
    if (!editor) return;
    if (fieldUndo && fieldUndo.key === key) return;
    pushUndo(lineSnapshot());
    fieldUndo = { key };
}

function pushUndo(snapshot) {
    if (!editor || !snapshot) return;
    if (!Array.isArray(editor.undo)) editor.undo = [];
    editor.undo.push(snapshot);
    if (editor.undo.length > 50) editor.undo.shift();
}

function undoLastEdit() {
    if (!editor || !Array.isArray(editor.undo) || !editor.undo.length) return false;
    restoreSnapshot(editor.undo.pop());
    fieldUndo = null;
    syncDraftControls();
    renderTables();
    renderRules();
    refreshPreview();
    setStatusText(t('ui.geom.undoDone'), '#495057');
    return true;
}

function transformSuffix(oldNodes, nextNodes, firstMovedIndex, proj, oldJointM, newJointM, deltaAngle) {
    const cos = Math.cos(deltaAngle);
    const sin = Math.sin(deltaAngle);
    for (let j = firstMovedIndex; j < oldNodes.length; j++) {
        const old = oldNodes[j];
        const oldM = proj.toM(old.lat, old.lon);
        let mapped;
        if (j === firstMovedIndex) {
            mapped = newJointM;
        } else {
            const rel = { x: oldM.x - oldJointM.x, y: oldM.y - oldJointM.y };
            mapped = {
                x: newJointM.x + rel.x * cos - rel.y * sin,
                y: newJointM.y + rel.x * sin + rel.y * cos
            };
        }
        const [lat, lon] = proj.toLatLon(mapped);
        const moved = Math.abs(Number(old.lat) - lat) > 1e-12 || Math.abs(Number(old.lon) - lon) > 1e-12;
        const node = { ...old, lat, lon };
        if (moved && node.connection) delete node.connection;
        nextNodes[j] = node;
    }
}

function addPointOnLine(latlng) {
    if (!editor || !latlng) return { ok: false };
    let lat = Number(latlng.lat), lon = Number(latlng.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { ok: false };
    const geometry = geometryNow();
    if (!geometry.ok) {
        setStatusText(t('ui.geom.lineNoValidAdd'), '#c92a2a');
        return { ok: false, reason: 'line-invalid' };
    }
    const snap = projectStopOnLine(lineShape(), currentRule(), lat, lon, editor.speedKmH);
    if (!snap.ok || snap.distanceM > 30) {
        setStatusText(t('ui.geom.clickLineAddPoint'), '#856404');
        return { ok: false, reason: 'off-line' };
    }
    const mPerLon = METERS_PER_DEG_LAT * Math.cos(lat * Math.PI / 180);
    const tooClose = editor.nodes.some(n =>
        Math.hypot((Number(n.lon) - snap.lon) * mPerLon, (Number(n.lat) - snap.lat) * METERS_PER_DEG_LAT) < 8);
    if (tooClose) {
        setStatusText(t('ui.geom.pointAlreadyHere'), '#856404');
        return { ok: false, reason: 'point already here' };
    }
    let segIndex = 0;
    for (const info of geometry.segments) {
        if (snap.chainageM >= info.startChainageM - 1e-6 && snap.chainageM <= info.endChainageM + 1e-6) {
            segIndex = info.index;
            break;
        }
    }
    const result = insertNodeOnLine({ nodes: editor.nodes, segments: editor.segments }, segIndex, snap.lat, snap.lon, currentRule(), editor.speedKmH);
    if (!result.ok) {
        setStatusText(t('ui.geom.pointNotAdded', { reason: result.reason }), '#c92a2a');
        return { ok: false, reason: result.reason };
    }
    pushUndo(lineSnapshot());
    editor.nodes = result.line.nodes;
    editor.segments = result.line.segments;
    editor.selectedNode = result.newNodeIndex;
    editor.selectedSegment = null;
    renderTables();
    refreshPreview();
    setStatusText(t('ui.geom.pointAdded', { point: result.newNodeIndex + 1, segment: segIndex + 1 }), '#2b8a3e');
    return { ok: true };
}

function isClosingSegment(index) {
    return isEditorLoopClosed() && index === editor.segments.length - 1;
}

function refuseClosingSegmentEdit(message) {
    renderTables();
    refreshPreview();
    setStatusText(message, '#c92a2a');
    return false;
}

// Change one segment between straight and curve. The start tangent stays fixed; the suffix is
// rotated around the segment end to keep every later joint smooth. Refuse if no valid shape fits.
function changeSegmentKind(index, kind) {
    if (!editor || !editor.segments[index] || !editor.nodes[index]) return false;
    const oldSeg = editor.segments[index];
    if (oldSeg.kind === kind) return true;
    if (isClosingSegment(index)) {
        return refuseClosingSegmentEdit(t('ui.geom.closingSegmentRefused'));
    }
    if (!editor.nodes[index + 1]) return false;
    const before = lineSnapshot();
    const geometry = geometryNow();
    if (!geometry.ok) {
        restoreSnapshot(before);
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.cannotChangeSegmentNoShape'), '#c92a2a');
        return false;
    }
    const info = geometry.segments[index];
    const oldNodes = clone(editor.nodes);
    const nextNodes = clone(editor.nodes);
    const nextSegments = clone(editor.segments);
    const proj = makeLocalProjection(oldNodes);
    const startM = proj.toM(oldNodes[index].lat, oldNodes[index].lon);
    const oldEndM = proj.toM(oldNodes[index + 1].lat, oldNodes[index + 1].lon);
    const startHeading = info.startHeadingRad;
    const oldEndHeading = info.endHeadingRad;
    const rule = currentRule();
    if (kind === 'straight') {
        // Keep the segment length: a straight now runs along the start tangent at the arc length.
        const h = { x: Math.cos(startHeading), y: Math.sin(startHeading) };
        const lengthM = Math.max(Number(info.lengthM) || 0, 0.05);
        const newEndM = { x: startM.x + h.x * lengthM, y: startM.y + h.y * lengthM };
        const delta = Math.atan2(Math.sin(startHeading - oldEndHeading), Math.cos(startHeading - oldEndHeading));
        nextSegments[index] = { id: oldSeg.id || newTrackSegmentId(), kind: 'straight', from: oldSeg.from, to: oldSeg.to };
        transformSuffix(oldNodes, nextNodes, index + 1, proj, oldEndM, newEndM, delta);
    } else {
        // A straight lies on its start tangent, so a tangent curve needs a new endpoint. Use a
        // gentle 17-degree bend that keeps the segment length, with radius at or above the minimum.
        const lengthM = Number(info.lengthM) || 0;
        if (!(lengthM > 0.2)) {
            restoreSnapshot(before);
            renderTables();
            refreshPreview();
            setStatusText(t('ui.geom.segmentTooShortCurve'), '#c92a2a');
            return false;
        }
        const minR = rule && Number(rule.minRadiusM) > 0 ? Number(rule.minRadiusM) : 1;
        const defaultTheta = 0.3;
        const radiusM = Math.max(minR, lengthM / defaultTheta);
        const theta = Math.min(defaultTheta, lengthM / radiusM);
        const spiralM = defaultSpiralM(rule, editor.speedKmH);
        const endpoint = curveEndpointFromStart(startM, startHeading, radiusM, spiralM, 1, theta);
        const newEndHeading = startHeading + theta;
        const delta = Math.atan2(Math.sin(newEndHeading - oldEndHeading), Math.cos(newEndHeading - oldEndHeading));
        nextSegments[index] = {
            ...nextSegments[index], kind: 'curve', radiusM, turn: 'left', spiralM
        };
        transformSuffix(oldNodes, nextNodes, index + 1, proj, oldEndM, endpoint.end, delta);
    }
    editor.nodes = nextNodes;
    editor.segments = nextSegments;
    editor.selectedSegment = index;
    const built = geometryNow();
    if (!built.ok) {
        restoreSnapshot(before);
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.segmentChangeRefused', { reason: built.errors.map(e => e.message).join(' ') }), '#c92a2a');
        return false;
    }
    pushUndo(before);
    renderTables();
    refreshPreview();
    setStatusText(t(kind === 'curve' ? 'ui.geom.segmentNowCurve' : 'ui.geom.segmentNowStraight', { segment: index + 1 }), '#2b8a3e');
    return true;
}

// Change a curve radius. The start point and heading stay fixed; the total turn stays the same,
// so the end heading stays tangent to the suffix and the suffix moves with the new end point.
// Flip a curve between left and right. The start tangent and total turn stay fixed; the end
// point and the suffix rotate to the other side.
function changeSegmentTurn(index, value) {
    if (!editor || !editor.segments[index] || !editor.nodes[index]) return false;
    const seg = editor.segments[index];
    if (!seg || seg.kind !== 'curve') return false;
    const turn = value === 'right' ? 'right' : 'left';
    if (seg.turn === turn) return true;
    if (isClosingSegment(index)) {
        return refuseClosingSegmentEdit(t('ui.geom.closingCurveRefused'));
    }
    if (!editor.nodes[index + 1]) return false;
    const before = lineSnapshot();
    const geometry = geometryNow();
    if (!geometry.ok) {
        restoreSnapshot(before);
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.cannotChangeTurnNoShape'), '#c92a2a');
        return false;
    }
    const info = geometry.segments[index];
    const oldNodes = clone(editor.nodes);
    const nextNodes = clone(editor.nodes);
    const nextSegments = clone(editor.segments);
    const proj = makeLocalProjection(oldNodes);
    const startM = proj.toM(oldNodes[index].lat, oldNodes[index].lon);
    const oldEndM = proj.toM(oldNodes[index + 1].lat, oldNodes[index + 1].lon);
    const turnSign = turn === 'right' ? -1 : 1;
    const profile = info.profile;
    const endpoint = profile
        ? profileCurveEndpointFromStart(startM, info.startHeadingRad, profile, turnSign)
        : curveEndpointFromStart(startM, info.startHeadingRad, Number(seg.radiusM), Number(seg.spiralM) || 0, turnSign, info.thetaRad);
    const newEndHeading = profile
        ? endpoint.endHeading
        : info.startHeadingRad + turnSign * info.thetaRad;
    const delta = Math.atan2(Math.sin(newEndHeading - info.endHeadingRad), Math.cos(newEndHeading - info.endHeadingRad));
    nextSegments[index] = { ...nextSegments[index], turn };
    transformSuffix(oldNodes, nextNodes, index + 1, proj, oldEndM, endpoint.end, delta);
    editor.nodes = nextNodes;
    editor.segments = nextSegments;
    editor.selectedSegment = index;
    const built = geometryNow();
    if (!built.ok) {
        restoreSnapshot(before);
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.turnChangeRefused', { reason: built.errors.map(e => e.message).join(' ') }), '#c92a2a');
        return false;
    }
    pushUndo(before);
    renderTables();
    refreshPreview();
    setStatusText(t('ui.geom.segmentTurns', { segment: index + 1, turn: t(turn === 'right' ? 'ui.geom.turnRightLower' : 'ui.geom.turnLeftLower') }), '#2b8a3e');
    return true;
}

function changeSegmentRadius(index, value) {
    if (!editor || !editor.segments[index] || !editor.nodes[index]) return false;
    const seg = editor.segments[index];
    if (!seg || seg.kind !== 'curve') return false;
    if (isClosingSegment(index)) {
        return refuseClosingSegmentEdit(t('ui.geom.closingRadiusRefused'));
    }
    if (!editor.nodes[index + 1]) return false;
    const radiusM = Number(value);
    const rule = currentRule();
    const before = lineSnapshot();
    if (!Number.isFinite(radiusM) || !(radiusM > 0)) {
        restoreSnapshot(before);
        renderTables();
        setStatusText(t('ui.geom.curveRadiusPositive'), '#c92a2a');
        return false;
    }
    if (rule && Number(rule.minRadiusM) > 0 && radiusM < Number(rule.minRadiusM) - 1e-9) {
        restoreSnapshot(before);
        renderTables();
        setStatusText(t('ui.geom.curveRadiusBelowMin', { radius: Math.round(radiusM), min: Number(rule.minRadiusM) }), '#c92a2a');
        return false;
    }
    if (radiusM > MAX_CURVE_RADIUS_M) {
        const converted = changeSegmentKind(index, 'straight');
        if (converted) setStatusText(t('ui.geom.segmentBecameStraight', { segment: index + 1, radius: Math.round(radiusM), limit: MAX_CURVE_RADIUS_M }), '#2b8a3e');
        return converted;
    }
    const geometry = geometryNow();
    if (!geometry.ok) {
        restoreSnapshot(before);
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.cannotChangeRadiusNoShape'), '#c92a2a');
        return false;
    }
    const info = geometry.segments[index];
    const oldNodes = clone(editor.nodes);
    const nextNodes = clone(editor.nodes);
    const nextSegments = clone(editor.segments);
    const proj = makeLocalProjection(oldNodes);
    const startM = proj.toM(oldNodes[index].lat, oldNodes[index].lon);
    const oldEndM = proj.toM(oldNodes[index + 1].lat, oldNodes[index + 1].lon);
    const turnSign = seg.turn === 'right' ? -1 : 1;
    const profile = info.profile;
    const oldRadiusM = Number(info.radiusM);
    const scaledProfile = profile ? scaleProfileCurvatures(profile, oldRadiusM / radiusM) : null;
    const endpoint = profile
        ? profileCurveEndpointFromStart(startM, info.startHeadingRad, scaledProfile, turnSign)
        : curveEndpointFromStart(startM, info.startHeadingRad, radiusM, Number(seg.spiralM) || 0, turnSign, info.thetaRad);
    const newEndHeading = profile ? endpoint.endHeading : info.endHeadingRad;
    const delta = profile
        ? Math.atan2(Math.sin(newEndHeading - info.endHeadingRad), Math.cos(newEndHeading - info.endHeadingRad))
        : 0;
    const nextSeg = { ...nextSegments[index], radiusM };
    if (profile) {
        nextSeg.profile = scaledProfile;
        nextSeg.startHeadingRad = info.startHeadingRad;
    }
    nextSegments[index] = nextSeg;
    transformSuffix(oldNodes, nextNodes, index + 1, proj, oldEndM, endpoint.end, delta);
    editor.nodes = nextNodes;
    editor.segments = nextSegments;
    editor.selectedSegment = index;
    const built = geometryNow();
    if (!built.ok) {
        restoreSnapshot(before);
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.radiusChangeRefused', { reason: built.errors.map(e => e.message).join(' ') }), '#c92a2a');
        return false;
    }
    pushUndo(before);
    renderTables();
    refreshPreview();
    setStatusText(t('ui.geom.segmentRadiusNow', { segment: index + 1, radius: Math.round(radiusM) }), '#2b8a3e');
    return true;
}

function removeNodeAt(index) {
    if (!editor || !Number.isInteger(index) || index < 0 || index >= editor.nodes.length) return;
    if (editor.nodes.length <= 1) return;
    if (isEditorLoopClosed()) {
        setStatusText(t('ui.geom.pointNotRemovedLoopClosed'), '#c92a2a');
        return;
    }
    const before = lineSnapshot();
    const isLast = index === editor.nodes.length - 1;
    if (index === 0) {
        editor.nodes.shift();
        editor.segments.shift();
    } else if (isLast) {
        editor.nodes.pop();
        editor.segments.pop();
    } else {
        const geometry = geometryNow();
        if (!geometry.ok) {
            renderTables();
            refreshPreview();
            setStatusText(t('ui.geom.cannotRemoveNoShape'), '#c92a2a');
            return;
        }
        const prevSeg = editor.segments[index - 1];
        const nextSeg = editor.segments[index];
        const oldNodes = clone(editor.nodes);
        const oldSegments = clone(editor.segments);
        const startNode = oldNodes[index - 1];
        const endNode = oldNodes[index + 1];
        if (prevSeg.kind === 'straight' && nextSeg.kind === 'straight') {
            const merged = { id: prevSeg.id || newTrackSegmentId(), kind: 'straight', from: prevSeg.from, to: nextSeg.to };
            editor.nodes = oldNodes.filter((_, i) => i !== index);
            editor.segments = oldSegments.filter((_, i) => i !== index - 1 && i !== index);
            editor.segments.splice(index - 1, 0, merged);
        } else {
            const proj = makeLocalProjection(oldNodes);
            const startM = proj.toM(startNode.lat, startNode.lon);
            const endM = proj.toM(endNode.lat, endNode.lon);
            const startHeading = geometry.segments[index - 1].startHeadingRad;
            const oldEndHeading = geometry.segments[index].endHeadingRad;
            const rule = currentRule();
            const spiralM = prevSeg.kind === 'curve' ? Number(prevSeg.spiralM) || 0
                : nextSeg.kind === 'curve' ? Number(nextSeg.spiralM) || 0
                : defaultSpiralM(rule, editor.speedKmH);
            const solved = solveCurveRadiusForTangentPoint(startM, startHeading, endM, spiralM);
            if (!solved.ok) {
                restoreSnapshot(before);
                renderTables();
                refreshPreview();
                setStatusText(t('ui.geom.pointNotRemovedNeedsCurve', { reason: solved.reason }), '#c92a2a');
                return;
            }
            if (rule && Number(rule.minRadiusM) > 0 && solved.radiusM < Number(rule.minRadiusM) - 1e-9) {
                restoreSnapshot(before);
                renderTables();
                refreshPreview();
                setStatusText(t('ui.geom.pointNotRemovedCurveMin', { radius: Math.round(solved.radiusM), min: Number(rule.minRadiusM) }), '#c92a2a');
                return;
            }
            const newEndHeading = startHeading + solved.turnSign * solved.thetaRad;
            const delta = Math.atan2(Math.sin(newEndHeading - oldEndHeading), Math.cos(newEndHeading - oldEndHeading));
            const merged = {
                id: prevSeg.id || newTrackSegmentId(), kind: 'curve', from: prevSeg.from, to: nextSeg.to,
                radiusM: solved.radiusM, turn: solved.turn, spiralM
            };
            const nextNodes = oldNodes.filter((_, i) => i !== index).map(n => ({ ...n }));
            for (let k = index + 2; k < oldNodes.length; k++) {
                const old = oldNodes[k];
                const oldM = proj.toM(old.lat, old.lon);
                const rel = { x: oldM.x - endM.x, y: oldM.y - endM.y };
                const cos = Math.cos(delta);
                const sin = Math.sin(delta);
                const mapped = { x: endM.x + rel.x * cos - rel.y * sin, y: endM.y + rel.x * sin + rel.y * cos };
                const [lat, lon] = proj.toLatLon(mapped);
                const moved = Math.abs(Number(old.lat) - lat) > 1e-12 || Math.abs(Number(old.lon) - lon) > 1e-12;
                const node = { ...old, lat, lon };
                if (moved && node.connection) delete node.connection;
                nextNodes[k - 1] = node;
            }
            editor.nodes = nextNodes;
            editor.segments = oldSegments.filter((_, i) => i !== index - 1 && i !== index);
            editor.segments.splice(index - 1, 0, merged);
        }
        const built = geometryNow();
        if (!built.ok) {
            restoreSnapshot(before);
            renderTables();
            refreshPreview();
            setStatusText(t('ui.geom.pointNotRemoved', { reason: built.errors.map(e => e.message).join(' ') }), '#c92a2a');
            return;
        }
    }
    pushUndo(before);
    editor.selectedNode = null;
    editor.selectedSegment = null;
    renderTables();
    refreshPreview();
}

function commitNodeCoordinates(index, lat, lon) {
    if (!editor || !editor.nodes[index]) return false;
    lat = Number(lat); lon = Number(lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    const old = editor.nodes[index];
    if (Math.abs(Number(old.lat) - lat) < 1e-12 && Math.abs(Number(old.lon) - lon) < 1e-12) return true;
    const before = lineSnapshot();
    const oldNodes = clone(editor.nodes);
    const moved = moveNodeInLine(lineShape(), index, lat, lon, currentRule(), editor.speedKmH);
    if (!moved.line || !moved.ok) {
        restoreSnapshot(before);
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.pointNotMovedRestored', { reason: moved.reason || t('ui.geom.newPositionDoesNotFit') }), '#c92a2a');
        return false;
    }
    const movedNode = moved.line.nodes[index];
    if (movedNode && Math.abs(Number(movedNode.lat) - Number(old.lat)) < 1e-12
        && Math.abs(Number(movedNode.lon) - Number(old.lon)) < 1e-12) {
        renderTables();
        setStatusText(t('ui.geom.invalidInput'), '#c92a2a');
        return false;
    }
    clearMovedConnections(oldNodes, moved.line.nodes);
    pushUndo(before);
    editor.nodes = moved.line.nodes;
    editor.segments = moved.line.segments;
    editor.selectedNode = index;
    renderTables();
    refreshPreview();
    setStatusText(t('ui.geom.pointMoved', { point: index + 1 }), '#2b8a3e');
    return true;
}

function connectionSideText(side) {
    return t(side === 1 ? 'ui.geom.connectionRightTrack' : 'ui.geom.connectionLeftTrack');
}

// Move a connected node to the other track of a double-track host. The node's line must build
// after the move; one Undo step records the old connection side and geometry.
function changeNodeConnectionSide(index, side) {
    if (!editor || !canEditRole(state.currentUserRole)) return false;
    if (side !== 1 && side !== -1) return false;
    const node = editor.nodes[index];
    if (!node || !node.connection) return false;
    const host = findTrackLine(node.connection.lineId);
    if (!host) return false;
    if (connectionSideRule(editor.doubleTrack === true, host.doubleTrack === true) !== 'side') return false;
    if (node.connection.side === side) return false;
    const nextConnection = connectionWithSide(node.connection, side, editor.doubleTrack === true, host.doubleTrack === true);
    const pt = connectionPoint(nextConnection, host, editor.doubleTrack === true);
    if (!pt) {
        setStatusText(t('ui.geom.sideChangeFailed', { reason: t('ui.geom.connectionNotOnLine') }), '#c92a2a');
        return false;
    }
    const before = lineSnapshot();
    const oldNodes = clone(editor.nodes);
    const moved = moveNodeInLine(lineShape(), index, pt.lat, pt.lon, currentRule(), editor.speedKmH);
    const landed = moved && moved.line ? moved.line.nodes[index] : null;
    const mPerLon = METERS_PER_DEG_LAT * Math.cos(Number(pt.lat) * Math.PI / 180);
    const off = landed ? Math.hypot((Number(landed.lon) - pt.lon) * mPerLon, (Number(landed.lat) - pt.lat) * METERS_PER_DEG_LAT) : Infinity;
    if (!moved || !moved.line || !moved.ok || !landed || off > 0.05) {
        renderTables();
        refreshPreview();
        const reason = (moved && moved.reason) || t('ui.geom.newPositionDoesNotFit');
        setStatusText(t('ui.geom.sideChangeFailed', { reason }), '#c92a2a');
        return false;
    }
    clearMovedConnections(oldNodes, moved.line.nodes);
    moved.line.nodes[index].connection = nextConnection;
    pushUndo(before);
    fieldUndo = null;
    editor.nodes = moved.line.nodes;
    editor.segments = moved.line.segments;
    editor.selectedNode = index;
    renderTables();
    refreshPreview();
    setStatusText(t('ui.geom.sideChanged', { side: connectionSideText(side) }), '#2b8a3e');
    return true;
}

// Remove the connection only; the node keeps its coordinates.
function disconnectNodeConnection(index) {
    if (!editor || !canEditRole(state.currentUserRole)) return false;
    const node = editor.nodes[index];
    if (!node || !node.connection) return false;
    pushUndo(lineSnapshot());
    fieldUndo = null;
    delete node.connection;
    editor.selectedNode = index;
    renderTables();
    refreshPreview();
    setStatusText(t('ui.geom.nodeDisconnected'), '#2b8a3e');
    return true;
}

function scheduleDragPreview(index) {
    if (dragFrame != null) return;
    dragFrame = requestAnimationFrame(() => {
        dragFrame = null;
        if (!editor || !dragState || dragState.index !== index) return;
        const geometry = geometryNow();
        renderMapPreview(geometry, { keepMarkers: true });
        for (let i = 0; i < nodeMarkers.length; i++) {
            const marker = nodeMarkers[i];
            const node = editor.nodes[i];
            if (!marker || !node) continue;
            if (i === index) continue;
            marker.setLatLng([Number(node.lat), Number(node.lon)]);
        }
        const moved = editor.nodes[index];
        if (moved) nodeMarkers[index] && nodeMarkers[index].setLatLng([Number(moved.lat), Number(moved.lon)]);
        if (geometry.ok) {
            setStatusText(t('ui.geom.movingPoint', { point: index + 1 }), '#495057');
        } else {
            setStatusText(t('ui.geom.pointDoesNotBuildHere', { point: index + 1 }), '#c92a2a');
        }
    });
}

function beginNodeDrag(index) {
    if (!editor || !editor.nodes[index]) return;
    setPoint1Hover(false);
    dragState = { index, before: lineSnapshot(), moved: false };
    editor.selectedNode = index;
    editor.selectedSegment = null;
}

function applyDragPoint(index, latlng) {
    if (!editor || !dragState) return;
    if (!latlng) return;
    const lat = Number(latlng.lat), lon = Number(latlng.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const beforeNode = dragState.before.nodes[index];
    if (Math.abs(Number(beforeNode.lat) - lat) < 1e-12 && Math.abs(Number(beforeNode.lon) - lon) < 1e-12) return;
    dragState.moved = true;
    const base = { nodes: clone(dragState.before.nodes), segments: clone(dragState.before.segments) };
    const moved = moveNodeInLine(base, index, lat, lon, currentRule(), editor.speedKmH);
    if (!moved.line) return;
    clearMovedConnections(dragState.before.nodes, moved.line.nodes);
    editor.nodes = moved.line.nodes;
    editor.segments = moved.line.segments;
    scheduleDragPreview(index);
}

function moveNodeDrag(index, latlng) {
    if (!editor || !dragState || dragState.index !== index) return;
    applyDragPoint(index, latlng);
}

function endNodeDrag(index, latlng) {
    if (!editor || !dragState || dragState.index !== index) return;
    const stateAtStart = dragState;
    dragState = null;
    if (dragFrame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dragFrame);
    dragFrame = null;
    applyDragPointFinal(index, latlng, stateAtStart);
    suppressVertexClickUntil = Date.now() + 250;
}

function applyDragPointFinal(index, latlng, stateAtStart) {
    let moved = null;
    if (latlng) {
        const lat = Number(latlng.lat), lon = Number(latlng.lng);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
            const beforeNode = stateAtStart.before.nodes[index];
            if (Math.abs(Number(beforeNode.lat) - lat) >= 1e-12 || Math.abs(Number(beforeNode.lon) - lon) >= 1e-12) {
                stateAtStart.moved = true;
            }
            const base = { nodes: clone(stateAtStart.before.nodes), segments: clone(stateAtStart.before.segments) };
            moved = moveNodeInLine(base, index, lat, lon, currentRule(), editor.speedKmH);
        }
    }
    if (!stateAtStart.moved) {
        restoreSnapshot(stateAtStart.before);
        renderTables();
        refreshPreview();
        return;
    }
    if (!moved || !moved.line || !moved.ok) {
        restoreSnapshot(stateAtStart.before);
        renderTables();
        refreshPreview();
        const reason = moved && moved.reason ? moved.reason : t('ui.geom.newPositionDoesNotFit');
        setStatusText(t('ui.geom.moveRejected', { reason }), '#c92a2a');
        return;
    }
    clearMovedConnections(stateAtStart.before.nodes, moved.line.nodes);
    pushUndo(stateAtStart.before);
    editor.nodes = moved.line.nodes;
    editor.segments = moved.line.segments;
    editor.selectedNode = index;
    editor.selectedSegment = null;
    renderTables();
    refreshPreview();
    setStatusText(t('ui.geom.pointMoved', { point: index + 1 }), '#2b8a3e');
}

// Connector handle drags: the handle follows the pointer, the preview redraws the changed
// loop or crossover, and the drag ends with one Undo entry for the numeric field values.
function beginConnectorDrag(kind, key, marker) {
    if (!editor || !canEditRole(state.currentUserRole) || editor.doubleTrack !== true) return false;
    setPoint1Hover(false);
    if (kind === 'loop') {
        const end = key === 'end' ? 'end' : 'start';
        if (!editor.endLoops || !editor.endLoops[end]) return false;
        connectorDragState = { kind: 'loop', end, marker, before: lineSnapshot(), moved: false, last: null };
        return true;
    }
    const index = Number(key);
    if (!Array.isArray(editor.crossovers) || !editor.crossovers[index]) return false;
    connectorDragState = { kind: 'crossover', index, marker, before: lineSnapshot(), moved: false, last: null };
    return true;
}

function applyConnectorDragState(drag, latlng) {
    if (!editor || !drag || !latlng) return null;
    const lat = Number(latlng.lat);
    const lon = Number(latlng.lng != null ? latlng.lng : latlng.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const rule = currentRule();
    const geometry = geometryNow();
    const line = editorConnectorLine();
    let result;
    if (drag.kind === 'loop') {
        const beforeCfg = drag.before.endLoops && drag.before.endLoops[drag.end];
        if (!beforeCfg || !editor.endLoops || !editor.endLoops[drag.end]) return null;
        result = dragEndLoopHandle(line, drag.end, lat, lon, rule, editor.speedKmH, geometry);
        if (!result || !result.ok) return null;
        drag.moved = result.depthM !== beforeCfg.depthM || result.offsetM !== beforeCfg.offsetM;
        editor.endLoops[drag.end].depthM = result.depthM;
        editor.endLoops[drag.end].offsetM = result.offsetM;
    } else {
        const beforeCfg = drag.before.crossovers && drag.before.crossovers[drag.index];
        if (!beforeCfg || !Array.isArray(editor.crossovers) || !editor.crossovers[drag.index]) return null;
        result = dragCrossoverHandle(line, beforeCfg, lat, lon, rule, editor.speedKmH, geometry);
        if (!result || !result.ok) return null;
        drag.moved = result.chainageM !== beforeCfg.chainageM;
        editor.crossovers[drag.index].chainageM = result.chainageM;
        if (Number.isFinite(result.lengthM)) editor.crossovers[drag.index].lengthM = result.lengthM;
    }
    drag.last = result;
    return result;
}

function scheduleConnectorDragPreview() {
    if (connectorDragFrame != null) return;
    connectorDragFrame = requestAnimationFrame(() => {
        connectorDragFrame = null;
        if (!editor || !connectorDragState) return;
        renderMapPreview(geometryNow(), { keepMarkers: true });
        if (connectorDragState.kind === 'loop') syncLoopControls();
        else syncCrossoverControls();
    });
}

function moveConnectorDrag(kind, key, latlng) {
    if (!editor || !connectorDragState) return;
    if (connectorDragState.kind !== kind) return;
    if (kind === 'loop' && connectorDragState.end !== key) return;
    if (kind === 'crossover' && connectorDragState.index !== Number(key)) return;
    if (!applyConnectorDragState(connectorDragState, latlng)) return;
    scheduleConnectorDragPreview();
}

function endConnectorDrag(kind, key, latlng) {
    if (!editor || !connectorDragState) return;
    if (connectorDragState.kind !== kind) return;
    if (kind === 'loop' && connectorDragState.end !== key) return;
    if (kind === 'crossover' && connectorDragState.index !== Number(key)) return;
    const drag = connectorDragState;
    if (latlng && !applyConnectorDragState(drag, latlng) && !drag.last) {
        connectorDragState = null;
        if (connectorDragFrame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(connectorDragFrame);
        connectorDragFrame = null;
        restoreSnapshot(drag.before);
        syncDoubleTrackControls();
        refreshPreview();
        setStatusText(t('ui.geom.handleDragFailed'), '#c92a2a');
        return;
    }
    connectorDragState = null;
    if (connectorDragFrame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(connectorDragFrame);
    connectorDragFrame = null;
    if (!drag.moved || !drag.last) {
        restoreSnapshot(drag.before);
        syncDoubleTrackControls();
        refreshPreview();
        return;
    }
    pushUndo(drag.before);
    fieldUndo = null;
    syncDoubleTrackControls();
    refreshPreview();
    if (drag.kind === 'loop') {
        const cfg = editor.endLoops[drag.end];
        setStatusText(t(drag.end === 'start' ? 'ui.geom.loopStartMoved' : 'ui.geom.loopEndMoved', {
            depth: Math.round(cfg.depthM), offset: Math.round(cfg.offsetM)
        }), '#2b8a3e');
    } else {
        setStatusText(t('ui.geom.crossoverMoved', { chainage: Math.round(drag.last.chainageM) }), '#2b8a3e');
    }
}

function renderMapPreview(geometry, options = {}) {
    const layer = ensurePreviewLayer();
    layer.clearLayers();
    const keepMarkers = !!options.keepMarkers;
    const pointTool = isPointToolActive();
    const connectorTool = isConnectorToolActive();
    const color = modeColor(editor.mode);
    const pane = PREVIEW_PANE;

    // Other lines of this mode show as pale dashed lines. In "Add a point" a hover highlights the
    // line and shows the connection point that a click places. A click on a segment creates a
    // connected point on the active line (its first point when the line is empty).
    for (const line of otherLinesOfMode()) {
        const otherGeometry = lineGeometryFor(line);
        const ptsList = otherGeometry.ok
            ? [...lineTrackPolylines(line, otherGeometry), ...lineEndConnectorPolylines(line, otherGeometry).map(item => item.points)]
            : [(line.nodes || []).map(n => [Number(n.lat), Number(n.lon)])];
        const hostOptions = [];
        for (const pts of ptsList) {
            if (pts.length < 2 || pts.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) continue;
            hostOptions.push(L.polyline(pts, {
                pane, color, weight: 3, opacity: 0.22, dashArray: '5 5',
                interactive: pointTool, bubblingMouseEvents: false, className: 'te-host-line'
            }).addTo(layer));
        }
        if (!pointTool || !hostOptions.length) continue;
        const snapOnHost = (latlng) => {
            if (!latlng) return null;
            const useAxis = editor.doubleTrack === true && line.doubleTrack === true;
            const snap = useAxis
                ? projectPointOnAxis(line, currentRule(), latlng.lat, latlng.lng, editor.speedKmH)
                : projectStopOnLine(line, currentRule(), latlng.lat, latlng.lng, editor.speedKmH);
            return snap.ok ? { lat: snap.lat, lon: snap.lon } : null;
        };
        let snapMarker = null;
        const setHostHover = (hover) => {
            for (const option of hostOptions) {
                option.setStyle(hover
                    ? { opacity: 0.9, weight: 4, dashArray: '8 5' }
                    : { opacity: 0.22, weight: 3, dashArray: '5 5' });
                const el = option.getElement && option.getElement();
                if (el) el.classList.toggle('te-host-line-hover', hover);
            }
        };
        const showHostSnap = (latlng) => {
            const snap = snapOnHost(latlng);
            if (!snap) return;
            if (!snapMarker) {
                snapMarker = L.circleMarker([snap.lat, snap.lon], {
                    pane, radius: 5, color: '#198754', weight: 3, fillColor: '#ffffff', fillOpacity: 1,
                    interactive: false, className: 'te-connection-preview'
                }).addTo(layer);
            } else snapMarker.setLatLng([snap.lat, snap.lon]);
        };
        const clearHostHover = () => {
            setHostHover(false);
            if (snapMarker) { layer.removeLayer(snapMarker); snapMarker = null; }
        };
        for (const option of hostOptions) {
            option.on('mouseover', (ev) => {
                setHostHover(true);
                showHostSnap(ev.latlng);
            });
            option.on('mousemove', (ev) => showHostSnap(ev.latlng));
            option.on('mouseout', clearHostHover);
            option.on('click', (ev) => {
                if (!editor) return;
                L.DomEvent.stopPropagation(ev);
                const snap = snapOnHost(ev.latlng);
                if (!snap) return;
                handleGeometryEditorMapClick(L.latLng(snap.lat, snap.lon));
            });
        }
    }

    if (editor.nodes.length >= 2) {
        if (geometry.ok && geometry.polyline.length >= 2) {
            const trackPolylines = lineTrackPolylines({ doubleTrack: editor.doubleTrack }, geometry);
            if (editor.doubleTrack) {
                L.polyline(geometry.polyline, {
                    pane, color, weight: 1, opacity: 0.35, dashArray: '2 5', interactive: false
                }).addTo(layer);
            }
            const connectorLine = editorConnectorLine();
            for (const loop of lineEndConnectorPolylines(connectorLine, geometry)) {
                L.polyline(loop.points, {
                    pane, color, weight: connectorTool ? 4 : 3, opacity: 0.9, interactive: false
                }).addTo(layer);
                if (!keepMarkers && connectorTool) {
                    const hit = L.polyline(loop.points, {
                        pane, color: '#000', weight: 16, opacity: 0.001,
                        interactive: true, bubblingMouseEvents: false
                    }).addTo(layer);
                    hit.on('click', (ev) => {
                        if (!editor) return;
                        L.DomEvent.stopPropagation(ev);
                        toggleLoop(loop.end, false);
                        setStatusText(t(loop.end === 'start' ? 'ui.geom.loopStartOff' : 'ui.geom.loopEndOff'), '#2b8a3e');
                    });
                    if (hit.bindTooltip) hit.bindTooltip(t(loop.end === 'start' ? 'ui.geom.loopStartOffTooltip' : 'ui.geom.loopEndOffTooltip'), { sticky: true });
                }
            }
            for (const crossover of lineCrossoverPolylines(connectorLine, geometry)) {
                L.polyline(crossover.points, {
                    pane, color, weight: connectorTool ? 4 : 3, opacity: 0.9, interactive: false
                }).addTo(layer);
                if (!keepMarkers && connectorTool) {
                    const hit = L.polyline(crossover.points, {
                        pane, color: '#000', weight: 16, opacity: 0.001,
                        interactive: true, bubblingMouseEvents: false
                    }).addTo(layer);
                    hit.on('click', (ev) => {
                        if (!editor) return;
                        L.DomEvent.stopPropagation(ev);
                        const items = cleanCrossoverList(editor.crossovers);
                        const i = items.findIndex(c => c.chainageM === crossover.chainageM && c.lengthM === crossover.lengthM);
                        if (i >= 0) {
                            const removed = items.splice(i, 1)[0];
                            editor.crossovers = items;
                            syncCrossoverControls();
                            refreshPreview();
                            setStatusText(t('ui.geom.crossoverRemoved', { chainage: Math.round(removed.chainageM) }), '#2b8a3e');
                        }
                    });
                    if (hit.bindTooltip) hit.bindTooltip(t('ui.geom.crossoverClickRemove'), { sticky: true });
                }
            }
            for (const pts of trackPolylines) {
                L.polyline(pts, {
                    pane, color, weight: 3, opacity: 0.9, interactive: false
                }).addTo(layer);
                if (!keepMarkers && (pointTool || connectorTool)) {
                    const hit = L.polyline(pts, {
                        pane, color: '#000', weight: 16, opacity: 0.001,
                        interactive: true, bubblingMouseEvents: false
                    }).addTo(layer);
                    hit.on('click', (ev) => {
                        if (!editor) return;
                        L.DomEvent.stopPropagation(ev);
                        if (isConnectorToolActive()) {
                            handleGeometryEditorMapClick(ev.latlng);
                            return;
                        }
                        if (isNearFirstPoint(ev.latlng)) {
                            handleGeometryEditorMapClick(ev.latlng);
                            return;
                        }
                        addPointOnLine(ev.latlng);
                    });
                    if (hit.bindTooltip) hit.bindTooltip(isConnectorToolActive() ? t('ui.geom.crossoverClickAdd') : t('ui.geom.clickToAddPoint'), { sticky: true });
                }
            }
        } else {
            const skeleton = editor.nodes
                .filter(n => Number.isFinite(Number(n.lat)) && Number.isFinite(Number(n.lon)))
                .map(n => [Number(n.lat), Number(n.lon)]);
            if (skeleton.length >= 2) {
                L.polyline(skeleton, {
                    pane, color: keepMarkers ? '#c92a2a' : color,
                    weight: 3, opacity: 0.8, dashArray: '6 5', interactive: false
                }).addTo(layer);
            }
        }
    }
    for (const pair of attachedStopConnectorSegments(geometry)) {
        L.polyline(pair, {
            pane, color: '#495057', weight: 1.5, opacity: 0.55,
            dashArray: '5 5', interactive: false, className: 'te-stop-connector'
        }).addTo(layer);
    }
    if (keepMarkers) return;
    if (vertexLayer) vertexLayer.clearLayers();
    nodeMarkers = [];
    connectorMarkers = [];
    editor.nodes.forEach((node, i) => {
        const lat = Number(node.lat), lon = Number(node.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const connection = otherLineConnectionAt(node);
        let label = '';
        if (connection) {
            label = connection.which === 'interior'
                ? t('ui.geom.connectsToShared', { line: connection.line.name })
                : t(connection.which === 'start' ? 'ui.geom.connectsToStart' : 'ui.geom.connectsToEnd', { line: connection.line.name });
        }
        const fill = editor.selectedNode === i ? '#ffc107' : '#dc3545';
        const border = connection ? '#198754' : '#fff';
        const icon = L.divIcon({
            className: 'te-corner-icon',
            html: `<span style="background:${fill}; border-color:${border};">${i + 1}</span>`,
            iconSize: [20, 20], iconAnchor: [10, 10]
        });
        // Point editing (select, drag, double-click remove) belongs to the "Add a point" tool.
        // In the stop tools the points stay visible as a reference but let map clicks through.
        const canCloseLoop = pointTool && i === 0 && editor.nodes.length >= 2 && !isEditorLoopClosed();
        const marker = L.marker([lat, lon], {
            pane: VERTEX_PANE, icon, keyboard: false, interactive: pointTool, bubblingMouseEvents: false,
            draggable: pointTool, autoPan: true,
            title: canCloseLoop ? t('ui.geom.clickToCloseLoop') : ''
        }).addTo(vertexLayer);
        if (label && pointTool) marker.bindTooltip(`${i + 1} · ${esc(label)}`, { direction: 'right', offset: [10, 0] });
        if (pointTool) {
            if (canCloseLoop) {
                marker.on('mouseover', () => setPoint1Hover(true));
                marker.on('mouseout', () => setPoint1Hover(false));
            }
            marker.on('dragstart', () => { if (editor) beginNodeDrag(i); });
            marker.on('drag', (ev) => {
                if (!editor) return;
                moveNodeDrag(i, ev.target.getLatLng());
            });
            marker.on('dragend', (ev) => {
                if (!editor) return;
                endNodeDrag(i, ev.target.getLatLng());
            });
            marker.on('click', (ev) => {
                L.DomEvent.stopPropagation(ev);
                if (!editor || Date.now() < suppressVertexClickUntil) return;
                // A click on point 1 closes the loop. The marker covers the point, so this must
                // run here; a plain map click near point 1 never reaches the map handler.
                if (i === 0 && editor.nodes.length >= 2) {
                    lastVertexClick = { index: -1, time: 0 };
                    if (editor.nodes.length < 3) {
                        editor.selectedNode = 0;
                        editor.selectedSegment = null;
                        renderTables();
                        refreshPreview();
                        setStatusText(t('ui.geom.closeNeedsOneMore'), '#c92a2a');
                        return;
                    }
                    const first = editor.nodes[0];
                    const result = handleGeometryEditorMapClick(L.latLng(Number(first.lat), Number(first.lon)), { closeLoop: true });
                    if (result && result.rejected) {
                        const message = (document.getElementById('te_status') || {}).innerText || '';
                        editor.selectedNode = 0;
                        editor.selectedSegment = null;
                        renderTables();
                        refreshPreview();
                        if (message) setStatusText(message, '#c92a2a');
                    }
                    return;
                }
                const now = Date.now();
                if (lastVertexClick.index === i && now - lastVertexClick.time < 400) {
                    lastVertexClick = { index: -1, time: 0 };
                    suppressVertexClickUntil = Date.now() + 250;
                    removeNodeAt(i);
                    return;
                }
                lastVertexClick = { index: i, time: now };
                editor.selectedNode = i;
                editor.selectedSegment = null;
                renderTables();
                refreshPreview();
            });
            marker.on('dblclick', (ev) => L.DomEvent.stopPropagation(ev));
        }
        nodeMarkers[i] = marker;
    });
    // Connector handles appear in the Connectors tool: a diamond at each crossover centre and
    // a double-arrow badge at each end-loop nose. Only a double-track line has these handles.
    if (connectorTool && editor.doubleTrack === true && geometry.ok && Array.isArray(geometry.polyline) && geometry.polyline.length >= 2) {
        const canEditHandles = canEditRole(state.currentUserRole);
        const handleLine = editorConnectorLine();
        const rule = currentRule();
        const speed = editor.speedKmH;
        for (const end of ['start', 'end']) {
            const handle = lineEndLoopHandle(handleLine, end, rule, speed, geometry);
            if (!handle) continue;
            const title = t(end === 'start' ? 'ui.geom.loopStartHandleTitle' : 'ui.geom.loopEndHandleTitle');
            const icon = L.divIcon({
                className: `te-handle-icon te-loop-handle te-loop-${end}-handle`,
                html: '<span class="te-handle-glyph">⇄</span>',
                iconSize: [24, 24], iconAnchor: [12, 12]
            });
            const marker = L.marker([handle.lat, handle.lon], {
                pane: VERTEX_PANE, icon, keyboard: false, interactive: canEditHandles,
                bubblingMouseEvents: false, draggable: canEditHandles, autoPan: true, title
            }).addTo(vertexLayer);
            if (canEditHandles) {
                marker.bindTooltip(title, { direction: 'top', offset: [0, -12] });
                marker.on('dragstart', () => beginConnectorDrag('loop', end, marker));
                marker.on('drag', (ev) => moveConnectorDrag('loop', end, ev.target.getLatLng()));
                marker.on('dragend', (ev) => endConnectorDrag('loop', end, ev.target.getLatLng()));
                marker.on('click', (ev) => {
                    L.DomEvent.stopPropagation(ev);
                    const inp = document.getElementById(`te_loop_${end}_depth`);
                    if (inp) inp.focus();
                });
            }
            connectorMarkers.push({ kind: 'loop', end, marker });
        }
        const rawCrossovers = Array.isArray(editor.crossovers) ? editor.crossovers : [];
        rawCrossovers.forEach((raw, index) => {
            const handle = lineCrossoverHandle(handleLine, raw, rule, speed, geometry);
            if (!handle) return;
            const title = t('ui.geom.crossoverHandleTitle');
            const icon = L.divIcon({
                className: 'te-handle-icon te-crossover-handle',
                html: '<span class="te-handle-glyph"><b>×</b></span>',
                iconSize: [24, 24], iconAnchor: [12, 12]
            });
            const marker = L.marker([handle.lat, handle.lon], {
                pane: VERTEX_PANE, icon, keyboard: false, interactive: canEditHandles,
                bubblingMouseEvents: false, draggable: canEditHandles, autoPan: true, title
            }).addTo(vertexLayer);
            if (canEditHandles) {
                marker.bindTooltip(title, { direction: 'top', offset: [0, -12] });
                marker.on('dragstart', () => beginConnectorDrag('crossover', index, marker));
                marker.on('drag', (ev) => moveConnectorDrag('crossover', index, ev.target.getLatLng()));
                marker.on('dragend', (ev) => endConnectorDrag('crossover', index, ev.target.getLatLng()));
                marker.on('click', (ev) => {
                    L.DomEvent.stopPropagation(ev);
                    const inp = document.querySelector(`[data-cross-field="chainageM"][data-cross-index="${index}"]`);
                    if (inp) inp.focus();
                });
            }
            connectorMarkers.push({ kind: 'crossover', index, marker });
        });
    }
    if (point1HoverActive) setPoint1Hover(point1HoverActive);
}

function refreshPreview() {
    const modal = document.getElementById('trackEditorModal');
    if (!modal || !editor) return;
    const undoBtn = document.getElementById('te_undo');
    if (undoBtn) undoBtn.disabled = !Array.isArray(editor.undo) || !editor.undo.length;
    const geometry = geometryNow();
    renderMapPreview(geometry);
    const status = document.getElementById('te_status');
    const summary = document.getElementById('te_summary');
    const saveBtn = document.getElementById('te_save');
    const blueprintBtn = document.getElementById('te_save_blueprint');
    if (editor.nodes.length < 2) {
        if (status) {
            status.style.color = '#495057';
            status.innerText = editor.nodes.length === 1
                ? t('ui.geom.placeSecondPoint')
                : t('ui.geom.clickMapFirstPoint');
        }
    } else if (!geometry.ok) {
        if (status) {
            status.style.color = '#c92a2a';
            status.innerText = t('ui.geom.cannotBuildLine', { errors: geometry.errors.map(e => '• ' + e.message).join('\n') });
        }
    } else if (editor.mode === 'ferry') {
        if (status) {
            status.style.color = '#2b8a3e';
            status.innerText = t('ui.geom.blueprintOkFerry');
        }
    } else {
        if (status) {
            status.style.color = '#2b8a3e';
            status.innerText = t('ui.geom.blueprintOk');
        }
    }
    if (summary) {
        if (geometry.ok) {
            const cap = geometry.curveCapKmH != null ? t('ui.geom.curveCap', { speed: Math.round(geometry.curveCapKmH) }) : '';
            const first = editor.nodes[0], last = editor.nodes[editor.nodes.length - 1];
            const activeLoops = lineEndLoopsOf(editorConnectorLine());
            const connectorNames = ['start', 'end'].filter(end => activeLoops[end]).map(end => t(end === 'start' ? 'ui.geom.summaryLoopStart' : 'ui.geom.summaryLoopEnd'));
            const crossoverNames = editor.doubleTrack
                ? cleanCrossoverList(editor.crossovers).map(c => t('ui.geom.summaryCrossover', { chainage: Math.round(c.chainageM) }))
                : [];
            const extra = `${editor.doubleTrack ? ' · ' + t('ui.geom.summaryDoubleTrack') : ''}${connectorNames.length ? ' · ' + connectorNames.join(' + ') : ''}${crossoverNames.length ? ' · ' + crossoverNames.join(' + ') : ''}`;
            summary.innerText = t('ui.geom.summaryOk', { length: Math.round(geometry.lengthM), cap, points: editor.nodes.length, segments: editor.segments.length, span: Math.round(Math.abs(last.lat - first.lat) * METERS_PER_DEG_LAT) }) + extra;
        } else if (editor.nodes.length >= 2) {
            summary.innerText = t('ui.geom.summaryNoShape', { points: editor.nodes.length, segments: editor.segments.length });
        } else {
            summary.innerText = t('ui.geom.summaryPoints', { points: editor.nodes.length });
        }
    }
    if (saveBtn) saveBtn.disabled = !geometry.ok;
    if (blueprintBtn) blueprintBtn.disabled = !geometry.ok;
}

function renderNodeTable() {
    if (!editor) return;
    const host = document.getElementById('te_corner_table');
    if (!host) return;
    if (!editor.nodes.length) {
        host.innerHTML = `<div class="te-corner-box">
            <div class="te-section-title">${t('ui.geom.blueprintPoints', { count: 0 })}</div>
            <div class="hint small" style="padding:8px;">${t('ui.geom.noPointsHint')}</div>
        </div>`;
        return;
    }
    const loopClosed = isEditorLoopClosed();
    const canEdit = canEditRole(state.currentUserRole);
    const rows = editor.nodes.map((node, i) => {
        const isEnd = i === 0 || (!loopClosed && i === editor.nodes.length - 1);
        const connectionHost = node.connection ? findTrackLine(node.connection.lineId) : null;
        const connectionRule = node.connection
            ? connectionSideRule(editor.doubleTrack === true, !!(connectionHost && connectionHost.doubleTrack === true))
            : 'none';
        let note = '';
        if (connectionHost) note = t('ui.geom.connectedTo', { line: connectionHost.name });
        let connectionCell = '<span class="hint small">—</span>';
        if (node.connection) {
            const bits = [];
            if (connectionHost && connectionRule === 'side') {
                const side = node.connection.side === 1 || node.connection.side === -1 ? node.connection.side : 0;
                bits.push(`<select data-te-conn-side="${i}" aria-label="${esc(t('ui.geom.connectionSide'))}"${canEdit ? '' : ' disabled'}>`
                    + (side === 0 ? `<option value="0" selected disabled>${esc(t('ui.geom.connectionNoSide'))}</option>` : '')
                    + `<option value="1"${side === 1 ? ' selected' : ''}>${esc(t('ui.geom.connectionRightTrack'))}</option>`
                    + `<option value="-1"${side === -1 ? ' selected' : ''}>${esc(t('ui.geom.connectionLeftTrack'))}</option>`
                    + '</select>');
            } else if (connectionHost && connectionRule === 'axis') {
                bits.push(`<span title="${esc(t('ui.geom.joinedAxisToAxisTitle'))}">${esc(t('ui.geom.joinedAxisToAxis'))}</span>`);
            }
            bits.push(`<button type="button" class="cancel-btn" data-te-conn-disconnect="${i}" style="padding:2px 7px;"${canEdit ? '' : ' disabled'}>${esc(t('ui.geom.disconnectNode'))}</button>`);
            connectionCell = `<div style="display:flex; flex-direction:column; gap:3px; align-items:flex-start;">${bits.join('')}</div>`;
        }
        return `<tr class="${editor.selectedNode === i ? 'selected' : ''}">
            <td style="font-weight:bold; white-space:nowrap;">${i + 1}${isEnd ? ` <span class="hint small">${t('ui.geom.endTag')}</span>` : ''}${note ? `<div class="hint small">${esc(note)}</div>` : ''}</td>
            <td><input type="number" data-te-lat="${i}" step="0.0001" value="${Number(node.lat).toFixed(5)}"></td>
            <td><input type="number" data-te-lon="${i}" step="0.0001" value="${Number(node.lon).toFixed(5)}"></td>
            <td>${connectionCell}</td>
            <td><button type="button" class="cancel-btn" data-te-remove="${i}" style="padding:2px 7px;">${t('ui.geom.removePoint')}</button></td>
        </tr>`;
    }).join('');
    host.innerHTML = `<div class="te-corner-box">
        <div class="te-section-title">${t('ui.geom.blueprintPoints', { count: editor.nodes.length })}</div>
        <div class="te-corner-scroll"><table class="te-corner-table">
            <thead><tr><th>#</th><th>${t('ui.geom.latitude')}</th><th>${t('ui.geom.longitude')}</th><th>${t('ui.geom.connectionHeader')}</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderSegmentTable() {
    if (!editor) return;
    const host = document.getElementById('te_segment_table');
    if (!host) return;
    if (!editor.segments.length) {
        host.innerHTML = '';
        return;
    }
    const minRadius = editor.rules ? Math.max(1, Number(editor.rules.minRadiusM) || 1) : 1;
    const loopClosed = isEditorLoopClosed();
    const rows = editor.segments.map((seg, i) => {
        const isCurve = seg.kind === 'curve';
        const toLabel = loopClosed && i === editor.segments.length - 1 ? 1 : i + 2;
        const radius = isCurve
            ? `<input type="number" data-te-seg-radius="${i}" min="${minRadius}" step="1" value="${esc(Number(seg.radiusM).toFixed(1))}" title="${t('ui.geom.radiusTitle')}">`
            : '<span class="hint small">—</span>';
        const turn = isCurve
            ? `<select data-te-seg-turn="${i}">
                <option value="left"${seg.turn !== 'right' ? ' selected' : ''}>${t('ui.geom.turnLeftOption')}</option>
                <option value="right"${seg.turn === 'right' ? ' selected' : ''}>${t('ui.geom.turnRightOption')}</option>
              </select>`
            : '<span class="hint small">—</span>';
        return `<tr class="${editor.selectedSegment === i ? 'selected' : ''}">
            <td style="font-weight:bold;">${i + 1}</td>
            <td>${i + 1} → ${toLabel}</td>
            <td><select data-te-seg-kind="${i}">
                <option value="straight"${!isCurve ? ' selected' : ''}>${t('ui.geom.kindStraight')}</option>
                <option value="curve"${isCurve ? ' selected' : ''}>${t('ui.geom.kindCurve')}</option>
            </select></td>
            <td>${turn}</td>
            <td>${radius}</td>
        </tr>`;
    }).join('');
    host.innerHTML = `<div class="te-corner-box">
        <div class="te-section-title">${t('ui.geom.segmentsTitle', { count: editor.segments.length })}</div>
        <div class="te-corner-scroll"><table class="te-corner-table te-segment-table">
            <colgroup><col style="width:24px;"><col style="width:50px;"><col><col style="width:78px;"><col style="width:90px;"></colgroup>
            <thead><tr><th>#</th><th>${t('ui.geom.points')}</th><th>${t('ui.geom.type')}</th><th>${t('ui.geom.turn')}</th><th>${t('ui.geom.radiusM')}</th></tr></thead>
            <tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderTables() {
    renderNodeTable();
    renderSegmentTable();
}

function renderRules() {
    if (!editor) return;
    const host = document.getElementById('te_rules');
    if (!host) return;
    const open = editor.rulesOpen ? ' open' : '';
    if (!RULE_MODES.includes(editor.mode)) {
        host.innerHTML = `<details class="te-rules-details"${open}>
            <summary>${t('ui.geom.curveRulesNone', { mode: modeLabel(editor.mode) })}</summary>
            <div class="te-rules-body"><div class="hint small">${t('ui.geom.ferrySchematic')}</div></div>
        </details>`;
        return;
    }
    const rule = editor.rules;
    const rows = (rule.speedByRadius || []).map((row, i) => `
        <tr>
            <td style="padding:2px 4px;"><input type="number" data-rule-radius="${i}" min="1" step="1" value="${esc(row.radiusM)}" style="width:80px;">${t('ui.geom.unitM')}</td>
            <td style="padding:2px 4px;"><input type="number" data-rule-speed="${i}" min="1" step="1" value="${esc(row.speedKmH)}" style="width:80px;">${t('ui.geom.unitKmh')}</td>
            <td style="padding:2px 4px;"><button type="button" class="cancel-btn" data-rule-remove="${i}" style="padding:2px 7px;">${t('ui.geom.removeRule')}</button></td>
        </tr>`).join('');
    host.innerHTML = `<details class="te-rules-details"${open}>
        <summary>${t('ui.geom.curveRulesFor', { mode: modeLabel(editor.mode) })}</summary>
        <div class="te-rules-body">
            <div style="display:flex; gap:14px; flex-wrap:wrap; margin-bottom:6px;">
                <label>${t('ui.geom.minRadius')} <input type="number" id="te_rule_min" min="1" step="1" value="${esc(rule.minRadiusM)}" style="width:80px;">${t('ui.geom.unitM')}</label>
                <label>${t('ui.geom.transitionTime')} <input type="number" id="te_rule_transition" min="0" step="0.5" value="${esc(rule.transitionSeconds)}" style="width:70px;">${t('ui.geom.unitS')}</label>
            </div>
            <table style="border-collapse:collapse;"><thead><tr style="text-align:left; color:#6c757d;"><th>${t('ui.geom.radiusAtOrBelow')}</th><th>${t('ui.geom.maxSpeedArc')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>
            <button type="button" class="cancel-btn" id="te_rule_add" style="margin-top:5px; padding:2px 8px;">${t('ui.geom.addSpeedRow')}</button>
            <div class="hint small" style="margin-top:4px;">${t('ui.geom.speedRowHint')}</div>
        </div>
    </details>`;
}

function wireModal() {
    const modal = document.getElementById('trackEditorModal');
    if (!modal || modal.dataset.wired === '1') return;
    modal.dataset.wired = '1';

    modal.addEventListener('click', (ev) => {
        if (!editor) return;
        if (ev.target.id === 'te_cancel') { closeGeometryEditor(); return; }
        if (ev.target.id === 'te_delete_line') { deleteTrackEditorLine(); return; }
        if (ev.target.id === 'te_save') { saveTrackEditor(); return; }
        if (ev.target.id === 'te_save_blueprint') { saveTrackEditor({ blueprint: true }); return; }
        const toolBtn = ev.target.closest && ev.target.closest('[data-te-tool]');
        if (toolBtn && modal.contains(toolBtn)) {
            setEditorTool(toolBtn.getAttribute('data-te-tool'));
            return;
        }
        const disconnectBtn = ev.target.closest && ev.target.closest('[data-te-conn-disconnect]');
        if (disconnectBtn && modal.contains(disconnectBtn)) {
            if (!disconnectBtn.disabled) disconnectNodeConnection(Number(disconnectBtn.getAttribute('data-te-conn-disconnect')));
            return;
        }
        if (ev.target.id === 'te_remove_corner') {
            if (editor.nodes.length) removeNodeAt(editor.nodes.length - 1);
            return;
        }
        if (ev.target.id === 'te_undo') { undoLastEdit(); return; }
        if (ev.target.id === 'te_crossover_add') { addCrossover(); return; }
        if (ev.target.hasAttribute && ev.target.hasAttribute('data-cross-remove')) {
            const i = Number(ev.target.getAttribute('data-cross-remove'));
            if (editor && Array.isArray(editor.crossovers) && editor.crossovers[i]) {
                pushUndo(lineSnapshot());
                fieldUndo = null;
                editor.crossovers.splice(i, 1);
                syncCrossoverControls();
                refreshPreview();
            }
            return;
        }
        if (ev.target.id === 'te_rule_add') {
            if (!editor || !RULE_MODES.includes(editor.mode)) return;
            const rows = editor.rules.speedByRadius || [];
            const last = rows[rows.length - 1] || { radiusM: editor.rules.minRadiusM, speedKmH: 30 };
            pushUndo(lineSnapshot());
            fieldUndo = null;
            editor.rules.speedByRadius = rows.concat([{ radiusM: Number(last.radiusM) * 2, speedKmH: Number(last.speedKmH) + 10 }]);
            renderRules(); refreshPreview(); return;
        }
        const rmNode = ev.target.getAttribute && ev.target.getAttribute('data-te-remove');
        if (rmNode != null) {
            removeNodeAt(Number(rmNode)); return;
        }
        const rmRule = ev.target.getAttribute && ev.target.getAttribute('data-rule-remove');
        if (rmRule != null) {
            pushUndo(lineSnapshot());
            fieldUndo = null;
            editor.rules.speedByRadius.splice(Number(rmRule), 1);
            renderRules(); refreshPreview(); return;
        }
    });

    modal.addEventListener('toggle', (ev) => {
        if (!editor) return;
        const t = ev.target;
        if (t && t.classList && t.classList.contains('te-rules-details')) editor.rulesOpen = !!t.open;
    }, true);

    // A typed field closes its Undo step when the value commits or the field loses focus.
    modal.addEventListener('focusout', () => { fieldUndo = null; });

    modal.addEventListener('change', (ev) => {
        if (!editor) return;
        const t = ev.target;
        fieldUndo = null;
        if (t.hasAttribute && t.hasAttribute('data-te-conn-side')) {
            if (t.value === '1' || t.value === '-1') {
                changeNodeConnectionSide(Number(t.getAttribute('data-te-conn-side')), Number(t.value));
            }
            return;
        }
        if (t.id === 'te_mode') {
            if (t.value === editor.mode) return;
            if (!confirmDiscardDraft()) { t.value = editor.mode; return; }
            loadEditor({ mode: t.value, existing: null });
            return;
        }
        if (t.id === 'te_double') { setDoubleTrack(!!t.checked); return; }
        if (t.id === 'te_loop_start' || t.id === 'te_loop_end') { toggleLoop(t.id === 'te_loop_start' ? 'start' : 'end', !!t.checked); return; }
        if (t.id === 'te_line') {
            const currentValue = editor.lineId || '__new__';
            if (t.value === currentValue) return;
            if (!confirmDiscardDraft()) { t.value = currentValue; return; }
            const id = t.value;
            const existing = id && id !== '__new__'
                ? (Array.isArray(state.trackLines) ? state.trackLines : []).find(l => l && l.id === id)
                : null;
            loadEditor({ mode: existing ? existing.mode : editor.mode, existing });
            return;
        }
        if (t.hasAttribute && t.hasAttribute('data-te-seg-kind')) {
            const i = Number(t.getAttribute('data-te-seg-kind'));
            changeSegmentKind(i, t.value);
            return;
        }
        if (t.hasAttribute && t.hasAttribute('data-te-seg-turn')) {
            const i = Number(t.getAttribute('data-te-seg-turn'));
            changeSegmentTurn(i, t.value);
            return;
        }
        if (t.hasAttribute && t.hasAttribute('data-te-seg-radius')) {
            const i = Number(t.getAttribute('data-te-seg-radius'));
            changeSegmentRadius(i, t.value);
            return;
        }
        if (t.hasAttribute && t.hasAttribute('data-te-lat')) {
            const i = Number(t.getAttribute('data-te-lat'));
            const node = editor.nodes[i];
            if (node) commitNodeCoordinates(i, Number(t.value), node.lon);
            return;
        }
        if (t.hasAttribute && t.hasAttribute('data-te-lon')) {
            const i = Number(t.getAttribute('data-te-lon'));
            const node = editor.nodes[i];
            if (node) commitNodeCoordinates(i, node.lat, Number(t.value));
        }
    });

    modal.addEventListener('input', (ev) => {
        if (!editor) return;
        const t = ev.target;
        if (t.id === 'te_name') { pushFieldUndo('name'); editor.name = t.value; return; }
        if (t.id === 'te_double') { setDoubleTrack(!!t.checked); return; }
        if (t.hasAttribute && t.hasAttribute('data-cross-field')) {
            changeCrossoverField(Number(t.getAttribute('data-cross-index')), t.getAttribute('data-cross-field'), t.value);
            return;
        }
        if (/^te_loop_(start|end)_(depth|flare|offset)$/.test(t.id || '')) {
            const parts = t.id.split('_');
            const field = parts[3] === 'depth' ? 'depthM' : parts[3] === 'flare' ? 'flareM' : 'offsetM';
            changeLoopField(parts[2], field, t.value);
            return;
        }
        if (t.id === 'te_speed') {
            pushFieldUndo('speed');
            editor.speedKmH = Number(t.value) > 0 ? Number(t.value) : 20;
            refreshPreview(); return;
        }
        if (t.id === 'te_rule_min') {
            pushFieldUndo('rule:min');
            editor.rules.minRadiusM = Number(t.value);
            refreshPreview(); return;
        }
        if (t.id === 'te_rule_transition') {
            pushFieldUndo('rule:transition');
            editor.rules.transitionSeconds = Number(t.value);
            refreshPreview(); return;
        }
        if (t.hasAttribute('data-rule-radius')) {
            const i = Number(t.getAttribute('data-rule-radius'));
            if (editor.rules && editor.rules.speedByRadius[i]) {
                pushFieldUndo(`rule:radius:${i}`);
                editor.rules.speedByRadius[i].radiusM = Number(t.value);
                refreshPreview();
            }
            return;
        }
        if (t.hasAttribute('data-rule-speed')) {
            const i = Number(t.getAttribute('data-rule-speed'));
            if (editor.rules && editor.rules.speedByRadius[i]) {
                pushFieldUndo(`rule:speed:${i}`);
                editor.rules.speedByRadius[i].speedKmH = Number(t.value);
                refreshPreview();
            }
        }
    });
}

function defaultEditorLineName(mode) {
    const existing = Array.isArray(state.trackLines) ? state.trackLines : [];
    for (let n = 1; n < 10000; n++) {
        const name = t('ui.geom.defaultLineName', { mode: modeLabel(mode), number: n });
        if (!existing.some(l => l && l.name === name)) return name;
    }
    return t('ui.geom.defaultLineName', { mode: modeLabel(mode), number: 1 });
}

function fillEditorModeSelect(select, selected) {
    if (!select) return;
    select.innerHTML = '';
    for (const mode of TRACK_MODES) {
        const opt = document.createElement('option');
        opt.value = mode;
        opt.innerText = modeLabel(mode);
        if (mode === selected) opt.selected = true;
        select.appendChild(opt);
    }
    select.value = selected;
}

function fillEditorLineSelect(select, mode, selectedLineId) {
    if (!select) return;
    select.innerHTML = '';
    const lines = linesForMode(mode);
    const optNew = document.createElement('option');
    optNew.value = '__new__';
    optNew.innerText = t('ui.geom.newLine');
    select.appendChild(optNew);
    for (const line of lines) {
        const opt = document.createElement('option');
        opt.value = line.id;
        opt.innerText = t('ui.geom.lineOption', { name: line.name, points: (line.nodes || []).length, segments: (line.segments || []).length });
        if (line.id === selectedLineId) opt.selected = true;
        select.appendChild(opt);
    }
    select.value = selectedLineId && lines.some(l => l.id === selectedLineId) ? selectedLineId : '__new__';
}

function loadEditor({ mode, existing }) {
    if (dragFrame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dragFrame);
    dragFrame = null;
    dragState = null;
    if (connectorDragFrame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(connectorDragFrame);
    connectorDragFrame = null;
    connectorDragState = null;
    setPoint1Hover(false);
    lastVertexClick = { index: -1, time: 0 };
    const wanted = normalizeMode(mode);
    const ruleModes = RULE_MODES.includes(wanted);
    let nodes = existing && Array.isArray(existing.nodes) ? clone(existing.nodes) : [];
    let segments = existing && Array.isArray(existing.segments) ? clone(existing.segments) : [];
    if (existing && nodes.length) {
        const aligned = alignLoadedConnections(nodes, segments, existing.id, wanted, existing.doubleTrack === true);
        nodes = aligned.nodes;
        segments = aligned.segments;
    }
    editor = {
        mode: wanted,
        lineId: existing ? existing.id : null,
        name: existing ? existing.name : defaultEditorLineName(wanted),
        nodes,
        segments,
        rules: ruleFor(wanted),
        speedKmH: defaultSpeed(wanted),
        doubleTrack: existing ? existing.doubleTrack === true : false,
        endLoops: existing ? {
            start: cleanEndLoopConfig(existing.endLoops && existing.endLoops.start),
            end: cleanEndLoopConfig(existing.endLoops && existing.endLoops.end)
        } : { start: null, end: null },
        crossovers: existing ? cleanCrossoverList(existing.crossovers) : [],
        stops: existing ? normalizeLineStops(existing.stops) : [],
        selectedNode: null,
        selectedSegment: null,
        tool: 'point',
        rulesOpen: false,
        baseline: '',
        undo: []
    };
    if (!ruleModes) editor.rules = null;
    document.getElementById('te_title').innerText = existing ? t('ui.track.editTitle') : t('ui.track.createTitle');
    document.getElementById('te_mode_label').innerText = ruleModes
        ? t('ui.geom.modeRule', { mode: modeLabel(wanted) })
        : t('ui.geom.modeSchematic', { mode: modeLabel(wanted) });
    fillEditorModeSelect(document.getElementById('te_mode'), wanted);
    fillEditorLineSelect(document.getElementById('te_line'), wanted, existing ? existing.id : null);
    state._geometryEditorOpen = true;
    syncEditorStopIds();
    syncEditorToolToggle();
    document.getElementById('te_name').value = editor.name;
    document.getElementById('te_speed').value = editor.speedKmH;
    const doubleInput = document.getElementById('te_double');
    if (doubleInput) doubleInput.checked = editor.doubleTrack === true;
    syncDoubleTrackControls();
    syncDeleteLineButton();
    commitDraftBaseline();
    renderTables();
    renderRules();
    refreshPreview();
    refreshMapMarkers();
}

// Connectors tool click: toggle the nearest end loop, or add a crossover at the clicked chainage.
// It never adds a point.
function handleConnectorToolClick(latlng) {
    if (!editor.doubleTrack) {
        setStatusText(t('ui.geom.connectorNeedsDoubleTrack'), '#856404');
        return { action: 'connector', reason: 'not-double-track' };
    }
    const geometry = buildTrackGeometry({ nodes: editor.nodes, segments: editor.segments }, editor.rules, editor.speedKmH);
    if (!geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) {
        setStatusText(t('ui.geom.connectorNeedsShape'), '#c92a2a');
        return { action: 'connector', reason: 'no-shape' };
    }
    const clickPt = map.latLngToContainerPoint([Number(latlng.lat), Number(latlng.lng)]);
    const first = geometry.polyline[0];
    const last = geometry.polyline[geometry.polyline.length - 1];
    const firstPt = map.latLngToContainerPoint([first[0], first[1]]);
    const lastPt = map.latLngToContainerPoint([last[0], last[1]]);
    const dStart = Math.hypot(clickPt.x - firstPt.x, clickPt.y - firstPt.y);
    const dEnd = Math.hypot(clickPt.x - lastPt.x, clickPt.y - lastPt.y);
    const END_HIT_PX = 26;
    if (Math.min(dStart, dEnd) <= END_HIT_PX) {
        const end = dStart <= dEnd ? 'start' : 'end';
        const on = !(editor.endLoops && editor.endLoops[end]);
        if (!toggleLoop(end, on)) return { action: 'connector', reason: 'closed-line' };
        setStatusText(t(end === 'start'
            ? (on ? 'ui.geom.loopStartOn' : 'ui.geom.loopStartOff')
            : (on ? 'ui.geom.loopEndOn' : 'ui.geom.loopEndOff')), '#2b8a3e');
        return { action: 'connector', changed: 'loop', end, on };
    }
    const snap = projectStopOnLine(lineShape(), currentRule(), Number(latlng.lat), Number(latlng.lng), editor.speedKmH);
    const snapPt = snap.ok ? map.latLngToContainerPoint([snap.lat, snap.lon]) : null;
    if (!snap.ok || Math.hypot(clickPt.x - snapPt.x, clickPt.y - snapPt.y) > 18) {
        setStatusText(t('ui.geom.connectorOffLine'), '#856404');
        return { action: 'connector', reason: 'off-line' };
    }
    const chainageM = Math.round(snap.chainageM);
    const available = 2 * Math.min(chainageM, geometry.lengthM - chainageM);
    const lengthM = Math.min(DOUBLE_TRACK_CROSSOVER_LENGTH_M, Math.floor(available));
    if (!(lengthM >= 2)) {
        setStatusText(t('ui.geom.crossoverClickFarther'), '#856404');
        return { action: 'connector', reason: 'too-close-to-end' };
    }
    const items = cleanCrossoverList(editor.crossovers);
    if (items.some(c => Math.abs(c.chainageM - chainageM) <= c.lengthM / 2)) {
        setStatusText(t('ui.geom.crossoverOverlap'), '#856404');
        return { action: 'connector', reason: 'overlap' };
    }
    pushUndo(lineSnapshot());
    fieldUndo = null;
    editor.crossovers = cleanCrossoverList(items.concat([{ chainageM, lengthM }]));
    syncCrossoverControls();
    refreshPreview();
    setStatusText(t('ui.geom.crossoverAdded', { chainage: chainageM }), '#2b8a3e');
    return { action: 'connector', changed: 'crossover', chainageM, lengthM };
}

// The map calls this on every click while the geometry editor is open. "Add a point" adds the
// next point (a click along the current heading extends a straight, any other click adds a
// tangent curve through the clicked point). "Add a stop" places an orphan stop of the editor's
// mode. "Move a stop" does nothing on click; stops can only be dragged in that tool.
// "Connectors" turns end loops on or off and adds or removes crossovers.
export function handleGeometryEditorMapClick(latlng, options = {}) {
    if (!editor || !latlng) return null;
    if (editor.tool === 'move') return { action: 'move' };
    if (editor.tool === 'stop') {
        // The stop stays at the click point and attaches to the active line at the straight
        // angle of the nearest point on that line. No line shape yet means no attachment.
        let attach = null;
        const geometry = geometryNow();
        if (geometry.ok) {
            const clickLat = Number(latlng.lat), clickLon = Number(latlng.lng != null ? latlng.lng : latlng.lon);
            const snap = projectStopOnLine(lineShape(), currentRule(), clickLat, clickLon, editor.speedKmH, geometry);
            if (snap.ok) attach = { chainageM: snap.chainageM };
        }
        return { action: 'stop', mode: editor.mode, attach };
    }
    if (editor.tool === 'connectors') return handleConnectorToolClick(latlng);
    let lat = Number(latlng.lat), lon = Number(latlng.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { action: 'corner' };

    // A marker or near click on point 1 closes the loop at point 1 without line snap. The
    // closing segment runs from the last point back to point 1, so no duplicate point is added.
    const forcedClose = options.closeLoop === true && editor.nodes.length >= 2;
    let closesLoop = false;
    if (forcedClose || isNearFirstPoint(L.latLng(lat, lon))) {
        const first = editor.nodes[0];
        lat = Number(first.lat); lon = Number(first.lon);
        closesLoop = true;
    }
    if (isEditorLoopClosed()) {
        setStatusText(t('ui.geom.loopAlreadyClosed'), '#856404');
        return { action: closesLoop ? 'close-loop' : 'corner', alreadyClosed: true };
    }
    const snapped = (forcedClose || closesLoop) ? null : findLineSnap(lat, lon);
    const connection = snapped ? snapped.connection : null;
    if (snapped) { lat = snapped.lat; lon = snapped.lon; }

    if (closesLoop && editor.nodes.length < 3) {
        editor.selectedNode = 0;
        editor.selectedSegment = null;
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.closeNeedsOneMore'), '#c92a2a');
        return { action: 'corner', rejected: 'close-needs-point' };
    }

    const lastNode = editor.nodes[editor.nodes.length - 1];
    if (lastNode && Math.abs(Number(lastNode.lat) - lat) < 1e-7 && Math.abs(Number(lastNode.lon) - lon) < 1e-7) {
        renderTables();
        refreshPreview();
        return { action: 'corner', snappedTo: snapped ? snapped.line.name : null };
    }

    if (editor.nodes.length === 0) {
        pushUndo(lineSnapshot());
        editor.nodes.push({ id: newTrackNodeId(), lat, lon, ...(connection ? { connection } : {}) });
        if (connection) editor.nodes[0].connection = connection;
        editor.selectedNode = 0;
        editor.selectedSegment = null;
        renderTables();
        refreshPreview();
        return { action: 'corner', snappedTo: snapped ? snapped.line.name : null };
    }

    if (editor.nodes.length === 1) {
        const geometry = buildTrackGeometry({
            nodes: editor.nodes.concat([{ id: 'new', lat, lon }]),
            segments: [{ id: 'new', kind: 'straight', from: editor.nodes[0].id, to: 'new' }]
        }, currentRule(), editor.speedKmH);
        if (!geometry.ok) {
            const reason = geometry.errors.map(e => e.message).join(' ');
            setStatusText(t('ui.geom.pointNotPlaced', { reason }), '#c92a2a');
            return { action: 'corner', snappedTo: snapped ? snapped.line.name : null, rejected: 'bad-segment' };
        }
        const node = { id: newTrackNodeId(), lat, lon };
        if (connection) node.connection = connection;
        pushUndo(lineSnapshot());
        editor.nodes.push(node);
        editor.segments.push({ id: newTrackSegmentId(), kind: 'straight', from: editor.nodes[0].id, to: node.id });
        editor.selectedNode = 1;
        editor.selectedSegment = 0;
        renderTables();
        refreshPreview();
        return { action: 'corner', snappedTo: snapped ? snapped.line.name : null };
    }

    const geometry = geometryNow();
    if (!geometry.ok) {
        setStatusText(t('ui.geom.pointNotPlacedNoShape'), '#c92a2a');
        return { action: 'corner', snappedTo: snapped ? snapped.line.name : null, rejected: 'line-invalid' };
    }
    const lastInfo = geometry.segments[geometry.segments.length - 1];
    const endHeading = lastInfo.endHeadingRad;
    const h = { x: Math.cos(endHeading), y: Math.sin(endHeading) };
    const oldNodes = clone(editor.nodes);
    const proj = makeLocalProjection(oldNodes.concat([{ lat, lon }]));
    const A = proj.toM(lastNode.lat, lastNode.lon);
    const targetM = proj.toM(lat, lon);
    const d = { x: targetM.x - A.x, y: targetM.y - A.y };
    const along = d.x * h.x + d.y * h.y;
    const perp = d.x * h.y - d.y * h.x;
    const closeHint = t('ui.geom.closeHint');
    const rejectPlacement = (message, rejected) => {
        setStatusText(`${t(closesLoop ? 'ui.geom.cannotCloseLoop' : 'ui.geom.pointNotPlacedPrefix')}: ${message}`, '#c92a2a');
        return { action: 'corner', snappedTo: snapped ? snapped.line.name : null, rejected };
    };
    if (!(along > 0.2) && !(closesLoop && editor.mode === 'ferry')) {
        return rejectPlacement(closesLoop
            ? t('ui.geom.point1NotAhead')
            : t('ui.geom.placeNextAhead'), 'behind');
    }

    const rule = currentRule();
    const nextNodes = clone(editor.nodes);
    const nextSegments = clone(editor.segments);
    const proposedConnection = connection || null;
    const straightLine = perp * perp < Math.max(0.25, along * along * Math.tan((0.75 * Math.PI) / 180) ** 2);
    if (closesLoop) {
        const firstNode = editor.nodes[0];
        const segId = newTrackSegmentId();
        const buildWithClosing = (seg) => buildTrackGeometry({
            nodes: nextNodes, segments: nextSegments.concat([seg])
        }, rule, editor.speedKmH);
        let closingSeg = null;
        let built = null;
        if (editor.mode === 'ferry') {
            closingSeg = { id: segId, kind: 'straight', from: lastNode.id, to: firstNode.id };
            built = buildWithClosing(closingSeg);
        } else {
            // Prefer a straight closing segment when it joins smoothly; otherwise solve a curve
            // from the last heading to point 1.
            const straightSeg = { id: segId, kind: 'straight', from: lastNode.id, to: firstNode.id };
            const straightBuilt = buildWithClosing(straightSeg);
            if (straightLine && straightBuilt.ok) {
                closingSeg = straightSeg;
                built = straightBuilt;
            } else {
                const spiralM = defaultSpiralM(rule, editor.speedKmH);
                const solved = solveCurveRadiusForTangentPoint(A, endHeading, targetM, spiralM);
                if (!solved.ok) {
                    if (straightLine && straightBuilt.errors) {
                        return rejectPlacement(straightBuilt.errors.map(e => e.message).join(' '), 'build');
                    }
                    return rejectPlacement(`${solved.reason}. ${closeHint}`, 'curve-solve');
                }
                if (rule && Number(rule.minRadiusM) > 0 && solved.radiusM < Number(rule.minRadiusM) - 1e-9) {
                    return rejectPlacement(`${t('ui.geom.turnNeedsRadius', { radius: Math.round(solved.radiusM), min: Number(rule.minRadiusM) })} ${closeHint}`, 'min-radius');
                }
                const curveSeg = {
                    id: segId, kind: 'curve', from: lastNode.id, to: firstNode.id,
                    radiusM: solved.radiusM, turn: solved.turn, spiralM
                };
                const curveBuilt = buildWithClosing(curveSeg);
                if (!curveBuilt.ok) {
                    return rejectPlacement(curveBuilt.errors.map(e => e.message).join(' '), 'build');
                }
                closingSeg = curveSeg;
                built = curveBuilt;
            }
        }
        if (!closingSeg || !built || !built.ok) {
            return rejectPlacement(built ? built.errors.map(e => e.message).join(' ') : t('ui.geom.closingSegmentCannotBeBuilt'), 'build');
        }
        pushUndo(lineSnapshot());
        editor.segments = nextSegments.concat([closingSeg]);
        editor.selectedNode = 0;
        editor.selectedSegment = editor.segments.length - 1;
        renderTables();
        refreshPreview();
        setStatusText(t('ui.geom.loopClosed', { points: nextNodes.length, segments: editor.segments.length }), '#2b8a3e');
        return { action: 'close-loop', closed: true };
    }
    let newNodeLat = lat, newNodeLon = lon;
    if (editor.mode === 'ferry') {
        // Ferry is schematic: sharp corners are allowed, so a click simply adds a straight.
        const node = { id: newTrackNodeId(), lat, lon };
        if (proposedConnection) node.connection = proposedConnection;
        nextNodes.push(node);
        nextSegments.push({ id: newTrackSegmentId(), kind: 'straight', from: lastNode.id, to: node.id });
    } else if (straightLine && !snapped) {
        const projected = { x: A.x + h.x * along, y: A.y + h.y * along };
        const [pLat, pLon] = proj.toLatLon(projected);
        newNodeLat = pLat; newNodeLon = pLon;
        const node = { id: newTrackNodeId(), lat: newNodeLat, lon: newNodeLon };
        nextNodes.push(node);
        nextSegments.push({ id: newTrackSegmentId(), kind: 'straight', from: lastNode.id, to: node.id });
    } else {
        // A snapped click stays on the host point; a curve is solved through that exact point.
        const spiralM = defaultSpiralM(rule, editor.speedKmH);
        const solved = solveCurveRadiusForTangentPoint(A, endHeading, targetM, spiralM);
        if (!solved.ok) {
            if (straightLine && snapped) {
                // Very small turn onto a host point: treat it as a straight only when the joint is
                // within the builder's smooth tolerance.
                const node = { id: newTrackNodeId(), lat, lon };
                if (proposedConnection) node.connection = proposedConnection;
                nextNodes.push(node);
                nextSegments.push({ id: newTrackSegmentId(), kind: 'straight', from: lastNode.id, to: node.id });
            } else {
                return rejectPlacement(closesLoop
                    ? `${solved.reason}. ${closeHint}`
                    : `${solved.reason}. ${t('ui.geom.placePointFarther')}`, 'curve-solve');
            }
        } else {
            if (rule && Number(rule.minRadiusM) > 0 && solved.radiusM < Number(rule.minRadiusM) - 1e-9) {
                const radiusText = t('ui.geom.turnNeedsRadius', { radius: Math.round(solved.radiusM), min: Number(rule.minRadiusM) });
                return rejectPlacement(closesLoop
                    ? `${radiusText} ${closeHint}`
                    : `${radiusText} ${t('ui.geom.placePointFarther')}`, 'min-radius');
            }
            const node = { id: newTrackNodeId(), lat, lon };
            if (proposedConnection) node.connection = proposedConnection;
            nextNodes.push(node);
            nextSegments.push({
                id: newTrackSegmentId(), kind: 'curve', from: lastNode.id, to: node.id,
                radiusM: solved.radiusM, turn: solved.turn, spiralM
            });
        }
    }
    const built = buildTrackGeometry({ nodes: nextNodes, segments: nextSegments }, rule, editor.speedKmH);
    if (!built.ok) {
        return rejectPlacement(built.errors.map(e => e.message).join(' '), 'build');
    }
    pushUndo(lineSnapshot());
    editor.nodes = nextNodes;
    editor.segments = nextSegments;
    editor.selectedNode = editor.nodes.length - 1;
    editor.selectedSegment = editor.segments.length - 1;
    renderTables();
    refreshPreview();
    return { action: 'corner', snappedTo: snapped ? snapped.line.name : null };
}

// After Move a stop drags an attached stop, put its chainage back on the edited line so the
// straight connector and the route positions stay right.
window.refreshEditorStopAttachment = function(stopId) {
    if (!editor || !editor.lineId || !stopId) return;
    const line = findTrackLine(editor.lineId);
    const row = lineStopOf(line, stopId);
    const stop = state.stopDatabase && state.stopDatabase[stopId];
    if (!row || !stop) return;
    const mode = normalizeMode(line.mode);
    const rule = RULE_MODES.includes(mode) ? ruleFor(mode) : null;
    const snap = projectStopOnLine(line, rule, stop.lat, stop.lon, defaultSpeed(mode));
    if (snap.ok) row.chainageM = snap.chainageM;
    const editorRow = (Array.isArray(editor.stops) ? editor.stops : []).find(item => item && item.id === stopId);
    if (editorRow) editorRow.chainageM = row.chainageM;
    syncLineStopsIntoRoutes(line);
    refreshPreview();
};

// Called after the map creates a stop in the editor's Add stop tool. The stop is recorded as a
// child of the edited line at the chainage of its straight connector. A saved line updates at
// once; a new draft line takes the stops when Save line writes it.
export function registerEditorStop(stopId, attach) {
    if (!editor || !stopId) return { ok: false, reason: 'no editor' };
    const chainageM = Number(attach && attach.chainageM);
    if (!Number.isFinite(chainageM) || chainageM < 0) return { ok: false, reason: 'no attachment' };
    const rows = Array.isArray(editor.stops) ? editor.stops.slice() : [];
    const index = rows.findIndex(row => row && row.id === stopId);
    if (index >= 0) rows[index] = { id: stopId, chainageM };
    else rows.push({ id: stopId, chainageM });
    editor.stops = normalizeLineStops(rows);
    if (editor.lineId) {
        const line = findTrackLine(editor.lineId);
        if (line) {
            line.stops = editor.stops.map(row => ({ ...row }));
            syncLineStopsIntoRoutes(line);
        }
    }
    syncEditorStopIds();
    refreshPreview();
    return { ok: true, chainageM };
}

export function openGeometryEditor(options = {}) {
    const modal = ensureModal();
    wireModal();
    if (editor && !confirmDiscardDraft()) { modal.classList.add('show'); return false; }
    let preferred = null;
    if (options.mode && TRACK_MODES.includes(normalizeMode(options.mode))) {
        preferred = normalizeMode(options.mode);
    } else {
        const activeRoute = state.operators && state.operators[state.activeOperatorName]
            && state.operators[state.activeOperatorName].routes
            && state.operators[state.activeOperatorName].routes[state.activeRouteName];
        const activeMode = activeRoute ? normalizeMode(activeRoute.mode) : '';
        if (TRACK_MODES.includes(activeMode)) {
            preferred = activeMode;
        } else {
            const modes = new Set((Array.isArray(state.trackLines) ? state.trackLines : [])
                .map(line => line && normalizeMode(line.mode))
                .filter(mode => TRACK_MODES.includes(mode)));
            preferred = modes.size === 1 ? [...modes][0] : TRACK_MODES[0];
        }
    }
    loadEditor({ mode: preferred, existing: null });
    modal.classList.add('show');
    return true;
}

// Close the editor without saving, same as Cancel. The sidebar Geometry editor button calls
// this when the editor is already open, so a second click closes it instead of starting over.
export function closeGeometryEditor(options = {}) {
    if (!options.force && !confirmDiscardDraft()) return false;
    if (dragFrame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dragFrame);
    dragFrame = null;
    dragState = null;
    if (connectorDragFrame != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(connectorDragFrame);
    connectorDragFrame = null;
    connectorDragState = null;
    if (previewLayer) {
        map.removeLayer(previewLayer);
        previewLayer = null;
    }
    if (vertexLayer) {
        map.removeLayer(vertexLayer);
        vertexLayer = null;
    }
    nodeMarkers = [];
    connectorMarkers = [];
    map.closePopup();
    setPoint1Hover(false);
    document.getElementById('trackEditorModal')?.classList.remove('show');
    editor = null;
    state._geometryEditorOpen = false;
    state._geometryEditorMoveStops = false;
    state._geometryEditorStopIds = new Set();
    refreshMapMarkers();
    return true;
}

// A connection at a segment interior needs a named node on the host line too, so Route Settings
// can pick that node as a switch. Save inserts the missing node into the host line; a host node
// already within 0.5 m of the shared point needs no change.
function addHostJunctionNodes(activeLine) {
    const problems = [];
    const mode = normalizeMode(activeLine.mode);
    const hostRule = RULE_MODES.includes(mode) ? ruleFor(mode) : null;
    const hostSpeed = defaultSpeed(mode);
    for (const node of activeLine.nodes) {
        const connection = node && node.connection;
        if (!connection || !connection.lineId) continue;
        const host = findTrackLine(connection.lineId);
        if (!host || host.id === activeLine.id || normalizeMode(host.mode) !== mode) continue;
        const useAxis = activeLine.doubleTrack === true && host.doubleTrack === true;
        const snap = useAxis
            ? projectPointOnAxis(host, hostRule, node.lat, node.lon, hostSpeed)
            : projectStopOnLine(host, hostRule, node.lat, node.lon, hostSpeed);
        if (!snap.ok || snap.distanceM > 1) {
            problems.push(`• ${host.name || host.id}: ${t('ui.geom.connectionNotOnLine')}`);
            continue;
        }
        // The host node always sits on the host axis, so the host shape keeps its centreline.
        const axisSnap = useAxis ? snap : projectPointOnAxis(host, hostRule, node.lat, node.lon, hostSpeed);
        if (!axisSnap.ok) {
            problems.push(`• ${host.name || host.id}: ${t('ui.geom.connectionNotOnLine')}`);
            continue;
        }
        const mPerLon = METERS_PER_DEG_LAT * Math.max(0.01, Math.cos(Number(axisSnap.lat) * Math.PI / 180));
        const hasNode = (host.nodes || []).some(n =>
            Math.hypot((Number(n.lon) - Number(axisSnap.lon)) * mPerLon, (Number(n.lat) - Number(axisSnap.lat)) * METERS_PER_DEG_LAT) <= 0.5);
        if (hasNode) continue;
        const geometry = buildTrackGeometry({ nodes: host.nodes, segments: host.segments }, hostRule, hostSpeed);
        if (!geometry.ok) {
            problems.push(`• ${host.name || host.id}: ${geometry.errors.map(e => e.message).join(' ')}`);
            continue;
        }
        let segIndex = 0;
        for (const info of geometry.segments) {
            if (axisSnap.chainageM >= info.startChainageM - 1e-6 && axisSnap.chainageM <= info.endChainageM + 1e-6) {
                segIndex = info.index;
                break;
            }
        }
        const inserted = insertNodeOnLine({ nodes: host.nodes, segments: host.segments }, segIndex, axisSnap.lat, axisSnap.lon, hostRule, hostSpeed, { axisOnly: true });
        if (!inserted.ok) {
            problems.push(`• ${host.name || host.id}: ${inserted.reason}`);
            continue;
        }
        host.nodes = inserted.line.nodes;
        host.segments = inserted.line.segments;
    }
    return problems;
}

// The Firestore listener re-hydrates the workspace when another tab or user saves: state.trackLines
// is replaced and saveState refuses writes for that moment. Wait for it to settle BEFORE this save
// changes state, so an editor save is not refused after it already moved lines and stops.
async function waitForWorkspaceApplied(timeoutMs = 15000) {
    const started = Date.now();
    while (!state.isHydrated && !state.isWorkspaceApplied && Date.now() - started < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return state.isHydrated || state.isWorkspaceApplied;
}

async function saveTrackEditor(options = {}) {
    if (!editor) return { ok: false, reason: 'no editor open' };
    if (!state.isHydrated && !state.isWorkspaceApplied) {
        const ready = await waitForWorkspaceApplied();
        if (!ready) {
            setStatusText(t('ui.geom.saveNotSaved'), '#c92a2a');
            return { ok: false, reason: 'the workspace is still loading' };
        }
    }
    const asBlueprint = options.blueprint === true;
    const mode = editor.mode;
    const name = String(editor.name || '').trim() || defaultEditorLineName(mode);
    let cleanRule = null;
    if (RULE_MODES.includes(mode)) {
        const checked = validateCurveRule(mode, editor.rules);
        if (!checked.ok) {
            setStatusText(t('ui.geom.curveRulesInvalid', { reason: checked.reason }), '#c92a2a');
            return { ok: false, reason: checked.reason };
        }
        cleanRule = checked.rule;
    }
    const editorLoop = isLoopGeometry({ nodes: editor.nodes, segments: editor.segments });
    if (editor.nodes.length < 2 || (editor.segments.length !== editor.nodes.length - 1 && !editorLoop)) {
        setStatusText(t('ui.geom.lineNeedsPoints'), '#c92a2a');
        return { ok: false, reason: 'A line needs at least two points.' };
    }
    // A connected node takes its point from the other line's current geometry and stores the
    // connection reference, so the join survives save, reload and edits of the host line.
    const nodes = editor.nodes.map((node) => {
        let lat = Number(node.lat), lon = Number(node.lon);
        let connection = null;
        if (node.connection) {
            connection = cleanConnection(node.connection, editor.lineId, mode, editor.doubleTrack === true);
            if (connection) {
                const pt = connectionPoint(connection, null, editor.doubleTrack === true);
                if (pt) { lat = pt.lat; lon = pt.lon; }
                else connection = null;
            }
        }
        const clean = { id: node.id || newTrackNodeId(), lat, lon };
        if (connection) clean.connection = connection;
        return clean;
    });
    // Trust the editor's segment chain, but give missing ids a stable saved id.
    const segments = editor.segments.map((seg) => {
        if (seg.kind === 'straight') {
            return { id: seg.id || newTrackSegmentId(), kind: 'straight', from: seg.from, to: seg.to };
        }
        const out = {
            id: seg.id || newTrackSegmentId(), kind: 'curve', from: seg.from, to: seg.to,
            radiusM: Number(seg.radiusM), turn: seg.turn === 'right' ? 'right' : 'left',
            spiralM: Number.isFinite(Number(seg.spiralM)) ? Math.max(0, Number(seg.spiralM)) : 0
        };
        if (seg.startHeadingRad !== null && seg.startHeadingRad !== undefined && Number.isFinite(Number(seg.startHeadingRad))) {
            const profile = cleanCurveProfile(seg.profile);
            if (profile) {
                out.profile = profile;
                out.startHeadingRad = Number(seg.startHeadingRad);
            }
        }
        return out;
    });
    const geometry = buildTrackGeometry({ nodes, segments }, cleanRule, editor.speedKmH);
    if (!geometry.ok) {
        setStatusText(geometry.errors.map(e => '• ' + e.message).join('\n'), '#c92a2a');
        return { ok: false, reason: geometry.errors.map(e => e.message).join('; ') };
    }
    // The saved workspace normaliser must keep this exact shape. Refuse before overwriting a
    // saved line when the chain is malformed, such as duplicate node ids or a broken segment link.
    const savedEndLoops = cleanEditorEndLoops();
    const savedCrossovers = cleanEditorCrossovers();
    const savedStops = normalizeLineStops(editor.stops);
    const normalizedCandidate = normalizeTrackLines([{
        id: editor.lineId || 'draft', name, mode, nodes, segments,
        ...(asBlueprint ? { blueprint: true } : {}),
        ...(editor.doubleTrack ? { doubleTrack: true } : {}),
        ...(savedEndLoops ? { endLoops: savedEndLoops } : {}),
        ...(savedCrossovers.length ? { crossovers: savedCrossovers } : {}),
        ...(savedStops.length ? { stops: savedStops } : {})
    }]);
    if (normalizedCandidate.length !== 1
        || normalizedCandidate[0].nodes.length !== nodes.length
        || normalizedCandidate[0].segments.length !== segments.length) {
        setStatusText(t('ui.geom.saveRefusedShape'), '#c92a2a');
        return { ok: false, reason: 'the line shape is not valid geometry' };
    }
    if (!Array.isArray(state.trackLines)) state.trackLines = [];
    // Keep the saved shape so a host edit that breaks a connected line can be rolled back whole.
    const previousLines = clone(state.trackLines);
    const previousCurveRules = state.curveRules ? clone(state.curveRules) : state.curveRules;
    let line = editor.lineId ? state.trackLines.find(l => l && l.id === editor.lineId) : null;
    let previousLine = null;
    if (line) {
        previousLine = { id: line.id, name: line.name, mode: line.mode, nodes: clone(line.nodes), segments: clone(line.segments) };
        line.name = name;
        line.mode = mode;
        line.nodes = nodes;
        line.segments = segments;
        delete line.needsReview;
        if (asBlueprint) line.blueprint = true; else delete line.blueprint;
        if (editor.doubleTrack) line.doubleTrack = true; else delete line.doubleTrack;
        if (savedEndLoops) line.endLoops = savedEndLoops; else delete line.endLoops;
        if (savedCrossovers.length) line.crossovers = savedCrossovers; else delete line.crossovers;
        if (savedStops.length) line.stops = savedStops.map(row => ({ ...row })); else delete line.stops;
    } else {
        line = { id: newTrackLineId(), name, mode, nodes, segments };
        if (asBlueprint) line.blueprint = true;
        if (editor.doubleTrack) line.doubleTrack = true;
        if (savedEndLoops) line.endLoops = savedEndLoops;
        if (savedCrossovers.length) line.crossovers = savedCrossovers;
        if (savedStops.length) line.stops = savedStops.map(row => ({ ...row }));
        state.trackLines.push(line);
    }
    if (cleanRule) {
        state.curveRules = normalizeCurveRules({ ...state.curveRules, [mode]: cleanRule });
    }
    const sync = syncConnectedLines(line);
    const rejectSave = (reason, details) => {
        state.trackLines = previousLines;
        state.curveRules = previousCurveRules;
        setStatusText(reason + (details ? '\n' + details : ''), '#c92a2a');
        return { ok: false, reason };
    };
    if (sync.failed.length) {
        const details = sync.failed.map(f => `• ${f.name}: ${f.reason}`).join('\n');
        return rejectSave(t('ui.geom.saveRejectedHost'), details);
    }
    // A dependent line must still obey the curve rules after its connected point moves.
    const connectedProblems = validateDependentLines(line, state.trackLines, cleanRule, defaultSpeed(mode));
    if (connectedProblems.length) {
        const details = connectedProblems
            .map(p => `• ${p.name}: ${p.errors.map(e => e.message).join(' ')}`)
            .join('\n');
        return rejectSave(t('ui.geom.saveRejectedRules'), details);
    }
    const junctionProblems = addHostJunctionNodes(line);
    if (junctionProblems.length) {
        return rejectSave(t('ui.geom.saveRejectedConnection'), junctionProblems.join('\n'));
    }
    // A finished line must have no free ends. The line itself must loop back to its start, or
    // both ends must connect to other lines. The same rule applies to its connected network.
    // A blueprint line skips this check; routes can still use it.
    if (!asBlueprint && !editor.doubleTrack) {
        const closureProblems = lineClosureProblems(state.trackLines, [line.id]);
        if (closureProblems.length) {
            const details = closureProblems
                .map(p => `• ${p.name}: ${t('ui.geom.freeEnds', { ends: p.openEnds.map(e => t(e === 'start' ? 'ui.geom.pointStart' : 'ui.geom.pointEnd')).join(' ' + t('ui.stopsTableNoteB') + ' ') })}`)
                .join('\n');
            return rejectSave(t('ui.geom.saveRejectedClosure'), details);
        }
    }
    // A route that uses a line must keep a valid switch between every neighbouring pair.
    const switchProblemKeys = (lines) => {
        const keys = new Set();
        for (const opKey of Object.keys(state.operators || {})) {
            const routes = state.operators[opKey].routes || {};
            for (const routeKey of Object.keys(routes)) {
                for (const p of routeSwitchProblems(routes[routeKey], lines)) {
                    keys.add(`${opKey}|${routeKey}|${p.boundary}|${p.code}|${p.fromLineId}|${p.toLineId}`);
                }
            }
        }
        return keys;
    };
    const beforeSwitch = switchProblemKeys(previousLines);
    const newSwitchProblems = [];
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            for (const p of routeSwitchProblems(routes[routeKey], state.trackLines)) {
                const key = `${opKey}|${routeKey}|${p.boundary}|${p.code}|${p.fromLineId}|${p.toLineId}`;
                if (!beforeSwitch.has(key)) newSwitchProblems.push({ opKey, routeKey, ...p });
            }
        }
    }
    if (newSwitchProblems.length) {
        const details = newSwitchProblems
            .map(p => `• ${t('ui.geom.routeSwitchDetail', { route: p.routeKey, code: p.code.replace(/-/g, ' '), switch: p.boundary + 1 })}`)
            .join('\n');
        return rejectSave(t('ui.geom.saveRejectedSwitch'), details);
    }
    // The workspace normaliser must keep every saved line after this save, including the host and
    // connected lines this save changed. Refuse before stop positions move if a line would be lost.
    const normalizedAll = normalizeTrackLines(state.trackLines);
    const normalizedById = new Map(normalizedAll.map(item => [item.id, item]));
    const unstableLines = state.trackLines.filter(item => {
        const kept = item && normalizedById.get(item.id);
        if (!kept) return true;
        const itemNodes = Array.isArray(item.nodes) ? item.nodes : [];
        const itemSegments = Array.isArray(item.segments) ? item.segments : [];
        return kept.nodes.length !== itemNodes.length || kept.segments.length !== itemSegments.length;
    });
    if (unstableLines.length || normalizedAll.length !== state.trackLines.length) {
        const names = unstableLines.map(item => item && item.name ? item.name : t('ui.geom.aLine')).join(', ');
        return rejectSave(t('ui.geom.saveRejectedGeometry'), names);
    }
    const setRouteLineData = (route, sequence, positions) => {
        const cleanLines = sequence.map(item => ({ ...item }));
        const cleanPositions = normalizeRouteStopPositions(positions);
        if (cleanLines.length) route.lines = cleanLines; else delete route.lines;
        if (Object.keys(cleanPositions).length) route.stopPositions = cleanPositions; else delete route.stopPositions;
        delete route.lineId;
        delete route.stopChainage;
    };
    // Before the shape moves, record the chainage of any stop that sits on the OLD line but has
    // no stored position yet, so a shape change moves it with the line too.
    if (previousLine) {
        const oldRule = previousLine.mode === 'ferry' ? null : (previousCurveRules && previousCurveRules[previousLine.mode]) || null;
        for (const opKey of Object.keys(state.operators || {})) {
            const routes = state.operators[opKey].routes || {};
            for (const routeKey of Object.keys(routes)) {
                const route = routes[routeKey];
                const sequence = routeLineSequenceOf(route);
                if (!sequence.some(entry => entry.lineId === line.id)) continue;
                const positions = routeStopPositionsOf(route);
                let touched = false;
                for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
                    const id = ref && ref.id;
                    if (!id || positions[id]) continue;
                    const stop = state.stopDatabase[id];
                    if (!stop) continue;
                    const snap = projectStopOnLine(previousLine, oldRule, stop.lat, stop.lon, editor.speedKmH);
                    if (snap.ok && snap.distanceM <= 40) {
                        positions[id] = { lineId: line.id, chainageM: snap.chainageM };
                        touched = true;
                    }
                }
                if (touched || 'lineId' in route || 'stopChainage' in route) setRouteLineData(route, sequence, positions);
            }
        }
    }
    // A stop that was placed on this line keeps its chainage and moves with it when the shape changes.
    const moveStopsOnLine = (targetLine) => {
        let moved = 0;
        const targetMode = normalizeMode(targetLine.mode);
        const targetRule = RULE_MODES.includes(targetMode) ? ruleFor(targetMode) : null;
        const targetSpeed = defaultSpeed(targetMode);
        for (const opKey of Object.keys(state.operators || {})) {
            const routes = state.operators[opKey].routes || {};
            for (const routeKey of Object.keys(routes)) {
                const route = routes[routeKey];
                const sequence = routeLineSequenceOf(route);
                if (!sequence.some(entry => entry.lineId === targetLine.id)) continue;
                const positions = routeStopPositionsOf(route);
                for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
                    const id = ref && ref.id;
                    const position = id ? positions[id] : null;
                    if (!position || position.lineId !== targetLine.id) continue;
                    // An editor-attached stop keeps its own map position and straight connector.
                    if (lineStopOf(targetLine, id)) continue;
                    const stop = state.stopDatabase[id];
                    if (!stop) continue;
                    let side = 0;
                    if (targetLine.doubleTrack === true) {
                        const sideSnap = projectStopOnLine(targetLine, targetRule, stop.lat, stop.lon, targetSpeed);
                        side = sideSnap.ok ? sideSnap.side : 1;
                    }
                    const movedPoint = pointAtChainage(targetLine, targetRule, position.chainageM, targetSpeed, side);
                    if (movedPoint.ok) { stop.lat = movedPoint.lat; stop.lon = movedPoint.lon; moved++; }
                }
                if ('lineId' in route || 'stopChainage' in route) setRouteLineData(route, sequence, positions);
            }
        }
        return moved;
    };
    // Attached stops move with the line shape while keeping their sideways offset to the track.
    const moveAttachedStops = (previousShape, nextLine) => {
        if (!previousShape || !Array.isArray(nextLine.stops) || !nextLine.stops.length) return;
        const oldLineMode = normalizeMode(previousShape.mode);
        const oldLineRule = RULE_MODES.includes(oldLineMode) ? ruleFor(oldLineMode) : null;
        const newLineMode = normalizeMode(nextLine.mode);
        const newLineRule = RULE_MODES.includes(newLineMode) ? ruleFor(newLineMode) : null;
        const oldSpeed = defaultSpeed(oldLineMode);
        const newSpeed = defaultSpeed(newLineMode);
        for (const row of nextLine.stops) {
            const stop = row && state.stopDatabase && state.stopDatabase[row.id];
            if (!stop) continue;
            const oldPoint = pointAtChainage(previousShape, oldLineRule, row.chainageM, oldSpeed);
            const newPoint = pointAtChainage(nextLine, newLineRule, row.chainageM, newSpeed);
            if (oldPoint.ok && newPoint.ok) {
                stop.lat = Number(stop.lat) + (newPoint.lat - oldPoint.lat);
                stop.lon = Number(stop.lon) + (newPoint.lon - oldPoint.lon);
            }
        }
    };
    moveAttachedStops(previousLine, line);
    refreshLineStopChainages(line);
    let movedStops = moveStopsOnLine(line);
    syncLineStopsIntoRoutes(line);
    // A connected line whose shared point moved with this host line must move its own stops too:
    // the route stops by their chainage and the stops attached to the line by the shape change.
    if (sync.changed) {
        for (const other of state.trackLines) {
            if (!other || other.id === line.id || !Array.isArray(other.nodes)) continue;
            if (!other.nodes.some(n => n && n.connection && n.connection.lineId === line.id)) continue;
            const previousOther = Array.isArray(previousLines) ? previousLines.find(p => p && p.id === other.id) : null;
            moveAttachedStops(previousOther, other);
            refreshLineStopChainages(other);
            movedStops += moveStopsOnLine(other);
        }
    }
    // Attach any unattached route stop that lies near the saved line geometry.
    let attachedStops = 0;
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || !routeLineSequenceOf(route).some(entry => entry.lineId === line.id)) continue;
            const result = syncRouteStopsWithLines(route, state.stopDatabase, state.curveRules, state.trackLines,
                routeDesignSpeedKmH(route, state.modelConstants && state.modelConstants.speedKmH));
            if (result && result.ok) attachedStops += result.attached || 0;
        }
    }
    const savedId = line.id;
    // Line geometry and the stops that moved with it changed travel times: invalidate travel
    // caches (tracks, allocation, capacity) without touching places, rawOD or demand wiring.
    invalidate(KINDS.ROUTE_TRAVEL, 'line-geometry');
    let saved = true;
    try {
        saved = await saveState(false, { immediate: true });
    } catch (error) {
        console.warn('[geometry] save failed', error);
        saved = false;
    }
    if (saved === false) {
        // The line is already in state.trackLines under savedId. Keep the editor bound to it so
        // the next Save updates this line instead of pushing a second copy of the same geometry.
        editor.lineId = savedId;
        syncDeleteLineButton();
        setStatusText(t('ui.geom.saveNotSaved'), '#c92a2a');
        return { ok: false, reason: 'the workspace did not save this line', lineId: savedId, line };
    }
    try { window.updateUI && window.updateUI(); } catch (_) {}
    import('./map.js').then(m => {
        try { m.updateAllLayerVisibilities && m.updateAllLayerVisibilities(); m.drawAllRoutes && m.drawAllRoutes(); } catch (_) {}
    }).catch(() => {});
    editor.lineId = savedId;
    editor.name = name;
    syncDeleteLineButton();
    commitDraftBaseline();
    const title = document.getElementById('te_title');
    if (title) title.innerText = t('ui.track.editTitle');
    const nameInput = document.getElementById('te_name');
    if (nameInput) nameInput.value = name;
    fillEditorLineSelect(document.getElementById('te_line'), mode, savedId);
    renderTables();
    refreshPreview();
    const status = document.getElementById('te_status');
    if (status) {
        status.style.color = '#2b8a3e';
        const notes = [];
        if (movedStops) notes.push(t('ui.geom.movedStopsNote', { count: movedStops }));
        if (attachedStops) notes.push(t('ui.geom.attachedStopsNote', { count: attachedStops }));
        if (sync.changed) notes.push(t('ui.geom.connectedPointsNote', { count: sync.changed }));
        const head = asBlueprint ? t('ui.geom.savedAsBlueprint') : t('ui.roles.saved');
        status.innerText = notes.length ? `${head} ${notes.join('; ')}.` : head;
    }
    return { ok: true, lineId: savedId, line, blueprint: asBlueprint, movedStops, attachedStops, movedConnected: sync.changed };
}

// Remove a saved line from the workspace and its storage completely. Route references and
// connection links to the line are cleared so no dead reference stays behind.
async function deleteTrackEditorLine() {
    if (!editor || !editor.lineId) {
        setStatusText(t('ui.geom.deleteSaveFirst'), '#856404');
        return { ok: false, reason: 'no saved line' };
    }
    const lineId = editor.lineId;
    const line = (Array.isArray(state.trackLines) ? state.trackLines : []).find(l => l && l.id === lineId);
    if (!line) {
        setStatusText(t('ui.geom.deleteNotSaved'), '#856404');
        return { ok: false, reason: 'line not found' };
    }
    const name = line.name || lineId;
    if (typeof window.confirm === 'function'
        && !window.confirm(t('ui.geom.deleteConfirm', { name }))) {
        return { ok: false, reason: 'cancelled' };
    }
    const previousLines = clone(state.trackLines);
    const previousOperators = clone(state.operators || {});
    // Railroad, subway and ferry stops are children of their line: deleting the line deletes
    // its own stops. Tram stops stay ordinary stops, as before.
    const childMode = normalizeMode(line.mode);
    const childStopIds = childMode !== 'tram' && childMode !== 'bus' && Array.isArray(line.stops)
        ? line.stops.map(row => row && row.id).filter(Boolean)
        : [];
    state.trackLines = state.trackLines.filter(l => l && l.id !== lineId);
    for (const other of state.trackLines) {
        for (const node of Array.isArray(other.nodes) ? other.nodes : []) {
            if (node && node.connection && node.connection.lineId === lineId) delete node.connection;
        }
    }
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = (state.operators[opKey] && state.operators[opKey].routes) || {};
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || typeof route !== 'object') continue;
            if (Array.isArray(route.lines)) {
                const kept = route.lines.filter(entry => !(entry && entry.lineId === lineId));
                if (kept.length) route.lines = kept; else delete route.lines;
            }
            if (route.lineId === lineId) {
                delete route.lineId;
                delete route.stopChainage;
            }
            if (route.stopPositions && typeof route.stopPositions === 'object') {
                for (const stopId of Object.keys(route.stopPositions)) {
                    const row = route.stopPositions[stopId];
                    if (row && row.lineId === lineId) delete route.stopPositions[stopId];
                }
                if (!Object.keys(route.stopPositions).length) delete route.stopPositions;
            }
        }
    }
    if (childStopIds.length) {
        const stillOwned = new Set();
        for (const other of state.trackLines) {
            for (const row of Array.isArray(other.stops) ? other.stops : []) {
                if (row && row.id) stillOwned.add(row.id);
            }
        }
        const deleteIds = new Set(childStopIds.filter(id => !stillOwned.has(id)));
        if (deleteIds.size) {
            for (const opKey of Object.keys(state.operators || {})) {
                const routes = (state.operators[opKey] && state.operators[opKey].routes) || {};
                for (const routeKey of Object.keys(routes)) {
                    const route = routes[routeKey];
                    if (!route || typeof route !== 'object') continue;
                    if (Array.isArray(route.stopRefs)) {
                        const keptRefs = route.stopRefs.filter(ref => !(ref && deleteIds.has(ref.id)));
                        if (keptRefs.length !== route.stopRefs.length) route.stopRefs = keptRefs;
                    }
                    for (const key of ['startBoundaries', 'endBoundaries']) {
                        if (Array.isArray(route[key])) route[key] = route[key].filter(id => !deleteIds.has(id));
                    }
                    if (route.stopPositions && typeof route.stopPositions === 'object') {
                        for (const stopId of deleteIds) delete route.stopPositions[stopId];
                        if (!Object.keys(route.stopPositions).length) delete route.stopPositions;
                    }
                    if (route.stopDwell && typeof route.stopDwell === 'object') {
                        for (const stopId of deleteIds) delete route.stopDwell[stopId];
                    }
                }
            }
            for (const stopId of deleteIds) {
                const stop = state.stopDatabase[stopId];
                if (stop && (stop.stopType || 'bus') === childMode) delete state.stopDatabase[stopId];
            }
        }
    }
    let saved = true;
    try {
        saved = await saveState(false, { immediate: true });
    } catch (error) {
        console.warn('[geometry] delete save failed', error);
        saved = false;
    }
    if (saved === false) {
        state.trackLines = previousLines;
        state.operators = previousOperators;
        setStatusText(t('ui.geom.deleteFailed'), '#c92a2a');
        return { ok: false, reason: 'the workspace did not save this deletion', lineId };
    }
    try { window.updateUI && window.updateUI(); } catch (_) {}
    closeGeometryEditor({ force: true });
    return { ok: true, deletedLineId: lineId };
}

// Helpers Route Settings uses to show the line picker and stop chainage.
function linesForMode(mode) {
    const wanted = normalizeMode(mode);
    return (Array.isArray(state.trackLines) ? state.trackLines : []).filter(l => l && normalizeMode(l.mode) === wanted);
}

export function fillLineSelect(select, mode, selectedLineId) {
    if (!select) return;
    select.innerHTML = '';
    const wanted = normalizeMode(mode);
    const optNone = document.createElement('option');
    optNone.value = '';
    optNone.innerText = t('ui.geom.noCustomLine');
    select.appendChild(optNone);
    for (const line of linesForMode(wanted)) {
        const opt = document.createElement('option');
        opt.value = line.id;
        opt.innerText = t('ui.geom.lineOption', { name: line.name, points: (line.nodes || []).length, segments: (line.segments || []).length });
        if (line.id === selectedLineId) opt.selected = true;
        select.appendChild(opt);
    }
    select.value = selectedLineId && linesForMode(wanted).some(l => l.id === selectedLineId) ? selectedLineId : '';
}

export function lineStopsReport(route, lineId) {
    const mode = normalizeMode(route && route.mode);
    const line = (Array.isArray(state.trackLines) ? state.trackLines : []).find(l => l && l.id === lineId);
    if (!line) return { ok: false, reason: 'the line no longer exists', stops: [] };
    const rule = RULE_MODES.includes(mode) ? normalizeCurveRules(state.curveRules)[mode] : null;
    const speed = routeDesignSpeedKmH(route, state.modelConstants && state.modelConstants.speedKmH);
    const storedPositions = routeStopPositionsOf(route);
    const stops = [];
    let prevChain = -Infinity;
    let orderMismatch = false;
    for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
        const stop = ref && state.stopDatabase[ref.id];
        if (!stop) continue;
        const snap = projectStopOnLine(line, rule, stop.lat, stop.lon, speed);
        if (!snap.ok) { stops.push({ id: ref.id, name: stop.name || ref.id, error: snap.reason, offLine: true }); continue; }
        const offLine = snap.distanceM > 40;
        if (!offLine) {
            if (snap.chainageM + 1e-6 < prevChain) orderMismatch = true;
            prevChain = snap.chainageM;
        }
        stops.push({
            id: ref.id,
            name: stop.name || ref.id,
            chainageM: snap.chainageM,
            distanceM: snap.distanceM,
            lat: snap.lat,
            lon: snap.lon,
            offLine,
            storedChainageM: storedPositions[ref.id] && storedPositions[ref.id].lineId === lineId
                ? storedPositions[ref.id].chainageM : null
        });
    }
    return { ok: true, line, stops, orderMismatch };
}

if (map && typeof map.on === 'function') {
    map.on('mousemove', (e) => {
        if (!editor || !isPointToolActive() || dragState || editor.nodes.length < 2) {
            if (point1HoverActive) setPoint1Hover(false);
            return;
        }
        setPoint1Hover(isNearFirstPoint(e.latlng));
    });
    map.on('mouseout', () => { if (point1HoverActive) setPoint1Hover(false); });
}
