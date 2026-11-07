import { state } from './state.js';
import { map, drawAllRoutes, initLayerGroups, updateAllLayerVisibilities } from './map.js';
import { getValidSegments, recalculateModel } from './math.js';
import { fetchPopulation, fetchPOIs, fetchRoadPath, getDistance } from './api.js';
import { initAuth, saveState, loadWorkspaceList, setupRealtimeListener, auth, db } from './firebase.js';

const PROJECT_OWNER_EMAIL = "deniskhaidarov4@gmail.com"; 

// Start Auth
initAuth();

// Re-render UI when state updates
window.addEventListener('stateUpdated', () => { updateUI(); syncSlidersToDOM(); });

function toggleSection(sectionId) {
    const el = document.getElementById(sectionId);
    if (!el) return;
    const icon = document.getElementById(sectionId.replace('Section', 'Icon'));
    if (el.classList.contains('collapsed')) { el.classList.remove('collapsed'); if(icon) icon.innerText = "▼"; }
    else { el.classList.add('collapsed'); if(icon) icon.innerText = "▶"; }
}

window.canEditActiveRoute = function() { 
    if (!state.activeRouteName) return false; if (state.isViewingShared) return false; if (state.isWorkspaceLocked) return false;
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    if (route.locked) { if (state.currentUserEmail === PROJECT_OWNER_EMAIL) return true; if (route.creator === state.currentUserEmail) return true; return false; }
    return true;
};

let isUpdatingPaths = false;
window.updateRoutePaths = async function() {
    if (isUpdatingPaths) return; // Prevent concurrent runs
    isUpdatingPaths = true;

    const activeOp = state.activeOperatorName;
    const activeRte = state.activeRouteName;
    if (!activeOp || !activeRte) { isUpdatingPaths = false; return; }
    
    const route = state.operators[activeOp].routes[activeRte];
    
    for (let i = 0; i < route.stopRefs.length - 1; i++) {
        const s1 = state.stopDatabase[route.stopRefs[i].id]; 
        const s2 = state.stopDatabase[route.stopRefs[i+1].id];
        if (!s2.pathFromPrev || s2.pathPrevFromId !== s1.id) { 
            // Wait 1.1 seconds to avoid hitting the OSRM public rate limit
            await new Promise(r => setTimeout(r, 1100)); 
            const path = await fetchRoadPath(s1, s2); 
            s2.pathFromPrev = path; 
            s2.pathPrevFromId = s1.id; 
            drawAllRoutes(); // Draw incrementally so user sees the lines snap
        }
    }
    
    recalculateModel();
    isUpdatingPaths = false;
};

window.saveState = saveState;
window.loadWorkspaceList = loadWorkspaceList;

