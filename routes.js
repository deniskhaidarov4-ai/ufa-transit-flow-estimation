import { state } from './state.js';
import { t } from './i18n.js';
import { map, updateAllLayerVisibilities, drawAllRoutes } from './map.js';
import { saveState, queueHistoryAction } from './firebase.js';
import { normalizeRouteService } from './operatingModel.js';
import { TRANSIT_MODES, MODE_LABELS, DEFAULT_TRANSIT_MODE, normalizeMode, routeModeLocked } from './transitModes.js';
import { normalizeRouteNumber, normalizeRouteName, normalizeRouteScope, routeNumberConflict, freeRouteKey } from './routeIdentity.js';
import { TRACK_MODES, normalizeCurveRules, RULE_MODES, routeDesignSpeedKmH, normalizeRouteLineSequence, normalizeRouteStopPositions, lineStopOf } from './trackModel.js';
import { buildTrackGeometry, projectStopOnLine, routeLineSequenceOf, routeStopPositionsOf, routeSwitchProblems, CLOSED_LOOP_TOLERANCE_M } from './trackCurves.js';
import { newRouteUid } from './schemeLibrary.js';

function fillModeSelect(select, selected) {
    if (!select) return;
    select.innerHTML = '';
    const wanted = normalizeMode(selected);
    for (const mode of TRANSIT_MODES) {
        const opt = document.createElement('option');
        opt.value = mode;
        opt.innerText = t('mode.' + mode);
        if (mode === wanted) opt.selected = true;
        select.appendChild(opt);
    }
    select.value = wanted;
}

window.selectRoute = function(op, rte) {
    if (state.isViewingShared) return; 
    state.activeOperatorName = op; 
    state.activeRouteName = rte;
    state._insertAfterStopId = null;
    state._insertAfterIndex = null;
    state._manageStopsSig = null;
    // Mark this route as 'mine' only when I select it myself in this session.
    // A saved route from another user will not have this flag set when loaded.
    state._activeRouteMine = true;
    if (!state.operators[op].visible) { state.operators[op].visible = true; updateAllLayerVisibilities(); }
    if (!state.operators[op].routes[rte].visible) { state.operators[op].routes[rte].visible = true; updateAllLayerVisibilities(); }
    saveState(); 
    window.updateUI();
    window.updateRoutePaths();
};

window.toggleOperatorVisibility = (op, isVisible) => { 
    state.operators[op].visible = isVisible; 
    updateAllLayerVisibilities(); 
    drawAllRoutes(); 
    saveState(); 
    // The vehicles on the map follow the routes that are switched on, so the picture cannot go
    // stale the moment a route is hidden.
    if (window.refreshSimulationBuses) window.refreshSimulationBuses();
};

window.toggleRouteVisibility = (op, rte, isVisible) => { 
    state.operators[op].routes[rte].visible = isVisible; 
    updateAllLayerVisibilities(); 
    drawAllRoutes(); 
    saveState(); 
    if (window.refreshSimulationBuses) window.refreshSimulationBuses();
};

window.toggleRouteCategory = (op, rte) => { 
    if (state.isViewingShared) return; 
    const route = state.operators[op].routes[rte]; 
    route.category = route.category === "current" ? "proposed" : "current"; 
    saveState(); window.updateUI(); 
};

