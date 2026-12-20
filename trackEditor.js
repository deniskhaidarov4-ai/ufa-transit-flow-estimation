// trackEditor.js — the custom track editor panel.
//
// Opens from the sidebar. Clicked points are polyline vertices ("blueprint vertices" until Save
// line). The first two vertices make a straight line. When a later click makes a turn, the curve
// solver in trackCurves.js proposes one or more curves, shown dashed on the map. Hover a curve to
// highlight it and click it to confirm that trajectory; only then does the blueprint become a
// valid shape. Live checks show minimum-radius, arc-overlap and self-cross errors.
// The editor never shrinks a radius by itself; a refused shape cannot be saved.
//
// Add Stop and Move Stop toggles in the panel switch map clicks from adding corners to placing
// orphan stops of the editor's mode or dragging stops. Other lines of the same mode show
// transparent on the map; a click asks for confirmation before selecting one for editing.
//
// Ferry is schematic: there are no radius fields and no rules.
import { state } from './state.js';
import { saveState } from './firebase.js';
import { map } from './leaflet.js';
import { normalizeMode, modeLabel } from './transitModes.js';
import {
    TRACK_MODES, RULE_MODES, validateCurveRule, normalizeCurveRules,
    defaultCurveRules, defaultTrackLineName, newTrackLineId, routeDesignSpeedKmH
} from './trackModel.js';
import { buildTrackGeometry, pointAtChainage, projectStopOnLine, solveCornerCurveOptions, validateDependentLines } from './trackCurves.js';

const MODE_COLORS = { tram: '#dc3545', railroad: '#6f42c1', subway: '#0d6efd', ferry: '#0ca678' };
const PREVIEW_PANE = 'tePreviewPane';

let editor = null;
let previewLayer = null;
let cornerSortable = null;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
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
    if (!previewLayer) previewLayer = L.layerGroup().addTo(map);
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

function syncEditorToolCheckboxes() {
    const add = document.getElementById('te_place_stops');
    const move = document.getElementById('te_move_stops');
    if (add) add.checked = !!(editor && editor.placeStops);
    if (move) move.checked = !!(editor && editor.moveStops);
    state._geometryEditorMoveStops = !!(editor && editor.moveStops);
}

