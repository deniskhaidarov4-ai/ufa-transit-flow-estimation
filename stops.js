import { state, zeroPoiFields, copyPoiFields } from './state.js';
import { map, drawAllRoutes, buildUsedStopIdSet } from './map.js';
import { recalculateModel, bumpStopVersion, invalidateSegmentsForStop, bumpSegmentCacheVersion } from './math.js';
import { fetchStopData } from './api.js';
import { saveState } from './firebase.js';

function findPathsBetween(fromId, toId) {
    const fromStop = state.stopDatabase[fromId];
    const toStop = state.stopDatabase[toId];
    if (!fromStop || fromStop.isWaypoint || !toStop || toStop.isWaypoint) return [];

    const uniquePaths = new Map();

    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            const refs = state.operators[op].routes[rte].stopRefs;
            for (let i = 0; i < refs.length; i++) {
                if (refs[i].id === fromId) {
                    const path = [];
                    let j = i + 1;
                    while (j < refs.length && state.stopDatabase[refs[j].id]?.isWaypoint) {
                        path.push(refs[j].id);
                        j++;
                    }
                    if (j < refs.length && refs[j].id === toId && path.length > 0) {
                        const key = path.join('|');
                        if (!uniquePaths.has(key)) {
                            uniquePaths.set(key, path);
                        }
                    }
                }
            }
        }
    }
    
    return Array.from(uniquePaths.values());
}

// v2.3.11.1 (A10): small toast helper for interaction-mode feedback.
function showModeToast(text) {
    const existing = document.getElementById('_modeToast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.id = '_modeToast';
    toast.style.cssText = 'position: fixed; top: 80px; left: 50%; transform: translateX(-50%); background: #e7f1ff; color: #0d6efd; padding: 10px 18px; border-radius: 6px; font-size: 13px; font-weight: bold; box-shadow: 0 2px 10px rgba(0,0,0,0.2); z-index: 5000; border-left: 4px solid #0d6efd;';
    toast.innerText = text;
    document.body.appendChild(toast);
    setTimeout(() => { const el = document.getElementById('_modeToast'); if (el) el.remove(); }, 3000);
}

window.setInteractionMode = function(mode) {
    if (mode === 'addStop') {
        if (!state.activeRouteName && !state.inventoryMode) return alert("Select a route first, or enable inventory mode.");
        if (!window.canEditWorkspace()) return alert("Locked.");
        if (state.activeRouteName && !window.canEditActiveRoute()) return alert("Locked.");
    }

    // v2.3.11.1 (A10): when entering inspectGrid with no layer selected,
    // auto-select Population as a sensible default and notify the user.
    // Without this, clicks are silently swallowed by openGridInspector.
    if (mode === 'inspectGrid' && state.activeGridLayer === 'none') {
        state.activeGridLayer = 'pop';
        const select = document.getElementById('gridLayerSelect');
        if (select) select.value = 'pop';
        drawAllRoutes();
        saveState();
        showModeToast("🔍 Inspect Grid — auto-selected Population layer");
    }

    state.interactionMode = mode;
    
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(`mode_${mode}`)?.classList.add('active');
    
    const mapContainer = document.getElementById('map');
    if (mode === 'addStop') mapContainer.style.cursor = 'crosshair';
    else if (mode === 'inspectGrid') mapContainer.style.cursor = 'default';
    else mapContainer.style.cursor = '';
};

window.moveStopInRoute = function(index, direction) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; 
    const refs = route.stopRefs; 
    if (index + direction < 0 || index + direction >= refs.length) return; 
    const temp = refs[index]; 
    refs[index] = refs[index + direction]; 
    refs[index + direction] = temp; 
    saveState(); 
    drawAllRoutes(); 
    recalculateModel(); 
    window.updateRoutePaths(); 
};

window.moveStopToPosition = function(oldIndex, newIndex) {
    if (state.isViewingShared || !window.canEditActiveRoute()) return;
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    const refs = route.stopRefs;
    if (oldIndex === newIndex || oldIndex < 0 || oldIndex >= refs.length || newIndex < 0 || newIndex >= refs.length) return;
    
    const item = refs.splice(oldIndex, 1)[0];
    refs.splice(newIndex, 0, item);
    
    saveState();
    drawAllRoutes();
    recalculateModel();
    window.updateRoutePaths();
};

window.promptStopPosition = function(index) {
    if (state.isViewingShared || !window.canEditActiveRoute()) return;
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    const refs = route.stopRefs;
    const current = index + 1;
    const input = prompt(`Move stop to position (1 to ${refs.length}):`, current);
    if (input === null) return;
    const newPos = parseInt(input, 10);
    if (isNaN(newPos) || newPos < 1 || newPos > refs.length) return alert("Invalid position.");
    if (newPos - 1 === index) return;
    window.moveStopToPosition(index, newPos - 1);
};

window.toggleEndStop = function(index) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; 
    route.stopRefs[index].isEndStop = !route.stopRefs[index].isEndStop; 
    saveState(); recalculateModel(); window.updateUI(); 
};

window.toggleStopMode = function(stopId) {
    if (!window.canEditWorkspace()) return;
    const s = state.stopDatabase[stopId];
    if (!s || s.isWaypoint) return;
    const usedIds = buildUsedStopIdSet();
    if (usedIds.has(stopId)) return alert("Cannot change stop type while it is attached to a route.");
    s.stopType = s.stopType === "tram" ? "bus" : "tram";
    saveState(); drawAllRoutes(); map.closePopup();
};

