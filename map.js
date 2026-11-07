import { state } from './state.js';
import { getValidSegments, recalculateModel } from './math.js';
import { fetchPopulation, fetchPOIs, fetchRoadPath, getDistance } from './api.js';

export const map = L.map('map').setView([54.735, 55.958], 12);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors' }).addTo(map);

export const globalMarkerLayer = L.layerGroup().addTo(map); 
export const catchmentLayer = L.layerGroup().addTo(map);
export const waypointIcon = L.divIcon({ className: 'custom-waypoint', html: '<div class="custom-waypoint-icon"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });

export function initLayerGroups() { 
    for (let op in state.operators) { 
        const routes = state.operators[op].routes || {};
        for (let rte in routes) { const key = `${op}||${rte}`; if (!state.routeLayerGroups[key]) state.routeLayerGroups[key] = L.layerGroup(); } 
    } 
}

export function updateAllLayerVisibilities() {
    for (let op in state.operators) { 
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            const key = `${op}||${rte}`; const isVisible = state.operators[op].visible && state.operators[op].routes[rte].visible;
            if (isVisible && !map.hasLayer(state.routeLayerGroups[key])) map.addLayer(state.routeLayerGroups[key]);
            else if (!isVisible && map.hasLayer(state.routeLayerGroups[key])) map.removeLayer(state.routeLayerGroups[key]);
        }
    }
    if (!map.hasLayer(globalMarkerLayer)) map.addLayer(globalMarkerLayer); if (!map.hasLayer(catchmentLayer)) map.addLayer(catchmentLayer);
}

export function drawAllRoutes() {
    globalMarkerLayer.clearLayers(); catchmentLayer.clearLayers(); 
    
    // We separate global edit rights from route-specific edit rights
    const canEditGlobally = !state.isViewingShared && !state.isWorkspaceLocked;
    const canEditActive = window.canEditActiveRoute();
    
    if (state.showCatchment && state.activeRouteName && state.activeOperatorName) { 
        const routeRefs = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs; 
        if (routeRefs) {
            const routeColor = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.color || "#0d6efd"; 
            routeRefs.forEach(ref => { 
                const s = state.stopDatabase[ref.id]; 
                if (s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon)) { 
                    L.circle([s.lat, s.lon], { radius: 400, color: routeColor, fillColor: routeColor, fillOpacity: 0.15, weight: 2, dashArray: '4, 4' }).addTo(catchmentLayer); 
                } 
            }); 
        }
    }
    
    for (let id in state.stopDatabase) {
        try {
            const s = state.stopDatabase[id]; 
            if (isNaN(s.lat) || isNaN(s.lon)) continue; 

            let isUsedByActive = false; 
            if (state.activeRouteName && state.activeOperatorName) { 
                isUsedByActive = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs?.some(r => r.id === id) || false; 
            }
            
            let marker; 
            if (s.isWaypoint) { 
                marker = L.marker([s.lat, s.lon], { icon: waypointIcon }).addTo(globalMarkerLayer); 
            } else { 
                marker = L.marker([s.lat, s.lon]).addTo(globalMarkerLayer); 
            }
            
            if (canEditGlobally) { 
                if (marker.dragging) marker.dragging.enable(); 
                marker.on('dragend', async function(e) { 
                    state.isSavingLocally = true; 
                    const newLatLng = e.target.getLatLng(); 
                    state.stopDatabase[id].lat = newLatLng.lat; 
                    state.stopDatabase[id].lon = newLatLng.lng; 
                    window.saveState();
                    if (!state.stopDatabase[id].isWaypoint) { 
                        const [newPop, newPois] = await Promise.all([fetchPopulation(newLatLng.lat, newLatLng.lng), fetchPOIs(newLatLng.lat, newLatLng.lng)]); 
                        state.stopDatabase[id].population = newPop; 
                        state.stopDatabase[id].pois = newPois; 
                    } 
                    for (let op in state.operators) {
                        for (let rte in state.operators[op].routes) {
                            const refs = state.operators[op].routes[rte].stopRefs;
                            for (let i = 0; i < refs.length; i++) {
                                if (refs[i].id === id) {
                                    if (state.stopDatabase[id]) state.stopDatabase[id].pathFromPrev = null;
                                    if (i < refs.length - 1 && state.stopDatabase[refs[i+1].id]) {
                                        state.stopDatabase[refs[i+1].id].pathFromPrev = null;
                                    }
                                }
                            }
                        }
                    }
                    window.saveState(); 
                    window.updateRoutePaths(); 
                    setTimeout(() => { state.isSavingLocally = false; }, 1500);
                }); 
            } else { 
                if (marker.dragging) marker.dragging.disable(); 
            }
            
            let popupHTML = s.isWaypoint ? `<b>${s.name || 'Waypoint'}</b> (Waypoint)<br>` : `<b>${s.name || 'Stop'}</b><br><span style="color:#198754;">Pop:</span> ${s.population?.toLocaleString() || 0}<br><span style="color:#0d6efd;">POIs:</span> ${s.pois?.toLocaleString() || 0}<br>`;
            
            // Show buttons if you have global edit rights
            if (canEditGlobally) { 
                if (isUsedByActive && canEditActive) { 
                    popupHTML += `<button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button><button class="popup-btn danger remove-stop-btn" data-id="${id}">🗑️ Remove from Route</button>`; 
                } else if (!isUsedByActive && canEditActive) {
                    popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🔗 Add to Active Route</button>`; 
                }
                
                // Always show Rename & Delete Globally if logged in
                popupHTML += `<button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button>`;
                popupHTML += `<button class="popup-btn dark delete-stop-btn" data-id="${id}">💀 Delete Globally</button>`; 
            }
            
            marker.bindPopup(popupHTML);
            marker.on('popupopen', () => { 
                const popupEl = marker.getPopup()?.getElement(); 
                if (!popupEl) return;
                popupEl.querySelector('.toggle-stop-type-btn')?.addEventListener('click', () => window.toggleStopType(id)); 
                popupEl.querySelector('.rename-stop-btn')?.addEventListener('click', () => window.renameStop(id)); 
                popupEl.querySelector('.remove-stop-btn')?.addEventListener('click', () => window.removeStopFromRoute(id)); 
                popupEl.querySelector('.delete-stop-btn')?.addEventListener('click', () => window.deleteStopGlobally(id)); 
                popupEl.querySelector('.add-stop-btn')?.addEventListener('click', () => window.addStopToActiveRoute(id)); 
            });
        } catch (err) {
            console.error("Error drawing marker:", id, err);
        }
    }
    
    for (let op in state.operators) { 
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            try {
                const key = `${op}||${rte}`; 
                if (!state.routeLayerGroups[key]) continue; 
                state.routeLayerGroups[key].clearLayers(); 
                
                const routeRefs = routes[rte].stopRefs || []; 
                const isActive = (op === state.activeOperatorName && rte === state.activeRouteName); 
                const routeColor = routes[rte].color || "#0d6efd"; 
                const isDashed = routes[rte].category === "proposed"; 
                
                const segments = getValidSegments(routeRefs); 
                const opacity = isActive ? 1.0 : 0.6;
                
                for (let seg of segments) {
                    const s1 = state.stopDatabase[seg.startId]; 
                    const s2 = state.stopDatabase[seg.endId]; 
                    if (!s1 || !s2) continue;
                    
                    let fullLatLngs = seg.path && seg.path.length > 0 ? seg.path : [[s1.lat, s1.lon], [s2.lat, s2.lon]];
                    if (fullLatLngs.length < 2) continue;

                    let lineColor = routeColor;
                    if (state.globalColorMode === 'flow') { 
                        const time = (seg.dist / 18.0) * 60.0 + 1.5; 
                        const pop1 = parseFloat(s1.population) || 0;
                        const poi1 = parseFloat(s1.pois) || 0;
                        const pop2 = parseFloat(s2.population) || 0;
                        const poi2 = parseFloat(s2.pois) || 0;
                        
                        const crossDemand = (pop1 * poi2) + (pop2 * poi1); 
                        const b1 = parseFloat(document.getElementById('b1')?.value) || 1.0;
                        const b2 = parseFloat(document.getElementById('b2')?.value) || 1.3;
                        const b0 = parseFloat(document.getElementById('b0')?.value) || 1.5;
                        
                        const massFactor = Math.pow(crossDemand, b1); 
                        const timePenalty = Math.pow(time, b2); 
                        
                        let flow = Math.max(5, Math.floor((massFactor / timePenalty) * b0 * 0.01)); 
                        lineColor = "#198754"; 
                        if (flow > 250) lineColor = "#fd7e14"; 
                        if (flow > 700) lineColor = "#dc3545"; 
                    }
                    const weight = isActive ? 8 : 4; 
                    const line = L.polyline(fullLatLngs, { color: lineColor, weight: weight, opacity: opacity, dashArray: isDashed ? '8, 8' : null }).addTo(state.routeLayerGroups[key]); 
                    if (isActive) line.bringToFront(); 
                    line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name}<br>${seg.dist.toFixed(2)} km`);
                }
            } catch(e) { console.error("Line error", e); }
        }
    }
}

