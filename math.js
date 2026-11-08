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
// Trip length multiplier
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
// Segments builder — Patch 2.2: tags each segment with legIndex.
// A leg ends at a segment whose destination ref is marked isEndStop.
// Terminal-waypoint segments belong to the leg they trail.
// ─────────────────────────────────────────────────────────────
export function getValidSegments(routeStopRefs) {
    if (!Array.isArray(routeStopRefs)) return [];
    const segments = []; 
    let currentStartId = null; 
    let currentDist = 0;
    let currentPath = [];
    let lastStopId = null;
    let legIndex = 0;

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
                    legIndex,
                    path: [...currentPath] 
                }); 
                if (ref.isEndStop) legIndex++;
            }
            currentStartId = s.id; 
            currentDist = 0; 
            currentPath = []; 
        }
    }

    if (currentStartId !== null && lastStopId !== null && lastStopId !== currentStartId) {
        segments.push({
            startId: currentStartId,
            endId: lastStopId,
            dist: currentDist,
            isEndStop: false,
            isTerminalWaypoint: true,
            legIndex,
            path: [...currentPath]
        });
    }
    
    return segments;
}

// ─────────────────────────────────────────────────────────────
// Leg aggregation — computes distance, peak load, and stopIds
// per leg. Boardings are supplied by the caller (accumulated
// during the OD loop where leg-of-origin is unambiguous).
// Legs whose only segment is a terminal waypoint are dropped.
// ─────────────────────────────────────────────────────────────
function computeLegs(segments, segmentLoads, legBoardings) {
    const legsMap = new Map();
    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (!legsMap.has(seg.legIndex)) {
            legsMap.set(seg.legIndex, {
                index: seg.legIndex,
                startId: seg.startId,
                endId: seg.endId,
                segmentIndices: [],
                distance: 0,
                peakLoad: 0,
                boardings: 0,
                stopIds: []
            });
        }
        const leg = legsMap.get(seg.legIndex);
        leg.segmentIndices.push(i);
        leg.endId = seg.endId;
        if (!seg.isTerminalWaypoint) {
            leg.distance += seg.dist;
            const load = segmentLoads[i] || 0;
            if (load > leg.peakLoad) leg.peakLoad = load;
            if (!leg.stopIds.includes(seg.startId)) leg.stopIds.push(seg.startId);
            if (!leg.stopIds.includes(seg.endId)) leg.stopIds.push(seg.endId);
        }
    }

    const legs = [...legsMap.values()].sort((a, b) => a.index - b.index);
    for (const leg of legs) {
        leg.boardings = legBoardings[leg.index] || 0;
    }
    return legs.filter(leg => leg.segmentIndices.some(i => !segments[i].isTerminalWaypoint));
}

// ─────────────────────────────────────────────────────────────
// Human-readable leg label ("<startName> → <endName>")
// ─────────────────────────────────────────────────────────────
export function legLabel(leg) {
    const sn = state.stopDatabase[leg.startId]?.name || leg.startId;
    const en = state.stopDatabase[leg.endId]?.name || leg.endId;
    return `${sn} → ${en}`;
}