window.toggleStopType = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const activeRoute = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName];
    if (!activeRoute || !activeRoute.stopRefs.some(r => r.id === stopId)) return;
    const s = state.stopDatabase[stopId]; 
    if (!s) return;
    s.isWaypoint = !s.isWaypoint; 
    delete s.exclusivePopulation;
    bumpStopVersion(stopId);
    // v2.3.11.1 (A8): capture version after the bump; discard fetch results
    // if another operation supersedes them (rapid toggle, drag, etc.).
    const expectedVersion = s.dataVersion;
    if (!s.isWaypoint) { 
        s.population = null;
        s.populationSource = null;
        s.populationSourceReason = null;
        s.poisSource = null;
        zeroPoiFields(s);
        fetchStopData(s.lat, s.lon).then(result => { 
            const s2 = state.stopDatabase[stopId];
            if (!s2 || s2.dataVersion !== expectedVersion) return;  // stale
            s2.rawPopulation = result.rawPopulation;
            s2.population = result.population;
            s2.populationSource = result.populationSource;
            s2.populationSourceReason = result.populationSourceReason;
            copyPoiFields(s2, result);
            s2.poisSource = result.poisSource;
            s2.residentialRatio = result.residentialRatio;
            bumpStopVersion(stopId); drawAllRoutes(); recalculateModel(); saveState();
        }).catch(err => console.error("toggleStopType fetchStopData failed:", err));
    } 
    saveState(); drawAllRoutes(); recalculateModel(); 
    if (window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
};

window.addStopToActiveRoute = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const stop = state.stopDatabase[stopId];
    if (stop && stop.stopType === "tram") return alert("Cannot add a Tram stop to a Bus route. (Tram routes coming soon.)");
    const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName]; 
    if (activeRoute.stopRefs.length > 0 && activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id === stopId) return; 

    if (activeRoute.stopRefs.length > 0) {
        const prevId = activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id;
        const paths = findPathsBetween(prevId, stopId);

        if (paths.length === 0) {
            activeRoute.stopRefs.push({ id: stopId, isEndStop: false });
            saveState(); drawAllRoutes(); recalculateModel(); window.updateRoutePaths(); map.closePopup();
        } else if (paths.length === 1) {
            for (const wId of paths[0]) activeRoute.stopRefs.push({ id: wId, isEndStop: false });
            activeRoute.stopRefs.push({ id: stopId, isEndStop: false });
            saveState(); drawAllRoutes(); recalculateModel(); window.updateRoutePaths(); map.closePopup();
        } else {
            // v2.3.11.1 (A2): capture target operator/route so we can validate
            // at confirm time. Guards against another tab hydrating and
            // replacing state.operators while the modal is open.
            state._pendingStopAdd = { op: state.activeOperatorName, rte: state.activeRouteName, fromId: prevId, toId: stopId, options: paths };
            window.openPathSelectionModal(prevId, stopId, paths);
        }
    } else {
        activeRoute.stopRefs.push({ id: stopId, isEndStop: false }); 
        saveState(); drawAllRoutes(); recalculateModel(); window.updateRoutePaths(); map.closePopup();
    }
};

window.confirmAddStopWithWaypoints = function(selectedPathIndex) {
    const pending = state._pendingStopAdd;
    if (!pending) return;

    // v2.3.11.1 (A2): validate the target route still exists before applying.
    // A multi-tab edit or a workspace switch could have removed it while the
    // modal was open.
    const targetRoute = state.operators[pending.op]?.routes?.[pending.rte];
    if (!targetRoute) {
        state._pendingStopAdd = null;
        const psm = document.getElementById('pathSelectionModal');
        if (psm) psm.classList.remove('show');
        alert("The target route no longer exists. Please try again.");
        return;
    }

    if (selectedPathIndex >= 0 && selectedPathIndex < pending.options.length) {
        for (const wId of pending.options[selectedPathIndex]) {
            targetRoute.stopRefs.push({ id: wId, isEndStop: false });
        }
    }

    targetRoute.stopRefs.push({ id: pending.toId, isEndStop: false });
    
    state._pendingStopAdd = null;
    document.getElementById('pathSelectionModal').classList.remove('show');
    
    saveState(); 
    drawAllRoutes(); 
    recalculateModel(); 
    window.updateRoutePaths(); 
    map.closePopup();
};

window.removeStopFromRoute = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const routeStops = state.operators[state.activeOperatorName].routes[state.activeRouteName].stopRefs; 
    const index = routeStops.findIndex(r => r.id === stopId); 
    if (index > -1) { 
        routeStops.splice(index, 1); 
        saveState(); 
        drawAllRoutes(); 
        recalculateModel();
        window.updateRoutePaths(); 
    } 
};

window.deleteStopGlobally = function(stopId) { 
    if (!window.canEditWorkspace()) return; 
    if (!confirm("Delete stop globally?")) return; 
    invalidateSegmentsForStop(stopId);
    for (let op in state.operators) { 
        for (let rte in state.operators[op].routes) { 
            const refs = state.operators[op].routes[rte].stopRefs; 
            const idx = refs.findIndex(r => r.id === stopId); 
            if (idx > -1) refs.splice(idx, 1); 
        } 
    } 
    delete state.stopDatabase[stopId]; 
    bumpSegmentCacheVersion();
    saveState(); drawAllRoutes(); recalculateModel(); 
    if (state.activeRouteName && state.activeOperatorName) window.updateRoutePaths();
    if (window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
};

window.renameStop = function(stopId) { 
    if (!window.canEditWorkspace()) return; 
    const stop = state.stopDatabase[stopId]; 
    if (!stop) return; 
    const newName = prompt(`Rename ${stop.name}:`, stop.name); 
    if (!newName || newName.trim() === "") return; 
    stop.name = newName.trim(); 
    saveState(); drawAllRoutes(); recalculateModel(); 
};