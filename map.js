import { state } from './state.js';
import { getValidSegments, recalculateModel } from './math.js';
import { fetchPopulation, fetchPOIs, fetchRoadPath, getDistance } from './api.js';

export const map = L.map('map').setView([54.735, 55.958], 12);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors' }).addTo(map);

export const globalMarkerLayer = L.layerGroup().addTo(map); 
export const catchmentLayer = L.layerGroup().addTo(map);
export const waypointIcon = L.divIcon({ className: 'custom-waypoint', html: '<div class="custom-waypoint-icon"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });

export function initLayerGroups() { 
    for (let op in state.operators) { for (let rte in state.operators[op].routes) { const key = `${op}||${rte}`; if (!state.routeLayerGroups[key]) state.routeLayerGroups[key] = L.layerGroup(); } } 
}

export function updateAllLayerVisibilities() {
    for (let op in state.operators) { for (let rte in state.operators[op].routes) {
        const key = `${op}||${rte}`; const isVisible = state.operators[op].visible && state.operators[op].routes[rte].visible;
        if (isVisible && !map.hasLayer(state.routeLayerGroups[key])) map.addLayer(state.routeLayerGroups[key]);
        else if (!isVisible && map.hasLayer(state.routeLayerGroups[key])) map.removeLayer(state.routeLayerGroups[key]);
    }}
    if (!map.hasLayer(globalMarkerLayer)) map.addLayer(globalMarkerLayer); if (!map.hasLayer(catchmentLayer)) map.addLayer(catchmentLayer);
}

export function drawAllRoutes() {
    globalMarkerLayer.clearLayers(); catchmentLayer.clearLayers(); 
    const canEdit = window.canEditActiveRoute();
    
    if (state.showCatchment && state.activeRouteName) { 
        const routeRefs = state.operators[state.activeOperatorName].routes[state.activeRouteName].stopRefs; 
        const routeColor = state.operators[state.activeOperatorName].routes[state.activeRouteName].color || "#0d6efd"; 
        routeRefs.forEach(ref => { const s = state.stopDatabase[ref.id]; if (s && !s.isWaypoint) { L.circle([s.lat, s.lon], { radius: 400, color: routeColor, fillColor: routeColor, fillOpacity: 0.15, weight: 2, dashArray: '4, 4' }).addTo(catchmentLayer); } }); 
    }
    
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id]; let isUsedByActive = false; if (state.activeRouteName) { isUsedByActive = state.operators[state.activeOperatorName].routes[state.activeRouteName].stopRefs.some(r => r.id === id); }
        let marker; if (s.isWaypoint) { marker = L.marker([s.lat, s.lon], { icon: waypointIcon }).addTo(globalMarkerLayer); } else { marker = L.marker([s.lat, s.lon]).addTo(globalMarkerLayer); }
        
        if (canEdit) { 
            marker.dragging.enable(); 
            marker.on('dragend', async function(e) { 
                const newLatLng = e.target.getLatLng(); 
                state.stopDatabase[id].lat = newLatLng.lat; 
                state.stopDatabase[id].lon = newLatLng.lon;
                
                // OPTIMIZATION: Only wipe the path TO this stop, and the path FROM this stop. 
                // Do not wipe the whole route.
                for (let stId in state.stopDatabase) {
                    if (stId === id) {
                        state.stopDatabase[stId].pathFromPrev = null; // Path to this stop is broken
                    } else if (state.stopDatabase[stId].pathPrevFromId === id) {
                        state.stopDatabase[stId].pathFromPrev = null; // Path from this stop is broken
                    }
                }
                
                if (!state.stopDatabase[id].isWaypoint) { 
                    const [newPop, newPois] = await Promise.all([fetchPopulation(newLatLng.lat, newLatLng.lng), fetchPOIs(newLatLng.lat, newLatLng.lng)]); 
                    state.stopDatabase[id].population = newPop; 
                    state.stopDatabase[id].pois = newPois; 
                } 
                
                window.saveState(); 
                window.updateRoutePaths(); 
            }); 
        } else { marker.dragging.disable(); }
        
        let popupHTML = s.isWaypoint ? `<b>${s.name}</b> (Waypoint)<br>` : `<b>${s.name}</b><br><span style="color:#198754;">Pop:</span> ${s.population.toLocaleString()}<br><span style="color:#0d6efd;">POIs:</span> ${s.pois.toLocaleString()}<br>`;
        if (canEdit) { 
            if (isUsedByActive) { popupHTML += `<button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button><button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button><button class="popup-btn danger remove-stop-btn" data-id="${id}">🗑️ Remove from Route</button>`; } 
            popupHTML += `<button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button><button class="popup-btn dark delete-stop-btn" data-id="${id}">💀 Delete Globally</button>`; 
            if (!isUsedByActive) { popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🔗 Add to Active Route</button>`; } 
        }
        marker.bindPopup(popupHTML);
        marker.on('popupopen', () => { const popupEl = marker.getPopup().getElement(); popupEl.querySelector('.toggle-stop-type-btn')?.addEventListener('click', () => window.toggleStopType(id)); popupEl.querySelector('.rename-stop-btn')?.addEventListener('click', () => window.renameStop(id)); popupEl.querySelector('.remove-stop-btn')?.addEventListener('click', () => window.removeStopFromRoute(id)); popupEl.querySelector('.delete-stop-btn')?.addEventListener('click', () => window.deleteStopGlobally(id)); popupEl.querySelector('.add-stop-btn')?.addEventListener('click', () => window.addStopToActiveRoute(id)); });
    }
    
    for (let op in state.operators) { for (let rte in state.operators[op].routes) {
        const key = `${op}||${rte}`; state.routeLayerGroups[key].clearLayers(); const routeRefs = state.operators[op].routes[rte].stopRefs; const isActive = (op === state.activeOperatorName && rte === state.activeRouteName); const routeColor = state.operators[op].routes[rte].color || "#0d6efd"; const isDashed = state.operators[op].routes[rte].category === "proposed"; const segments = getValidSegments(routeRefs); const opacity = isActive ? 1.0 : 0.6;
        for (let seg of segments) {
            const s1 = state.stopDatabase[seg.startId]; const s2 = state.stopDatabase[seg.endId]; const fullLatLngs = []; let startIndex = routeRefs.findIndex(r => r.id === seg.startId); let endIndex = routeRefs.findIndex(r => r.id === seg.endId);
            for (let i = startIndex; i < endIndex; i++) { const curr = state.stopDatabase[routeRefs[i].id]; const next = state.stopDatabase[routeRefs[i+1].id]; const path = next.pathFromPrev || [[curr.lat, curr.lon], [next.lat, next.lon]]; if (i === startIndex) fullLatLngs.push(...path); else fullLatLngs.push(...path.slice(1)); }
            let lineColor = routeColor;
            if (state.globalColorMode === 'flow') { const time = (seg.dist / 18.0) * 60.0 + 1.5; const crossDemand = (s1.population * s2.pois) + (s2.population * s1.pois); const massFactor = Math.pow(crossDemand, parseFloat(document.getElementById('b1')?.value) || 1.0); const timePenalty = Math.pow(time, parseFloat(document.getElementById('b2')?.value) || 1.3); const b0 = parseFloat(document.getElementById('b0')?.value) || 1.5; let flow = Math.max(5, Math.floor((massFactor / timePenalty) * b0 * 0.01)); lineColor = "#198754"; if (flow > 250) lineColor = "#fd7e14"; if (flow > 700) lineColor = "#dc3545"; }
            const weight = isActive ? 8 : 4; const line = L.polyline(fullLatLngs, { color: lineColor, weight: weight, opacity: opacity, dashArray: isDashed ? '8, 8' : null }).addTo(state.routeLayerGroups[key]); if (isActive) line.bringToFront(); line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name}<br>${seg.dist.toFixed(2)} km`);
        }
    }}
}

map.on('click', async (e) => {
    if (!state.isAddMode || !state.isFirebaseReady || !state.activeRouteName || !window.canEditActiveRoute()) return; 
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