function esc(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function ensureModal() {
    let modal = document.getElementById('trackEditorModal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'trackEditorModal';
        modal.className = 'modal-overlay';
        modal.innerHTML = `
            <div class="modal-content te-panel">
              <h3 id="te_title">Geometry editor</h3>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <div style="flex:1 1 140px;"><label style="font-size:11px; font-weight:bold; display:block;">Mode</label><select id="te_mode" style="width:100%;"></select></div>
                <div style="flex:1 1 200px;"><label style="font-size:11px; font-weight:bold; display:block;">Line</label><select id="te_line" style="width:100%;"></select></div>
              </div>
              <div class="hint small" id="te_mode_label"></div>
              <div class="te-map-tools">
                <label class="te-place-toggle"><input type="checkbox" id="te_place_stops"><span id="te_place_stops_label">Click map to place stops</span></label>
                <label class="te-place-toggle"><input type="checkbox" id="te_move_stops"><span>Drag stops to move them</span></label>
              </div>
              <div class="hint small" id="te_map_hint">Click the map to place polyline vertices. The first two make a straight line. For a turn, hover a dashed curve option and click it to confirm the trajectory. Drag a row handle (⋮⋮) to reorder inner vertices.</div>
              <div style="display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap;">
                <div style="flex:1 1 170px;"><label style="font-size:11px; font-weight:bold; display:block;">Line name</label><input id="te_name" type="text" style="width:100%;"></div>
                <div style="flex:0 0 120px;"><label style="font-size:11px; font-weight:bold; display:block;">Design speed (km/h)</label><input id="te_speed" type="number" min="1" max="250" step="1" style="width:100%;"></div>
                <button id="te_remove_corner" class="cancel-btn" type="button">Remove last</button>
              </div>
              <div id="te_corner_table"></div>
              <div id="te_rules"></div>
              <div id="te_status" style="font-size:12px; white-space:pre-line;"></div>
              <div id="te_summary" style="font-size:12px; color:#495057;"></div>
              <div class="modal-actions">
                <button id="te_cancel" class="cancel-btn" type="button">Cancel</button>
                <button id="te_save" class="confirm-btn" type="button">Save line</button>
              </div>
            </div>`;
        document.body.appendChild(modal);
    }
    return modal;
}

function currentRule() {
    if (!editor || !RULE_MODES.includes(editor.mode)) return null;
    return editor.rules;
}

function geometryNow() {
    const line = { corners: editor.corners };
    const rule = currentRule();
    return buildTrackGeometry(line, rule, editor.speedKmH);
}

function lineGeometryFor(line) {
    const mode = normalizeMode(line.mode);
    return buildTrackGeometry({ corners: line.corners || [] }, ruleFor(mode), defaultSpeed(mode));
}

function otherLinesOfMode() {
    if (!editor) return [];
    return (Array.isArray(state.trackLines) ? state.trackLines : [])
        .filter(line => line && line.id !== editor.lineId && normalizeMode(line.mode) === editor.mode);
}

function findTrackLine(id) {
    return (Array.isArray(state.trackLines) ? state.trackLines : []).find(line => line && line.id === id) || null;
}

function cleanConnection(connection, selfId = null, mode = null) {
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
    return { lineId, at, chainageM };
}

// The shared point comes from the other line's current geometry, not from a stored near copy.
function connectionPoint(connection, targetLine = null) {
    const target = targetLine || (connection && findTrackLine(connection.lineId));
    if (!connection || !target) return null;
    const corners = Array.isArray(target.corners) ? target.corners : [];
    if (connection.at === 'start' && corners[0]) {
        return { lat: Number(corners[0].lat), lon: Number(corners[0].lon) };
    }
    if (connection.at === 'end' && corners.length) {
        const c = corners[corners.length - 1];
        return { lat: Number(c.lat), lon: Number(c.lon) };
    }
    const mode = normalizeMode(target.mode);
    const rule = RULE_MODES.includes(mode) ? ruleFor(mode) : null;
    const moved = pointAtChainage(target, rule, connection.chainageM, defaultSpeed(mode));
    return moved.ok ? { lat: moved.lat, lon: moved.lon } : null;
}

function refreshCornerConnection(corner, selfId = null, mode = null) {
    if (!corner || !corner.connection) return false;
    const cleaned = cleanConnection(corner.connection, selfId, mode);
    if (!cleaned) { delete corner.connection; return false; }
    const pt = connectionPoint(cleaned);
    if (!pt) { delete corner.connection; return false; }
    corner.connection = cleaned;
    corner.lat = pt.lat;
    corner.lon = pt.lon;
    return true;
}

// When a host line moves, every vertex connected to it follows the same point on the host.
function syncConnectedLines(hostLine) {
    if (!hostLine || !Array.isArray(state.trackLines)) return 0;
    let changed = 0;
    for (const other of state.trackLines) {
        if (!other || other.id === hostLine.id || !Array.isArray(other.corners)) continue;
        const otherMode = normalizeMode(other.mode);
        for (const corner of other.corners) {
            if (!corner || !corner.connection) continue;
            const cleaned = cleanConnection(corner.connection, other.id, otherMode);
            if (!cleaned) { delete corner.connection; continue; }
            if (cleaned.lineId !== hostLine.id) continue;
            const pt = connectionPoint(cleaned, hostLine);
            if (!pt) { delete corner.connection; continue; }
            corner.connection = cleaned;
            if (Number(corner.lat) !== pt.lat || Number(corner.lon) !== pt.lon) {
                corner.lat = pt.lat;
                corner.lon = pt.lon;
                changed++;
            }
        }
    }
    return changed;
}

// Only an explicit stored connection counts. Two lines that merely pass close to each other are
// not connected, and a connection does not disappear just because a tolerance drifts.
function otherLineConnectionAt(corner) {
    if (!corner || !corner.connection) return null;
    const connection = corner.connection;
    const target = findTrackLine(connection.lineId);
    if (!target || target.id === editor.lineId || normalizeMode(target.mode) !== editor.mode) return null;
    return { line: target, which: connection.at };
}

// Snap a map click to the nearest point of another line of the same mode when it is within
// 16 screen pixels and 150 m. This joins two lines at an endpoint or a T-junction without a
// visible gap and stores a real connection to the other line.
function findLineSnap(lat, lon) {
    if (!map || typeof map.latLngToContainerPoint !== 'function') return null;
    let clickPt;
    try { clickPt = map.latLngToContainerPoint([lat, lon]); } catch (_) { return null; }
    const mPerLon = 111320 * Math.cos(lat * Math.PI / 180);
    let bestVertex = null;
    let bestSegment = null;
    for (const line of otherLinesOfMode()) {
        const geometry = lineGeometryFor(line);
        const pts = geometry.ok && geometry.polyline.length >= 2
            ? geometry.polyline
            : (line.corners || []).map(c => [Number(c.lat), Number(c.lon)]);
        let prev = null;
        for (let pi = 0; pi < pts.length; pi++) {
            const p = pts[pi];
            if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) { prev = null; continue; }
            const pt = map.latLngToContainerPoint(p);
            // Prefer an exact vertex over a point on the segment, so joining two lines shares
            // their endpoint instead of creating a near-duplicate point a few metres away.
            const vertexDist = Math.hypot(clickPt.x - pt.x, clickPt.y - pt.y);
            const vertexMeters = Math.hypot((Number(p[1]) - lon) * mPerLon, (Number(p[0]) - lat) * 111320);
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
                        const meters = Math.hypot((ll.lng - lon) * mPerLon, (ll.lat - lat) * 111320);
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
    const snap = projectStopOnLine(best.line, rule, best.lat, best.lon, defaultSpeed(mode));
    const pointLat = snap.ok ? snap.lat : best.lat;
    const pointLon = snap.ok ? snap.lon : best.lon;
    const chainageM = snap.ok ? snap.chainageM : 0;
    return {
        dist: best.dist,
        lat: pointLat,
        lon: pointLon,
        line: best.line,
        connection: { lineId: best.line.id, at: best.which, chainageM }
    };
}

// The last vertex added to a blueprint is not valid until one of its curve options is confirmed.
// Recompute the options after a rule, speed, coordinate or order change.
function recomputePendingCurve() {
    if (!editor || !editor.pendingCurve) return;
    const idx = editor.corners.length - 2;
    if (idx < 1) { editor.pendingCurve = null; return; }
    editor.corners[idx].radiusM = null;
    const rule = currentRule();
    if (!rule) { editor.pendingCurve = null; return; }
    const plain = buildTrackGeometry({ corners: editor.corners }, rule, editor.speedKmH);
    if (plain.ok) { editor.pendingCurve = null; return; }
    const options = solveCornerCurveOptions({ corners: editor.corners }, rule, editor.speedKmH, idx);
    editor.pendingCurve = { cornerIndex: idx, options };
}

function confirmCurveOption(radiusM) {
    if (!editor || !editor.pendingCurve) return false;
    const option = editor.pendingCurve.options.find(o => Math.abs(o.radiusM - Number(radiusM)) < 1e-6);
    if (!option) return false;
    const idx = editor.pendingCurve.cornerIndex;
    if (!editor.corners[idx]) return false;
    editor.corners[idx].radiusM = option.radiusM;
    editor.pendingCurve = null;
    renderCornerTable();
    refreshPreview();
    return true;
}

function showLineConfirmPopup(line, latlng) {
    const content = document.createElement('div');
    content.className = 'te-line-confirm';
    content.innerHTML = `<div><b>${esc(line.name)}</b></div>
        <div class="hint small">Use this line in the geometry editor?</div>
        <div style="display:flex; gap:6px; justify-content:flex-end; margin-top:6px;">
            <button type="button" class="cancel-btn" data-te-line-cancel>Cancel</button>
            <button type="button" class="confirm-btn" data-te-line-use>Use line</button>
        </div>`;
    L.DomEvent.disableClickPropagation(content);
    L.DomEvent.disableScrollPropagation(content);
    content.querySelector('[data-te-line-cancel]').addEventListener('click', () => map.closePopup());
    content.querySelector('[data-te-line-use]').addEventListener('click', () => {
        map.closePopup();
        if (!editor) return;
        loadEditor({ mode: line.mode, existing: line });
    });
    L.popup({ closeButton: true, minWidth: 180 }).setLatLng(latlng).setContent(content).openOn(map);
}

function renderMapPreview(geometry) {
    const layer = ensurePreviewLayer();
    layer.clearLayers();
    const color = modeColor(editor.mode);
    const pane = PREVIEW_PANE;
    const pending = editor.pendingCurve;

    // Other lines of this mode are transparent map options. Clicking one asks before it replaces
    // the line being edited. Their endpoints are also snap targets for a connected vertex.
    for (const line of otherLinesOfMode()) {
        const otherGeometry = lineGeometryFor(line);
        const pts = otherGeometry.ok
            ? otherGeometry.polyline
            : (line.corners || []).map(c => [Number(c.lat), Number(c.lon)]);
        if (pts.length < 2 || pts.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) continue;
        const option = L.polyline(pts, {
            pane, color, weight: 5, opacity: 0.22, dashArray: '5 5',
            interactive: true, bubblingMouseEvents: false
        }).addTo(layer);
        option.on('click', (ev) => {
            if (!editor) return;
            L.DomEvent.stopPropagation(ev);
            showLineConfirmPopup(line, ev.latlng);
        });
    }

    // The confirmed blueprint. While a curve is pending, the last vertex is excluded so the
    // confirmed solid part stops at the previous vertex and the options show the next trajectory.
    const baseCorners = pending ? editor.corners.slice(0, -1) : editor.corners;
    const baseGeometry = pending
        ? buildTrackGeometry({ corners: baseCorners }, currentRule(), editor.speedKmH)
        : geometry;
    if (baseCorners.length >= 2) {
        if (baseGeometry.ok && baseGeometry.polyline.length >= 2) {
            L.polyline(baseGeometry.polyline, {
                pane, color, weight: 5, opacity: 0.9, interactive: false
            }).addTo(layer);
        } else {
            const skeleton = baseCorners
                .filter(c => Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon)))
                .map(c => [Number(c.lat), Number(c.lon)]);
            if (skeleton.length >= 2) {
                L.polyline(skeleton, {
                    pane, color, weight: 3, opacity: 0.8, dashArray: '6 5', interactive: false
                }).addTo(layer);
            }
        }
    }

    // Dashed curve options waiting for a confirm click. Hovering highlights one so the planner
    // can tell a curve click (confirm) from an empty-map click (place the next vertex).
    if (pending) {
        if (pending.options.length) {
            for (const option of pending.options) {
                const pts = option.polyline;
                if (!Array.isArray(pts) || pts.length < 2) continue;
                const baseStyle = { color, weight: 4, opacity: 0.65, dashArray: '8 6' };
                const hotStyle = { color: '#ffc107', weight: 7, opacity: 1, dashArray: '12 6' };
                const optionLine = L.polyline(pts, {
                    pane, color, weight: 4, opacity: 0.65, dashArray: '8 6',
                    interactive: true, bubblingMouseEvents: false
                }).addTo(layer);
                optionLine.on('mouseover', () => {
                    if (!editor) return;
                    optionLine.setStyle(hotStyle);
                    if (optionLine.bringToFront) optionLine.bringToFront();
                });
                optionLine.on('mouseout', () => {
                    if (!editor) return;
                    optionLine.setStyle(baseStyle);
                });
                optionLine.on('click', (ev) => {
                    if (!editor) return;
                    L.DomEvent.stopPropagation(ev);
                    confirmCurveOption(option.radiusM);
                });
                if (optionLine.bindTooltip) {
                    const cap = option.curveCapKmH != null ? ` · ${Math.round(option.curveCapKmH)} km/h` : '';
                    optionLine.bindTooltip(`R=${Math.round(option.radiusM)} m${cap} — click to confirm`, { sticky: true });
                }
            }
        } else {
            const skeleton = editor.corners
                .filter(c => Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon)))
                .map(c => [Number(c.lat), Number(c.lon)]);
            if (skeleton.length >= 2) {
                L.polyline(skeleton, {
                    pane, color, weight: 3, opacity: 0.8, dashArray: '6 5', interactive: false
                }).addTo(layer);
            }
        }
    }

    const pendingIndex = pending ? pending.cornerIndex : -1;
    editor.corners.forEach((c, i) => {
        const lat = Number(c.lat), lon = Number(c.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const isEnd = i === 0 || i === editor.corners.length - 1;
        const connection = otherLineConnectionAt(c);
        let radiusLabel = !isEnd && editor.mode !== 'ferry'
            ? (Number(c.radiusM) > 0 ? `R=${c.radiusM}` : 'R?')
            : '';
        if (i === pendingIndex) radiusLabel = 'curve waiting';
        if (connection) {
            const where = connection.which === 'interior' ? 'at a shared point' : `at its ${connection.which}`;
            const joined = `connects to ${connection.line.name} ${where}`;
            radiusLabel = radiusLabel ? `${radiusLabel} · ${joined}` : joined;
        }
        const fill = editor.selected === i ? '#ffc107' : '#dc3545';
        const border = connection ? '#198754' : '#fff';
        const icon = L.divIcon({
            className: 'te-corner-icon',
            html: `<span style="background:${fill}; border-color:${border};">${i + 1}</span>`,
            iconSize: [20, 20], iconAnchor: [10, 10]
        });
        const marker = L.marker([lat, lon], { icon, keyboard: false, bubblingMouseEvents: false }).addTo(layer);
        if (radiusLabel) marker.bindTooltip(`${i + 1} · ${esc(radiusLabel)}`, { direction: 'right', offset: [10, 0] });
        marker.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            if (!editor) return;
            editor.selected = i;
            renderCornerTable();
            refreshPreview();
        });
    });
}