map.on('click', async (e) => {
    if (!state.isAddMode || !state.isFirebaseReady || !state.activeRouteName || !state.activeOperatorName || !window.canEditActiveRoute()) return; 
    const lat = e.latlng.lat; const lon = e.latlng.lng; const isShiftClick = e.originalEvent.shiftKey;
    let existingStopId = null; for (let id in state.stopDatabase) { const s = state.stopDatabase[id]; if (getDistance(lat, lon, s.lat, s.lon) < 0.05) { existingStopId = id; break; } }
    const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    if (existingStopId) { if (activeRoute.stopRefs.length === 0 || activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id !== existingStopId) { activeRoute.stopRefs.push({ id: existingStopId, isEndStop: false }); window.saveState(); window.updateRoutePaths(); } return; }
    
    const tempMarker = L.marker([lat, lon]).addTo(map).bindPopup("🛰️ Fetching...").openPopup(); let population = 0, pois = 0;
    if (!isShiftClick) { const results = await Promise.all([fetchPopulation(lat, lon), fetchPOIs(lat, lon)]); population = results[0]; pois = results[1]; }
    map.removeLayer(tempMarker); const newId = `stop_${state.nextStopId++}`;
    state.stopDatabase[newId] = { id: newId, lat, lon, population, pois, name: isShiftClick ? `Waypoint ${state.nextStopId - 1}` : `Stop ${state.nextStopId - 1}`, isWaypoint: isShiftClick, pathFromPrev: null, pathPrevFromId: null };
    const isFirst = activeRoute.stopRefs.length === 0; activeRoute.stopRefs.push({ id: newId, isEndStop: isFirst }); 
    window.saveState(); window.updateRoutePaths();
});