window.openRouteSettings = function(op, rte) {
    if (state.isViewingShared) return;
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    const route = state.operators[op].routes[rte];
    document.getElementById('rs_name').value = normalizeRouteNumber(route.number, rte);
    const routeNameInput = document.getElementById('rs_label');
    if (routeNameInput) routeNameInput.value = normalizeRouteName(route.name);
    document.getElementById('rs_category').value = route.category || "current";
    const scopeSelect = document.getElementById('rs_scope');
    if (scopeSelect) scopeSelect.value = normalizeRouteScope(route.scope);
    document.getElementById('rs_color').value = '#' + String(route.color || '0d6efd').replace(/^#/, '');
    const locked = routeModeLocked(route);
    const modeSelect = document.getElementById('rs_mode');
    fillModeSelect(modeSelect, route.mode);
    if (modeSelect) modeSelect.disabled = locked;
    const modeHint = document.getElementById('rs_mode_hint');
    if (modeHint) modeHint.innerText = locked
        ? t('ui.routeSettings.modeLocked')
        : t('ui.routeSettings.modeOpen');
    const opSelect = document.getElementById('rs_operator'); opSelect.innerHTML = ""; for (let o in state.operators) { const opt = document.createElement('option'); opt.value = o; opt.innerText = o; if (o === op) opt.selected = true; opSelect.appendChild(opt); }
    routeSettingsDraft = null;
    if (modeSelect) modeSelect.onchange = () => renderRouteLinePanel(op, rte, modeSelect.value);
    renderRouteLinePanel(op, rte);
    document.getElementById('routeSettingsModal').classList.add('show'); window.currentSettingsContext = { op, rte };
};

// Step 11/12: the line sequence and stop-position list inside Route Settings.
// A route runs along an ordered sequence of lines of its own mode. A switch between two lines
// names the exit point of the previous line and the entry point of the next line. Edits stay in
// a draft until Apply.
let routeSettingsDraft = null;

function lineOptionsForMode(mode) {
    const wanted = normalizeMode(mode);
    return (Array.isArray(state.trackLines) ? state.trackLines : []).filter(l => l && normalizeMode(l.mode) === wanted);
}

function findLineById(lineId) {
    return (Array.isArray(state.trackLines) ? state.trackLines : []).find(l => l && l.id === lineId) || null;
}

function lineNodeChainages(line, rule, speed) {
    const nodes = Array.isArray(line && line.nodes) ? line.nodes : [];
    const segments = Array.isArray(line && line.segments) ? line.segments : [];
    const geometry = buildTrackGeometry({ nodes, segments }, rule, speed);
    if (!geometry.ok) return null;
    return nodes.map((_, index) => {
        if (index === 0) return 0;
        const segment = geometry.segments && geometry.segments[index - 1];
        return segment && Number.isFinite(segment.endChainageM) ? segment.endChainageM : null;
    });
}

// Every line that touches this node: its own stored connection, and any other line whose node
// connects to this line at the same start/end/interior point. The second case covers junction
// nodes added to the host line when another line was connected to it.
function connectedLineNames(line, node, index, chainages, allLines, mode) {
    const names = [];
    const add = (name) => { if (name && !names.includes(name)) names.push(name); };
    const direct = node && node.connection ? findLineById(node.connection.lineId) : null;
    if (direct) add(direct.name || direct.id);
    if (!line || !node) return names;
    const nodeCount = Array.isArray(line.nodes) ? line.nodes.length : 0;
    for (const other of Array.isArray(allLines) ? allLines : []) {
        if (!other || other.id === line.id || normalizeMode(other.mode) !== mode) continue;
        for (const otherNode of Array.isArray(other.nodes) ? other.nodes : []) {
            const connection = otherNode && otherNode.connection;
            if (!connection || connection.lineId !== line.id) continue;
            let matches = false;
            if (connection.at === 'start') matches = index === 0;
            else if (connection.at === 'end') matches = index === nodeCount - 1;
            else if (connection.at === 'interior') {
                const chainage = chainages ? chainages[index] : null;
                matches = Number.isFinite(chainage) && Number.isFinite(Number(connection.chainageM))
                    && Math.abs(chainage - Number(connection.chainageM)) <= CLOSED_LOOP_TOLERANCE_M;
            }
            if (matches) add(other.name || other.id);
        }
    }
    return names;
}

function nodeOptionLabel(line, node, index, connectedNames = []) {
    const parts = [t('ui.routeLines.pointLabel', { number: index + 1 })];
    if (index === 0) parts.push(t('ui.geom.pointStart'));
    else if (index === line.nodes.length - 1) parts.push(t('ui.geom.pointEnd'));
    if (connectedNames.length) parts.push(t('ui.routeLines.pointConnectsTo', { line: connectedNames.join(', ') }));
    return parts.join(' — ');
}

function switchProblemText(code) {
    if (code === 'switch-line-unusable') return t('ui.routeLines.switchLineUnusable');
    if (code === 'switch-node-missing') return t('ui.routeLines.switchNodeMissing');
    if (code === 'switch-not-connected') return t('ui.routeLines.switchNotConnected');
    if (code === 'switch-gap') return t('ui.routeLines.switchGap');
    return t('ui.routeLines.switchInvalid');
}

function renderRouteSequenceEditor() {
    const host = document.getElementById('rs_line_sequence');
    const addBtn = document.getElementById('rs_add_line');
    const draft = routeSettingsDraft;
    if (!host || !draft) return;
    const mode = draft.mode;
    const lines = lineOptionsForMode(mode);
    const draftRoute = state.operators?.[draft.op]?.routes?.[draft.rte];
    const rule = RULE_MODES.includes(mode) ? normalizeCurveRules(state.curveRules)[mode] : null;
    const speed = routeDesignSpeedKmH(draftRoute, state.modelConstants?.speedKmH);
    host.innerHTML = '';
    if (!draft.lines.length) {
        const empty = document.createElement('span');
        empty.className = 'hint small';
        empty.innerText = t('ui.routeSettings.noLine');
        host.appendChild(empty);
    }
    if (addBtn) {
        addBtn.onclick = () => {
            draft.lines.push({ lineId: '' });
            renderRouteLinePanel(draft.op, draft.rte, mode);
        };
    }
    draft.lines.forEach((item, index) => {
        const row = document.createElement('div');
        row.className = 'rs-seq-row';

        const head = document.createElement('div');
        head.className = 'rs-seq-head';
        const label = document.createElement('span');
        label.className = 'rs-seq-index';
        label.innerText = t('ui.routeLines.lineLabel', { number: index + 1 });
        head.appendChild(label);
        const up = document.createElement('button');
        up.type = 'button'; up.className = 'cancel-btn rs-seq-btn'; up.innerText = '↑';
        up.title = t('ui.routeLines.moveEarlier'); up.disabled = index === 0;
        up.onclick = () => {
            if (index === 0) return;
            const prev = draft.lines[index - 1];
            draft.lines[index - 1] = draft.lines[index];
            draft.lines[index] = prev;
            renderRouteLinePanel(draft.op, draft.rte, mode);
        };
        const down = document.createElement('button');
        down.type = 'button'; down.className = 'cancel-btn rs-seq-btn'; down.innerText = '↓';
        down.title = t('ui.routeLines.moveLater'); down.disabled = index === draft.lines.length - 1;
        down.onclick = () => {
            if (index === draft.lines.length - 1) return;
            const next = draft.lines[index + 1];
            draft.lines[index + 1] = draft.lines[index];
            draft.lines[index] = next;
            renderRouteLinePanel(draft.op, draft.rte, mode);
        };
        const remove = document.createElement('button');
        remove.type = 'button'; remove.className = 'cancel-btn rs-seq-btn'; remove.innerText = '✕';
        remove.title = t('ui.routeLines.removeTitle');
        remove.onclick = () => {
            draft.lines.splice(index, 1);
            renderRouteLinePanel(draft.op, draft.rte, mode);
        };
        head.append(up, down, remove);
        row.appendChild(head);

        const lineSelect = document.createElement('select');
        lineSelect.dataset.rsSeq = 'line';
        const placeholder = document.createElement('option');
        placeholder.value = ''; placeholder.innerText = t('ui.routeLines.selectLine');
        lineSelect.appendChild(placeholder);
        for (const line of lines) {
            const opt = document.createElement('option');
            opt.value = line.id;
            opt.innerText = t('ui.routeLines.lineOption', { name: line.name || line.id, points: (line.nodes || []).length });
            lineSelect.appendChild(opt);
        }
        lineSelect.value = lines.some(l => l.id === item.lineId) ? item.lineId : '';
        lineSelect.onchange = () => {
            draft.lines[index] = { lineId: lineSelect.value };
            renderRouteLinePanel(draft.op, draft.rte, mode);
        };
        row.appendChild(lineSelect);

        const line = lines.find(l => l.id === item.lineId) || null;
        const chainages = line ? lineNodeChainages(line, rule, speed) : null;
        const nodeSelect = (field, emptyText) => {
            const sel = document.createElement('select');
            sel.dataset.rsSeq = field;
            const none = document.createElement('option');
            none.value = ''; none.innerText = emptyText;
            sel.appendChild(none);
            const nodes = line && Array.isArray(line.nodes) ? line.nodes : [];
            nodes.forEach((node, ni) => {
                const opt = document.createElement('option');
                opt.value = node.id;
                const names = connectedLineNames(line, node, ni, chainages, lines, mode);
                opt.innerText = nodeOptionLabel(line, node, ni, names);
                sel.appendChild(opt);
            });
            const current = item[field] || '';
            sel.value = nodes.some(n => n && n.id === current) ? current : '';
            sel.disabled = !line || !nodes.length;
            sel.onchange = () => {
                const entry = { ...draft.lines[index], lineId: item.lineId };
                if (sel.value) entry[field] = sel.value; else delete entry[field];
                draft.lines[index] = entry;
                renderRouteLinePanel(draft.op, draft.rte, mode);
            };
            return sel;
        };
        const nodesRow = document.createElement('div');
        nodesRow.className = 'rs-seq-nodes';
        const enterWrap = document.createElement('label');
        enterWrap.className = 'rs-seq-node';
        enterWrap.innerText = t('ui.routeLines.enter');
        enterWrap.appendChild(nodeSelect('enterNodeId', t('ui.routeLines.startOfLine')));
        const exitWrap = document.createElement('label');
        exitWrap.className = 'rs-seq-node';
        exitWrap.innerText = t('ui.routeLines.exit');
        exitWrap.appendChild(nodeSelect('exitNodeId', t('ui.routeLines.endOfLine')));
        nodesRow.append(enterWrap, exitWrap);
        row.appendChild(nodesRow);

        if (index + 1 < draft.lines.length) {
            const nextItem = draft.lines[index + 1];
            const problem = !item.lineId || !nextItem.lineId
                ? { code: 'switch-line-unusable' }
                : (routeSwitchProblems({ mode, lines: [item, nextItem] }, state.trackLines)[0] || null);
            const status = document.createElement('div');
            status.className = 'hint small';
            status.style.marginTop = '2px';
            if (problem) {
                status.style.color = '#c92a2a';
                status.innerText = t('ui.routeLines.switchLineProblem', { number: index + 2, problem: switchProblemText(problem.code) });
            } else {
                status.style.color = '#2b8a3e';
                status.innerText = t('ui.routeLines.switchLineConnected', { number: index + 2 });
            }
            row.appendChild(status);
        }
        host.appendChild(row);
    });
}

function renderRouteStopsReport() {
    const stopsHost = document.getElementById('rs_line_stops');
    const draft = routeSettingsDraft;
    if (!stopsHost || !draft) return;
    const route = state.operators?.[draft.op]?.routes?.[draft.rte];
    if (!route) { stopsHost.innerHTML = ''; return; }
    const mode = draft.mode;
    const sequence = draft.lines.filter(entry => entry && entry.lineId);
    stopsHost.innerHTML = '';
    if (!sequence.length) {
        const empty = document.createElement('span');
        empty.className = 'hint small';
        empty.innerText = t('ui.routeLines.addLineForStops');
        stopsHost.appendChild(empty);
        return;
    }
    const rule = RULE_MODES.includes(mode) ? normalizeCurveRules(state.curveRules)[mode] : null;
    const speed = routeDesignSpeedKmH(route, state.modelConstants?.speedKmH);
    const lineIds = new Set(sequence.map(entry => entry.lineId));
    const stopRow = (id, name, text, showButton) => {
        const div = document.createElement('div');
        div.style.marginBottom = '3px';
        div.appendChild(document.createTextNode('• '));
        const bold = document.createElement('b');
        bold.innerText = name;
        div.appendChild(bold);
        div.appendChild(document.createTextNode(' ' + text + ' '));
        if (showButton) {
            const btn = document.createElement('button');
            btn.type = 'button'; btn.className = 'cancel-btn'; btn.innerText = t('ui.routeSettings.moveToLine');
            btn.style.padding = '1px 7px'; btn.style.marginLeft = '4px';
            btn.dataset.rsSnapStop = id;
            div.appendChild(btn);
        }
        return div;
    };
    for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
        const stop = ref && state.stopDatabase[ref.id];
        if (!stop) continue;
        const stored = draft.stopPositions && draft.stopPositions[ref.id];
        if (stored && lineIds.has(stored.lineId)) {
            const line = findLineById(stored.lineId);
            const lineName = line ? (line.name || line.id) : stored.lineId;
            stopsHost.appendChild(stopRow(ref.id, stop.name || ref.id, t('ui.routeLines.chainage', { line: lineName, meters: Math.round(stored.chainageM) }), false));
            continue;
        }
        // A stop placed on a line in the geometry editor already belongs to that line: its
        // chainage is shown with no manual Move to line button.
        let attached = null;
        for (const entry of sequence) {
            const line = findLineById(entry.lineId);
            const row = lineStopOf(line, ref.id);
            if (row) { attached = { line, row }; break; }
        }
        if (attached) {
            const lineName = attached.line ? (attached.line.name || attached.line.id) : '';
            stopsHost.appendChild(stopRow(ref.id, stop.name || ref.id, t('ui.routeLines.chainage', { line: lineName, meters: Math.round(attached.row.chainageM) }), false));
            continue;
        }
        const coord = draft.stopCoords && draft.stopCoords[ref.id] ? draft.stopCoords[ref.id] : stop;
        let best = null;
        for (const entry of sequence) {
            const line = findLineById(entry.lineId);
            if (!line) continue;
            const snap = projectStopOnLine(line, rule, coord.lat, coord.lon, speed);
            if (snap.ok && (!best || snap.distanceM < best.snap.distanceM)) best = { line, snap };
        }
        if (!best) {
            stopsHost.appendChild(stopRow(ref.id, stop.name || ref.id, t('ui.routeLines.stopNoShape'), false));
        } else {
            const text = best.snap.distanceM <= 40
                ? t('ui.routeLines.offLine', { meters: Math.round(best.snap.distanceM) })
                : t('ui.routeLines.nearestLine', { meters: Math.round(best.snap.distanceM) });
            stopsHost.appendChild(stopRow(ref.id, stop.name || ref.id, text, true));
        }
    }
    if (!stopsHost.childNodes.length) {
        const empty = document.createElement('span');
        empty.className = 'hint small';
        empty.innerText = t('ui.routeLines.noStopsYet');
        stopsHost.appendChild(empty);
    }
}

