import { state } from './state.js';
import { getRoadDistance } from './api.js';

export function getValidSegments(routeStopRefs) {
    if (!Array.isArray(routeStopRefs)) return [];
    const segments = []; 
    let currentStartId = null; 
    let currentDist = 0;
    let currentPath = [];

    for (let i = 0; i < routeStopRefs.length; i++) {
        const ref = routeStopRefs[i]; 
        if (!ref || !ref.id) continue;
        
        const s = state.stopDatabase[ref.id]; 
        if (!s) continue;
        
        // Double check coordinates are numbers
        s.lat = parseFloat(s.lat);
        s.lon = parseFloat(s.lon);
        if (isNaN(s.lat) || isNaN(s.lon)) continue;

        if (i > 0) {
            const prevRef = routeStopRefs[i-1];
            const prev = prevRef && prevRef.id ? state.stopDatabase[prevRef.id] : null; 
            if (prev) {
                const pLat = parseFloat(prev.lat);
                const pLon = parseFloat(prev.lon);
                if (!isNaN(pLat) && !isNaN(pLon)) {
                    currentDist += getRoadDistance(s.pathFromPrev, prev, s);
                    
                    const stepPath = (s.pathFromPrev && Array.isArray(s.pathFromPrev) && s.pathFromPrev.length > 0) ? s.pathFromPrev : [[pLat, pLon], [s.lat, s.lon]];
                    if (currentPath.length === 0) currentPath.push(...stepPath);
                    else currentPath.push(...stepPath.slice(1));
                }
            }
        }

        if (!s.isWaypoint) { 
            if (currentStartId !== null) {
                segments.push({ 
                    startId: currentStartId, 
                    endId: s.id, 
                    dist: currentDist, 
                    isEndStop: ref.isEndStop,
                    path: [...currentPath] 
                }); 
            }
            currentStartId = s.id; 
            currentDist = 0; 
            currentPath = []; 
        }
    }
    return segments;
}

export function recalculateModel() {
    try {
        const tableBody = document.querySelector("#segmentsTable tbody"); if(!tableBody) return; tableBody.innerHTML = "";
        const manageContainer = document.getElementById("manageStopsContainer"); const manageList = document.getElementById("manageStopsList"); if(!manageList) return; manageList.innerHTML = "";
        if (!state.activeRouteName) return;
        
        const routeStopRefs = state.operators[state.activeOperatorName]?.routes[state.activeRouteName]?.stopRefs || [];
        const canEdit = window.canEditActiveRoute(); 

        if (routeStopRefs.length === 0) { 
            if(manageContainer) manageContainer.style.display = "none"; 
            const ridershipEl = document.getElementById("totalRidership"); 
            if(ridershipEl) ridershipEl.innerText = "0"; 
            const distEl = document.getElementById("totalDistance"); 
            if(distEl) distEl.innerText = "0.0 km"; 
            return; 
        }
        else {
            if(manageContainer) manageContainer.style.display = "block";
            routeStopRefs.forEach((ref, i) => {
                const s = state.stopDatabase[ref.id]; if (!s) return; 
                const row = document.createElement('div'); row.className = "stop-list-item";
                let actions = "";
                if (canEdit) { actions = `<div class="stop-actions"><button class="reorder-btn move-up-btn" ${i === 0 ? 'disabled' : ''}>⬆️</button><button class="reorder-btn move-down-btn" ${i === routeStopRefs.length - 1 ? 'disabled' : ''}>⬇️</button><button class="reorder-btn toggle-type-btn">🔄</button><a class="delete-link remove-stop-link">remove</a></div>`; }
                let endStopBadge = ""; if (ref.isEndStop) endStopBadge = `<span class="end-stop-icon" title="End">🛑</span>`; else if (canEdit) endStopBadge = `<span class="end-stop-icon inactive" style="color:#ced4da" title="Make End">⚪</span>`;
                row.innerHTML = `<div class="stop-info"><span class="stop-name" ${canEdit ? `title="Rename"` : ""}>${s.name || 'Stop'} ${s.isWaypoint ? '(Waypoint)' : ''} ${endStopBadge}</span>${!s.isWaypoint ? `<small>(Pop: ${s.population || 0} | POI: ${s.pois || 0})</small>` : ''}</div>${actions}`;
                if (canEdit) {
                    row.querySelector('.move-up-btn')?.addEventListener('click', () => window.moveStopInRoute(i, -1)); row.querySelector('.move-down-btn')?.addEventListener('click', () => window.moveStopInRoute(i, 1));
                    row.querySelector('.toggle-type-btn')?.addEventListener('click', () => window.toggleStopType(ref.id)); row.querySelector('.remove-stop