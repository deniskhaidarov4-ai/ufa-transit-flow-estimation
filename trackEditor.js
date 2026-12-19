// trackEditor.js — the custom track editor modal.
//
// Opens from the route line picker in Route Settings. The planner clicks corners in the sketch
// canvas, gives each interior corner a radius and edits the mode's curve rules. The preview is
// built by trackCurves.buildTrackGeometry() on every change: straights between corners, circular
// arcs with the planner's radii, and transition curves when the rule has transitionSeconds > 0.
// Live checks show the minimum-radius, arc-overlap and self-cross errors. The editor never
// shrinks a radius by itself; a refused shape cannot be saved.
//
// Ferry is schematic: there are no radius fields and no rules.
import { state } from './state.js';
import { saveState } from './firebase.js';
import { normalizeMode, modeLabel } from './transitModes.js';
import {
    TRACK_MODES, RULE_MODES, validateCurveRule, normalizeCurveRules,
    defaultCurveRules, defaultTrackLineName, newTrackLineId, routeDesignSpeedKmH
} from './trackModel.js';
import { buildTrackGeometry, pointAtChainage, projectStopOnLine } from './trackCurves.js';

const VIEW_W = 760;
const VIEW_H = 300;
const DEFAULT_CENTER = { lat: 54.7388, lon: 55.9721, spanLat: 0.035, spanLon: 0.07 };

// State the Route Settings dialog can set to remember the line it wants selected after a save.
let editor = null;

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

function boundsFor(corners) {
    if (!corners.length) {
        return {
            minLat: DEFAULT_CENTER.lat - DEFAULT_CENTER.spanLat / 2,
            maxLat: DEFAULT_CENTER.lat + DEFAULT_CENTER.spanLat / 2,
            minLon: DEFAULT_CENTER.lon - DEFAULT_CENTER.spanLon / 2,
            maxLon: DEFAULT_CENTER.lon + DEFAULT_CENTER.spanLon / 2
        };
    }
    const lats = corners.map(c => Number(c.lat));
    const lons = corners.map(c => Number(c.lon));
    let minLat = Math.min(...lats), maxLat = Math.max(...lats);
    let minLon = Math.min(...lons), maxLon = Math.max(...lons);
    let spanLat = Math.max(maxLat - minLat, 0.01);
    let spanLon = Math.max(maxLon - minLon, 0.02);
    if (corners.length === 1) {
        minLat -= spanLat * 0.5; maxLat += spanLat * 0.5;
        minLon -= spanLon * 0.5; maxLon += spanLon * 0.5;
    }
    const padLat = spanLat * 0.18, padLon = spanLon * 0.18;
    minLat -= padLat; maxLat += padLat; minLon -= padLon; maxLon += padLon;
    return { minLat, maxLat, minLon, maxLon };
}

function toSvg(lat, lon, b) {
    const x = ((Number(lon) - b.minLon) / (b.maxLon - b.minLon)) * VIEW_W;
    const y = VIEW_H - ((Number(lat) - b.minLat) / (b.maxLat - b.minLat)) * VIEW_H;
    return { x, y };
}