function refreshPreview() {
    const modal = document.getElementById('trackEditorModal');
    if (!modal || !editor) return;
    const geometry = geometryNow();
    renderMapPreview(geometry);

    const status = document.getElementById('te_status');
    const summary = document.getElementById('te_summary');
    const saveBtn = document.getElementById('te_save');
    if (editor.pendingCurve) {
        if (editor.pendingCurve.options.length) {
            status.style.color = '#856404';
            status.innerText = `Blueprint: choose a curve for vertex ${editor.pendingCurve.cornerIndex + 1}. Hover a dashed curve to highlight it, then click it to confirm the trajectory.`;
            summary.innerText = `Blueprint (not saved) · ${editor.corners.length} vertices · ${editor.pendingCurve.options.length} curve option${editor.pendingCurve.options.length > 1 ? 's' : ''} waiting`;
        } else {
            status.style.color = '#c92a2a';
            const errors = geometry.errors.map(e => '• ' + e.message).join('\n');
            status.innerText = `No curve fits this turn yet.${errors ? '\n' + errors : ''}\nPlace the last vertex again or remove it.`;
            summary.innerText = `Blueprint (not saved) · ${editor.corners.length} vertices · curve not confirmed`;
        }
        if (saveBtn) saveBtn.disabled = true;
        return;
    }
    if (!geometry.ok) {
        status.style.color = '#c92a2a';
        status.innerText = 'Cannot build this line:\n' + geometry.errors.map(e => '• ' + e.message).join('\n');
    } else if (editor.mode === 'ferry') {
        status.style.color = '#2b8a3e';
        status.innerText = 'Blueprint OK (not saved). Ferry is schematic: sharp corners are allowed and no speed cap applies.';
    } else {
        status.style.color = '#2b8a3e';
        status.innerText = 'Blueprint OK (not saved). The line builds with no rule errors.';
    }
    if (geometry.ok) {
        const cap = geometry.curveCapKmH != null ? `, curve speed cap ${Math.round(geometry.curveCapKmH)} km/h` : '';
        const first = editor.corners[0], last = editor.corners[editor.corners.length - 1];
        summary.innerText = `Blueprint (not saved) · Length ${Math.round(geometry.lengthM)} m${cap} · ${editor.corners.length} vertices · ${Math.round(Math.abs(last.lat - first.lat) * 111320)} m north–south span`;
    } else {
        summary.innerText = `Blueprint (not saved) · ${editor.corners.length} vertices · the line has no valid shape yet`;
    }
    if (saveBtn) saveBtn.disabled = !geometry.ok;
}