function renderRouteLinePanel(op, rte, modeOverride) {
    const route = state.operators?.[op]?.routes?.[rte];
    if (!route) return;
    const mode = normalizeMode(modeOverride || route.mode);
    const row = document.getElementById('rs_line_row');
    const hint = document.getElementById('rs_line_hint');
    if (!row) return;
    const isTrack = TRACK_MODES.includes(mode);
    row.style.display = isTrack ? '' : 'none';
    if (!isTrack) {
        routeSettingsDraft = null;
        return;
    }
    if (!routeSettingsDraft || routeSettingsDraft.op !== op || routeSettingsDraft.rte !== rte) {
        routeSettingsDraft = {
            op, rte,
            mode: normalizeMode(route.mode),
            lines: routeLineSequenceOf(route).map(entry => ({ ...entry })),
            stopPositions: routeStopPositionsOf(route),
            stopCoords: {}
        };
    }
    const draft = routeSettingsDraft;
    if (draft.mode !== mode) {
        draft.mode = mode;
        draft.lines = [];
        draft.stopPositions = {};
        draft.stopCoords = {};
    }
    const modeChanged = mode !== normalizeMode(route.mode);
    if (hint) hint.innerText = modeChanged
        ? t('ui.routeSettings.lineOtherModeMulti')
        : t('ui.routeSettings.lineSharedMulti');
    renderRouteSequenceEditor();

    const stopsHost = document.getElementById('rs_line_stops');
    if (stopsHost) {
        stopsHost.onclick = (ev) => {
            const btn = ev.target.closest && ev.target.closest('[data-rs-snap-stop]');
            if (!btn || !routeSettingsDraft) return;
            const stopId = btn.getAttribute('data-rs-snap-stop');
            const stop = state.stopDatabase[stopId];
            if (!stop) return;
            const current = routeSettingsDraft;
            const coord = current.stopCoords && current.stopCoords[stopId] ? current.stopCoords[stopId] : stop;
            const rule = RULE_MODES.includes(mode) ? normalizeCurveRules(state.curveRules)[mode] : null;
            const speed = routeDesignSpeedKmH(route, state.modelConstants?.speedKmH);
            let best = null;
            for (const entry of current.lines) {
                const line = entry && findLineById(entry.lineId);
                if (!line) continue;
                const snap = projectStopOnLine(line, rule, coord.lat, coord.lon, speed);
                if (snap.ok && (!best || snap.distanceM < best.snap.distanceM)) best = { line, snap };
            }
            if (!best) return alert(t('ui.alert.selectedLinesNoShape'));
            current.stopCoords = current.stopCoords || {};
            current.stopCoords[stopId] = { lat: best.snap.lat, lon: best.snap.lon };
            current.stopPositions = current.stopPositions || {};
            current.stopPositions[stopId] = { lineId: best.line.id, chainageM: best.snap.chainageM };
            renderRouteLinePanel(current.op, current.rte, mode);
        };
    }
    renderRouteStopsReport();
}
window.renderRouteLinePanel = renderRouteLinePanel;
window.clearRouteSettingsDraft = () => { routeSettingsDraft = null; };

