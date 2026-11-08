import { state } from './state.js';
import { getRoadDistance, getDistance } from './geo.js';

// ─────────────────────────────────────────────────────────────
// Version / cache helpers
// ─────────────────────────────────────────────────────────────
export function bumpModelVersion() {
    state.modelVersion = (state.modelVersion || 0) + 1;
}

export function bumpStopVersion(stopId) {
    const s = state.stopDatabase[stopId];
    if (s) s.dataVersion = (s.dataVersion || 0) + 1;
}

export function bumpSegmentCacheVersion() {
    state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
}

export function invalidateRouteCache(op, rte) {
    delete state.routeODCache[`${op}||${rte}`];
}

export function invalidateAllRouteCache() {
    state.routeODCache = {};
}

export function invalidateSegmentsForStop(stopId) {
    for (const key in state.segmentCache) {
        const parts = key.split('||');
        if (parts[0] === stopId || parts[1] === stopId) {
            delete state.segmentCache[key];
        }
    }
}

export function getAffectedSegmentKeys(stopId) {
    const keys = new Set();
    for (let op in state.operators) {
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            const refs = routes[rte].stopRefs || [];
            for (let i = 0; i < refs.length; i++) {
                if (refs[i].id !== stopId) continue;
                if (i > 0) keys.add(`${refs[i-1].id}||${stopId}`);
                if (i < refs.length - 1) keys.add(`${stopId}||${refs[i+1].id}`);
            }
        }
    }
    return keys;
}

// ─────────────────────────────────────────────────────────────
// Trip length multiplier (smoothstep ramp between minKm and fullKm)
// ─────────────────────────────────────────────────────────────
export function tripLengthMultiplier(km) {
    const minKm = state.tripPenalty?.minKm ?? 0.4;
    const fullKm = state.tripPenalty?.fullKm ?? 1.0;
    if (fullKm <= minKm) return km >= fullKm ? 1 : 0;
    if (km <= minKm) return 0;
    if (km >= fullKm) return 1;
    const t = (km - minKm) / (fullKm - minKm);
    return t * t * (3 - 2 * t);
}

// ─────────────────────────────────────────────────────────────
// Segments builder — reads from state.segmentCache
//
// Patch 2.1.5: handles terminal waypoints. If a route ends on one or
// more waypoints after its last real stop, a terminal segment is emitted
// (isTerminalWaypoint: true). It draws the polyline through those
// waypoints so the route visually continues to them, but it carries no
// passenger load and is excluded from O-D math.
// ─────────────────────────────────────────────────────────────
export function getValidSegments(routeStopRefs) {
    if (!Array.isArray(routeStopRefs)) return [];
    const segments = []; 
    let currentStartId = null; 
    let currentDist = 0;
    let currentPath = [];
    let lastStopId = null;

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
                    const segKey = `${prevRef.id}||${s.id}`;
                    const cachedPath = state.segmentCache[segKey];
                    currentDist += getRoadDistance(cachedPath, prev, s);
                    
                    const stepPath = (cachedPath && Array.isArray(cachedPath) && cachedPath.length > 0) ? cachedPath : [[pLat, pLon], [s.lat, s.lon]];
                    if (currentPath.length === 0) currentPath.push(...stepPath);
                    else currentPath.push(...stepPath.slice(1));
                }
            }
        }

        lastStopId = s.id;

        if (!s.isWaypoint) { 
            if (currentStartId !== null) {
                segments.push({ 
                    startId: currentStartId, 
                    endId: s.id, 
                    dist: currentDist, 
                    isEndStop: ref.isEndStop,
                    isTerminalWaypoint: false,
                    path: [...currentPath] 
                }); 
            }
            currentStartId = s.id; 
            currentDist = 0; 
            currentPath = []; 
        }
    }

    // Terminal waypoint: route ended on waypoint(s) after the last real stop.
    if (currentStartId !== null && lastStopId !== null && lastStopId !== currentStartId) {
        segments.push({
            startId: currentStartId,
            endId: lastStopId,
            dist: currentDist,
            isEndStop: false,
            isTerminalWaypoint: true,
            path: [...currentPath]
        });
    }
    
    return segments;
}