function destroyCornerSortable() {
    if (cornerSortable) {
        try { cornerSortable.destroy(); } catch (_) {}
        cornerSortable = null;
    }
}

function wireCornerSortable() {
    destroyCornerSortable();
    if (!editor || typeof Sortable === 'undefined') return;
    const tbody = document.querySelector('#te_corner_table tbody');
    if (!tbody || editor.corners.length < 4) return;
    cornerSortable = new Sortable(tbody, {
        animation: 150,
        handle: '.te-drag-handle',
        ghostClass: 'te-corner-ghost',
        onEnd: (evt) => {
            if (!editor) return;
            const { oldIndex, newIndex } = evt;
            const last = editor.corners.length - 1;
            // The first and last corners are the line ends. They stay in place.
            if (oldIndex === newIndex || oldIndex === 0 || oldIndex === last || newIndex === 0 || newIndex === last) {
                renderCornerTable();
                return;
            }
            const moved = editor.corners.splice(oldIndex, 1)[0];
            editor.corners.splice(newIndex, 0, moved);
            editor.selected = newIndex;
            if (editor.pendingCurve) recomputePendingCurve();
            renderCornerTable();
            refreshPreview();
        }
    });
}

function renderCornerTable() {
    if (!editor) return;
    destroyCornerSortable();
    const host = document.getElementById('te_corner_table');
    if (!host) return;
    if (!editor.corners.length) {
        host.innerHTML = `<div class="te-corner-box">
            <div class="te-section-title">Blueprint vertices (0)</div>
            <div class="hint small" style="padding:8px;">No vertices yet. Click the map to place the first vertex. The first two vertices make a straight line. Later turns show dashed curve options; hover one and click it to confirm the trajectory.</div>
        </div>`;
        return;
    }
    const pendingIndex = editor.pendingCurve ? editor.pendingCurve.cornerIndex : -1;
    const rows = editor.corners.map((c, i) => {
        const isEnd = i === 0 || i === editor.corners.length - 1;
        const handle = isEnd
            ? '<span class="te-drag-spacer"></span>'
            : '<span class="te-drag-handle" title="Drag to reorder">⋮⋮</span>';
        const radiusCell = editor.mode === 'ferry'
            ? '<span class="hint small">no radius</span>'
            : i === pendingIndex
                ? '<span class="hint small">confirm curve on map</span>'
                : isEnd
                    ? '<span class="hint small">end point</span>'
                    : `<input type="number" data-te-radius="${i}" min="${editor.rules ? Math.max(1, Number(editor.rules.minRadiusM) || 1) : 1}" step="1" value="${c.radiusM == null ? '' : esc(c.radiusM)}" placeholder="radius ≥ ${editor.rules ? Number(editor.rules.minRadiusM) : 1}, m">`;
        return `<tr class="${editor.selected === i ? 'selected' : ''}">
            <td style="font-weight:bold; white-space:nowrap;">${handle}${i + 1}${isEnd ? ' <span class="hint small">(end)</span>' : ''}</td>
            <td><input type="number" data-te-lat="${i}" step="0.0001" value="${Number(c.lat).toFixed(5)}"></td>
            <td><input type="number" data-te-lon="${i}" step="0.0001" value="${Number(c.lon).toFixed(5)}"></td>
            <td>${radiusCell}</td>
            <td><button type="button" class="cancel-btn" data-te-remove="${i}" style="padding:2px 7px;">Remove</button></td>
        </tr>`;
    }).join('');
    host.innerHTML = `<div class="te-corner-box">
        <div class="te-section-title">Blueprint vertices (${editor.corners.length})</div>
        <div class="te-corner-scroll"><table class="te-corner-table">
            <thead><tr><th>#</th><th>Latitude</th><th>Longitude</th><th>Curve / radius (m)</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>
    </div>`;
    wireCornerSortable();
}

