import { state } from './state.js';
import { computeRouteOD, getProposedMaximalDemand } from './allocation.js';
import { legLabel } from './utils.js';
import { computeRawOD } from './places.js';

export { computeRouteOD, getValidSegments, computeLegs, getProposedMaximalDemand, getNetworkSummary } from './allocation.js';
export { legLabel, tripLengthMultiplier } from './utils.js';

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
    for (const key in state.segmentOverrides) {
        const parts = key.split('||');
        if (parts[0] === stopId || parts[1] === stopId) {
            delete state.segmentOverrides[key];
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

export function solveBeta0() {
    let sumObserved = 0;
    let count = 0;
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== 'current') continue;
            const annual = parseFloat(route.annualRidership) || 0;
            if (annual <= 0) continue;
            sumObserved += annual / 365;
            count++;
        }
    }
    if (sumObserved <= 0) return null;

    const servedPairs = new Set();
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== 'current') continue;
            const od = computeRouteOD(op, rte);
            if (!od) continue;
            for (const pk of od.servedPlacePairs) servedPairs.add(pk);
        }
    }
    const { matrix: rawOD } = computeRawOD();
    let sumRaw = 0;
    for (const pk of servedPairs) {
        const [op_, dp_] = pk.split('||');
        sumRaw += rawOD[op_]?.[dp_] || 0;
    }
    if (sumRaw <= 0) return null;

    const currentB0 = state.sliders?.b0 ?? 1.5;
    return { solved: currentB0 * sumObserved / sumRaw, count, servedPairs: servedPairs.size };
}

