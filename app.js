import { state } from './state.js';
import { map, drawAllRoutes, initLayerGroups, updateAllLayerVisibilities } from './map.js';
import { getValidSegments, recalculateModel } from './math.js';
import { fetchPopulation, fetchPOIs, fetchRoadPath, getDistance } from './api.js';
import { initAuth, saveState, loadWorkspaceList, setupRealtimeListener, auth, db } from './firebase.js';

const PROJECT_OWNER_EMAIL = "deniskhaidarov4@gmail.com"; 

// --- INIT ---
initAuth();
window.addEventListener('stateUpdated', () => { updateUI(); syncSlidersToDOM(); });

// --- UI HELPERS ---
function toggleSection(sectionId) { /* ... implementation ... */ }
window.toggleSection = toggleSection;

// --- DOM EVENT LISTENERS (Buttons, Modals, Inputs) ---
document.getElementById('workspaceSelect').addEventListener('change', (e) => { const id = e.target.value; if (!id) return; localStorage.setItem('myWorkspaceId', id); window.location.href = `${window.location.pathname}?workspace=${id}`; });
// ... (All other modal, button, and toggle event listeners) ...

// --- STATE MUTATION FUNCTIONS ---
window.canEditActiveRoute = function() { 
    if (!state.activeRouteName) return false; if (state.isViewingShared) return false; if (state.isWorkspaceLocked) return false;
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    if (route.locked) { if (state.currentUserEmail === PROJECT_OWNER_EMAIL) return true; if (route.creator === state.currentUserEmail) return true; return false; }
    return true;
};

window.updateRoutePaths = async function() {
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    for (let i = 0; i < route.stopRefs.length - 1; i++) {
        const s1 = state.stopDatabase[route.stopRefs[i].id]; const s2 = state.stopDatabase[route.stopRefs[i+1].id];
        if (!s2.pathFromPrev || s2.pathPrevFromId !== s1.id) { const path = await fetchRoadPath(s1, s2); s2.pathFromPrev = path; s2.pathPrevFromId = s1.id; }
    }
    drawAllRoutes(); recalculateModel();
};

window.saveState = saveState;
window.loadWorkspaceList = loadWorkspaceList;

window.updateUI = function() {
    initLayerGroups(); populateGlobalCalibration();
    const headerEl = document.getElementById('activeRouteHeader'); const noRouteMsg = document.getElementById('noRouteMessage'); const routeInsights = document.getElementById('routeInsights');
    if (headerEl) {
        if (state.activeRouteName) { headerEl.innerText = `📊 Active Route: ${state.activeRouteName}`; if(noRouteMsg) noRouteMsg.style.display = "none"; if(routeInsights) routeInsights.style.display = "flex"; }
        else { headerEl.innerText = `📊 Active Route: None`; if(noRouteMsg) noRouteMsg.style.display = "block"; if(routeInsights) routeInsights.style.display = "none"; if (state.isAddMode) window.toggleAddMode(); }
    }
    // ... (Update Lock Button, Route Select, Route Tree logic) ...
    drawAllRoutes(); recalculateModel();
};

window.populateGlobalCalibration = function() { /* ... implementation ... */ };

// Run initial update
window.updateUI();