function renderRules() {
    if (!editor) return;
    const host = document.getElementById('te_rules');
    if (!host) return;
    const open = editor.rulesOpen ? ' open' : '';
    if (!RULE_MODES.includes(editor.mode)) {
        host.innerHTML = `<details class="te-rules-details"${open}>
            <summary>Curve rules for ${esc(modeLabel(editor.mode))} (none)</summary>
            <div class="te-rules-body"><div class="hint small">Ferry track is schematic: no minimum radius, no transition curve and no curve speed cap. Sharp corners are allowed.</div></div>
        </details>`;
        return;
    }
    const rule = editor.rules;
    const rows = (rule.speedByRadius || []).map((row, i) => `
        <tr>
            <td style="padding:2px 4px;"><input type="number" data-rule-radius="${i}" min="1" step="1" value="${esc(row.radiusM)}" style="width:80px;"> m</td>
            <td style="padding:2px 4px;"><input type="number" data-rule-speed="${i}" min="1" step="1" value="${esc(row.speedKmH)}" style="width:80px;"> km/h</td>
            <td style="padding:2px 4px;"><button type="button" class="cancel-btn" data-rule-remove="${i}" style="padding:2px 7px;">Remove</button></td>
        </tr>`).join('');
    host.innerHTML = `<details class="te-rules-details"${open}>
        <summary>Curve rules for ${esc(modeLabel(editor.mode))}</summary>
        <div class="te-rules-body">
            <div style="display:flex; gap:14px; flex-wrap:wrap; margin-bottom:6px;">
                <label>Minimum radius: <input type="number" id="te_rule_min" min="1" step="1" value="${esc(rule.minRadiusM)}" style="width:80px;"> m</label>
                <label>Transition time: <input type="number" id="te_rule_transition" min="0" step="0.5" value="${esc(rule.transitionSeconds)}" style="width:70px;"> s</label>
            </div>
            <table style="border-collapse:collapse;"><thead><tr style="text-align:left; color:#6c757d;"><th>Radius at or below</th><th>Max speed on the arc</th><th></th></tr></thead><tbody>${rows}</tbody></table>
            <button type="button" class="cancel-btn" id="te_rule_add" style="margin-top:5px; padding:2px 8px;">Add speed row</button>
            <div class="hint small" style="margin-top:4px;">A speed row below the minimum radius is refused. The minimum radius itself is a hard limit, not a speed row.</div>
        </div>
    </details>`;
}