// Write the Route Settings line draft to the route at Apply. A stop gets its position by the
// drafted row, else by projecting it onto the nearest line of the sequence within 40 m.
export function applyRouteSettingsLineDraft(op, rte, route, requestedMode, previousMode = null) {
    const mode = normalizeMode(requestedMode);
    const draft = routeSettingsDraft && routeSettingsDraft.op === op && routeSettingsDraft.rte === rte
        && routeSettingsDraft.mode === mode ? routeSettingsDraft : null;
    const isTrack = TRACK_MODES.includes(mode);
    let lines = [];
    let sourcePositions = {};
    let stopCoords = null;
    if (isTrack) {
        if (draft) {
            lines = normalizeRouteLineSequence(draft.lines);
            sourcePositions = normalizeRouteStopPositions(draft.stopPositions);
            stopCoords = draft.stopCoords || null;
        } else if (normalizeMode(previousMode || route.mode) === mode) {
            lines = normalizeRouteLineSequence(routeLineSequenceOf(route));
            sourcePositions = normalizeRouteStopPositions(routeStopPositionsOf(route));
        }
    }
    const lineIds = new Set(lines.map(entry => entry.lineId));
    const positions = {};
    for (const stopId of Object.keys(sourcePositions)) {
        if (lineIds.has(sourcePositions[stopId].lineId)) positions[stopId] = sourcePositions[stopId];
    }
    const rule = RULE_MODES.includes(mode) ? normalizeCurveRules(state.curveRules)[mode] : null;
    const speed = routeDesignSpeedKmH(route, state.modelConstants?.speedKmH);
    const lineFor = (id) => (Array.isArray(state.trackLines) ? state.trackLines : [])
        .find(l => l && l.id === id && normalizeMode(l.mode) === mode) || null;
    const nearestLine = (lat, lon) => {
        let best = null;
        for (const entry of lines) {
            const line = lineFor(entry.lineId);
            if (!line) continue;
            const snap = projectStopOnLine(line, rule, lat, lon, speed);
            if (snap.ok && (!best || snap.distanceM < best.snap.distanceM)) best = { line, snap };
        }
        return best;
    };
    for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
        const stopId = ref && ref.id;
        if (!stopId) continue;
        const stop = state.stopDatabase[stopId];
        if (!stop) continue;
        const move = stopCoords && positions[stopId] && stopCoords[stopId];
        if (move && Number.isFinite(Number(move.lat)) && Number.isFinite(Number(move.lon))) {
            stop.lat = Number(move.lat);
            stop.lon = Number(move.lon);
        }
        // A stop that is a child of one of the chosen lines keeps that line and chainage.
        if (!positions[stopId] && lines.length) {
            for (const entry of lines) {
                const row = lineStopOf(lineFor(entry.lineId), stopId);
                if (row) {
                    positions[stopId] = { lineId: entry.lineId, chainageM: Number(row.chainageM) };
                    break;
                }
            }
        }
        if (positions[stopId] || !lines.length) continue;
        const best = nearestLine(stop.lat, stop.lon);
        if (!best || best.snap.distanceM > 40) continue;
        stop.lat = best.snap.lat;
        stop.lon = best.snap.lon;
        positions[stopId] = { lineId: best.line.id, chainageM: best.snap.chainageM };
    }
    if (lines.length) route.lines = lines; else delete route.lines;
    if (Object.keys(positions).length) route.stopPositions = positions; else delete route.stopPositions;
    delete route.lineId;
    delete route.stopChainage;
    routeSettingsDraft = null;
    return { lines, stopPositions: positions };
}

