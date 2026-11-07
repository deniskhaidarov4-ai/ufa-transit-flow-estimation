import { state } from './state.js';
import { computeRouteOD, bumpStopVersion } from './math.js';
import { fetchPopulation, fetchPOIs, getDistance } from './api.js';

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

// Set of stop IDs referenced by at least one visible route on a visible operator.
function computeVisibleStopIds() {
    const ids = new Set();
    for (let op in state.operators) {
        if (!state.operators[op].visible) continue;
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            const route = routes[rte];
            if (!route.visible) continue;
            route.stopRefs.forEach(r => ids.add(r.id));
        }
    }
    return ids;
}

export function drawAllRoutes() {
    globalMarkerLayer.clearLayers(); catchmentLayer.clearLayers(); 
    
    const canEditGlobally = !state.isViewingShared && !state.isWorkspaceLocked;
    const canEditActive = window.canEditActiveRoute();
    const visibleStopIds = computeVisibleStopIds();

    // ── Catchments ──
    if (state.showCatchment) {
        if (state.inventoryMode) {
            const activeRefs = (state.activeOperatorName && state.activeRouteName)
                ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs || [])
                : [];
            const activeIdSet = new Set(activeRefs.map(r => r.id));
            const activeRouteColor = (state.activeOperatorName && state.activeRouteName)
                ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.color || "#0d6efd")
                : "#adb5bd";
            for (let id in state.stopDatabase) {
                const s = state.stopDatabase[id];
                if (!s || s.isWaypoint || isNaN(s.lat) || isNaN(s.lon)) continue;
                const isActive = activeIdSet.has(id);
                L.circle([s.lat, s.lon], {
                    radius: 400,
                    color: isActive ? activeRouteColor : "#adb5bd",
                    fillColor: isActive ? activeRouteColor : "#ffffff",
                    fillOpacity: isActive ? 0.15 : 0.08,
                    weight: isActive ? 2 : 1,
                    dashArray: '4, 4'
                }).addTo(catchmentLayer);
            }
        } else {
            if (state.activeRouteName && state.activeOperatorName) { 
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
        }
    }
    
    // ── Markers ──
    for (let id in state.stopDatabase) {
        try {
            const s = state.stopDatabase[id]; 
            if (isNaN(s.lat) || isNaN(s.lon)) continue; 

            const renderable = state.inventoryMode || visibleStopIds.has(id);
            if (!renderable) continue;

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
                    state.pendingFetches++;
                    try {
                        const newLatLng = e.target.getLatLng(); 
                        state.stopDatabase[id].lat = newLatLng.lat; 
                        state.stopDatabase[id].lon = newLatLng.lng; 
                        bumpStopVersion(id);
                        window.saveState();
                        if (!state.stopDatabase[id].isWaypoint) { 
                            const [newPop, newPois] = await Promise.all([fetchPopulation(newLatLng.lat, newLatLng.lng), fetchPOIs(newLatLng.lat, newLatLng.lng)]); 
                            state.stopDatabase[id].population = newPop; 
                            state.stopDatabase[id].pois = newPois;
                            bumpStopVersion(id);
                        } 
                        await window.refreshAffectedSegments(id);
                    } finally {
                        state.pendingFetches--;
                    }
                }); 
            } else { 
                if (marker.dragging) marker.dragging.disable(); 
            }
            
            let popupHTML = s.isWaypoint ? `<b>${s.name || 'Waypoint'}</b> (Waypoint)<br>` : `<b>${s.name || 'Stop'}</b><br><span style="color:#198754;">Pop:</span> ${s.population?.toLocaleString() || 0}<br><span style="color:#0d6efd;">POIs:</span> ${s.pois?.toLocaleString() || 0}<br>`;
            
            if (canEditGlobally) { 
                if (isUsedByActive && canEditActive) { 
                    popupHTML += `<button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button><button class="popup-btn danger remove-stop-btn" data-id="${id}">🗑️ Remove from Route</button>`; 
                } else if (!isUsedByActive && canEditActive) {
                    popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🔗 Add to Active Route</button>`; 
                }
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
    
    // ── Polylines ──
    for (let op in state.operators) { 
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            try {
                const key = `${op}||${rte}`; 
                if (!state.routeLayerGroups[key]) continue; 
                state.routeLayerGroups[key].clearLayers(); 
                
                const isActive = (op === state.activeOperatorName && rte === state.activeRouteName); 
                const routeColor = routes[rte].color || "#0d6efd"; 
                const isDashed = routes[rte].category === "proposed"; 
                const opacity = isActive ? 1.0 : 0.6;
                const weight = isActive ? 8 : 4; 

                const od = computeRouteOD(op, rte);
                if (!od || od.segments.length === 0) continue;

                for (let i = 0; i < od.segments.length; i++) {
                    const seg = od.segments[i];
                    const s1 = state.stopDatabase[seg.startId]; 
                    const s2 = state.stopDatabase[seg.endId]; 
                    if (!s1 || !s2) continue;
                    
                    let fullLatLngs = seg.path && seg.path.length > 0 ? seg.path : [[s1.lat, s1.lon], [s2.lat, s2.lon]];
                    if (fullLatLngs.length < 2) continue;

                    let lineColor = routeColor;
                    if (state.globalColorMode === 'flow') {
                        const load = od.segmentLoads[i] || 0;
                        lineColor = "#198754";
                        if (load > 250) lineColor = "#fd7e14";
                        if (load > 700) lineColor = "#dc3545";
                    }
                    const line = L.polyline(fullLatLngs, { color: lineColor, weight: weight, opacity: opacity, dashArray: isDashed ? '8, 8' : null }).addTo(state.routeLayerGroups[key]); 
                    if (isActive) line.bringToFront(); 
                    const segLoad = od.segmentLoads[i] || 0;
                    line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name}<br>${seg.dist.toFixed(2)} km · ${segLoad.toLocaleString()} pax`);
                }
            } catch(e) { console.error("Line error", e); }
        }
    }
}

