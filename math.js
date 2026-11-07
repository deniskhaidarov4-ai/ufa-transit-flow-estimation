import { state } from './state.js';
import { getRoadDistance } from './api.js';

export const SHORT_SEGMENT_THRESHOLD_KM = 0.4; // Phase 1.3 — segments shorter than this get no load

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
                
                let endStopBadge = ""; 
                if (ref.isEndStop) endStopBadge = `<span class="end-stop-icon" style="cursor:pointer; margin-left:5px;" title="End">🛑</span>`; 
                else if (canEdit) endStopBadge = `<span class="end-stop-icon inactive" style="color:#ced4da; cursor:pointer; margin-left:5px;" title="Make End">⚪</span>`;
                
                row.innerHTML = `
                    <div class="stop-info">
                        <span>
                            <span class="stop-name" ${canEdit ? `title="Rename" style="cursor:pointer;"` : ""}>${s.name || 'Stop'} ${s.isWaypoint ? '(Waypoint)' : ''}</span>
                            ${endStopBadge}
                        </span>
                        ${!s.isWaypoint ? `<small>(Pop: ${s.population || 0} | POI: ${s.pois || 0})</small>` : ''}
                    </div>
                    ${actions}
                `;
                
                if (canEdit) {
                    row.querySelector('.move-up-btn')?.addEventListener('click', () => window.moveStopInRoute(i, -1)); 
                    row.querySelector('.move-down-btn')?.addEventListener('click', () => window.moveStopInRoute(i, 1));
                    row.querySelector('.toggle-type-btn')?.addEventListener('click', () => window.toggleStopType(ref.id)); 
                    row.querySelector('.remove-stop-link')?.addEventListener('click', () => window.removeStopFromRoute(ref.id));
                    row.querySelector('.end-stop-icon')?.addEventListener('click', (e) => { e.stopPropagation(); window.toggleEndStop(i); }); 
                    row.querySelector('.stop-name')?.addEventListener('click', () => window.renameStop(ref.id));
                }
                manageList.appendChild(row);
            });
        }
        
        const segments = getValidSegments(routeStopRefs); 
        if (segments.length === 0) { const ridershipEl = document.getElementById("totalRidership"); if(ridershipEl) ridershipEl.innerText = "0"; const distEl = document.getElementById("totalDistance"); if(distEl) distEl.innerText = "0.0 km"; return; }
        
        let totalDistance = 0; segments.forEach(seg => totalDistance += seg.dist); const distEl = document.getElementById("totalDistance"); if(distEl) distEl.innerText = `${totalDistance.toFixed(1)} km`;
        
        // Use centralized state for sliders
        const b0 = state.sliders?.b0 || 1.5; 
        const b1 = state.sliders?.b1 || 1.0; 
        const b2 = state.sliders?.b2 || 1.3;
        
        let totalBoardings = 0; const segmentLoads = new Array(segments.length).fill(0);
        
        for (let i = 0; i < segments.length; i++) {
            const originId = segments[i].startId; const o = state.stopDatabase[originId]; 
            let maxJ = i; for (let k = i; k < segments.length; k++) { maxJ = k; if (segments[k].isEndStop) break; }
            for (let j = i; j <= maxJ; j++) { 
                const destId = segments[j].endId; const d = state.stopDatabase[destId]; 
                let time = 0; for (let k = i; k <= j; k++) time += (segments[k].dist / 18.0) * 60.0 + 1.5; 
                const pop1 = parseFloat(o.population) || 0;
                const poi1 = parseFloat(o.pois) || 0;
                const pop2 = parseFloat(d.population) || 0;
                const poi2 = parseFloat(d.pois) || 0;
                const massFactor = Math.pow((pop1 * poi2) + (pop2 * poi1), b1); 
                const timePenalty = Math.pow(time, b2); 
                let flow = Math.max(0, Math.floor((massFactor / timePenalty) * b0 * 0.01)); totalBoardings += flow; 
                // Phase 1.3 — Suppress load on segments shorter than threshold (short-trip penalty)
                for (let k = i; k <= j; k++) {
                    if (segments[k].dist >= SHORT_SEGMENT_THRESHOLD_KM) segmentLoads[k] += flow;
                }
            }
        }
        for (let i = 0; i < segments.length; i++) { 
            const s1 = state.stopDatabase[segments[i].startId]; const s2 = state.stopDatabase[segments[i].endId]; const load = segmentLoads[i];
            const isShort = segments[i].dist < SHORT_SEGMENT_THRESHOLD_KM;
            let color = "#198754"; if (load > 250) color = "#fd7e14"; if (load > 700) color = "#dc3545";
            if (isShort) color = "#adb5bd";
            const flowCell = isShort
                ? `<span style="color:${color}; font-weight:bold;" title="Segments shorter than ${SHORT_SEGMENT_THRESHOLD_KM * 1000}m are suppressed (Phase 1.3)">0 <small>⏸</small></span>`
                : `<span style="font-weight:bold; color:${color};">${load.toLocaleString()}</span>`;
            const row = `<tr><td>${s1.name || 'Stop'} ➡️ ${s2.name || 'Stop'}</td><td>${segments[i].dist.toFixed(2)}</td><td>${flowCell}</td></tr>`; tableBody.innerHTML += row; 
        }
        const ridershipEl = document.getElementById("totalRidership"); if(ridershipEl) ridershipEl.innerText = `${totalBoardings.toLocaleString()}`;
    } catch(e) {
        console.error("Math Error:", e);
    }
}