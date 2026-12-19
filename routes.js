import { state } from './state.js';
import { map, updateAllLayerVisibilities, drawAllRoutes } from './map.js';
import { saveState, queueHistoryAction } from './firebase.js';
import { normalizeRouteService } from './operatingModel.js';
import { TRANSIT_MODES, MODE_LABELS, DEFAULT_TRANSIT_MODE, normalizeMode, routeModeLocked } from './transitModes.js';
import { normalizeRouteNumber, normalizeRouteName } from './routeIdentity.js';
import { openTrackEditor, fillLineSelect, lineStopsReport } from './trackEditor.js';
import { TRACK_MODES, normalizeCurveRules, RULE_MODES, routeDesignSpeedKmH } from './trackModel.js';
import { projectStopOnLine } from './trackCurves.js';

function fillModeSelect(select, selected) {
    if (!select) return;
    select.innerHTML = '';
    const wanted = normalizeMode(selected);
    for (const mode of TRANSIT_MODES) {
        const opt = document.createElement('option');
        opt.value = mode;
        opt.innerText = MODE_LABELS[mode];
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
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const route = state.operators[op].routes[rte];
    document.getElementById('rs_name').value = normalizeRouteNumber(route.number, rte);
    const routeNameInput = document.getElementById('rs_label');
    if (routeNameInput) routeNameInput.value = normalizeRouteName(route.name);
    document.getElementById('rs_category').value = route.category || "current"; document.getElementById('rs_color').value = '#' + String(route.color || '0d6efd').replace(/^#/, '');
    const locked = routeModeLocked(route);
    const modeSelect = document.getElementById('rs_mode');
    fillModeSelect(modeSelect, route.mode);
    if (modeSelect) modeSelect.disabled = locked;
    const modeHint = document.getElementById('rs_mode_hint');
    if (modeHint) modeHint.innerText = locked
        ? 'Locked: this route already has stops or geometry, so its mode cannot change.'
        : 'The mode can change until the route has stops or geometry.';
    const opSelect = document.getElementById('rs_operator'); opSelect.innerHTML = ""; for (let o in state.operators) { const opt = document.createElement('option'); opt.value = o; opt.innerText = o; if (o === op) opt.selected = true; opSelect.appendChild(opt); }
    if (modeSelect) modeSelect.onchange = () => renderRouteLinePanel(op, rte, modeSelect.value);
    renderRouteLinePanel(op, rte);
    document.getElementById('routeSettingsModal').classList.add('show'); window.currentSettingsContext = { op, rte };
};

// Step 11/12: the line picker and the stops-on-line list inside Route Settings.
// A route picks a line of its own mode; "Create custom line…" opens the track editor.
function renderRouteLinePanel(op, rte, modeOverride) {
    const route = state.operators?.[op]?.routes?.[rte];
    if (!route) return;
    const mode = normalizeMode(modeOverride || route.mode);
    const row = document.getElementById('rs_line_row');
    const select = document.getElementById('rs_line');
    const editBtn = document.getElementById('rs_edit_line');
    const hint = document.getElementById('rs_line_hint');
    const stopsHost = document.getElementById('rs_line_stops');
    if (!row || !select) return;
    const isTrack = TRACK_MODES.includes(mode);
    row.style.display = isTrack ? '' : 'none';
    if (!isTrack) return;
    const currentRouteSelection = mode === normalizeMode(route.mode) ? (route.lineId || '') : '';
    fillLineSelect(select, mode, currentRouteSelection);
    const modeChanged = mode !== normalizeMode(route.mode);
    if (hint) hint.innerText = modeChanged
        ? 'A line belongs to one mode. Pick a line for the new mode, or create one.'
        : 'The route runs on this line. Several routes can share one line.';

    const refreshStops = () => {
        if (!stopsHost) return;
        const selectedId = select.value && select.value !== '__create__' ? select.value : '';
        if (!selectedId) {
            stopsHost.innerHTML = '<span class="hint small">No custom line selected. Stops stay where they are on the map.</span>';
            return;
        }
        const report = lineStopsReport(route, selectedId);
        if (!report.ok) { stopsHost.innerHTML = `<span style="color:#c92a2a;">${report.reason}</span>`; return; }
        if (!report.stops.length) {
            stopsHost.innerHTML = '<span class="hint small">This route has no stops yet. Add stops after saving the line; each stop snaps to the nearest point on the line and keeps its chainage.</span>';
            return;
        }
        const rows = report.stops.map(s => {
            if (s.error) return `<div>• ${s.name}: ${s.error}</div>`;
            if (s.offLine) {
                return `<div style="margin-bottom:3px;">• <b>${s.name}</b> is off the line (${Math.round(s.distanceM)} m away) <button type="button" class="cancel-btn" data-rs-snap-stop="${s.id}" style="padding:1px 7px; margin-left:4px;">Move to line</button></div>`;
            }
            return `<div style="margin-bottom:3px;">• ${s.name} — chainage ${Math.round(s.chainageM)} m, on line</div>`;
        }).join('');
        const warn = report.orderMismatch
            ? '<div style="color:#e67700; margin-bottom:4px;">Warning: the stop order does not match the order along the line.</div>'
            : '';
        stopsHost.innerHTML = warn + rows;
    };

    select.onchange = () => {
        if (select.value === '__create__') {
            const previous = currentRouteSelection;
            openTrackEditor(mode, {
                onSaved: (newId) => {
                    fillLineSelect(select, mode, newId);
                    refreshStops();
                }
            });
            // The select returns to the stored line while the editor is open; a save selects the new line.
            select.value = previous;
            return;
        }
        refreshStops();
    };
    if (editBtn) editBtn.onclick = () => {
        const chosen = select.value;
        if (chosen === '__create__') { select.onchange(); return; }
        openTrackEditor(mode, {
            lineId: chosen,
            onSaved: (newId) => { fillLineSelect(select, mode, newId); refreshStops(); }
        });
    };
    stopsHost.onclick = (ev) => {
        const btn = ev.target.closest && ev.target.closest('[data-rs-snap-stop]');
        if (!btn) return;
        const stopId = btn.getAttribute('data-rs-snap-stop');
        const selectedId = select.value;
        const line = (Array.isArray(state.trackLines) ? state.trackLines : []).find(l => l && l.id === selectedId);
        const stop = state.stopDatabase[stopId];
        if (!line || !stop) return;
        const rule = RULE_MODES.includes(mode) ? normalizeCurveRules(state.curveRules)[mode] : null;
        const ownSpeed = routeDesignSpeedKmH(route, state.modelConstants?.speedKmH);
        const snap = projectStopOnLine(line, rule, stop.lat, stop.lon, ownSpeed);
        if (!snap.ok) return alert(snap.reason || 'The line has no valid shape.');
        stop.lat = snap.lat; stop.lon = snap.lon;
        route.stopChainage = route.stopChainage || {};
        route.stopChainage[stopId] = snap.chainageM;
        // Moving a stop to the line also selects that line for the route.
        if (route.lineId !== selectedId) route.lineId = selectedId;
        saveState();
        window.updateUI && window.updateUI();
        refreshStops();
    };
    refreshStops();
}
window.renderRouteLinePanel = renderRouteLinePanel;

window.forkRoute = function(op, rte) {
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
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
        stopRefs: forkedRefs,
        // A fork carries the garage marks its stops still support. Absent source stays absent, so
        // the first appended stop applies the default (first=starting, last=ending).
        ...(forkStarts ? { startBoundaries: forkStarts } : {}),
        ...(forkEnds ? { endBoundaries: forkEnds } : {}),
        visible: true,
        creator: state.currentUserEmail || "",
        category: "proposed",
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
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    if (route.category !== "proposed") return alert("Only Proposed routes can be deleted.");
    if (!confirm(`Delete the proposed route "${rte}"? This cannot be undone.`)) return;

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
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    if (route.category !== "proposed") return alert("Clear is available only on Proposed routes.");
    if (route.stopRefs.length === 0) return alert("This route has no stops to clear.");
    if (!confirm(`Clear all stops from "${rte}"? Stops will remain on the map.`)) return;

    route.stopRefs = [];
    state._insertAfterStopId = null;
    state._insertAfterIndex = null;
    state._manageStopsSig = null;

    queueHistoryAction('route_clear_stops', { routeKey: rte, operator: op });    saveState();
    window.updateUI();
};

window.createNewRoute = function() {
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    
    let targetOp = state.activeOperatorName;
    if (!targetOp || !state.operators[targetOp]) {
        targetOp = Object.keys(state.operators)[0];
    }
    if (!targetOp) return alert("No operators exist. Create an operator first.");
    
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
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const targetOp = window.newRouteContext && window.newRouteContext.targetOp;
    if (!targetOp || !state.operators[targetOp]) return alert("The operator no longer exists.");
    const newName = normalizeRouteNumber(document.getElementById('nr_name')?.value || '');
    if (!newName) return alert("Route number cannot be empty.");
    if (state.operators[targetOp].routes[newName]) {
        return alert(`A route with number "${newName}" already exists in "${targetOp}".`);
    }
    const newLabel = normalizeRouteName(document.getElementById('nr_label')?.value || '');
    const newMode = normalizeMode(document.getElementById('nr_mode')?.value);
    
    state.operators[targetOp].routes[newName] = {
        stopRefs: [],
        visible: true,
        creator: state.currentUserEmail || "",
        category: "current",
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
    state.activeRouteName = newName;
    state._insertAfterStopId = null;
    state._insertAfterIndex = null;
    state._manageStopsSig = null;
    state._activeRouteMine = true;
    document.getElementById('newRouteModal')?.classList.remove('show');
    window.newRouteContext = null;
    
    queueHistoryAction('route_create', { routeKey: newName, operator: targetOp });    saveState();
    window.updateUI();
};

window.createNewOperator = function() {
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    
    const defaultName = `Operator ${Object.keys(state.operators).length + 1}`;
    const userInput = prompt("New operator name:", defaultName);
    if (userInput === null) return;
    const newName = userInput.trim();
    if (!newName) return alert("Operator name cannot be empty.");
    if (state.operators[newName]) {
        return alert(`An operator named "${newName}" already exists.`);
    }
    
    state.operators[newName] = {
        visible: true,
        routes: {
            "Route 1": {
                stopRefs: [],
                visible: true,
                creator: state.currentUserEmail || "",
                category: "current",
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
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    if (!state.operators[op]) return;
    if (Object.keys(state.operators).length <= 1) {
        return alert("Cannot delete the last operator. Create another operator first.");
    }
    const routeCount = Object.keys(state.operators[op].routes).length;
    if (!confirm(`Delete operator "${op}" and its ${routeCount} route(s)? This cannot be undone.`)) return;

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