map.on('click', async (e) => {
    if (!state.isAddMode || !state.isFirebaseReady) return; 
    if (!window.canEditWorkspace()) return;
    if (!state.activeRouteName && !state.inventoryMode) return;

    const lat = e.latlng.lat; const lon = e.latlng.lng; 
    const isShiftClick = e.originalEvent.shiftKey;
    const makeWaypoint = isShiftClick && !!state.activeRouteName;

    let existingStopId = null; 
    for (let id in state.stopDatabase) { 
        const s = state.stopDatabase[id]; 
        if (getDistance(lat, lon, s.lat, s.lon) < 0.05) { existingStopId = id; break; } 
    }

    if (existingStopId) { 
        if (!state.activeRouteName || !state.activeOperatorName) return;
        const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName];
        if (activeRoute.stopRefs.length === 0 || activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id !== existingStopId) { 
            activeRoute.stopRefs.push({ id: existingStopId, isEndStop: false }); 
            window.saveState(); 
            window.updateRoutePaths(); 
        } 
        return; 
    }
    
    const tempMarker = L.marker([lat, lon]).addTo(map).bindPopup("🛰️ Fetching...").openPopup(); 
    let population = 0, pois = 0;
    if (!makeWaypoint) { 
        const results = await Promise.all([fetchPopulation(lat, lon), fetchPOIs(lat, lon)]); 
        population = results[0]; 
        pois = results[1]; 
    }
    map.removeLayer(tempMarker); 
    
    const newId = `stop_${state.nextStopId++}`;
    state.stopDatabase[newId] = { 
        id: newId, lat, lon, population, pois, 
        name: makeWaypoint ? `Waypoint ${state.nextStopId - 1}` : `Stop ${state.nextStopId - 1}`, 
        isWaypoint: makeWaypoint, dataVersion: 0 
    };
    
    if (state.activeRouteName) {
        const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName];
        activeRoute.stopRefs.push({ id: newId, isEndStop: false }); 
        window.saveState(); 
        window.updateRoutePaths();
    } else {
        window.saveState();
        drawAllRoutes();
    }
});