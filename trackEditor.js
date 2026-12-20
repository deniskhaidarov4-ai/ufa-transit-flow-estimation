// trackEditor.js — the custom track editor panel.
//
// Opens from the sidebar. The planner clicks the main map to add corners by default, edits each
// interior corner's radius in the corner list, and can unfold the mode's curve rules. The map
// preview is built by trackCurves.buildTrackGeometry() on every change: straights between corners,
// circular arcs with the planner's radii, and transition curves when the rule has
// transitionSeconds > 0. Live checks show the minimum-radius, arc-overlap and self-cross errors.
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
import { buildTrackGeometry, pointAtChainage, projectStopOnLine } from './trackCurves.js';

const MODE_COLORS = { tram: '#dc3545', railroad: '#6f42c1', subway: '#0d6efd', ferry: '#0ca678' };
const PREVIEW_PANE = 'tePreviewPane';

let editor = null;
let previewLayer = null;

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
              <div class="hint small" id="te_map_hint">Click the map to add a corner. Click a corner number to select it.</div>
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

    // Other lines of this mode are transparent map options. Clicking one asks before it replaces
    // the line being edited.
    for (const line of Array.isArray(state.trackLines) ? state.trackLines : []) {
        if (!line || line.id === editor.lineId || normalizeMode(line.mode) !== editor.mode) continue;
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

    // The line being edited. A refused shape shows its corner skeleton dashed.
    if (editor.corners.length >= 2) {
        if (geometry.ok && geometry.polyline.length >= 2) {
            L.polyline(geometry.polyline, {
                pane, color, weight: 5, opacity: 0.9, interactive: false
            }).addTo(layer);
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

    editor.corners.forEach((c, i) => {
        const lat = Number(c.lat), lon = Number(c.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const isEnd = i === 0 || i === editor.corners.length - 1;
        const radiusLabel = !isEnd && editor.mode !== 'ferry'
            ? (Number(c.radiusM) > 0 ? `R=${c.radiusM}` : 'R?')
            : '';
        const fill = editor.selected === i ? '#ffc107' : '#dc3545';
        const icon = L.divIcon({
            className: 'te-corner-icon',
            html: `<span style="background:${fill};">${i + 1}</span>`,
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
    if (!geometry.ok) {
        status.style.color = '#c92a2a';
        status.innerText = 'Cannot build this line:\n' + geometry.errors.map(e => '• ' + e.message).join('\n');
    } else if (editor.mode === 'ferry') {
        status.style.color = '#2b8a3e';
        status.innerText = 'OK. Ferry is schematic: sharp corners are allowed and no speed cap applies.';
    } else {
        status.style.color = '#2b8a3e';
        status.innerText = 'OK. The line builds with no rule errors.';
    }
    const summary = document.getElementById('te_summary');
    if (geometry.ok) {
        const cap = geometry.curveCapKmH != null ? `, curve speed cap ${Math.round(geometry.curveCapKmH)} km/h` : '';
        const first = editor.corners[0], last = editor.corners[editor.corners.length - 1];
        summary.innerText = `Length ${Math.round(geometry.lengthM)} m${cap} · ${editor.corners.length} corners · ${Math.round(Math.abs(last.lat - first.lat) * 111320)} m north–south span`;
    } else {
        summary.innerText = `${editor.corners.length} corners · the line has no valid shape yet`;
    }
    const saveBtn = document.getElementById('te_save');
    if (saveBtn) saveBtn.disabled = !geometry.ok;
}

function renderCornerTable() {
    if (!editor) return;
    const host = document.getElementById('te_corner_table');
    if (!host) return;
    if (!editor.corners.length) {
        host.innerHTML = `<div class="te-corner-box">
            <div class="te-section-title">Corners (0)</div>
            <div class="hint small" style="padding:8px;">No corners yet. Click the map to add the first corner. Corners 1 and the last are the line ends; interior corners carry the radius.</div>
        </div>`;
        return;
    }
    const rows = editor.corners.map((c, i) => {
        const isEnd = i === 0 || i === editor.corners.length - 1;
        const radiusCell = editor.mode === 'ferry'
            ? '<span class="hint small">no radius</span>'
            : isEnd
                ? '<span class="hint small">end point</span>'
                : `<input type="number" data-te-radius="${i}" min="1" step="1" value="${c.radiusM == null ? '' : esc(c.radiusM)}" placeholder="radius, m">`;
        return `<tr class="${editor.selected === i ? 'selected' : ''}">
            <td style="font-weight:bold;">${i + 1}${isEnd ? ' <span class="hint small">(end)</span>' : ''}</td>
            <td><input type="number" data-te-lat="${i}" step="0.0001" value="${Number(c.lat).toFixed(5)}"></td>
            <td><input type="number" data-te-lon="${i}" step="0.0001" value="${Number(c.lon).toFixed(5)}"></td>
            <td>${radiusCell}</td>
            <td><button type="button" class="cancel-btn" data-te-remove="${i}" style="padding:2px 7px;">Remove</button></td>
        </tr>`;
    }).join('');
    host.innerHTML = `<div class="te-corner-box">
        <div class="te-section-title">Corners (${editor.corners.length})</div>
        <div class="te-corner-scroll"><table class="te-corner-table">
            <thead><tr><th>#</th><th>Latitude</th><th>Longitude</th><th>Radius (m)</th><th></th></tr></thead>
            <tbody>${rows}</tbody></table></div>
    </div>`;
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
            editor.selected = null;
            renderCornerTable(); refreshPreview(); return;
        }
        if (ev.target.id === 'te_rule_add') {
            if (!editor || !RULE_MODES.includes(editor.mode)) return;
            const rows = editor.rules.speedByRadius || [];
            const last = rows[rows.length - 1] || { radiusM: editor.rules.minRadiusM, speedKmH: 30 };
            editor.rules.speedByRadius = rows.concat([{ radiusM: Number(last.radiusM) * 2, speedKmH: Number(last.speedKmH) + 10 }]);
            renderRules(); refreshPreview(); return;
        }
        const rmCorner = ev.target.getAttribute && ev.target.getAttribute('data-te-remove');
        if (rmCorner != null) {
            editor.corners.splice(Number(rmCorner), 1);
            editor.selected = null;
            renderCornerTable(); refreshPreview(); return;
        }
        const rmRule = ev.target.getAttribute && ev.target.getAttribute('data-rule-remove');
        if (rmRule != null) {
            editor.rules.speedByRadius.splice(Number(rmRule), 1);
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
        if (t.id === 'te_speed') { editor.speedKmH = Number(t.value) > 0 ? Number(t.value) : 20; refreshPreview(); return; }
        if (t.id === 'te_rule_min') { editor.rules.minRadiusM = Number(t.value); refreshPreview(); return; }
        if (t.id === 'te_rule_transition') { editor.rules.transitionSeconds = Number(t.value); refreshPreview(); return; }
        if (t.hasAttribute('data-te-lat')) {
            const i = Number(t.getAttribute('data-te-lat'));
            if (editor.corners[i]) { editor.corners[i].lat = Number(t.value); refreshPreview(); }
            return;
        }
        if (t.hasAttribute('data-te-lon')) {
            const i = Number(t.getAttribute('data-te-lon'));
            if (editor.corners[i]) { editor.corners[i].lon = Number(t.value); refreshPreview(); }
            return;
        }
        if (t.hasAttribute('data-te-radius')) {
            const i = Number(t.getAttribute('data-te-radius'));
            if (editor.corners[i]) {
                editor.corners[i].radiusM = t.value === '' ? null : Number(t.value);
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
        rulesOpen: false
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
// a click adds a corner (the default editor behaviour). Add Stop places an orphan stop of the
// editor's mode; Move Stop consumes the click while dragging is enabled on the markers.
export function handleGeometryEditorMapClick(latlng) {
    if (!editor || !latlng) return null;
    if (editor.moveStops) return { action: 'move' };
    if (editor.placeStops) return { action: 'stop', mode: editor.mode };
    const lat = Number(latlng.lat), lon = Number(latlng.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { action: 'corner' };
    const radiusM = editor.mode === 'ferry' ? null : (editor.rules ? editor.rules.minRadiusM : null);
    editor.corners.push({ lat, lon, radiusM });
    editor.selected = editor.corners.length - 1;
    renderCornerTable();
    refreshPreview();
    return { action: 'corner' };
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
    const corners = editor.corners.map((c, index) => {
        const isEnd = index === 0 || index === editor.corners.length - 1;
        return {
            lat: Number(c.lat),
            lon: Number(c.lon),
            radiusM: mode === 'ferry' || isEnd ? null : (c.radiusM == null || c.radiusM === '' ? null : Number(c.radiusM))
        };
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
    // Before the shape moves, record the chainage of any stop that sits on the OLD line but has
    // no stored chainage yet, so a radius change moves it with the line too.
    if (previousLine) {
        const oldRule = cleanRule || (previousLine.mode === 'ferry' ? null : (state.curveRules && state.curveRules[previousLine.mode]) || null);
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
    if (cleanRule) {
        state.curveRules = normalizeCurveRules({ ...state.curveRules, [mode]: cleanRule });
    }
    // Step 12: a stop that was placed on this line keeps its chainage and moves with it when a
    // radius change alters the shape.
    let movedStops = 0;
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || route.lineId !== line.id) continue;
            if (!route.stopChainage || typeof route.stopChainage !== 'object') continue;
            for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
                const id = ref && ref.id;
                const chainageM = route.stopChainage[id];
                if (!id || !Number.isFinite(Number(chainageM))) continue;
                const stop = state.stopDatabase[id];
                if (!stop) continue;
                const moved = pointAtChainage(line, cleanRule, Number(chainageM), editor.speedKmH);
                if (moved.ok) { stop.lat = moved.lat; stop.lon = moved.lon; movedStops++; }
            }
        }
    }
    const savedId = line.id;
    saveState();
    try { window.updateUI && window.updateUI(); } catch (_) {}
    import('./map.js').then(m => {
        try { m.updateAllLayerVisibilities && m.updateAllLayerVisibilities(); m.drawAllRoutes && m.drawAllRoutes(); } catch (_) {}
    }).catch(() => {});
    closeTrackEditor();
    return { ok: true, lineId: savedId, line, movedStops };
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