export function recalculateModel() {
    try {
        const tableBody = document.querySelector("#segmentsTable tbody");
        const manageContainer = document.getElementById("manageStopsContainer");
        const manageList = document.getElementById("manageStopsList");
        if (!manageList) return;

        const routeKey = `${state.activeOperatorName}||${state.activeRouteName}`;
        if (state._legFilterRouteKey !== routeKey) {
            state.segmentsLegFilter = 'all';
            state.matrixLegFilter = 0;
            state._legFilterRouteKey = routeKey;
            state._manageStopsSig = null; // Force rebuild on route change
            state._legToggleSig = null;
        }

        if (!state.activeRouteName) {
            if (tableBody) tableBody.innerHTML = "";
            if (manageContainer) manageContainer.style.display = "none";
            const ridershipEl = document.getElementById("totalRidership"); if (ridershipEl) ridershipEl.innerText = "0";
            const labelEl = document.getElementById("totalRidershipLabel"); if (labelEl) labelEl.innerText = "Total Daily Boardings";
            const distEl = document.getElementById("totalDistance"); if (distEl) distEl.innerText = "0.0 km";
            const splitEl = document.getElementById("boardingsSplit"); if (splitEl) splitEl.textContent = "";
            const segToggleEl = document.getElementById("segmentsLegToggle"); if (segToggleEl) segToggleEl.innerHTML = "";
            state._manageStopsSig = null;
            state._legToggleSig = null;
            return;
        }

        const routeStopRefs = state.operators[state.activeOperatorName]?.routes[state.activeRouteName]?.stopRefs || [];
        const canEdit = window.canEditActiveRoute();
        const routeCategory = state.operators[state.activeOperatorName]?.routes[state.activeRouteName]?.category || 'current';

        // v2.3.2: Signature-based DOM updates to prevent table thrashing on background fetches.
        const manageStopsSig = routeStopRefs.map(r => `${r.id}:${r.isEndStop ? 1 : 0}:${state.stopDatabase[r.id]?.name || ''}:${state.stopDatabase[r.id]?.isWaypoint ? 1 : 0}:${state.stopDatabase[r.id]?.population || 0}:${state.stopDatabase[r.id]?.pois || 0}`).join('|') + `_${canEdit}`;

        if (routeStopRefs.length === 0) {
            if (manageContainer) manageContainer.style.display = "none";
            state._manageStopsSig = null;
        } else {
            if (manageContainer) manageContainer.style.display = "block";
            
            if (state._manageStopsSig !== manageStopsSig) {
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
                state._manageStopsSig = manageStopsSig;
            }
        }

        const od = computeRouteOD(state.activeOperatorName, state.activeRouteName);
        if (!od || od.segments.length === 0) {
            if (tableBody) tableBody.innerHTML = "";
            const ridershipEl = document.getElementById("totalRidership"); if (ridershipEl) ridershipEl.innerText = "0";
            const distEl = document.getElementById("totalDistance"); if (distEl) distEl.innerText = "0.0 km";
            const splitEl = document.getElementById("boardingsSplit"); if (splitEl) splitEl.textContent = "";
            const segToggleEl = document.getElementById("segmentsLegToggle"); if (segToggleEl) segToggleEl.innerHTML = "";
            state._legToggleSig = null;
            return;
        }

        const ridershipEl = document.getElementById("totalRidership");
        const labelEl = document.getElementById("totalRidershipLabel");
        if (routeCategory === 'proposed') {
            if (labelEl) labelEl.innerText = "Maximal daily demand";
            if (ridershipEl) {
                const maximal = getProposedMaximalDemand(state.activeOperatorName, state.activeRouteName);
                ridershipEl.innerText = maximal.toLocaleString();
            }
        } else {
            if (labelEl) labelEl.innerText = "Total Daily Boardings";
            if (ridershipEl) ridershipEl.innerText = `${od.totalBoardings.toLocaleString()}`;
        }

        const legs = od.legs || [];
        const multiLeg = legs.length > 1;

        let activeFilter = state.segmentsLegFilter ?? 'all';
        if (activeFilter !== 'all' && (typeof activeFilter !== 'number' || activeFilter >= legs.length)) {
            activeFilter = 'all';
            state.segmentsLegFilter = 'all';
        }

        const segToggleEl = document.getElementById("segmentsLegToggle");
        if (segToggleEl) {
            if (!multiLeg) { 
                if (state._legToggleSig !== 'single') {
                    segToggleEl.innerHTML = ""; 
                    state._legToggleSig = 'single';
                }
            }
            else {
                const legToggleSig = `${legs.length}_${activeFilter}`;
                if (state._legToggleSig !== legToggleSig) {
                    const parts = [`<button data-leg="all" class="${activeFilter === 'all' ? 'active' : ''}">All</button>`];
                    for (const leg of legs) parts.push(`<button data-leg="${leg.index}" class="${activeFilter === leg.index ? 'active' : ''}">${legLabel(leg)}</button>`);
                    segToggleEl.innerHTML = parts.join("");
                    segToggleEl.querySelectorAll('button').forEach(btn => {
                        btn.addEventListener('click', () => {
                            const v = btn.dataset.leg;
                            state.segmentsLegFilter = v === 'all' ? 'all' : parseInt(v);
                            recalculateModel();
                        });
                    });
                    state._legToggleSig = legToggleSig;
                }
            }
        }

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
                    renderSegRow(seg, od.segmentLoads[i] || 0);
                }
            }
            totalDistance = 0;
            for (let i = 0; i < od.segments.length; i++) {
                const seg = od.segments[i];
                if (seg.isTerminalWaypoint) continue;
                totalDistance += seg.dist;
            }
        }

        if (tableBody) tableBody.innerHTML = rows.join("");
        const distEl = document.getElementById("totalDistance"); if (distEl) distEl.innerText = `${totalDistance.toFixed(1)} km`;

        const splitEl = document.getElementById("boardingsSplit");
        if (splitEl) {
            if (!multiLeg || routeCategory === 'proposed') splitEl.textContent = "";
            else if (activeFilter === 'all') splitEl.textContent = legs.map(l => `${legLabel(l)}: ${l.boardings.toLocaleString()}`).join(" · ");
            else { const leg = legs[activeFilter]; splitEl.textContent = leg ? `${legLabel(leg)}: ${leg.boardings.toLocaleString()}` : ""; }
        }
    } catch(e) {
        console.error("Math Error:", e);
    }
}