window.updateUI = function() {
    initLayerGroups(); populateGlobalCalibration();
    const headerEl = document.getElementById('activeRouteHeader'); const noRouteMsg = document.getElementById('noRouteMessage'); const routeInsights = document.getElementById('routeInsights');
    if (headerEl) {
        if (state.activeRouteName) { headerEl.innerText = `📊 Active Route: ${state.activeRouteName}`; if(noRouteMsg) noRouteMsg.style.display = "none"; if(routeInsights) routeInsights.style.display = "flex"; }
        else { headerEl.innerText = `📊 Active Route: None`; if(noRouteMsg) noRouteMsg.style.display = "block"; if(routeInsights) routeInsights.style.display = "none"; if (state.isAddMode) toggleAddMode(); }
    }
    const lockBtn = document.getElementById('globalLockBtn');
    if(lockBtn) {
        if (state.isWorkspaceLocked) { lockBtn.classList.add('locked'); lockBtn.innerText = "🔒 Locked"; }
        else { lockBtn.classList.remove('locked'); lockBtn.innerText = "🔓 Lock All"; }
    }
    const select = document.getElementById('routeSelect');
    if (select) {
        select.innerHTML = "<option value=''>-- Deselect / View Overview --</option>";
        for (let op in state.operators) { const group = document.createElement('optgroup'); group.label = op; for (let rte in state.operators[op].routes) { const opt = document.createElement('option'); opt.value = `${op}||${rte}`; opt.innerText = rte + (state.operators[op].routes[rte].locked ? " (Locked)" : ""); if (op === state.activeOperatorName && rte === state.activeRouteName) opt.selected = true; group.appendChild(opt); } select.appendChild(group); }
    }
    const tree = document.getElementById('visibilityTree');
    if (tree) {
        tree.innerHTML = "";
        for (let op in state.operators) {
            const opDiv = document.createElement('div'); opDiv.className = 'operator-group';
            const opHeader = document.createElement('div'); opHeader.className = 'operator-header';
            const opCheckbox = document.createElement('input'); opCheckbox.type = 'checkbox'; opCheckbox.checked = state.operators[op].visible; opCheckbox.onchange = (e) => window.toggleOperatorVisibility(op, e.target.checked);
            const opLabel = document.createElement('label'); opLabel.innerText = op;
            opHeader.appendChild(opCheckbox); opHeader.appendChild(opLabel); opDiv.appendChild(opHeader);
            for (let rte in state.operators[op].routes) {
                const route = state.operators[op].routes[rte]; const rteDiv = document.createElement('div'); rteDiv.className = `route-item ${op === state.activeOperatorName && rte === state.activeRouteName ? 'active-route' : ''}`;
                const rteCheckbox = document.createElement('input'); rteCheckbox.type = 'checkbox'; rteCheckbox.checked = route.visible; rteCheckbox.onchange = (e) => { e.stopPropagation(); window.toggleRouteVisibility(op, rte, e.target.checked); };
                const colorDot = document.createElement('span'); colorDot.className = 'color-dot'; colorDot.style.backgroundColor = route.color || '#0d6efd'; colorDot.onclick = (e) => { e.stopPropagation(); window.openRouteSettings(op, rte); };
                const rteLabel = document.createElement('label'); rteLabel.innerHTML = `${rte} <span class="badge ${route.category}">${route.category}</span>`; rteLabel.querySelector('.badge').addEventListener('click', (e) => { e.stopPropagation(); window.toggleRouteCategory(op, rte); });
                const lockIcon = document.createElement('span'); lockIcon.className = 'lock-icon'; lockIcon.innerText = route.locked ? "🔒" : "🔓"; lockIcon.onclick = (e) => { e.stopPropagation(); window.toggleRouteLock(op, rte); };
                const settingsIcon = document.createElement('span'); settingsIcon.className = 'settings-icon'; settingsIcon.innerText = "⚙️"; settingsIcon.onclick = (e) => { e.stopPropagation(); window.openRouteSettings(op, rte); };
                rteDiv.onclick = (e) => { if(e.target !== rteCheckbox && e.target !== lockIcon && e.target !== colorDot && e.target !== settingsIcon && e.target.tagName !== 'SPAN') window.selectRoute(op, rte); };
                rteDiv.appendChild(rteCheckbox); rteDiv.appendChild(colorDot); rteDiv.appendChild(rteLabel); rteDiv.appendChild(lockIcon); rteDiv.appendChild(settingsIcon); opDiv.appendChild(rteDiv);
            }
            tree.appendChild(opDiv);
        }
    }
    drawAllRoutes(); recalculateModel();
};

function syncSlidersToDOM() {
    if(document.getElementById('colorModeSelect')) document.getElementById('colorModeSelect').value = state.globalColorMode;
    if(document.getElementById('catchmentToggle')) document.getElementById('catchmentToggle').checked = state.showCatchment;
}

window.toggleOperatorVisibility = (op, isVisible) => { state.operators[op].visible = isVisible; updateAllLayerVisibilities(); saveState(); };
window.toggleRouteVisibility = (op, rte, isVisible) => { state.operators[op].routes[rte].visible = isVisible; updateAllLayerVisibilities(); saveState(); };
window.toggleRouteLock = (op, rte) => { if (state.isViewingShared) return; const route = state.operators[op].routes[rte]; if (state.currentUserEmail !== PROJECT_OWNER_EMAIL && route.creator !== state.currentUserEmail) return alert("Locked."); route.locked = !route.locked; saveState(); updateUI(); };
window.toggleRouteCategory = (op, rte) => { if (state.isViewingShared) return; if (state.currentUserEmail !== PROJECT_OWNER_EMAIL && state.operators[op].routes[rte].creator !== state.currentUserEmail) return alert("Locked."); const route = state.operators[op].routes[rte]; route.category = route.category === "current" ? "proposed" : "current"; saveState(); updateUI(); };