window.forkRoute = function(op, rte) {
    if (state.isViewingShared) return alert(t('ui.alert.readOnly'));
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    const sourceRoute = state.operators[op]?.routes?.[rte];
    if (!sourceRoute) return;

    const storedNumber = normalizeRouteNumber(sourceRoute.number, rte);
    const baseName = storedNumber.replace(/\s*\(Proposed(?:\s+\d+)?\)\s*$/i, '').trim();

    let newName;
    if (!state.operators[op].routes[`${baseName} (Proposed)`]) {
        newName = `${baseName} (Proposed)`;
    } else {
        let counter = 2;
        while (state.operators[op].routes[`${baseName} (Proposed ${counter})`]) counter++;
        newName = `${baseName} (Proposed ${counter})`;
    }

    const forkedRefs = sourceRoute.stopRefs.map(ref => ({ id: ref.id, isEndStop: !!ref.isEndStop }));

    const forkStarts = Array.isArray(sourceRoute.startBoundaries) ? sourceRoute.startBoundaries.filter(id => forkedRefs.some(ref => ref.id === id)) : null;
    const forkEnds = Array.isArray(sourceRoute.endBoundaries) ? sourceRoute.endBoundaries.filter(id => forkedRefs.some(ref => ref.id === id)) : null;

    state.operators[op].routes[newName] = {
        uid: newRouteUid(),
        stopRefs: forkedRefs,
        // A fork carries the garage marks its stops still support. Absent source stays absent, so
        // the first appended stop applies the default (first=starting, last=ending).
        ...(forkStarts ? { startBoundaries: forkStarts } : {}),
        ...(forkEnds ? { endBoundaries: forkEnds } : {}),
        visible: true,
        creator: state.currentUserEmail || "",
        category: "proposed",
        scope: normalizeRouteScope(sourceRoute.scope),
        color: String(sourceRoute.color || '0d6efd').replace(/^#/, ''),
        annualRidership: 0,
        // A fork keeps the source mode: its stops and geometry belong to that mode.
        mode: normalizeMode(sourceRoute.mode),
        number: newName,
        name: normalizeRouteName(sourceRoute.name)
    };

    state.activeOperatorName = op;
    state.activeRouteName = newName;
    state._activeRouteMine = true;

    queueHistoryAction('route_fork', { routeKey: newName, fromRoute: rte, operator: op });    saveState();
    window.updateUI();
};

window.deleteRoute = function(op, rte) {
    if (state.isViewingShared) return alert(t('ui.alert.readOnly'));
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    if (route.category !== "proposed") return alert(t('ui.alert.onlyProposedDelete'));
    if (!confirm(t('ui.alert.deleteProposedConfirm', { route: rte }))) return;

    const layerKey = `${op}||${rte}`;
    if (state.routeLayerGroups[layerKey]) {
        if (map.hasLayer(state.routeLayerGroups[layerKey])) map.removeLayer(state.routeLayerGroups[layerKey]);
        delete state.routeLayerGroups[layerKey];
    }

    delete state.operators[op].routes[rte];

    if (state.activeOperatorName === op && state.activeRouteName === rte) {
        state.activeOperatorName = null;
        state.activeRouteName = null;
        state._activeRouteMine = false;
    }

    queueHistoryAction('route_delete', { routeKey: rte, operator: op });    saveState();
    window.updateUI();
};

window.clearRouteStops = function(op, rte) {
    if (state.isViewingShared) return alert(t('ui.alert.readOnly'));
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    if (route.category !== "proposed") return alert(t('ui.alert.clearOnlyProposed'));
    if (route.stopRefs.length === 0) return alert(t('ui.alert.routeNoStops'));
    if (!confirm(t('ui.alert.clearRouteConfirm', { route: rte }))) return;

    route.stopRefs = [];
    state._insertAfterStopId = null;
    state._insertAfterIndex = null;
    state._manageStopsSig = null;

    queueHistoryAction('route_clear_stops', { routeKey: rte, operator: op });    saveState();
    window.updateUI();
};

window.createNewRoute = function() {
    if (state.isViewingShared) return alert(t('ui.alert.readOnly'));
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    
    let targetOp = state.activeOperatorName;
    if (!targetOp || !state.operators[targetOp]) {
        targetOp = Object.keys(state.operators)[0];
    }
    if (!targetOp) return alert(t('ui.alert.noOperators'));
    
    const defaultName = `New Route ${Object.keys(state.operators[targetOp].routes).length + 1}`;
    const nameInput = document.getElementById('nr_name');
    if (nameInput) nameInput.value = defaultName;
    const labelInput = document.getElementById('nr_label');
    if (labelInput) labelInput.value = '';
    fillModeSelect(document.getElementById('nr_mode'), DEFAULT_TRANSIT_MODE);
    window.newRouteContext = { targetOp };
    document.getElementById('newRouteModal')?.classList.add('show');
    if (nameInput) nameInput.focus();
};

window.cancelNewRoute = function() {
    document.getElementById('newRouteModal')?.classList.remove('show');
    window.newRouteContext = null;
};

window.confirmNewRoute = function() {
    if (state.isViewingShared) return alert(t('ui.alert.readOnly'));
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    const targetOp = window.newRouteContext && window.newRouteContext.targetOp;
    if (!targetOp || !state.operators[targetOp]) return alert(t('ui.alert.operatorGone'));
    const newName = normalizeRouteNumber(document.getElementById('nr_name')?.value || '');
    if (!newName) return alert(t('ui.alert.routeNumberEmpty'));
    const newLabel = normalizeRouteName(document.getElementById('nr_label')?.value || '');
    const newMode = normalizeMode(document.getElementById('nr_mode')?.value);
    const routes = state.operators[targetOp].routes;
    if (routeNumberConflict(routes, newName, newMode)) {
        return alert(t('ui.alert.routeExistsInOp', { route: newName, operator: targetOp }));
    }
    const routeKey = freeRouteKey(routes, newName, newMode);
    
    routes[routeKey] = {
        uid: newRouteUid(),
        stopRefs: [],
        visible: true,
        creator: state.currentUserEmail || "",
        category: "current",
        scope: 'municipal',
        color: '0d6efd',
        annualRidership: 0,
        mode: newMode,
        number: newName,
        name: newLabel,
        // A new route opens on fleet-derived service with ONE bus (owner, 2026-02-20): the fleet
        // is the thing a depot knows, and the frequency is the answer. It can be changed in
        // the route service editor like any other mode; this is only the starting point.
        service: normalizeRouteService({ mode: 'fleet', fleetSize: 1 })
    };
    
    state.activeOperatorName = targetOp;
    state.activeRouteName = routeKey;
    state._insertAfterStopId = null;
    state._insertAfterIndex = null;
    state._manageStopsSig = null;
    state._activeRouteMine = true;
    document.getElementById('newRouteModal')?.classList.remove('show');
    window.newRouteContext = null;
    
    queueHistoryAction('route_create', { routeKey, operator: targetOp });    saveState();
    window.updateUI();
};

window.createNewOperator = function() {
    if (state.isViewingShared) return alert(t('ui.alert.readOnly'));
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    
    const defaultName = `Operator ${Object.keys(state.operators).length + 1}`;
    const userInput = prompt(t('ui.alert.operatorPrompt'), defaultName);
    if (userInput === null) return;
    const newName = userInput.trim();
    if (!newName) return alert(t('ui.alert.operatorNameEmpty'));
    if (state.operators[newName]) {
        return alert(t('ui.alert.operatorExists', { name: newName }));
    }
    
    state.operators[newName] = {
        visible: true,
        routes: {
            "Route 1": {
                uid: newRouteUid(),
                stopRefs: [],
                visible: true,
                creator: state.currentUserEmail || "",
                category: "current",
                scope: "municipal",
                color: '0d6efd',
                annualRidership: 0,
                mode: DEFAULT_TRANSIT_MODE,
                number: "Route 1",
                name: ""
            }
        }
    };
    
    state.activeOperatorName = newName;
    state.activeRouteName = "Route 1";
    state._activeRouteMine = true;
    
    queueHistoryAction('operator_create', { operator: newName });    saveState();
    window.updateUI();
};

window.deleteOperator = function(op) {
    if (state.isViewingShared) return alert(t('ui.alert.readOnly'));
    if (state.isWorkspaceLocked) return alert(t('ui.alert.workspaceLocked'));
    if (!state.operators[op]) return;
    if (Object.keys(state.operators).length <= 1) {
        return alert(t('ui.alert.lastOperator'));
    }
    const routeCount = Object.keys(state.operators[op].routes).length;
    if (!confirm(t('ui.alert.deleteOperatorConfirm', { op, count: routeCount }))) return;

    for (let rte in state.operators[op].routes) {
        const key = `${op}||${rte}`;
        if (state.routeLayerGroups[key]) {
            if (map.hasLayer(state.routeLayerGroups[key])) map.removeLayer(state.routeLayerGroups[key]);
            delete state.routeLayerGroups[key];
        }
    }

    if (state.activeOperatorName === op) {
        state.activeOperatorName = null;
        state.activeRouteName = null;
        state._activeRouteMine = false;
    }

    delete state.operators[op];

    queueHistoryAction('operator_delete', { operator: op });    saveState();
    window.updateUI();
};