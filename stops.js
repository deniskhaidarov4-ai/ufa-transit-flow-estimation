import { state } from './state.js';
import { map, drawAllRoutes, buildUsedStopIdSet } from './map.js';
import { recalculateModel, bumpStopVersion, invalidateSegmentsForStop, bumpSegmentCacheVersion } from './math.js';
import { fetchStopData } from './api.js';
import { saveState } from './firebase.js';

// v2.3.2.5: Finds all unique sequences of waypoints that connect stop A to stop B.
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

window.toggleAddMode = function() {
    if (state.isAddMode) {
        state.isAddMode = false;
        const btn = document.getElementById('addStopToggle');
        btn.classList.remove('active');
        btn.innerText = "👆 Add Stop Mode: OFF";
        map.getContainer().style.cursor = '';
        return;
    }
    if (!state.activeRouteName && !state.inventoryMode) return alert("Select a route first, or enable inventory mode.");
    if (!window.canEditWorkspace()) return alert("Locked.");
    if (state.activeRouteName && !window.canEditActiveRoute()) return alert("Locked.");
    state.isAddMode = true;
    const btn = document.getElementById('addStopToggle');
    btn.classList.add('active');
    btn.innerText = state.activeRouteName ? "👆 Add Stop Mode: ON" : "👆 Add Inventory Stop Mode: ON";
    map.getContainer().style.cursor = 'crosshair';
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
    if (!s.isWaypoint) { 
        // v2.3.5: Reset and refetch all 8 categories. Legacy `s.pois` field is gone.
        s.population = null;
        s.populationSource = null;
        s.populationSourceReason = null;
        s.poisSource = null;
        s.pois_office = 0; s.pois_retail = 0; s.pois_factory = 0; s.pois_health = 0;
        s.pois_edu = 0; s.pois_park = 0; s.pois_culture = 0; s.pois_transport = 0;
        fetchStopData(s.lat, s.lon).then(result => { 
            s.rawPopulation = result.rawPopulation;
            s.population = result.population;
            s.populationSource = result.populationSource;
            s.populationSourceReason = result.populationSourceReason;
            s.pois_office = result.pois_office;
            s.pois_retail = result.pois_retail;
            s.pois_factory = result.pois_factory;
            s.pois_health = result.pois_health;
            s.pois_edu = result.pois_edu;
            s.pois_park = result.pois_park;
            s.pois_culture = result.pois_culture;
            s.pois_transport = result.pois_transport;
            s.poisSource = result.poisSource;
            s.residentialRatio = result.residentialRatio;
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

    // v2.3.2.5: Evaluate connecting waypoints
    if (activeRoute.stopRefs.length > 0) {
        const prevId = activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id;
        const paths = findPathsBetween(prevId, stopId);

        if (paths.length === 0) {
            // Direct connection
            activeRoute.stopRefs.push({ id: stopId, isEndStop: false });
            saveState(); drawAllRoutes(); recalculateModel(); window.updateRoutePaths(); map.closePopup();
        } else if (paths.length === 1) {
            // Unambiguous auto-insert
            for (const wId of paths[0]) activeRoute.stopRefs.push({ id: wId, isEndStop: false });
            activeRoute.stopRefs.push({ id: stopId, isEndStop: false });
            saveState(); drawAllRoutes(); recalculateModel(); window.updateRoutePaths(); map.closePopup();
        } else {
            // Ambiguous: Open modal
            state._pendingStopAdd = { fromId: prevId, toId: stopId, options: paths };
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
    const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    
    if (selectedPathIndex >= 0 && selectedPathIndex < pending.options.length) {
        for (const wId of pending.options[selectedPathIndex]) {
            activeRoute.stopRefs.push({ id: wId, isEndStop: false });
        }
    }
    // If selectedPathIndex is -1, it's a direct connection (no waypoints)

    activeRoute.stopRefs.push({ id: pending.toId, isEndStop: false });
    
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