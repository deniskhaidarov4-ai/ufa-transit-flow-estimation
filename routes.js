import { state } from './state.js';
import { map, updateAllLayerVisibilities } from './map.js';
import { saveState } from './firebase.js';

window.selectRoute = function(op, rte) {
    if (state.isViewingShared) return; 
    state.activeOperatorName = op; 
    state.activeRouteName = rte;
    if (!state.operators[op].visible) { state.operators[op].visible = true; updateAllLayerVisibilities(); }
    if (!state.operators[op].routes[rte].visible) { state.operators[op].routes[rte].visible = true; updateAllLayerVisibilities(); }
    saveState(); window.updateUI();
};

window.toggleOperatorVisibility = (op, isVisible) => { state.operators[op].visible = isVisible; updateAllLayerVisibilities(); saveState(); };
window.toggleRouteVisibility = (op, rte, isVisible) => { state.operators[op].routes[rte].visible = isVisible; updateAllLayerVisibilities(); saveState(); };
window.toggleRouteCategory = (op, rte) => { 
    if (state.isViewingShared) return; 
    const route = state.operators[op].routes[rte]; 
    route.category = route.category === "current" ? "proposed" : "current"; 
    saveState(); window.updateUI(); 
};

window.openRouteSettings = function(op, rte) {
    if (state.isViewingShared) return;
    const route = state.operators[op].routes[rte];
    document.getElementById('rs_name').value = rte; document.getElementById('rs_category').value = route.category || "current"; document.getElementById('rs_color').value = route.color || "#0d6efd";
    const opSelect = document.getElementById('rs_operator'); opSelect.innerHTML = ""; for (let o in state.operators) { const opt = document.createElement('option'); opt.value = o; opt.innerText = o; if (o === op) opt.selected = true; opSelect.appendChild(opt); }
    document.getElementById('routeSettingsModal').classList.add('show'); window.currentSettingsContext = { op, rte };
};

window.forkRoute = function(op, rte) {
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const sourceRoute = state.operators[op]?.routes?.[rte];
    if (!sourceRoute) return;

    const baseName = rte.replace(/\s*\(Proposed(?:\s+\d+)?\)\s*$/i, '').trim();

    let newName;
    if (!state.operators[op].routes[`${baseName} (Proposed)`]) {
        newName = `${baseName} (Proposed)`;
    } else {
        let counter = 2;
        while (state.operators[op].routes[`${baseName} (Proposed ${counter})`]) counter++;
        newName = `${baseName} (Proposed ${counter})`;
    }

    const forkedRefs = sourceRoute.stopRefs.map(ref => ({ id: ref.id, isEndStop: !!ref.isEndStop }));

    state.operators[op].routes[newName] = {
        stopRefs: forkedRefs,
        visible: true,
        creator: state.currentUserEmail || "",
        category: "proposed",
        color: sourceRoute.color || "#0d6efd",
        annualRidership: 0
    };

    state.activeOperatorName = op;
    state.activeRouteName = newName;

    saveState();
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
    delete state.routeODCache[layerKey];

    delete state.operators[op].routes[rte];

    if (state.activeOperatorName === op && state.activeRouteName === rte) {
        state.activeOperatorName = null;
        state.activeRouteName = null;
    }

    saveState();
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

    saveState();
    window.updateUI();
};