function wireModal() {
    const modal = document.getElementById('trackEditorModal');
    if (!modal || modal.dataset.wired === '1') return;
    modal.dataset.wired = '1';

    modal.addEventListener('click', (ev) => {
        if (!editor) return;
        if (ev.target.id === 'te_cancel') { closeTrackEditor(); return; }
        if (ev.target.id === 'te_save') { saveTrackEditor(); return; }
        if (ev.target.id === 'te_remove_corner') {
            editor.corners.pop();
            if (editor.pendingCurve) editor.pendingCurve = null;
            editor.selected = null;
            renderCornerTable(); refreshPreview(); return;
        }
        if (ev.target.id === 'te_rule_add') {
            if (!editor || !RULE_MODES.includes(editor.mode)) return;
            const rows = editor.rules.speedByRadius || [];
            const last = rows[rows.length - 1] || { radiusM: editor.rules.minRadiusM, speedKmH: 30 };
            editor.rules.speedByRadius = rows.concat([{ radiusM: Number(last.radiusM) * 2, speedKmH: Number(last.speedKmH) + 10 }]);
            if (editor.pendingCurve) recomputePendingCurve();
            renderRules(); refreshPreview(); return;
        }
        const rmCorner = ev.target.getAttribute && ev.target.getAttribute('data-te-remove');
        if (rmCorner != null) {
            const rmIndex = Number(rmCorner);
            const hadPending = !!editor.pendingCurve;
            editor.corners.splice(rmIndex, 1);
            if (hadPending) {
                if (rmIndex === editor.corners.length) editor.pendingCurve = null;
                else recomputePendingCurve();
            }
            editor.selected = null;
            renderCornerTable(); refreshPreview(); return;
        }
        const rmRule = ev.target.getAttribute && ev.target.getAttribute('data-rule-remove');
        if (rmRule != null) {
            editor.rules.speedByRadius.splice(Number(rmRule), 1);
            if (editor.pendingCurve) recomputePendingCurve();
            renderRules(); refreshPreview(); return;
        }
    });

    modal.addEventListener('toggle', (ev) => {
        if (!editor) return;
        const t = ev.target;
        if (t && t.classList && t.classList.contains('te-rules-details')) editor.rulesOpen = !!t.open;
    }, true);

    modal.addEventListener('change', (ev) => {
        if (!editor) return;
        const t = ev.target;
        if (t.id === 'te_place_stops' || t.id === 'te_move_stops') {
            if (t.id === 'te_place_stops') {
                editor.placeStops = !!t.checked;
                if (editor.placeStops) editor.moveStops = false;
            } else {
                editor.moveStops = !!t.checked;
                if (editor.moveStops) editor.placeStops = false;
            }
            syncEditorToolCheckboxes();
            refreshMapMarkers();
            return;
        }
        if (t.id === 'te_mode') {
            loadEditor({ mode: t.value, existing: null });
            return;
        }
        if (t.id === 'te_line') {
            const id = t.value;
            const existing = id && id !== '__new__'
                ? (Array.isArray(state.trackLines) ? state.trackLines : []).find(l => l && l.id === id)
                : null;
            loadEditor({ mode: existing ? existing.mode : editor.mode, existing });
        }
    });

    modal.addEventListener('input', (ev) => {
        if (!editor) return;
        const t = ev.target;
        if (t.id === 'te_name') { editor.name = t.value; return; }
        if (t.id === 'te_speed') {
            editor.speedKmH = Number(t.value) > 0 ? Number(t.value) : 20;
            if (editor.pendingCurve) recomputePendingCurve();
            refreshPreview(); return;
        }
        if (t.id === 'te_rule_min') {
            editor.rules.minRadiusM = Number(t.value);
            if (editor.pendingCurve) recomputePendingCurve();
            refreshPreview(); return;
        }
        if (t.id === 'te_rule_transition') {
            editor.rules.transitionSeconds = Number(t.value);
            if (editor.pendingCurve) recomputePendingCurve();
            refreshPreview(); return;
        }
        if (t.hasAttribute('data-te-lat')) {
            const i = Number(t.getAttribute('data-te-lat'));
            if (editor.corners[i]) {
                editor.corners[i].lat = Number(t.value);
                if (editor.corners[i].connection) delete editor.corners[i].connection;
                if (editor.pendingCurve) recomputePendingCurve();
                refreshPreview();
            }
            return;
        }
        if (t.hasAttribute('data-te-lon')) {
            const i = Number(t.getAttribute('data-te-lon'));
            if (editor.corners[i]) {
                editor.corners[i].lon = Number(t.value);
                if (editor.corners[i].connection) delete editor.corners[i].connection;
                if (editor.pendingCurve) recomputePendingCurve();
                refreshPreview();
            }
            return;
        }
        if (t.hasAttribute('data-te-radius')) {
            const i = Number(t.getAttribute('data-te-radius'));
            if (editor.corners[i]) {
                editor.corners[i].radiusM = t.value === '' ? null : Number(t.value);
                if (editor.pendingCurve) recomputePendingCurve();
                refreshPreview();
            }
            return;
        }
        if (t.hasAttribute('data-rule-radius')) {
            const i = Number(t.getAttribute('data-rule-radius'));
            if (editor.rules && editor.rules.speedByRadius[i]) {
                editor.rules.speedByRadius[i].radiusM = Number(t.value);
                refreshPreview();
            }
            return;
        }
        if (t.hasAttribute('data-rule-speed')) {
            const i = Number(t.getAttribute('data-rule-speed'));
            if (editor.rules && editor.rules.speedByRadius[i]) {
                editor.rules.speedByRadius[i].speedKmH = Number(t.value);
                refreshPreview();
            }
        }
    });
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
    optNew.innerText = 'New line';
    select.appendChild(optNew);
    for (const line of lines) {
        const opt = document.createElement('option');
        opt.value = line.id;
        opt.innerText = `${line.name} (${line.corners.length} corners)`;
        if (line.id === selectedLineId) opt.selected = true;
        select.appendChild(opt);
    }
    select.value = selectedLineId && lines.some(l => l.id === selectedLineId) ? selectedLineId : '__new__';
}

function loadEditor({ mode, existing }) {
    const wanted = normalizeMode(mode);
    const ruleModes = RULE_MODES.includes(wanted);
    const corners = existing ? clone(existing.corners) : [];
    if (existing) {
        for (const corner of corners) {
            if (corner.connection) refreshCornerConnection(corner, existing.id, wanted);
        }
    }
    editor = {
        mode: wanted,
        lineId: existing ? existing.id : null,
        name: existing ? existing.name : defaultTrackLineName(wanted, state.trackLines),
        corners,
        rules: ruleFor(wanted),
        speedKmH: defaultSpeed(wanted),
        selected: null,
        placeStops: false,
        moveStops: false,
        rulesOpen: false,
        pendingCurve: null
    };
    if (!ruleModes) editor.rules = null;
    document.getElementById('te_title').innerText = existing ? 'Edit custom track line' : 'Create custom track line';
    document.getElementById('te_mode_label').innerText = `${modeLabel(wanted)} · ${ruleModes ? 'minimum radius, transition curve and curve speed cap apply.' : 'schematic line, no curve rules.'}`;
    fillEditorModeSelect(document.getElementById('te_mode'), wanted);
    fillEditorLineSelect(document.getElementById('te_line'), wanted, existing ? existing.id : null);
    const placeLabel = document.getElementById('te_place_stops_label');
    if (placeLabel) placeLabel.innerText = `Click map to place orphan ${modeLabel(wanted)} stops`;
    state._geometryEditorOpen = true;
    syncEditorToolCheckboxes();
    document.getElementById('te_name').value = editor.name;
    document.getElementById('te_speed').value = editor.speedKmH;
    renderCornerTable();
    renderRules();
    refreshPreview();
    refreshMapMarkers();
}

