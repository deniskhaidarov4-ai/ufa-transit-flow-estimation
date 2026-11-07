import { state } from './state.js';
import { map, drawAllRoutes } from './map.js';
import { recalculateModel, bumpStopVersion, invalidateSegmentsForStop } from './math.js';
import { fetchPopulation, fetchPOIs } from './api.js';
import { saveState } from './firebase.js';

window.toggleAddMode = function() {
    // Turning OFF — unconditional (bug fix: guard used to fire on off-transition too)
    if (state.isAddMode) {
        state.isAddMode = false;
        const btn = document.getElementById('addStopToggle');
        btn.classList.remove('active');
        btn.innerText = "👆 Add Stop Mode: OFF";
        map.getContainer().style.cursor = '';
        return;
    }
    // Turning ON — requires a target
    if (!state.activeRouteName && !state.inventoryMode) {
        return alert("Select a route first, or enable inventory mode.");
    }
    if (!window.canEditWorkspace()) return alert("Locked.");
    if (state.activeRouteName && !window.canEditActiveRoute()) return alert("Locked.");

    state.isAddMode = true;
    const btn = document.getElementById('addStopToggle');
    btn.classList.add('active');
    btn.innerText = state.activeRouteName
        ? "👆 Add Stop Mode: ON"
        : "👆 Add Inventory Stop Mode: ON";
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
    window.updateRoutePaths(); 
};

window.toggleEndStop = function(index) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; 
    route.stopRefs[index].isEndStop = !route.stopRefs[index].isEndStop; 
    saveState(); 
    recalculateModel(); 
    window.updateUI(); 
};

window.toggleStopType = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const activeRoute = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName];
    if (!activeRoute || !activeRoute.stopRefs.some(r => r.id === stopId)) return;

    const s = state.stopDatabase[stopId]; 
    if (!s) return;
    s.isWaypoint = !s.isWaypoint; 
    bumpStopVersion(stopId);
    if (!s.isWaypoint) { 
        s.population = null; 
        s.pois = null;
        fetchPopulation(s.lat, s.lon).then(pop => { s.population = pop; bumpStopVersion(stopId); drawAllRoutes(); recalculateModel(); }); 
        fetchPOIs(s.lat, s.lon).then(pois => { s.pois = pois; bumpStopVersion(stopId); drawAllRoutes(); recalculateModel(); }); 
    } 
    saveState(); 
    drawAllRoutes(); 
    recalculateModel(); 
};

window.addStopToActiveRoute = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName]; 
    if (activeRoute.stopRefs.length > 0 && activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id === stopId) return; 
    activeRoute.stopRefs.push({ id: stopId, isEndStop: false }); 
    saveState(); 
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
    saveState(); 
    drawAllRoutes(); 
    recalculateModel(); 
};

window.renameStop = function(stopId) { 
    if (!window.canEditWorkspace()) return; 
    const stop = state.stopDatabase[stopId]; 
    if (!stop) return; 
    const newName = prompt(`Rename ${stop.name}:`, stop.name); 
    if (!newName || newName.trim() === "") return; 
    stop.name = newName.trim(); 
    saveState(); 
    drawAllRoutes(); 
    recalculateModel(); 
};