// ─────────────────────────────────────────────────────────────
// Canonical O-D computation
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
        const result = { orderedIds: [], segments: [], flowByOD: {}, segmentLoads: [], totalBoardings: 0, legs: [] };
        state.routeODCache[`${op}||${rte}`] = { result, stopRefsHash, stopVersions, modelVersion, segmentCacheVersion: segVer };
        return result;
    }

    const b0 = state.sliders?.b0 ?? 1.5;
    const b1 = state.sliders?.b1 ?? 1.0;
    const b2 = state.sliders?.b2 ?? 1.3;

    const flowByOD = {};
    const segmentLoads = new Array(segments.length).fill(0);
    const legBoardings = [];
    let totalBoardings = 0;

    for (let i = 0; i < segments.length; i++) {
        if (segments[i].isTerminalWaypoint) continue;

        const originId = segments[i].startId;
        const o = state.stopDatabase[originId];
        if (!o) continue;
        const originLeg = segments[i].legIndex;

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
            for (let k = i; k <= j; k++) time += (segments[k].dist / 18.0) * 60.0 + 1.5;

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
                legBoardings[originLeg] = (legBoardings[originLeg] || 0) + flow;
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

    const legs = computeLegs(segments, segmentLoads, legBoardings);

    const result = { orderedIds, segments, flowByOD, segmentLoads, totalBoardings, legs };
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
// UI render for active route — Patch 2.2: leg toggle, grouped
// segments table, per-leg boardings split. DOM rebuilt in one
// pass (single innerHTML per list) instead of O(n²).
// ─────────────────────────────────────────────────────────────
export function recalculateModel() {
    try {
        const tableBody = document.querySelector("#segmentsTable tbody");
        const manageContainer = document.getElementById("manageStopsContainer");
        const manageList = document.getElementById("manageStopsList");
        if (!manageList) return;

        // Reset leg filters when active route changes
        const routeKey = `${state.activeOperatorName}||${state.activeRouteName}`;
        if (state._legFilterRouteKey !== routeKey) {
            state.segmentsLegFilter = 'all';
            state.matrixLegFilter = 0;
            state._legFilterRouteKey = routeKey;
        }

        if (!state.activeRouteName) {
            if (tableBody) tableBody.innerHTML = "";
            if (manageContainer) manageContainer.style.display = "none";
            const ridershipEl = document.getElementById("totalRidership"); if (ridershipEl) ridershipEl.innerText = "0";
            const distEl = document.getElementById("totalDistance"); if (distEl) distEl.innerText = "0.0 km";
            const splitEl = document.getElementById("boardingsSplit"); if (splitEl) splitEl.textContent = "";
            const segToggleEl = document.getElementById("segmentsLegToggle"); if (segToggleEl) segToggleEl.innerHTML = "";
            return;
        }

        const routeStopRefs = state.operators[state.activeOperatorName]?.routes[state.activeRouteName]?.stopRefs || [];
        const canEdit = window.canEditActiveRoute();

        if (routeStopRefs.length === 0) {
            if (manageContainer) manageContainer.style.display = "none";
        } else {
            if (manageContainer) manageContainer.style.display = "block";
            const rows = [];
            routeStopRefs.forEach((ref, i) => {
                const s = state.stopDatabase[ref.id]; 
                if (!s) return;
                const actions = canEdit
                    ? `<div class="stop-actions"><button class="reorder-btn move-up-btn" ${i === 0 ? 'disabled' : ''}>⬆️</button><button class="reorder-btn move-down-btn" ${i === routeStopRefs.length - 1 ? 'disabled' : ''}>⬇️</button><button class="reorder-btn toggle-type-btn">🔄</button><a class="delete-link remove-stop-link">remove</a></div>`
                    : "";
                let endStopBadge = "";
                if (ref.isEndStop) endStopBadge = `<span class="end-stop-icon" style="cursor:pointer; margin-left:5px;" title="End">🛑</span>`;
                else if (canEdit) endStopBadge = `<span class="end-stop-icon inactive" style="color:#ced4da; cursor:pointer; margin-left:5px;" title="Make End">⚪</span>`;
                rows.push(`
                    <div class="stop-list-item">
                        <div class="stop-info">
                            <span>
                                <span class="stop-name" ${canEdit ? `title="Rename" style="cursor:pointer;"` : ""}>${s.name || 'Stop'} ${s.isWaypoint ? '(Waypoint)' : ''}</span>
                                ${endStopBadge}
                            </span>
                            ${!s.isWaypoint ? `<small>(Pop: ${s.population || 0} | POI: ${s.pois || 0})</small>` : ''}
                        </div>
                        ${actions}
                    </div>
                `);
            });
            manageList.innerHTML = rows.join("");
            routeStopRefs.forEach((ref, i) => {
                const el = manageList.children[i];
                if (!el) return;
                if (canEdit) {
                    el.querySelector('.move-up-btn')?.addEventListener('click', () => window.moveStopInRoute(i, -1));
                    el.querySelector('.move-down-btn')?.addEventListener('click', () => window.moveStopInRoute(i, 1));
                    el.querySelector('.toggle-type-btn')?.addEventListener('click', () => window.toggleStopType(ref.id));
                    el.querySelector('.remove-stop-link')?.addEventListener('click', () => window.removeStopFromRoute(ref.id));
                    el.querySelector('.end-stop-icon')?.addEventListener('click', (e) => { e.stopPropagation(); window.toggleEndStop(i); });
                    el.querySelector('.stop-name')?.addEventListener('click', () => window.renameStop(ref.id));
                }
            });
        }

        const od = computeRouteOD(state.activeOperatorName, state.activeRouteName);
        if (!od || od.segments.length === 0) {
            if (tableBody) tableBody.innerHTML = "";
            const ridershipEl = document.getElementById("totalRidership"); if (ridershipEl) ridershipEl.innerText = "0";
            const distEl = document.getElementById("totalDistance"); if (distEl) distEl.innerText = "0.0 km";
            const splitEl = document.getElementById("boardingsSplit"); if (splitEl) splitEl.textContent = "";
            const segToggleEl = document.getElementById("segmentsLegToggle"); if (segToggleEl) segToggleEl.innerHTML = "";
            return;
        }

        const legs = od.legs || [];
        const multiLeg = legs.length > 1;

        // Validate filter
        let activeFilter = state.segmentsLegFilter ?? 'all';
        if (activeFilter !== 'all' && (typeof activeFilter !== 'number' || activeFilter >= legs.length)) {
            activeFilter = 'all';
            state.segmentsLegFilter = 'all';
        }

        // ── Sidebar leg toggle ──
        const segToggleEl = document.getElementById("segmentsLegToggle");
        if (segToggleEl) {
            if (!multiLeg) {
                segToggleEl.innerHTML = "";
            } else {
                const parts = [`<button data-leg="all" class="${activeFilter === 'all' ? 'active' : ''}">All</button>`];
                for (const leg of legs) {
                    parts.push(`<button data-leg="${leg.index}" class="${activeFilter === leg.index ? 'active' : ''}">${legLabel(leg)}</button>`);
                }
                segToggleEl.innerHTML = parts.join("");
                segToggleEl.querySelectorAll('button').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const v = btn.dataset.leg;
                        state.segmentsLegFilter = v === 'all' ? 'all' : parseInt(v);
                        recalculateModel();
                    });
                });
            }
        }

        // ── Segments table ──
        let totalDistance = 0;
        const rows = [];

        const renderSegRow = (seg, load) => {
            const s1 = state.stopDatabase[seg.startId];
            const s2 = state.stopDatabase[seg.endId];
            if (!s1 || !s2) return;
            let color = "#198754";
            if (load > 250) color = "#fd7e14";
            if (load > 700) color = "#dc3545";
            rows.push(`<tr><td>${s1.name || 'Stop'} ➡️ ${s2.name || 'Stop'}</td><td>${seg.dist.toFixed(2)}</td><td style="font-weight:bold; color:${color};">${load.toLocaleString()}</td></tr>`);
        };

        if (activeFilter === 'all') {
            if (multiLeg) {
                for (const leg of legs) {
                    rows.push(`<tr><td colspan="3" class="segments-leg-header">${legLabel(leg)}</td></tr>`);
                    for (const i of leg.segmentIndices) {
                        const seg = od.segments[i];
                        if (seg.isTerminalWaypoint) continue;
                        totalDistance += seg.dist;
                        renderSegRow(seg, od.segmentLoads[i] || 0);
                    }
                }
            } else {
                for (let i = 0; i < od.segments.length; i++) {
                    const seg = od.segments[i];
                    if (seg.isTerminalWaypoint) continue;
                    totalDistance += seg.dist;
                    renderSegRow(seg, od.segmentLoads[i] || 0);
                }
            }
        } else {
            const leg = legs[activeFilter];
            if (leg) {
                for (const i of leg.segmentIndices) {
                    const seg = od.segments[i];
                    if (seg.isTerminalWaypoint) continue;
                    totalDistance += seg.dist;
                    renderSegRow(seg, od.segmentLoads[i] || 0);
                }
            }
            // Total distance reflects the entire route even when a single
            // leg is shown — label is "Total Distance", not "Leg Distance".
            totalDistance = 0;
            for (let i = 0; i < od.segments.length; i++) {
                const seg = od.segments[i];
                if (seg.isTerminalWaypoint) continue;
                totalDistance += seg.dist;
            }
        }

        if (tableBody) tableBody.innerHTML = rows.join("");
        const distEl = document.getElementById("totalDistance"); if (distEl) distEl.innerText = `${totalDistance.toFixed(1)} km`;

        // ── Total boardings + per-leg split ──
        const ridershipEl = document.getElementById("totalRidership");
        if (ridershipEl) ridershipEl.innerText = `${od.totalBoardings.toLocaleString()}`;

        const splitEl = document.getElementById("boardingsSplit");
        if (splitEl) {
            if (!multiLeg) {
                splitEl.textContent = "";
            } else if (activeFilter === 'all') {
                splitEl.textContent = legs.map(l => `${legLabel(l)}: ${l.boardings.toLocaleString()}`).join(" · ");
            } else {
                const leg = legs[activeFilter];
                splitEl.textContent = leg ? `${legLabel(leg)}: ${leg.boardings.toLocaleString()}` : "";
            }
        }

    } catch(e) {
        console.error("Math Error:", e);
    }
}