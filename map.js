import { state } from './state.js';
import { computeRouteOD, bumpStopVersion, invalidateSegmentsForStop, recalculateModel } from './math.js';
import { fetchStopData } from './api.js';
import { getDistance } from './geo.js';
import { populationGrid } from './grid.js';

export const map = L.map('map').setView([54.735, 55.958], 12);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors' }).addTo(map);

export const globalMarkerLayer = L.layerGroup().addTo(map); 
export const catchmentLayer = L.layerGroup().addTo(map);
let populationLayer = null;

const busSvg = `<svg viewBox="0 0 24 24" width="24" height="24" fill="#0d6efd" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"><path d="M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z"/></svg>`;
const tramSvg = `<svg viewBox="0 0 24 24" width="24" height="24" fill="#0d6efd" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"><path d="M19 16.94V8.5c0-2.79-2.61-3.4-6.01-3.49l.76-1.51H17V2H7v1.5h4.75l-.76 1.52C7.86 5.11 5 5.73 5 8.5v8.44c0 1.45 1.19 2.66 2.59 2.97L6 21.5v.5h2.23l2-2H14l2 2h2v-.5L16.5 20h-.08c1.4-.31 2.58-1.52 2.58-2.97zm-7-3.94c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm-4.5-6h9v4h-9v-4zm-1.5 9.88c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>`;