// The map calls this on every click while the geometry editor is open. With both stop toggles off,
// a click places a polyline vertex of the blueprint. The first two vertices make a straight line.
// A later click that makes a turn keeps the new vertex pending and shows dashed curve options;
// clicking one of those curves (handled on the Leaflet polyline) confirms it.
export function handleGeometryEditorMapClick(latlng) {
    if (!editor || !latlng) return null;
    if (editor.moveStops) return { action: 'move' };
    if (editor.placeStops) return { action: 'stop', mode: editor.mode };
    let lat = Number(latlng.lat), lon = Number(latlng.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { action: 'corner' };

    // A click near another line of the same mode joins the two lines at its nearest point and
    // stores a real connection to that line.
    const snapped = findLineSnap(lat, lon);
    const connection = snapped ? snapped.connection : null;
    if (snapped) { lat = snapped.lat; lon = snapped.lon; }

    // Keep the previous state so a click that cannot obey the minimum radius rule is refused
    // instead of leaving an invalid vertex in the blueprint.
    const beforeCorners = editor.corners.slice();
    const beforePending = editor.pendingCurve;
    const beforeSelected = editor.selected;

    // A new click while a curve is waiting replaces the pending last vertex.
    if (editor.pendingCurve) {
        editor.corners.pop();
        editor.pendingCurve = null;
    }
    const last = editor.corners[editor.corners.length - 1];
    if (last && Math.abs(Number(last.lat) - lat) < 1e-7 && Math.abs(Number(last.lon) - lon) < 1e-7) {
        renderCornerTable();
        refreshPreview();
        return { action: 'corner' };
    }

    const newCorner = { lat, lon, radiusM: null };
    if (connection) newCorner.connection = connection;
    editor.corners.push(newCorner);
    editor.selected = editor.corners.length - 1;

    if (editor.corners.length >= 3 && editor.mode !== 'ferry') {
        const idx = editor.corners.length - 2;
        editor.corners[idx].radiusM = null;
        const rule = currentRule();
        const plain = buildTrackGeometry({ corners: editor.corners }, rule, editor.speedKmH);
        if (!plain.ok) {
            const options = rule
                ? solveCornerCurveOptions({ corners: editor.corners }, rule, editor.speedKmH, idx)
                : [];
            if (!options.length) {
                editor.corners = beforeCorners;
                editor.pendingCurve = beforePending;
                editor.selected = beforeSelected;
                renderCornerTable();
                refreshPreview();
                const status = document.getElementById('te_status');
                const minRadiusM = rule && Number(rule.minRadiusM) > 0 ? Number(rule.minRadiusM) : null;
                if (status) {
                    status.style.color = '#c92a2a';
                    status.innerText = minRadiusM
                        ? `Vertex not placed: no curve with radius at least ${minRadiusM} m fits here. Place the vertex farther from the previous one.`
                        : 'Vertex not placed: no valid curve fits here. Place the vertex farther from the previous one.';
                }
                return { action: 'corner', snappedTo: snapped ? snapped.line.name : null, rejected: 'min-radius' };
            }
            editor.pendingCurve = { cornerIndex: idx, options };
        }
    }
    renderCornerTable();
    refreshPreview();
    return { action: 'corner', snappedTo: snapped ? snapped.line.name : null };
}

export function openGeometryEditor(options = {}) {
    const modal = ensureModal();
    wireModal();
    const preferred = TRACK_MODES.includes(normalizeMode(options.mode)) ? normalizeMode(options.mode) : TRACK_MODES[0];
    loadEditor({ mode: preferred, existing: null });
    modal.classList.add('show');
    return true;
}

function closeTrackEditor() {
    destroyCornerSortable();
    if (previewLayer) {
        map.removeLayer(previewLayer);
        previewLayer = null;
    }
    map.closePopup();
    document.getElementById('trackEditorModal')?.classList.remove('show');
    editor = null;
    state._geometryEditorOpen = false;
    state._geometryEditorMoveStops = false;
    refreshMapMarkers();
}

function saveTrackEditor() {
    if (!editor) return { ok: false, reason: 'no editor open' };
    if (editor.pendingCurve) {
        const status = document.getElementById('te_status');
        if (status) {
            status.style.color = '#c92a2a';
            status.innerText = 'Confirm a dashed curve (or remove the last vertex) before saving the line.';
        }
        return { ok: false, reason: 'curve is not confirmed' };
    }
    const mode = editor.mode;
    const name = String(editor.name || '').trim() || defaultTrackLineName(mode, state.trackLines);
    let cleanRule = null;
    if (RULE_MODES.includes(mode)) {
        const checked = validateCurveRule(mode, editor.rules);
        if (!checked.ok) {
            const status = document.getElementById('te_status');
            if (status) { status.style.color = '#c92a2a'; status.innerText = 'Curve rules are not valid: ' + checked.reason; }
            return { ok: false, reason: checked.reason };
        }
        cleanRule = checked.rule;
    }
    // Endpoints carry NO radius: only interior corners are rounded. Clicking a new corner seeds a
    // starting radius so it can become an interior corner, but a saved end point is always null.
    // A connected corner takes its point from the other line's current geometry and stores the
    // connection reference, so the join survives save, reload and edits of the host line.
    const corners = editor.corners.map((c, index) => {
        const isEnd = index === 0 || index === editor.corners.length - 1;
        let lat = Number(c.lat), lon = Number(c.lon);
        let connection = null;
        if (c.connection) {
            connection = cleanConnection(c.connection, editor.lineId, mode);
            if (connection) {
                const pt = connectionPoint(connection);
                if (pt) { lat = pt.lat; lon = pt.lon; }
                else connection = null;
            }
        }
        const corner = {
            lat,
            lon,
            radiusM: mode === 'ferry' || isEnd ? null : (c.radiusM == null || c.radiusM === '' ? null : Number(c.radiusM))
        };
        if (connection) corner.connection = connection;
        return corner;
    });
    if (corners.length < 2) {
        const status = document.getElementById('te_status');
        if (status) { status.style.color = '#c92a2a'; status.innerText = 'A line needs at least two corners.'; }
        return { ok: false, reason: 'A line needs at least two corners.' };
    }
    const geometry = buildTrackGeometry({ corners }, cleanRule, editor.speedKmH);
    if (!geometry.ok) {
        const status = document.getElementById('te_status');
        if (status) { status.style.color = '#c92a2a'; status.innerText = geometry.errors.map(e => '• ' + e.message).join('\n'); }
        return { ok: false, reason: geometry.errors.map(e => e.message).join('; ') };
    }
    if (!Array.isArray(state.trackLines)) state.trackLines = [];
    // Keep the saved shape so a host edit that breaks a connected line can be rolled back whole.
    const previousLines = clone(state.trackLines);
    const previousCurveRules = state.curveRules ? clone(state.curveRules) : state.curveRules;
    let line = editor.lineId ? state.trackLines.find(l => l && l.id === editor.lineId) : null;
    let previousLine = null;
    if (line) {
        previousLine = { id: line.id, name: line.name, mode: line.mode, corners: clone(line.corners) };
        line.name = name;
        line.mode = mode;
        line.corners = corners;
    } else {
        line = { id: newTrackLineId(), name, mode, corners };
        state.trackLines.push(line);
    }
    if (cleanRule) {
        state.curveRules = normalizeCurveRules({ ...state.curveRules, [mode]: cleanRule });
    }
    const movedConnected = syncConnectedLines(line);
    // A dependent line must still obey the curve rules after its connected point moves.
    const connectedProblems = validateDependentLines(line, state.trackLines, cleanRule, defaultSpeed(mode));
    if (connectedProblems.length) {
        state.trackLines = previousLines;
        state.curveRules = previousCurveRules;
        const status = document.getElementById('te_status');
        const details = connectedProblems
            .map(p => `• ${p.name}: ${p.errors.map(e => e.message).join(' ')}`)
            .join('\n');
        const reason = `Save rejected. A connected line no longer obeys the curve rules.\n${details}`;
        if (status) { status.style.color = '#c92a2a'; status.innerText = reason; }
        return { ok: false, reason };
    }
    // Before the shape moves, record the chainage of any stop that sits on the OLD line but has
    // no stored chainage yet, so a radius change moves it with the line too.
    if (previousLine) {
        const oldRule = previousLine.mode === 'ferry' ? null : (previousCurveRules && previousCurveRules[previousLine.mode]) || null;
        for (const opKey of Object.keys(state.operators || {})) {
            const routes = state.operators[opKey].routes || {};
            for (const routeKey of Object.keys(routes)) {
                const route = routes[routeKey];
                if (!route || route.lineId !== line.id) continue;
                route.stopChainage = route.stopChainage || {};
                if (route.stopChainage && typeof route.stopChainage !== 'object') route.stopChainage = {};
                for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
                    const id = ref && ref.id;
                    if (!id || Number.isFinite(Number(route.stopChainage[id]))) continue;
                    const stop = state.stopDatabase[id];
                    if (!stop) continue;
                    const snap = projectStopOnLine(previousLine, oldRule, stop.lat, stop.lon, editor.speedKmH);
                    if (snap.ok && snap.distanceM <= 40) route.stopChainage[id] = snap.chainageM;
                }
            }
        }
    }
    // Step 12: a stop that was placed on this line keeps its chainage and moves with it when a
    // radius change alters the shape.
    const moveStopsOnLine = (targetLine) => {
        let moved = 0;
        for (const opKey of Object.keys(state.operators || {})) {
            const routes = state.operators[opKey].routes || {};
            for (const routeKey of Object.keys(routes)) {
                const route = routes[routeKey];
                if (!route || route.lineId !== targetLine.id) continue;
                if (!route.stopChainage || typeof route.stopChainage !== 'object') continue;
                for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
                    const id = ref && ref.id;
                    const chainageM = route.stopChainage[id];
                    if (!id || !Number.isFinite(Number(chainageM))) continue;
                    const stop = state.stopDatabase[id];
                    if (!stop) continue;
                    const movedPoint = pointAtChainage(targetLine, cleanRule, Number(chainageM), editor.speedKmH);
                    if (movedPoint.ok) { stop.lat = movedPoint.lat; stop.lon = movedPoint.lon; moved++; }
                }
            }
        }
        return moved;
    };
    let movedStops = moveStopsOnLine(line);
    // A connected line whose shared point moved with this host line must move its own stops too.
    if (movedConnected) {
        for (const other of state.trackLines) {
            if (!other || other.id === line.id || !Array.isArray(other.corners)) continue;
            if (!other.corners.some(c => c && c.connection && c.connection.lineId === line.id)) continue;
            movedStops += moveStopsOnLine(other);
        }
    }
    const savedId = line.id;
    saveState();
    try { window.updateUI && window.updateUI(); } catch (_) {}
    import('./map.js').then(m => {
        try { m.updateAllLayerVisibilities && m.updateAllLayerVisibilities(); m.drawAllRoutes && m.drawAllRoutes(); } catch (_) {}
    }).catch(() => {});
    // Keep the editor open after a save. A new line becomes the line being edited, so the next
    // save updates it instead of creating a duplicate.
    editor.lineId = savedId;
    editor.name = name;
    const title = document.getElementById('te_title');
    if (title) title.innerText = 'Edit custom track line';
    const nameInput = document.getElementById('te_name');
    if (nameInput) nameInput.value = name;
    fillEditorLineSelect(document.getElementById('te_line'), mode, savedId);
    refreshPreview();
    const status = document.getElementById('te_status');
    if (status) {
        status.style.color = '#2b8a3e';
        const notes = [];
        if (movedStops) notes.push(`${movedStops} stop(s) moved with the line`);
        if (movedConnected) notes.push(`${movedConnected} connected point(s) updated`);
        status.innerText = notes.length ? `Saved. ${notes.join('; ')}.` : 'Saved.';
    }
    return { ok: true, lineId: savedId, line, movedStops, movedConnected };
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
    optNone.innerText = 'No custom line';
    select.appendChild(optNone);
    for (const line of linesForMode(wanted)) {
        const opt = document.createElement('option');
        opt.value = line.id;
        opt.innerText = `${line.name} (${line.corners.length} corners)`;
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
    const stops = [];
    let prevChain = -Infinity;
    let orderMismatch = false;
    for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
        const stop = ref && state.stopDatabase[ref.id];
        if (!stop) continue;
        const snap = projectStopOnLine(line, rule, stop.lat, stop.lon, speed);
        if (!snap.ok) { stops.push({ id: ref.id, name: stop.name || ref.id, error: snap.reason, offLine: true }); continue; }
        // Only stops ON the line take part in the order check: an off-line stop's nearest point
        // says nothing about where it belongs in the route order.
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
            storedChainageM: route.stopChainage && Number.isFinite(Number(route.stopChainage[ref.id]))
                ? Number(route.stopChainage[ref.id]) : null
        });
    }
    return { ok: true, line, stops, orderMismatch };
}