window.toggleAddMode = function() {
    if (!state.activeRouteName) return alert("Select a route first.");
    if (!canEditActiveRoute()) return alert("Locked.");
    state.isAddMode = !state.isAddMode; const btn = document.getElementById('addStopToggle');
    if (state.isAddMode) { btn.classList.add('active'); btn.innerText = "👆 Add Stop Mode: ON"; map.getContainer().style.cursor = 'crosshair'; }
    else { btn.classList.remove('active'); btn.innerText = "👆 Add Stop Mode: OFF"; map.getContainer().style.cursor = ''; }
};

// Stop Actions
window.moveStopInRoute = function(index, direction) { if (state.isViewingShared || !canEditActiveRoute()) return; const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; const refs = route.stopRefs; if (index + direction < 0 || index + direction >= refs.length) return; const temp = refs[index]; refs[index] = refs[index + direction]; refs[index + direction] = temp; saveState(); recalculateModel(); updateRoutePaths(); };
window.toggleEndStop = function(index) { if (state.isViewingShared || !canEditActiveRoute()) return; const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; route.stopRefs[index].isEndStop = !route.stopRefs[index].isEndStop; saveState(); recalculateModel(); updateUI(); };
window.toggleStopType = function(stopId) { if (state.isViewingShared || !canEditActiveRoute()) return; const s = state.stopDatabase[stopId]; s.isWaypoint = !s.isWaypoint; if (!s.isWaypoint && !s.population) { fetchPopulation(s.lat, s.lon).then(pop => { s.population = pop; drawAllRoutes(); recalculateModel(); }); fetchPOIs(s.lat, s.lon).then(pois => { s.pois = pois; drawAllRoutes(); recalculateModel(); }); } saveState(); drawAllRoutes(); recalculateModel(); };
window.addStopToActiveRoute = function(stopId) { if (state.isViewingShared || !canEditActiveRoute()) return; const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName]; if (activeRoute.stopRefs.length > 0 && activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id === stopId) return; activeRoute.stopRefs.push({ id: stopId, isEndStop: false }); saveState(); updateRoutePaths(); map.closePopup(); };
window.removeStopFromRoute = function(stopId) { if (state.isViewingShared || !canEditActiveRoute()) return; const routeStops = state.operators[state.activeOperatorName].routes[state.activeRouteName].stopRefs; const index = routeStops.findIndex(r => r.id === stopId); if (index > -1) { routeStops.splice(index, 1); saveState(); updateRoutePaths(); } };
window.deleteStopGlobally = function(stopId) { if (state.isViewingShared || !canEditActiveRoute()) return; if (!confirm("Delete stop globally?")) return; for (let op in state.operators) { for (let rte in state.operators[op].routes) { const refs = state.operators[op].routes[rte].stopRefs; const idx = refs.findIndex(r => r.id === stopId); if (idx > -1) refs.splice(idx, 1); } } delete state.stopDatabase[stopId]; saveState(); drawAllRoutes(); recalculateModel(); };
window.renameStop = function(stopId) { if (state.isViewingShared || !canEditActiveRoute()) return; const stop = state.stopDatabase[stopId]; if (!stop) return; const newName = prompt(`Rename ${stop.name}:`, stop.name); if (!newName || newName.trim() === "") return; stop.name = newName.trim(); saveState(); drawAllRoutes(); recalculateModel(); };

// UI Event Listeners
document.getElementById('workspaceSelect').addEventListener('change', (e) => { const id = e.target.value; if (!id) return; localStorage.setItem('myWorkspaceId', id); window.location.href = `${window.location.pathname}?workspace=${id}`; });
document.getElementById('addStopToggle').addEventListener('click', window.toggleAddMode);
document.getElementById('routeSelect').addEventListener('change', (e) => { if (state.isViewingShared) return; if (!e.target.value) { state.activeOperatorName = null; state.activeRouteName = null; saveState(); updateUI(); } else { const [op, rte] = e.target.value.split('||'); window.selectRoute(op, rte); } });
document.getElementById('colorModeSelect').addEventListener('change', (e) => { state.globalColorMode = e.target.value; drawAllRoutes(); saveState(); });
document.getElementById('catchmentToggle').addEventListener('change', (e) => { state.showCatchment = e.target.checked; drawAllRoutes(); saveState(); });

// Fix for folding sections (Removed DOMContentLoaded because modules execute after DOM is ready)
document.querySelectorAll('.section-header').forEach(header => {
    header.addEventListener('click', () => { 
        const targetId = header.getAttribute('data-target'); 
        if (targetId) toggleSection(targetId); 
    });
});

// Initial Run
window.updateUI();