const busIcon = L.divIcon({ className: 'custom-stop-icon', html: busSvg, iconSize: [24, 24], iconAnchor: [12, 24], popupAnchor: [0, -24] });
const tramIcon = L.divIcon({ className: 'custom-stop-icon', html: tramSvg, iconSize: [24, 24], iconAnchor: [12, 24], popupAnchor: [0, -24] });
export const waypointIcon = L.divIcon({ className: 'custom-waypoint', html: '<div class="custom-waypoint-icon"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });

export function buildUsedStopIdSet() {
    const ids = new Set();
    for (let op in state.operators) {
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            const refs = routes[rte].stopRefs || [];
            for (const r of refs) if (r && r.id) ids.add(r.id);
        }
    }
    return ids;
}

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

function renderPopulationLine(s) {
    const val = (s.population || 0).toLocaleString();
    const source = s.populationSource;
    const ratio = s.residentialRatio;
    
    let ratioStr = "";
    if (source === "json") {
        if (ratio !== null && ratio !== undefined) {
            ratioStr = ` <span style="color:#6c757d; font-size:11px;">(JSON, Adj: ${Math.round(ratio * 100)}%)</span>`;
        } else {
            ratioStr = ` <span style="color:#6c757d; font-size:11px;">(JSON)</span>`;
        }
        return `<span style="color:#198754;">Pop:</span> ${val}${ratioStr}<br>`;
    }
    
    if (source === "worldpop") {
        return `<span style="color:#0d6efd;">Pop:</span> ${val} <span style="color:#0d6efd; font-size:11px;">(WorldPop)</span><br>`;
    }
    
    const reason = s.populationSourceReason;
    let rt = "";
    if (reason === "outside") rt = " — outside";
    else if (reason === "error") rt = " — data error";
    else if (reason === "pending") rt = " — loading";
    return `<span style="color:#dc3545;">Pop:</span> <span style="color:#dc3545;">${val} (estimate${rt})</span><br>`;
}

function renderPOILine(s) {
    const val = (s.pois || 0).toLocaleString();
    if (s.poisSource === "estimate") {
        return `<span style="color:#dc3545;">POIs:</span> <span style="color:#dc3545;">${val} (estimate)</span><br>`;
    }
    return `<span style="color:#0d6efd;">POIs:</span> ${val}<br>`;
}

export function drawPopulationGrid() {
    if (!populationGrid) return;
    if (state.showPopulationGrid || state._previewGridOffset) {
        if (!populationLayer) {
            const { meta, data } = populationGrid;
            const canvas = document.createElement('canvas');
            canvas.width = meta.width;
            canvas.height = meta.height;
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(meta.width, meta.height);
            
            for (let i = 0; i < data.length; i++) {
                const val = data[i];
                const idx = i * 4;
                if (val > 0) {
                    imgData.data[idx] = 255;
                    imgData.data[idx+1] = Math.max(0, 100 - val);
                    imgData.data[idx+2] = 0;
                    imgData.data[idx+3] = 150;
                }
            }
            ctx.putImageData(imgData, 0, 0);
            const dataUrl = canvas.toDataURL();
            const bounds = [[meta.south, meta.west], [meta.north, meta.east]];
            populationLayer = L.imageOverlay(dataUrl, bounds, { className: 'population-overlay' });
        }
        
        const offX = state._previewGridOffset ? state._previewGridOffset.x : (state.populationGridOffset?.x || 0);
        const offY = state._previewGridOffset ? state._previewGridOffset.y : (state.populationGridOffset?.y || 0);
        
        populationLayer.setBounds([
            [populationGrid.meta.south + offY, populationGrid.meta.west + offX],
            [populationGrid.meta.north + offY, populationGrid.meta.east + offX]
        ]);
        
        if (!map.hasLayer(populationLayer)) populationLayer.addTo(map);
    } else {
        if (populationLayer && map.hasLayer(populationLayer)) map.removeLayer(populationLayer);
    }
}

export function drawAllRoutes() {
    globalMarkerLayer.clearLayers(); catchmentLayer.clearLayers(); 
    drawPopulationGrid();
    
    const canEditGlobally = !state.isViewingShared && !state.isWorkspaceLocked;
    const canEditActive = window.canEditActiveRoute();
    const visibleStopIds = computeVisibleStopIds();
    const usedStopIds = buildUsedStopIdSet();

    // ── Catchments ──
    if (state.showCatchment) {
        if (state.inventoryMode) {
            const activeRefs = (state.activeOperatorName && state.activeRouteName)
                ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs || [])
                : [];
            const activeIdSet = new Set(activeRefs.map(r => r.id));
            const activeRouteColor = (state.activeOperatorName && state.activeRouteName)
                ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.color || "#0d6efd")
                : "#ffffff";
            for (let id in state.stopDatabase) {
                const s = state.stopDatabase[id];
                if (!s || s.isWaypoint || isNaN(s.lat) || isNaN(s.lon)) continue;
                const isActive = activeIdSet.has(id);
                L.circle([s.lat, s.lon], {
                    radius: 400,
                    color: isActive ? activeRouteColor : "#343a40",
                    fillColor: isActive ? activeRouteColor : "#ffffff",
                    fillOpacity: 0.15,
                    weight: 2,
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
    const shouldRenderMarkers = state.inventoryMode || !!state.activeRouteName;
    if (shouldRenderMarkers) {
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

                const orphan = !usedStopIds.has(id);
                
                let marker; 
                if (s.isWaypoint) { 
                    marker = L.marker([s.lat, s.lon], { icon: waypointIcon }).addTo(globalMarkerLayer); 
                } else { 
                    const icon = s.stopType === "tram" ? tramIcon : busIcon;
                    marker = L.marker([s.lat, s.lon], { icon: icon }).addTo(globalMarkerLayer); 
                }
                
                if (canEditGlobally) { 
                    if (marker.dragging) marker.dragging.enable(); 
                    // Patch 2.1.6: drag handler matches add-stop pattern.
                    // Invalidate + redraw first (instant straight line to new
                    // position), then run POI and OSRM fetches concurrently in
                    // the background. No more "await POI before OSRM" and no
                    // more stale polyline while Overpass is slow.
                    marker.on('dragend', function(e) { 
                        const newLatLng = e.target.getLatLng(); 
                        const stop = state.stopDatabase[id];
                        if (!stop) return;
                        stop.lat = newLatLng.lat; 
                        stop.lon = newLatLng.lng; 
                        bumpStopVersion(id);

                        // Cache invalidation must happen BEFORE draw so the
                        // polyline falls back to a straight line to the new
                        // position instead of the stale OSRM geometry.
                        invalidateSegmentsForStop(id);
                        drawAllRoutes();
                        window.saveState();

                        // Background POI fetch (concurrent, non-blocking)
                        if (!stop.isWaypoint) { 
                            state.pendingFetches++;
                            if (window.setBusyLabel) window.setBusyLabel('poi', "Fetching POI data");
                            (async () => {
                                try {
                                    const result = await fetchStopData(newLatLng.lat, newLatLng.lng); 
                                    const s2 = state.stopDatabase[id];
                                    if (!s2) return;
                                    s2.population = result.population; 
                                    s2.populationSource = result.populationSource;
                                    s2.populationSourceReason = result.populationSourceReason;
                                    s2.pois = result.pois;
                                    s2.poisSource = result.poisSource;
                                    s2.residentialRatio = result.residentialRatio;
                                    bumpStopVersion(id);
                                    drawAllRoutes();
                                    recalculateModel();
                                    window.saveState();
                                } catch (err) {
                                    console.error("Drag POI fetch failed:", err);
                                } finally {
                                    state.pendingFetches--;
                                    if (window.setBusyLabel) window.setBusyLabel('poi', null);
                                    if (window.updateRetryButton) window.updateRetryButton();
                                }
                            })();
                        }
                        
                        // Background OSRM path refresh (concurrent)
                        if (window.refreshAffectedSegments) {
                            window.refreshAffectedSegments(id);
                        }
                    }); 
                } else { 
                    if (marker.dragging) marker.dragging.disable(); 
                }
                
                let popupHTML = s.isWaypoint 
                    ? `<b>${s.name || 'Waypoint'}</b> (Waypoint)<br>` 
                    : `<b>${s.name || 'Stop'}</b><br>${renderPopulationLine(s)}${renderPOILine(s)}`;
                
                if (canEditGlobally) { 
                    if (!s.isWaypoint && orphan) {
                        popupHTML += `<button class="popup-btn toggle-stop-mode-btn" data-id="${id}">${s.stopType === 'tram' ? '🚌 Make Bus' : '🚋 Make Tram'}</button>`;
                    }

                    if (isUsedByActive && canEditActive) { 
                        popupHTML += `<button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button><button class="popup-btn danger remove-stop-btn" data-id="${id}">🗑️ Remove from Route</button>`; 
                    } else if (!isUsedByActive && canEditActive && s.stopType !== 'tram') {
                        popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🔗 Add to Active Route</button>`; 
                    }
                    popupHTML += `<button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button>`;
                    popupHTML += `<button class="popup-btn dark delete-stop-btn" data-id="${id}">💀 Delete Globally</button>`; 
                }
                
                marker.bindPopup(popupHTML);
                marker.on('popupopen', () => { 
                    const popupEl = marker.getPopup()?.getElement(); 
                    if (!popupEl) return;
                    popupEl.querySelector('.toggle-stop-mode-btn')?.addEventListener('click', () => window.toggleStopMode(id)); 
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
                    if (seg.isTerminalWaypoint) {
                        line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name} (waypoint)`);
                    } else {
                        line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name}<br>${seg.dist.toFixed(2)} km · ${segLoad.toLocaleString()} pax`);
                    }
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

    // Skip waypoints when searching for a nearby existing stop to reuse.
    let existingStopId = null; 
    for (let id in state.stopDatabase) { 
        const s = state.stopDatabase[id]; 
        if (!s || s.isWaypoint) continue;
        if (isNaN(s.lat) || isNaN(s.lon)) continue;
        if (getDistance(lat, lon, s.lat, s.lon) < 0.05) { existingStopId = id; break; } 
    }

    if (existingStopId) { 
        if (!state.activeRouteName || !state.activeOperatorName) return;
        const stop = state.stopDatabase[existingStopId];
        if (stop.stopType === "tram") {
            return alert("Cannot add a Tram stop to a Bus route. (Tram routes coming soon.)");
        }
        const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName];
        if (activeRoute.stopRefs.length === 0 || activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id !== existingStopId) { 
            activeRoute.stopRefs.push({ id: existingStopId, isEndStop: false }); 
            window.saveState(); 
            drawAllRoutes(); 
            window.updateRoutePaths(); 
        } 
        return; 
    }
    
    // Create the stop immediately with placeholder data, then fetch
    // OSM data in the background.
    const newId = `stop_${state.nextStopId++}`;

    state.stopDatabase[newId] = { 
        id: newId, lat, lon, 
        population: 0, 
        populationSource: "estimate", 
        populationSourceReason: "pending",
        pois: 0, 
        poisSource: "estimate",
        residentialRatio: null,
        name: makeWaypoint ? `Waypoint ${state.nextStopId - 1}` : `Stop ${state.nextStopId - 1}`, 
        isWaypoint: makeWaypoint, stopType: "bus", dataVersion: 0 
    };
    
    if (state.activeRouteName) {
        const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName];
        activeRoute.stopRefs.push({ id: newId, isEndStop: false }); 
        window.saveState(); 
        drawAllRoutes();
        window.updateRoutePaths();
    } else {
        window.saveState();
        drawAllRoutes();
    }
    if (window.updateRetryButton) window.updateRetryButton();

    if (makeWaypoint) return;

    // Background POI fetch — does not block the click handler.
    const stopRef = state.stopDatabase[newId];
    state.pendingFetches++;
    if (window.setBusyLabel) window.setBusyLabel('poi', "Fetching POI data");
    (async () => {
        try {
            const result = await fetchStopData(lat, lon);
            stopRef.population = result.population;
            stopRef.populationSource = result.populationSource;
            stopRef.populationSourceReason = result.populationSourceReason;
            stopRef.pois = result.pois;
            stopRef.poisSource = result.poisSource;
            stopRef.residentialRatio = result.residentialRatio;
            bumpStopVersion(newId);
            drawAllRoutes();
            recalculateModel();
            window.saveState();
        } catch (err) {
            console.error("Background POI fetch failed:", err);
        } finally {
            state.pendingFetches--;
            if (window.setBusyLabel) window.setBusyLabel('poi', null);
            if (window.updateRetryButton) window.updateRetryButton();
        }
    })();
});