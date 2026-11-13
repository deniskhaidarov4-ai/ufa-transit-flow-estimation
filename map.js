import { state, POI_CATEGORIES, stopPoiCount, getAttractionMass, copyPoiFields, zeroPoiFields } from './state.js';
import { map } from './leaflet.js';
import { computeRouteOD, bumpStopVersion, invalidateSegmentsForStop, recalculateModel, bumpSegmentCacheVersion } from './math.js';
import { fetchStopData } from './api.js';
import { getDistance } from './geo.js';
import { populationGrid } from './grid.js';
import { baselineGrid, rawPoiGrid, attractionPoiGrid } from './baseline.js';

export { map };

export const globalMarkerLayer = L.layerGroup().addTo(map); 
export const catchmentLayer = L.layerGroup().addTo(map);
export const popupCatchmentLayer = L.layerGroup().addTo(map);

let drawingLayer = L.layerGroup().addTo(map);
let drawingMarkers = [];
let previewPolyline = null;

let activeGridLayerInstance = null;
let activeGridDataUrl = null;
let currentRenderedLayer = null;

// ── Number Formatting ──
function formatNumberAbbrev(num) {
    if (typeof num !== 'number' || isNaN(num)) return '0';
    if (num >= 1e6) return (num / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (num >= 1e3) return (num / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return Math.round(num).toString();
}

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
    if (!map.hasLayer(globalMarkerLayer)) map.addLayer(globalMarkerLayer); 
    if (!map.hasLayer(catchmentLayer)) map.addLayer(catchmentLayer);
    if (!map.hasLayer(popupCatchmentLayer)) map.addLayer(popupCatchmentLayer);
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

function renderPopupData(s) {
    let html = `<b>${s.name || 'Stop'}</b><br>`;
    
    if (s.rawPopulation !== undefined) {
        let popStr = `<span style="color:#198754;">Pop:</span> ${s.rawPopulation.toLocaleString()} (Raw)`;
        if (s.residentialRatio !== null && s.residentialRatio !== undefined) {
            popStr += ` → ${(s.population || 0).toLocaleString()} (${Math.round(s.residentialRatio * 100)}% Res)`;
        }
        if (s.populationSource) {
            const color = s.populationSource === 'json' ? '#198754' : (s.populationSource === 'osm' ? '#0d6efd' : '#dc3545');
            let reason = s.populationSourceReason ? ` (${s.populationSourceReason})` : '';
            popStr += `<br><span style="font-size:11px;">Src: <span style="color:${color}; font-weight:bold;">${s.populationSource}${reason}</span></span>`;
        }
        html += `${popStr}<br>`;
    } else {
        html += `<span style="color:#dc3545;">Pop:</span> ${(s.population || 0).toLocaleString()}<br>`;
    }

    let rawCount = stopPoiCount(s);
    let attrCount = getAttractionMass(s);

    let poisStr = 'Pending';
    if (s.poisSource === 'baseline' || s.poisSource === 'osm') {
        poisStr = `<span style="color:#0d6efd; font-weight:bold;">${rawCount.toLocaleString()}</span> (Raw) / <span style="color:#0d6efd; font-weight:bold;">${attrCount.toLocaleString(undefined, {maximumFractionDigits: 1})}</span> (Attraction)`;
    } else if (s.poisSource === 'migrated') {
        poisStr = `<span style="color:#fd7e14; font-weight:bold;">Migrated</span>`;
    } else if (s.poisSource === 'estimate') {
        poisStr = `<span style="color:#dc3545;">Estimate</span>`;
    }

    html += `<div style="font-size:11px; margin-top:6px; line-height:1.4; background:#f8f9fa; padding:6px; border-radius:4px; border:1px solid #dee2e6;">`;
    html += `<div>POIs: ${poisStr}</div>`;
    html += `</div>`;

    if (!s.isWaypoint && s.exclusivePopulation === undefined) {
        html += `<div style="color:#fd7e14; font-size:10px; margin-top:2px;">⏳ Place refinement pending</div>`;
    }
    return html;
}

export function drawActiveGridLayer() {
    if (activeGridLayerInstance && map.hasLayer(activeGridLayerInstance)) {
        map.removeLayer(activeGridLayerInstance);
    }
    
    if (state.activeGridLayer === 'none') {
        activeGridDataUrl = null;
        currentRenderedLayer = null;
        return;
    }

    const layerType = state.activeGridLayer;
    let meta, bounds;
    let needsRedraw = (currentRenderedLayer !== layerType) || !activeGridDataUrl;

    if (layerType === 'pop') {
        if (!populationGrid) return;
        meta = populationGrid.meta;
        if (needsRedraw) {
            const { data } = populationGrid;
            const canvas = document.createElement('canvas');
            canvas.width = meta.width; canvas.height = meta.height;
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(meta.width, meta.height);
            for (let i = 0; i < data.length; i++) {
                const val = Number(data[i] || 0);
                const idx = i * 4;
                if (val > 0) {
                    imgData.data[idx] = 255;
                    imgData.data[idx+1] = Math.max(0, 100 - val);
                    imgData.data[idx+2] = 0;
                    imgData.data[idx+3] = 150;
                }
            }
            ctx.putImageData(imgData, 0, 0);
            activeGridDataUrl = canvas.toDataURL();
            currentRenderedLayer = 'pop';
        }
        bounds = [[meta.south, meta.west], [meta.north, meta.east]];
    } else {
        if (!baselineGrid || !rawPoiGrid || !attractionPoiGrid) return;
        meta = baselineGrid.meta;
        if (needsRedraw) {
            const canvas = document.createElement('canvas');
            canvas.width = meta.width; canvas.height = meta.height;
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(meta.width, meta.height);

            for (let i = 0; i < meta.width * meta.height; i++) {
                const pxIdx = i * 4;
                let cellValue = 0;
                let red = 128, green = 0, blue = 128; // Default purple

                if (layerType === 'poi_residential') {
                    const actualRow = meta.height - 1 - Math.floor(i / meta.width);
                    const c = i % meta.width;
                    const idxB = (actualRow * meta.width + c) * 9;
                    cellValue = Number(baselineGrid.data[idxB + 8] || 0);
                    red = 0;
                    green = Math.floor(50 + cellValue * 205);
                    blue = Math.floor(50 + cellValue * 150);
                } else {
                    if (layerType === 'poi_total') {
                        for (let j = 0; j < 8; j++) cellValue += attractionPoiGrid[i * 8 + j];
                    } else if (layerType === 'poi_total_raw') {
                        for (let j = 0; j < 8; j++) cellValue += rawPoiGrid[i * 8 + j];
                    } else {
                        const cat = layerType.replace('poi_', '');
                        const catIdx = POI_CATEGORIES.indexOf(cat);
                        cellValue = attractionPoiGrid[i * 8 + (catIdx >= 0 ? catIdx : 0)] || 0;
                    }
                }

                if (cellValue > 0) {
                    imgData.data[pxIdx] = red;
                    imgData.data[pxIdx+1] = green;
                    imgData.data[pxIdx+2] = blue;
                    imgData.data[pxIdx+3] = Math.min(255, 50 + (cellValue * 20));
                }
            }
            ctx.putImageData(imgData, 0, 0);
            activeGridDataUrl = canvas.toDataURL();
            currentRenderedLayer = layerType;
        }
        
        bounds = [[meta.south, meta.west], [meta.north, meta.east]];
    }

    const isPop = layerType === 'pop';
    const offX = isPop ? (state._previewGridOffset ? state._previewGridOffset.x : (state.populationGridOffset?.x || 0)) : (state._previewBaselineOffset ? state._previewBaselineOffset.x : (state.baselineGridOffset?.x || 0));
    const offY = isPop ? (state._previewGridOffset ? state._previewGridOffset.y : (state.populationGridOffset?.y || 0)) : (state._previewBaselineOffset ? state._previewBaselineOffset.y : (state.baselineGridOffset?.y || 0));
    
    activeGridLayerInstance = L.imageOverlay(activeGridDataUrl, [
        [meta.south + offY, meta.west + offX],
        [meta.north + offY, meta.east + offX]
    ], { className: 'population-overlay' }).addTo(map);
}

export function drawAllRoutes() {
    globalMarkerLayer.clearLayers(); catchmentLayer.clearLayers(); popupCatchmentLayer.clearLayers();
    drawActiveGridLayer();
    
    const canEditGlobally = !state.isViewingShared && !state.isWorkspaceLocked;
    const canEditActive = window.canEditActiveRoute();
    const visibleStopIds = computeVisibleStopIds();
    const usedStopIds = buildUsedStopIdSet();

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
                    fillOpacity: 0.15, weight: 2, dashArray: '4, 4'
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
    
    const shouldRenderMarkers = state.inventoryMode || !!state.activeRouteName;
    if (shouldRenderMarkers) {
        const activeRefs = (state.activeOperatorName && state.activeRouteName)
            ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs || [])
            : [];
        const firstStopId = activeRefs.length > 0 ? activeRefs[0].id : null;
        const isRouteClosed = activeRefs.length >= 2 && activeRefs[0].id === activeRefs[activeRefs.length - 1].id;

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
                if (s.isWaypoint) marker = L.marker([s.lat, s.lon], { icon: waypointIcon }).addTo(globalMarkerLayer); 
                else { const icon = s.stopType === "tram" ? tramIcon : busIcon; marker = L.marker([s.lat, s.lon], { icon: icon }).addTo(globalMarkerLayer); }
                
                if (canEditGlobally) { 
                    if (marker.dragging) marker.dragging.enable(); 
                    marker.on('dragend', function(e) { 
                        const newLatLng = e.target.getLatLng(); 
                        const stop = state.stopDatabase[id];
                        if (!stop) return;
                        const oldLat = stop.lat, oldLon = stop.lon;
                        stop.lat = newLatLng.lat; stop.lon = newLatLng.lng; 
                        
                        const distMovedKm = getDistance(oldLat, oldLon, stop.lat, stop.lon);
                        if (distMovedKm > 0.05) {
                            for (const op in state.operators) {
                                for (const rte in state.operators[op].routes) {
                                    const refs = state.operators[op].routes[rte].stopRefs;
                                    const idx = refs.findIndex(r => r.id === id);
                                    if (idx > -1) {
                                        if (idx > 0) {
                                            const k = `${refs[idx-1].id}||${id}`;
                                            if (state.segmentOverrides[k]) {
                                                state.segmentOverrides[k].needsReview = true;
                                                state.segmentOverrides[k].reviewReason = 'stop_moved';
                                            }
                                        }
                                        if (idx < refs.length - 1) {
                                            const k = `${id}||${refs[idx+1].id}`;
                                            if (state.segmentOverrides[k]) {
                                                state.segmentOverrides[k].needsReview = true;
                                                state.segmentOverrides[k].reviewReason = 'stop_moved';
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        delete stop.exclusivePopulation;
                        bumpStopVersion(id);
                        invalidateSegmentsForStop(id);
                        drawAllRoutes();
                        window.saveState?.();
                        if (window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
                        if (!stop.isWaypoint) { 
                            state.pendingFetches++;
                            if (window.setBusyLabel) window.setBusyLabel('poi', "Fetching POI data");
                            (async () => {
                                try {
                                    const result = await fetchStopData(newLatLng.lat, newLatLng.lng); 
                                    const s2 = state.stopDatabase[id];
                                    if (!s2) return;
                                    s2.rawPopulation = result.rawPopulation;
                                    s2.population = result.population;
                                    s2.populationSource = result.populationSource;
                                    copyPoiFields(s2, result);
                                    s2.poisSource = result.poisSource;
                                    s2.residentialRatio = result.residentialRatio;
                                    bumpStopVersion(id); drawAllRoutes(); recalculateModel(); window.saveState?.();
                                } catch (err) { console.error("Drag POI fetch failed:", err); }
                                finally {
                                    state.pendingFetches--;
                                    if (window.setBusyLabel) window.setBusyLabel('poi', null);
                                    if (window.updateRetryButton) window.updateRetryButton();
                                }
                            })();
                        }
                        if (window.refreshAffectedSegments) window.refreshAffectedSegments(id);
                    }); 
                } else { if (marker.dragging) marker.dragging.disable(); }
                
                let popupHTML = s.isWaypoint 
                    ? `<b>${s.name || 'Waypoint'}</b> (Waypoint)<br>` 
                    : renderPopupData(s);
                    
                if (canEditGlobally) { 
                    if (!s.isWaypoint && orphan) popupHTML += `<button class="popup-btn toggle-stop-mode-btn" data-id="${id}">${s.stopType === 'tram' ? '🚌 Make Bus' : '🚋 Make Tram'}</button>`;
                    if (canEditActive && !s.isWaypoint && s.stopType !== 'tram' && firstStopId === id && activeRefs.length >= 2 && !isRouteClosed) popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🏁 Finish the route</button>`;
                    if (isUsedByActive && canEditActive) popupHTML += `<button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button><button class="popup-btn danger remove-stop-btn" data-id="${id}">🗑️ Remove from Route</button>`; 
                    else if (!isUsedByActive && canEditActive && s.stopType !== 'tram') popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🔗 Add to Active Route</button>`; 
                    popupHTML += `<button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button>`;
                    popupHTML += `<button class="popup-btn dark delete-stop-btn" data-id="${id}">💀 Delete Globally</button>`; 
                }
                marker.bindPopup(popupHTML);
                marker.on('popupopen', () => { 
                    popupCatchmentLayer.clearLayers();
                    if (!s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon)) {
                        let circleColor = "#343a40"; // Default neutral
                        if (state.activeOperatorName && state.activeRouteName) {
                            circleColor = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.color || "#0d6efd";
                        }
                        L.circle([s.lat, s.lon], { radius: 400, color: circleColor, fillColor: circleColor, fillOpacity: 0.15, weight: 2, dashArray: '4, 4' }).addTo(popupCatchmentLayer);
                    }
                    const popupEl = marker.getPopup()?.getElement(); 
                    if (!popupEl) return;
                    popupEl.querySelector('.toggle-stop-mode-btn')?.addEventListener('click', () => window.toggleStopMode(id)); 
                    popupEl.querySelector('.toggle-stop-type-btn')?.addEventListener('click', () => window.toggleStopType(id)); 
                    popupEl.querySelector('.rename-stop-btn')?.addEventListener('click', () => window.renameStop(id)); 
                    popupEl.querySelector('.remove-stop-btn')?.addEventListener('click', () => window.removeStopFromRoute(id)); 
                    popupEl.querySelector('.delete-stop-btn')?.addEventListener('click', () => window.deleteStopGlobally(id)); 
                    popupEl.querySelector('.add-stop-btn')?.addEventListener('click', () => window.addStopToActiveRoute(id)); 
                });
                marker.on('popupclose', () => {
                    popupCatchmentLayer.clearLayers();
                });
            } catch (err) { console.error("Error drawing marker:", id, err); }
        }
    }
    
    for (let op in state.operators) { 
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            try {
                const key = `${op}||${rte}`; 
                if (!state.routeLayerGroups[key]) continue; 
                state.routeLayerGroups[key].clearLayers(); 
                const isActive = (op === state.activeOperatorName && rte === state.activeRouteName); 
                const routeColor = routes[rte].color || "#0d6efd"; 
                const isProposed = routes[rte].category === "proposed";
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

                    let lineColor, opacity, dashArray;
                    if (state.globalColorMode === 'flow') {
                        if (isProposed) {
                            lineColor = '#6c757d';
                            opacity = 0.4;
                            dashArray = null;
                        } else {
                            const load = od.segmentLoads[i] || 0;
                            lineColor = "#198754";
                            if (load > 250) lineColor = "#fd7e14";
                            if (load > 700) lineColor = "#dc3545";
                            opacity = isActive ? 1.0 : 0.6;
                            dashArray = null;
                        }
                    } else {
                        lineColor = routeColor;
                        opacity = isActive ? 1.0 : 0.6;
                        dashArray = isProposed ? '12, 8' : null;
                    }

                    const line = L.polyline(fullLatLngs, { color: lineColor, weight, opacity, dashArray }).addTo(state.routeLayerGroups[key]); 
                    
                    if (isActive) {
                        line.bringToFront(); 
                        line.on('contextmenu', function(e) {
                            L.DomEvent.preventDefault(e);
                            if (!window.canEditActiveRoute() || !seg.subSegments || seg.subSegments.length === 0) return;
                            
                            let closestSub = seg.subSegments[0];
                            let minDist = Infinity;
                            const clickLatLng = e.latlng;
                            
                            for (const sub of seg.subSegments) {
                                for (let i = sub.startIdx; i <= sub.endIdx; i++) {
                                    const pt = seg.path[i];
                                    if (!pt) continue;
                                    const d = map.distance(clickLatLng, L.latLng(pt[0], pt[1]));
                                    if (d < minDist) {
                                        minDist = d;
                                        closestSub = sub;
                                    }
                                }
                            }
                            
                            window.startSegmentDraw(closestSub.key);
                        });
                    }
                    
                    const segLoad = od.segmentLoads[i] || 0;
                    if (seg.isTerminalWaypoint) line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name} (waypoint)`);
                    else if (isProposed && state.globalColorMode === 'flow') line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name}<br>${seg.dist.toFixed(2)} km (proposed — no allocation)`);
                    else line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name}<br>${seg.dist.toFixed(2)} km · ${segLoad.toLocaleString()} pax`);
                }
            } catch(e) { console.error("Line error", e); }
        }
    }
}

// ── Grid Inspector ──
function openGridInspector(latlng) {
    if (state.activeGridLayer === 'none') return;
    
    let grid, meta, offX, offY, isPop;
    if (state.activeGridLayer === 'pop') {
        if (!populationGrid) return;
        grid = populationGrid; meta = grid.meta;
        offX = state.populationGridOffset?.x || 0; offY = state.populationGridOffset?.y || 0;
        isPop = true;
    } else {
        if (!baselineGrid) return;
        grid = baselineGrid; meta = grid.meta;
        offX = state.baselineGridOffset?.x || 0; offY = state.baselineGridOffset?.y || 0;
        isPop = false;
    }

    // Use Web Mercator projection (Leaflet's native CRS) to perfectly match the visual canvas
    const nw = map.project(L.latLng(meta.north + offY, meta.west + offX));
    const se = map.project(L.latLng(meta.south + offY, meta.east + offX));
    const pt = map.project(latlng);

    if (pt.x < nw.x || pt.x > se.x || pt.y < nw.y || pt.y > se.y) return;

    const dx = (se.x - nw.x) / meta.width;
    const dy = (se.y - nw.y) / meta.height;
    
    const col = Math.floor((pt.x - nw.x) / dx);
    const rowFromNorth = Math.floor((pt.y - nw.y) / dy);

    if (col < 0 || col >= meta.width || rowFromNorth < 0 || rowFromNorth >= meta.height) return;

    let html = `<div style="font-size:13px; min-width:150px;">`;
    const layerName = document.getElementById('gridLayerSelect').options[document.getElementById('gridLayerSelect').selectedIndex].text;

    if (isPop) {
        let val = Number(grid.data[rowFromNorth * meta.width + col] || 0);
        
        // Residential density adjustment using projected coordinates
        if (baselineGrid) {
            const bMeta = baselineGrid.meta;
            const bOffX = state.baselineGridOffset?.x || 0;
            const bOffY = state.baselineGridOffset?.y || 0;
            
            const bNw = map.project(L.latLng(bMeta.north + bOffY, bMeta.west + bOffX));
            const bSe = map.project(L.latLng(bMeta.south + bOffY, bMeta.east + bOffX));
            
            if (pt.x >= bNw.x && pt.x <= bSe.x && pt.y >= bNw.y && pt.y <= bSe.y) {
                const bDx = (bSe.x - bNw.x) / bMeta.width;
                const bDy = (bSe.y - bNw.y) / bMeta.height;
                const bCol = Math.floor((pt.x - bNw.x) / bDx);
                const bRowFromNorth = Math.floor((pt.y - bNw.y) / bDy);
                
                if (bCol >= 0 && bCol < bMeta.width && bRowFromNorth >= 0 && bRowFromNorth < bMeta.height) {
                    const bActualRow = bMeta.height - 1 - bRowFromNorth;
                    const resShare = Number(baselineGrid.data[(bActualRow * bMeta.width + bCol) * 9 + 8] || 0);
                    if (resShare > 0.01) val = val / resShare;
                }
            }
        }
        
        const density = Math.round(val * 100);
        html += `<b>${layerName}</b><br><span style="font-size:16px;">${density.toLocaleString()} /km²</span>`;
    } else {
        const idx = rowFromNorth * meta.width + col;
        if (state.activeGridLayer === 'poi_residential') {
            const actualRow = meta.height - 1 - rowFromNorth;
            const flatIdx = (actualRow * meta.width + col) * 9 + 8;
            let rawVal = Number(grid.data[flatIdx] || 0);
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${(rawVal * 100).toFixed(1)}%</span>`;
        } else if (state.activeGridLayer === 'poi_total_raw') {
            let sum = 0;
            for(let k=0; k<8; k++) sum += rawPoiGrid[idx * 8 + k] || 0;
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${Math.round(sum).toLocaleString()}</span>`;
        } else if (state.activeGridLayer === 'poi_total') {
            let sum = 0;
            for(let k=0; k<8; k++) sum += attractionPoiGrid[idx * 8 + k] || 0;
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${sum.toLocaleString(undefined, {maximumFractionDigits: 1})}</span>`;
        } else {
            const cat = state.activeGridLayer.replace('poi_', '');
            const catIdx = POI_CATEGORIES.indexOf(cat);
            const val = attractionPoiGrid[idx * 8 + (catIdx >= 0 ? catIdx : 0)] || 0;
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${val.toLocaleString(undefined, {maximumFractionDigits: 1})}</span>`;
        }
    }
    html += `</div>`;

    L.popup()
        .setLatLng(latlng)
        .setContent(html)
        .openOn(map);
}

map.on('click', async (e) => {
    if (state.drawingMode) {
        state.drawingVertices.splice(state.drawingVertices.length - 1, 0, { lat: e.latlng.lat, lng: e.latlng.lng });
        renderDrawingUI();
        return;
    }
    
    if (state.interactionMode === 'inspectGrid') {
        openGridInspector(e.latlng);
        return;
    }

    if (state.interactionMode !== 'addStop' || !state.isFirebaseReady) return; 
    if (!window.canEditWorkspace()) return;
    if (!state.activeRouteName && !state.inventoryMode) return;

    const lat = e.latlng.lat; const lon = e.latlng.lng; 
    const isShiftClick = e.originalEvent.shiftKey;
    const makeWaypoint = isShiftClick && !!state.activeRouteName;

    if (!makeWaypoint) {
        for (let id in state.stopDatabase) {
            const s = state.stopDatabase[id];
            if (!s || s.isWaypoint) continue;
            if (isNaN(s.lat) || isNaN(s.lon)) continue;
            if (getDistance(lat, lon, s.lat, s.lon) < 0.005) return;
        }
    }

    const newId = `stop_${state.nextStopId++}`;
    state.stopDatabase[newId] = { 
        id: newId, lat, lon, rawPopulation: 0, population: 0, 
        populationSource: "estimate", populationSourceReason: "pending",
        poisSource: "estimate", residentialRatio: null,
        name: makeWaypoint ? `Waypoint ${state.nextStopId - 1}` : `Stop ${state.nextStopId - 1}`, 
        isWaypoint: makeWaypoint, stopType: "bus", dataVersion: 0 
    };
    zeroPoiFields(state.stopDatabase[newId]);
    
    if (state.activeRouteName) {
        const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName];
        activeRoute.stopRefs.push({ id: newId, isEndStop: false }); 
        window.saveState?.(); 
        drawAllRoutes(); window.updateRoutePaths?.();
    } else { window.saveState?.(); drawAllRoutes(); }
    if (window.updateRetryButton) window.updateRetryButton();
    if (!makeWaypoint && window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
    if (makeWaypoint) return;

    const stopRef = state.stopDatabase[newId];
    state.pendingFetches++;
    if (window.setBusyLabel) window.setBusyLabel('poi', "Fetching POI data");
    (async () => {
        try {
            const result = await fetchStopData(lat, lon);
            stopRef.rawPopulation = result.rawPopulation;
            stopRef.population = result.population;
            stopRef.populationSource = result.populationSource;
            stopRef.populationSourceReason = result.populationSourceReason;
            copyPoiFields(stopRef, result);
            stopRef.poisSource = result.poisSource;
            stopRef.residentialRatio = result.residentialRatio;
            bumpStopVersion(newId); drawAllRoutes(); recalculateModel(); window.saveState?.();
        } catch (err) { console.error("Background POI fetch failed:", err); }
        finally {
            state.pendingFetches--;
            if (window.setBusyLabel) window.setBusyLabel('poi', null);
            if (window.updateRetryButton) window.updateRetryButton();
        }
    })();
});