// ─────────────────────────────────────────────────────────────
// Canonical O-D computation with per-route caching
// ─────────────────────────────────────────────────────────────
export function computeRouteOD(op, rte) {
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return null;
    const stopRefs = route.stopRefs || [];

    const stopRefsHash = stopRefs.map(r => `${r.id}:${r.isEndStop ? 1 : 0}`).join('|');
    const stopVersions = {};
    for (const r of stopRefs) {
        const s = state.stopDatabase[r.id];
        stopVersions[r.id] = s?.dataVersion ?? 0;
    }
    const modelVersion = state.modelVersion || 0;
    const segVer = state.segmentCacheVersion || 0;

    const cached = state.routeODCache[`${op}||${rte}`];
    if (cached && cached.stopRefsHash === stopRefsHash && cached.modelVersion === modelVersion && cached.segmentCacheVersion === segVer) {
        let stale = false;
        for (const id in stopVersions) {
            if (cached.stopVersions[id] !== stopVersions[id]) { stale = true; break; }
        }
        if (!stale) return cached.result;
    }

    const segments = getValidSegments(stopRefs);
    if (segments.length === 0) {
        const result = { orderedIds: [], segments: [], flowByOD: {}, segmentLoads: [], totalBoardings: 0 };
        state.routeODCache[`${op}||${rte}`] = { result, stopRefsHash, stopVersions, modelVersion, segmentCacheVersion: segVer };
        return result;
    }

    const b0 = state.sliders?.b0 ?? 1.5;
    const b1 = state.sliders?.b1 ?? 1.0;
    const b2 = state.sliders?.b2 ?? 1.3;

    const flowByOD = {};
    const segmentLoads = new Array(segments.length).fill(0);
    let totalBoardings = 0;

    for (let i = 0; i < segments.length; i++) {
        // Terminal waypoint segments carry no O-D demand.
        if (segments[i].isTerminalWaypoint) continue;

        const originId = segments[i].startId;
        const o = state.stopDatabase[originId];
        if (!o) continue;

        let maxJ = i;
        for (let k = i; k < segments.length; k++) { 
            if (segments[k].isTerminalWaypoint) break;
            maxJ = k; 
            if (segments[k].isEndStop) break; 
        }

        for (let j = i; j <= maxJ; j++) {
            if (segments[j].isTerminalWaypoint) break;
            const destId = segments[j].endId;
            const d = state.stopDatabase[destId];
            if (!d) continue;

            let time = 0;
            let odDist = 0;
            for (let k = i; k <= j; k++) {
                time += (segments[k].dist / 18.0) * 60.0 + 1.5;
                odDist += segments[k].dist;
            }

            const straightDist = getDistance(o.lat, o.lon, d.lat, d.lon);

            const pop1 = parseFloat(o.population) || 0;
            const poi1 = parseFloat(o.pois) || 0;
            const pop2 = parseFloat(d.population) || 0;
            const poi2 = parseFloat(d.pois) || 0;
            const massFactor = Math.pow((pop1 * poi2) + (pop2 * poi1), b1);
            const timePenalty = Math.pow(time, b2);
            if (timePenalty <= 0) continue;

            const rawFlow = Math.max(0, (massFactor / timePenalty) * b0 * 0.01);
            const multiplier = tripLengthMultiplier(straightDist);
            const flow = Math.floor(rawFlow * multiplier);

            if (!flowByOD[originId]) flowByOD[originId] = {};
            flowByOD[originId][destId] = (flowByOD[originId][destId] || 0) + flow;

            if (flow > 0) {
                totalBoardings += flow;
                for (let k = i; k <= j; k++) segmentLoads[k] += flow;
            }
        }
    }

    const stopIdSet = new Set();
    segments.forEach(seg => {
        stopIdSet.add(seg.startId);
        if (!seg.isTerminalWaypoint) stopIdSet.add(seg.endId);
    });
    const orderedIds = [];
    stopRefs.forEach(ref => {
        if (stopIdSet.has(ref.id) && !orderedIds.includes(ref.id)) orderedIds.push(ref.id);
    });

    const result = { orderedIds, segments, flowByOD, segmentLoads, totalBoardings };
    state.routeODCache[`${op}||${rte}`] = { result, stopRefsHash, stopVersions, modelVersion, segmentCacheVersion: segVer };
    return result;
}

// ─────────────────────────────────────────────────────────────
// Ridership-weighted β0 solve
// ─────────────────────────────────────────────────────────────
export function solveBeta0() {
    let sumNumerator = 0;
    let sumDenominator = 0;
    let count = 0;

    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== "current") continue;
            const annual = parseFloat(route.annualRidership) || 0;
            if (annual <= 0) continue;
            const daily = annual / 365;
            const od = computeRouteOD(op, rte);
            const modelCurrent = od ? od.totalBoardings : 0;
            if (modelCurrent <= 0) continue;
            sumNumerator += (daily * daily) / modelCurrent;
            sumDenominator += daily;
            count++;
        }
    }
    if (sumDenominator <= 0) return null;
    const currentB0 = state.sliders?.b0 ?? 1.5;
    return { solved: currentB0 * sumNumerator / sumDenominator, count };
}

// ─────────────────────────────────────────────────────────────
// UI render for active route
// ─────────────────────────────────────────────────────────────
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
        
        const od = computeRouteOD(state.activeOperatorName, state.activeRouteName);
        if (!od || od.segments.length === 0) {
            const ridershipEl = document.getElementById("totalRidership"); if(ridershipEl) ridershipEl.innerText = "0";
            const distEl = document.getElementById("totalDistance"); if(distEl) distEl.innerText = "0.0 km";
            return;
        }

        // Patch 2.1.5: exclude terminal waypoint stubs from distance + table.
        const totalDistance = od.segments.reduce((sum, seg) => {
            if (seg.isTerminalWaypoint) return sum;
            return sum + seg.dist;
        }, 0);
        const distEl = document.getElementById("totalDistance"); if(distEl) distEl.innerText = `${totalDistance.toFixed(1)} km`;

        for (let i = 0; i < od.segments.length; i++) {
            if (od.segments[i].isTerminalWaypoint) continue;
            const s1 = state.stopDatabase[od.segments[i].startId];
            const s2 = state.stopDatabase[od.segments[i].endId];
            if (!s1 || !s2) continue;
            const load = od.segmentLoads[i] || 0;
            let color = "#198754";
            if (load > 250) color = "#fd7e14";
            if (load > 700) color = "#dc3545";
            const row = `<tr><td>${s1.name || 'Stop'} ➡️ ${s2.name || 'Stop'}</td><td>${od.segments[i].dist.toFixed(2)}</td><td style="font-weight:bold; color:${color};">${load.toLocaleString()}</td></tr>`;
            tableBody.innerHTML += row;
        }

        const ridershipEl = document.getElementById("totalRidership");
        if (ridershipEl) ridershipEl.innerText = `${od.totalBoardings.toLocaleString()}`;
    } catch(e) {
        console.error("Math Error:", e);
    }
}