function fromSvg(x, y, b) {
    const lon = b.minLon + (x / VIEW_W) * (b.maxLon - b.minLon);
    const lat = b.minLat + ((VIEW_H - y) / VIEW_H) * (b.maxLat - b.minLat);
    return { lat, lon };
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
            <div class="modal-content" style="max-width: 680px; width: 680px; max-height: calc(100vh - 24px); overflow-y: auto; pointer-events: auto;">
              <h3 id="te_title">Geometry editor</h3>
              <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
                <div style="flex:1 1 160px;"><label style="font-size:11px; font-weight:bold; display:block;">Mode</label><select id="te_mode" style="width:100%;"></select></div>
                <div style="flex:1 1 220px;"><label style="font-size:11px; font-weight:bold; display:block;">Line</label><select id="te_line" style="width:100%;"></select></div>
              </div>
              <div class="hint small" id="te_mode_label" style="margin-bottom: 6px;"></div>
              <div id="te_view" style="position: relative; border: 1px solid #dee2e6; border-radius: 6px; height: 300px; background: #f8f9fa; overflow: hidden; cursor: crosshair;">
                <svg id="te_svg" width="100%" height="100%" viewBox="0 0 ${VIEW_W} ${VIEW_H}" preserveAspectRatio="xMidYMid meet" style="display:block;"></svg>
                <div id="te_empty" class="hint small" style="position:absolute; left:12px; bottom:10px; background:rgba(255,255,255,.85); padding:3px 8px; border-radius:4px;">Click the canvas to add corners. Click near an existing corner to select it.</div>
              </div>
              <div style="display:flex; gap:8px; align-items:flex-end; margin-top:8px; flex-wrap:wrap;">
                <div style="flex:1 1 180px;"><label style="font-size:11px; font-weight:bold; display:block;">Line name</label><input id="te_name" type="text" style="width:100%;"></div>
                <div style="flex:0 0 130px;"><label style="font-size:11px; font-weight:bold; display:block;">Design speed (km/h)</label><input id="te_speed" type="number" min="1" max="250" step="1" style="width:100%;"></div>
                <button id="te_add_corner" class="cancel-btn" type="button">Add corner</button>
                <button id="te_remove_corner" class="cancel-btn" type="button">Remove last</button>
              </div>
              <div id="te_corner_table" style="margin-top:8px; max-height:130px; overflow:auto;"></div>
              <div id="te_rules" style="margin-top:8px;"></div>
              <div id="te_status" style="margin-top:8px; font-size:12px; white-space:pre-line;"></div>
              <div id="te_summary" style="margin-top:4px; font-size:12px; color:#495057;"></div>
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

function refreshPreview() {
    const modal = document.getElementById('trackEditorModal');
    if (!modal || !editor) return;
    const svg = document.getElementById('te_svg');
    const b = editor.bounds || boundsFor(editor.corners);
    const geometry = geometryNow();
    const parts = [];
    parts.push(`<rect x="0" y="0" width="${VIEW_W}" height="${VIEW_H}" fill="#f8f9fa"/>`);
    // Faint grid so the sketch reads as a drawing surface.
    for (let x = 40; x < VIEW_W; x += 40) parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${VIEW_H}" stroke="#e9ecef" stroke-width="1"/>`);
    for (let y = 40; y < VIEW_H; y += 40) parts.push(`<line x1="0" y1="${y}" x2="${VIEW_W}" y2="${y}" stroke="#e9ecef" stroke-width="1"/>`);

    // If the shape is refused, still show the corner skeleton dashed so the planner sees the corners.
    if (!geometry.ok && editor.corners.length >= 2) {
        const pts = editor.corners.map(c => toSvg(c.lat, c.lon, b)).map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        parts.push(`<polyline points="${pts}" fill="none" stroke="#adb5bd" stroke-width="2" stroke-dasharray="6 5"/>`);
    }
    if (geometry.ok && geometry.polyline.length >= 2) {
        const pts = geometry.polyline.map(([lat, lon]) => toSvg(lat, lon, b)).map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        parts.push(`<polyline points="${pts}" fill="none" stroke="#0d6efd" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`);
    }
    editor.corners.forEach((c, i) => {
        const p = toSvg(c.lat, c.lon, b);
        const isEnd = i === 0 || i === editor.corners.length - 1;
        const radiusLabel = !isEnd && editor.mode !== 'ferry'
            ? (Number(c.radiusM) > 0 ? `R=${c.radiusM}` : 'R?')
            : '';
        parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="6" fill="${editor.selected === i ? '#ffc107' : '#dc3545'}" stroke="#fff" stroke-width="2"/>`);
        parts.push(`<text x="${(p.x + 9).toFixed(1)}" y="${(p.y - 7).toFixed(1)}" font-size="11" fill="#212529" font-weight="bold">${i + 1}${radiusLabel ? ' · ' + esc(radiusLabel) : ''}</text>`);
    });
    svg.innerHTML = parts.join('');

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
        host.innerHTML = '<div class="hint small">No corners yet. Click the canvas to add the first corner. Corners 1 and the last are the line ends; interior corners carry the radius.</div>';
        return;
    }
    const rows = editor.corners.map((c, i) => {
        const isEnd = i === 0 || i === editor.corners.length - 1;
        const radiusCell = editor.mode === 'ferry'
            ? '<span class="hint small">no radius (schematic)</span>'
            : isEnd
                ? '<span class="hint small">end point</span>'
                : `<input type="number" data-te-radius="${i}" min="1" step="1" value="${c.radiusM == null ? '' : esc(c.radiusM)}" placeholder="radius, m" style="width:90px;">`;
        return `<tr>
            <td style="padding:2px 4px; font-weight:bold;">${i + 1}${isEnd ? ' (end)' : ''}</td>
            <td style="padding:2px 4px;"><input type="number" data-te-lat="${i}" step="0.0001" value="${Number(c.lat).toFixed(5)}" style="width:105px;"></td>
            <td style="padding:2px 4px;"><input type="number" data-te-lon="${i}" step="0.0001" value="${Number(c.lon).toFixed(5)}" style="width:105px;"></td>
            <td style="padding:2px 4px;">${radiusCell}</td>
            <td style="padding:2px 4px;"><button type="button" class="cancel-btn" data-te-remove="${i}" style="padding:2px 7px;">Remove</button></td>
        </tr>`;
    }).join('');
    host.innerHTML = `<table style="width:100%; font-size:12px; border-collapse:collapse;">
        <thead><tr style="text-align:left; color:#6c757d;"><th>Corner</th><th>Latitude</th><th>Longitude</th><th>Radius</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table>`;
}

function renderRules() {
    if (!editor) return;
    const host = document.getElementById('te_rules');
    if (!host) return;
    if (!RULE_MODES.includes(editor.mode)) {
        host.innerHTML = '<div class="hint small" style="background:#e7f5ff; border:1px solid #a5d8ff; border-radius:6px; padding:6px 8px;">Ferry track is schematic: no minimum radius, no transition curve and no curve speed cap. Sharp corners are allowed.</div>';
        return;
    }
    const rule = editor.rules;
    const rows = (rule.speedByRadius || []).map((row, i) => `
        <tr>
            <td style="padding:2px 4px;"><input type="number" data-rule-radius="${i}" min="1" step="1" value="${esc(row.radiusM)}" style="width:90px;"> m</td>
            <td style="padding:2px 4px;"><input type="number" data-rule-speed="${i}" min="1" step="1" value="${esc(row.speedKmH)}" style="width:90px;"> km/h</td>
            <td style="padding:2px 4px;"><button type="button" class="cancel-btn" data-rule-remove="${i}" style="padding:2px 7px;">Remove</button></td>
        </tr>`).join('');
    host.innerHTML = `<div style="border:1px solid #dee2e6; border-radius:6px; padding:8px; font-size:12px;">
        <div style="font-weight:bold; margin-bottom:4px;">Curve rules for ${esc(modeLabel(editor.mode))}</div>
        <div style="display:flex; gap:14px; flex-wrap:wrap; margin-bottom:6px;">
            <label>Minimum radius: <input type="number" id="te_rule_min" min="1" step="1" value="${esc(rule.minRadiusM)}" style="width:80px;"> m</label>
            <label>Transition time: <input type="number" id="te_rule_transition" min="0" step="0.5" value="${esc(rule.transitionSeconds)}" style="width:70px;"> s</label>
        </div>
        <table style="border-collapse:collapse;"><thead><tr style="text-align:left; color:#6c757d;"><th>Radius at or below</th><th>Max speed on the arc</th><th></th></tr></thead><tbody>${rows}</tbody></table>
        <button type="button" class="cancel-btn" id="te_rule_add" style="margin-top:5px; padding:2px 8px;">Add speed row</button>
        <div class="hint small" style="margin-top:4px;">A speed row below the minimum radius is refused. The minimum radius itself is a hard limit, not a speed row.</div>
    </div>`;
}

function wireModal() {
    const modal = document.getElementById('trackEditorModal');
    if (!modal || modal.dataset.wired === '1') return;
    modal.dataset.wired = '1';

    modal.addEventListener('click', (ev) => {
        if (!editor) return;
        if (ev.target.id === 'te_cancel') { closeTrackEditor(); return; }
        if (ev.target.id === 'te_save') { saveTrackEditor(); return; }
        if (ev.target.id === 'te_add_corner') {
            const b = editor.bounds || boundsFor(editor.corners);
            const lat = (b.minLat + b.maxLat) / 2;
            const lon = (b.minLon + b.maxLon) / 2 + (editor.corners.length % 5) * 0.004;
            editor.corners.push({ lat, lon, radiusM: editor.mode === 'ferry' ? null : (editor.rules ? editor.rules.minRadiusM : null) });
            editor.selected = editor.corners.length - 1;
            renderCornerTable(); refreshPreview(); return;
        }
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

    modal.addEventListener('change', (ev) => {
        if (!editor) return;
        const t = ev.target;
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
            if (editor.corners[i]) { editor.corners[i].lat = Number(t.value); editor.bounds = boundsFor(editor.corners); refreshPreview(); }
            return;
        }
        if (t.hasAttribute('data-te-lon')) {
            const i = Number(t.getAttribute('data-te-lon'));
            if (editor.corners[i]) { editor.corners[i].lon = Number(t.value); editor.bounds = boundsFor(editor.corners); refreshPreview(); }
            return;
        }
        if (t.hasAttribute('data-te-radius')) {
            const i = Number(t.getAttribute('data-te-radius'));
            if (editor.corners[i]) {
                editor.corners[i].radiusM = t.value === '' ? null : Number(t.value);
                refreshPreview();
                // Keep the corner labels in the sketch current without rebuilding the focused input.
                const svg = document.getElementById('te_svg');
                if (svg) {
                    const b = editor.bounds || boundsFor(editor.corners);
                    const label = svg.querySelectorAll('text')[i];
                    if (label) {
                        const p = toSvg(editor.corners[i].lat, editor.corners[i].lon, b);
                        label.setAttribute('x', (p.x + 9).toFixed(1));
                        label.setAttribute('y', (p.y - 7).toFixed(1));
                        label.textContent = `${i + 1} · ${editor.corners[i].radiusM > 0 ? 'R=' + editor.corners[i].radiusM : 'R?'}`;
                    }
                }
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

    const svg = document.getElementById('te_svg');
    svg.addEventListener('click', (ev) => {
        if (!editor) return;
        const rect = svg.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = ((ev.clientX - rect.left) / rect.width) * VIEW_W;
        const y = ((ev.clientY - rect.top) / rect.height) * VIEW_H;
        const b = editor.bounds || boundsFor(editor.corners);
        const pt = fromSvg(x, y, b);
        // A click on an existing corner selects it instead of adding a duplicate.
        let nearest = -1, nearestPx = Infinity;
        editor.corners.forEach((c, i) => {
            const p = toSvg(c.lat, c.lon, b);
            const d = Math.hypot(p.x - x, p.y - y);
            if (d < nearestPx) { nearestPx = d; nearest = i; }
        });
        if (nearest >= 0 && nearestPx <= 10) { editor.selected = nearest; refreshPreview(); return; }
        const radiusM = editor.mode === 'ferry' ? null : (editor.rules ? editor.rules.minRadiusM : null);
        editor.corners.push({ lat: pt.lat, lon: pt.lon, radiusM });
        editor.selected = editor.corners.length - 1;
        renderCornerTable(); refreshPreview();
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
        // Bounds stay fixed while corners are added by clicks, so each click lands where the
        // planner clicked. Editing latitude or longitude re-fits the view on purpose.
        bounds: boundsFor(clone(corners)),
        selected: null
    };
    if (!ruleModes) editor.rules = null;
    document.getElementById('te_title').innerText = existing ? 'Edit custom track line' : 'Create custom track line';
    document.getElementById('te_mode_label').innerText = `${modeLabel(wanted)} · ${ruleModes ? 'minimum radius, transition curve and curve speed cap apply.' : 'schematic line, no curve rules.'} · Click the map outside this panel to place orphan ${modeLabel(wanted)} stops.`;
    fillEditorModeSelect(document.getElementById('te_mode'), wanted);
    fillEditorLineSelect(document.getElementById('te_line'), wanted, existing ? existing.id : null);
    document.getElementById('te_name').value = editor.name;
    document.getElementById('te_speed').value = editor.speedKmH;
    renderCornerTable();
    renderRules();
    refreshPreview();
}

// The mode of the open geometry editor, or null when the editor is closed. The map uses this
// as a separate placement level: a click places an orphan stop of this mode, not an active-route stop.
export function getGeometryEditorMode() {
    return editor ? editor.mode : null;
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
    document.getElementById('trackEditorModal')?.classList.remove('show');
    editor = null;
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
