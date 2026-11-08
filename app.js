import { state } from './state.js';
import { drawAllRoutes } from './map.js';
import { recalculateModel, computeRouteOD, solveBeta0, bumpModelVersion, bumpStopVersion, getAffectedSegmentKeys, invalidateSegmentsForStop, bumpSegmentCacheVersion } from './math.js';
import { fetchRoadPath, fetchStopData } from './api.js';
import { getDistance } from './geo.js';
import { loadPopulationGrid, isPopulationGridLoaded, getRawJSONPopulation } from './grid.js';
import { initAuth, saveState, loadWorkspaceList } from './firebase.js';
import { updateUI, syncSlidersToDOM, populateGlobalCalibration, updateCalibSummary, toggleSection } from './ui.js';
import './routes.js';
import './stops.js';
import './workspace.js';

// ── Instrument pendingFetches for the busy indicator ──
let _pendingFetches = state.pendingFetches || 0;
let _populationLoading = false;

function refreshBusyIndicator() {
    const el = document.getElementById('busyIndicator');
    if (!el) return;
    const show = _pendingFetches > 0 || _populationLoading;
    el.classList.toggle('show', show);
    el.textContent = _populationLoading ? "⟳ Loading population data…" : "⟳ Recalculating…";
}

Object.defineProperty(state, 'pendingFetches', {
    get() { return _pendingFetches; },
    set(v) {
        _pendingFetches = v;
        refreshBusyIndicator();
    },
    configurable: true
});

initAuth();

window.canEditWorkspace = function() {
    if (state.isViewingShared) return false;
    if (state.isWorkspaceLocked) return false;
    return true;
};

window.canEditActiveRoute = function() { 
    if (!state.activeRouteName) return false;
    return window.canEditWorkspace();
};

// ─────────────────────────────────────────────────────────────
// Route path healing — queued so a second click during
// a running heal doesn't get silently dropped.
// ─────────────────────────────────────────────────────────────
let isUpdatingPaths = false;
let pendingUpdateRoute = null;

async function doUpdateRoutePaths(op, rte) {
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    let pathsUpdated = false; 
    for (let i = 0; i < route.stopRefs.length - 1; i++) {
        const s1 = state.stopDatabase[route.stopRefs[i].id]; 
        const s2 = state.stopDatabase[route.stopRefs[i+1].id];
        if (!s1 || !s2) continue;
        const key = `${route.stopRefs[i].id}||${route.stopRefs[i+1].id}`;
        
        if (!state.segmentCache[key]) { 
            if (pathsUpdated) await new Promise(r => setTimeout(r, 1100)); 
            const path = await fetchRoadPath(s1, s2); 
            if (path) { state.segmentCache[key] = path; pathsUpdated = true; }
        }
    }
    if (pathsUpdated) {
        bumpSegmentCacheVersion();
        drawAllRoutes(); 
        recalculateModel();
        window.saveState();
    }
}

window.updateRoutePaths = async function() {
    const op = state.activeOperatorName;
    const rte = state.activeRouteName;
    if (!op || !rte) return;
    if (isUpdatingPaths) {
        pendingUpdateRoute = { op, rte };
        return;
    }
    isUpdatingPaths = true;
    state.pendingFetches++;
    try {
        await doUpdateRoutePaths(op, rte);
        while (pendingUpdateRoute) {
            const pending = pendingUpdateRoute;
            pendingUpdateRoute = null;
            await doUpdateRoutePaths(pending.op, pending.rte);
        }
    } finally {
        state.pendingFetches--;
        isUpdatingPaths = false;
    }
};

// ─────────────────────────────────────────────────────────────
// Segment refresh — coalescing lock, no parallel OSRM storms.
// ─────────────────────────────────────────────────────────────
let isRefreshingSegments = false;
const pendingDirtyStops = new Set();

async function doRefreshForStop(stopId) {
    if (!state.stopDatabase[stopId]) return;
    const keys = getAffectedSegmentKeys(stopId);
    invalidateSegmentsForStop(stopId);
    let fetched = 0;
    for (const key of keys) {
        if (state.segmentCache[key]) continue;
        const parts = key.split('||');
        const s1 = state.stopDatabase[parts[0]];
        const s2 = state.stopDatabase[parts[1]];
        if (!s1 || !s2) continue;
        if (fetched > 0) await new Promise(r => setTimeout(r, 1100));
        const path = await fetchRoadPath(s1, s2);
        if (path && Array.isArray(path) && path.length >= 2) {
            state.segmentCache[key] = path;
            fetched++;
        }
    }
    if (fetched > 0) bumpSegmentCacheVersion();
    drawAllRoutes();
    recalculateModel();
    if (fetched > 0) window.saveState();
}

window.refreshAffectedSegments = async function(stopId) {
    if (isRefreshingSegments) {
        pendingDirtyStops.add(stopId);
        invalidateSegmentsForStop(stopId);
        return;
    }
    isRefreshingSegments = true;
    state.pendingFetches++;
    try {
        let currentId = stopId;
        while (currentId) {
            try { await doRefreshForStop(currentId); }
            catch (e) { console.error("refreshAffectedSegments error for", currentId, e); }
            if (pendingDirtyStops.size > 0) {
                currentId = pendingDirtyStops.values().next().value;
                pendingDirtyStops.delete(currentId);
            } else {
                currentId = null;
            }
        }
    } finally {
        state.pendingFetches--;
        isRefreshingSegments = false;
    }
};

// ─────────────────────────────────────────────────────────────
// Population: grid load + post-load backfill
// ─────────────────────────────────────────────────────────────
function showPopulationErrorBanner() {
    const banner = document.getElementById('populationErrorBanner');
    if (banner) banner.style.display = 'block';
}

let isBackfilling = false;
let backfillQueued = false;

async function backfillPopulation() {
    if (!isPopulationGridLoaded()) return;
    if (!state.stopDatabase || Object.keys(state.stopDatabase).length === 0) return;
    if (isBackfilling) { backfillQueued = true; return; }
    isBackfilling = true;
    state.pendingFetches++;
    try {
        let updated = 0;
        for (let id in state.stopDatabase) {
            const s = state.stopDatabase[id];
            if (!s || s.isWaypoint) continue;
            if (isNaN(s.lat) || isNaN(s.lon)) continue;
            
            // Skip if we already have OSM data. 
            if (s.poisSource === 'osm') continue;

            const result = await fetchStopData(s.lat, s.lon);
            const newReason = result.populationSourceReason || null;
            
            if (s.population !== result.population || s.populationSource !== result.populationSource || s.populationSourceReason !== newReason || s.pois !== result.pois) {
                s.population = result.population;
                s.populationSource = result.populationSource;
                s.populationSourceReason = newReason;
                s.pois = result.pois;
                s.poisSource = result.poisSource;
                s.residentialRatio = result.residentialRatio;
                bumpStopVersion(id);
                updated++;
            }
        }
        if (updated > 0) {
            bumpModelVersion();
            drawAllRoutes();
            recalculateModel();
            window.saveState();
            console.log(`Land-use data backfilled for ${updated} stop(s).`);
        }
    } catch (e) {
        console.error("Backfill error:", e);
    } finally {
        state.pendingFetches--;
        isBackfilling = false;
    }
    if (backfillQueued) {
        backfillQueued = false;
        await backfillPopulation();
    }
}
window.backfillPopulation = backfillPopulation;

// ── Kick off grid load at bootstrap ──
_populationLoading = true;
refreshBusyIndicator();
loadPopulationGrid().then(async () => {
    _populationLoading = false;
    refreshBusyIndicator();
    await backfillPopulation();
}).catch((e) => {
    console.error("Population grid load failed:", e);
    _populationLoading = false;
    refreshBusyIndicator();
    showPopulationErrorBanner();
});

window.saveState = saveState;
window.loadWorkspaceList = loadWorkspaceList;

// ─────────────────────────────────────────────────────────────
// Grid Alignment Controls (Owner Only)
// ─────────────────────────────────────────────────────────────
function updateGridOffsetUI() {
    const isOwner = state.currentUserId && state.currentUserId === state.currentWorkspaceOwnerId;
    const btn = document.getElementById('openGridOffsetBtn');
    if (btn) btn.style.display = isOwner ? 'block' : 'none';
    
    if (state._previewGridOffset) {
        document.getElementById('grid_offset_x').value = state._previewGridOffset.x;
        document.getElementById('grid_offset_y').value = state._previewGridOffset.y;
    }
}

window.openGridOffsetModal = function() {
    if (state.currentUserId !== state.currentWorkspaceOwnerId) return;
    state._previewGridOffset = { ...state.populationGridOffset };
    state.showPopulationGrid = true;
    document.getElementById('populationGridToggle').checked = true;
    updateGridOffsetUI();
    drawAllRoutes();
    document.getElementById('gridOffsetModal').classList.add('show');
};

window.nudgeGrid = function(x, y) {
    if (!state._previewGridOffset) state._previewGridOffset = { ...state.populationGridOffset };
    state._previewGridOffset.x += x;
    state._previewGridOffset.y += y;
    updateGridOffsetUI();
    drawAllRoutes();
};

window.resetGridOffset = function() {
    if (!state._previewGridOffset) state._previewGridOffset = { ...state.populationGridOffset };
    state._previewGridOffset = { x: 0, y: 0 };
    updateGridOffsetUI();
    drawAllRoutes();
};

window.applyGridOffset = function() {
    if (!state._previewGridOffset) return;
    state.populationGridOffset = { ...state._previewGridOffset };
    state._previewGridOffset = null;
    
    // Recalculate populations based purely on the new JSON offset
    let updated = 0;
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint || isNaN(s.lat) || isNaN(s.lon)) continue;
        const rawPop = getRawJSONPopulation(s.lat, s.lon);
        if (rawPop !== null) {
            s.populationSource = "json";
            s.populationSourceReason = null;
            s.population = s.residentialRatio ? Math.floor(rawPop * s.residentialRatio) : rawPop;
            bumpStopVersion(id);
            updated++;
        }
    }
    
    if (updated > 0) {
        bumpModelVersion();
        recalculateModel();
    }
    
    drawAllRoutes();
    saveState();
    document.getElementById('gridOffsetModal').classList.remove('show');
};

window.cancelGridOffset = function() {
    state._previewGridOffset = null;
    updateGridOffsetUI();
    drawAllRoutes();
    document.getElementById('gridOffsetModal').classList.remove('show');
};

document.getElementById('openGridOffsetBtn')?.addEventListener('click', window.openGridOffsetModal);
document.getElementById('applyGridOffsetBtn')?.addEventListener('click', window.applyGridOffset);
document.getElementById('cancelGridOffsetBtn')?.addEventListener('click', window.cancelGridOffset);
document.getElementById('resetGridOffsetBtn')?.addEventListener('click', window.resetGridOffset);

document.getElementById('grid_offset_x')?.addEventListener('change', (e) => {
    if (!state._previewGridOffset) state._previewGridOffset = { ...state.populationGridOffset };
    state._previewGridOffset.x = parseFloat(e.target.value) || 0;
    drawAllRoutes();
});

document.getElementById('grid_offset_y')?.addEventListener('change', (e) => {
    if (!state._previewGridOffset) state._previewGridOffset = { ...state.populationGridOffset };
    state._previewGridOffset.y = parseFloat(e.target.value) || 0;
    drawAllRoutes();
});

window.addEventListener('stateUpdated', updateGridOffsetUI);

// ─────────────────────────────────────────────────────────────
// Overlap Modal
// ─────────────────────────────────────────────────────────────
window.openOverlapModal = function() {
    if (!state.activeRouteName || !state.activeOperatorName) {
        return alert("Select a route first.");
    }
    const select = document.getElementById('overlapTargetSelect');
    select.innerHTML = '';
    let count = 0;
    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            if (op === state.activeOperatorName && rte === state.activeRouteName) continue;
            const opt = document.createElement('option');
            opt.value = `${op}||${rte}`;
            opt.innerText = `${op} — ${rte}`;
            select.appendChild(opt);
            count++;
        }
    }
    if (count === 0) select.innerHTML = '<option value="">No other routes available</option>';
    const resultsEl = document.getElementById('overlapResults');
    if (resultsEl) { resultsEl.style.display = 'none'; resultsEl.innerHTML = ''; }
    document.getElementById('overlapModal').classList.add('show');
};

window.runOverlapAnalysis = function() {
    const target = document.getElementById('overlapTargetSelect').value;
    const resultsEl = document.getElementById('overlapResults');
    if (!target) {
        resultsEl.style.display = 'block';
        resultsEl.innerHTML = '⚠️ No comparison route selected.';
        return;
    }
    const [targetOp, targetRte] = target.split('||');
    const activeRefs = state.operators[state.activeOperatorName]?.routes[state.activeRouteName]?.stopRefs || [];
    const targetRefs = state.operators[targetOp]?.routes[targetRte]?.stopRefs || [];
    const activeStops = activeRefs.map(r => state.stopDatabase[r.id]).filter(s => s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon));
    const targetStops = targetRefs.map(r => state.stopDatabase[r.id]).filter(s => s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon));
    
    if (activeStops.length === 0 || targetStops.length === 0) {
        resultsEl.style.display = 'block';
        resultsEl.innerHTML = '⚠️ One of the routes has no valid stops to compare.';
        return;
    }
    
    const overlaps = [];
    for (const s1 of activeStops) {
        for (const s2 of targetStops) {
            const dist = getDistance(s1.lat, s1.lon, s2.lat, s2.lon);
            if (dist <= 0.4) { overlaps.push({ active: s1.name, target: s2.name, dist }); break; }
        }
    }
    const pct = ((overlaps.length / activeStops.length) * 100).toFixed(1);
    
    let html = `<div style="font-weight: bold; margin-bottom: 8px; color: ${overlaps.length > 0 ? '#fd7e14' : '#198754'};">
        ${overlaps.length} of ${activeStops.length} active stops (${pct}%) share 400m catchment with "${targetRte}"
    </div>`;
    if (overlaps.length > 0) {
        html += '<div style="max-height: 220px; overflow-y: auto;">';
        overlaps.forEach(o => {
            html += `<div style="padding: 4px 0; border-bottom: 1px solid #f1f3f5;">
                • <b>${o.active}</b> ↔ <b>${o.target}</b>
                <span style="color: #6c757d;">(${(o.dist * 1000).toFixed(0)} m)</span>
            </div>`;
        });
        html += '</div>';
    }
    resultsEl.style.display = 'block';
    resultsEl.innerHTML = html;
};

// ─────────────────────────────────────────────────────────────
// O-D Matrix Modal
// ─────────────────────────────────────────────────────────────
window.openMatrixModal = function() {
    if (!state.activeRouteName || !state.activeOperatorName) {
        return alert("Select a route first.");
    }
    const container = document.getElementById('matrixContainer');
    const od = computeRouteOD(state.activeOperatorName, state.activeRouteName);
    if (!od || od.segments.length === 0 || od.orderedIds.length === 0) {
        container.innerHTML = '<div class="hint">No valid segments to display.</div>';
        document.getElementById('matrixModal').classList.add('show');
        return;
    }

    const stopMap = {};
    od.orderedIds.forEach(id => {
        const s = state.stopDatabase[id];
        if (s) stopMap[id] = s.name || id;
    });

    let html = '<table class="matrix-table"><thead><tr><th>O \\ D</th>';
    od.orderedIds.forEach(dId => { html += `<th>${stopMap[dId]}</th>`; });
    html += '</tr></thead><tbody>';
    od.orderedIds.forEach(oId => {
        html += `<tr><td>${stopMap[oId]}</td>`;
        od.orderedIds.forEach(dId => {
            const cell = od.flowByOD[oId]?.[dId];
            if (cell === undefined) {
                html += `<td class="matrix-cell-zero">—</td>`;
            } else if (cell === 0) {
                html += `<td class="matrix-cell-zero">0</td>`;
            } else {
                html += `<td class="matrix-cell-val">${cell.toLocaleString()}</td>`;
            }
        });
        html += '</tr>';
    });
    html += '</tbody></table>';
    html += `<div style="margin-top: 10px; font-size: 11px; color: #6c757d;">
        Legend: <span style="color:#adb5bd;">—</span> not modeled here · <span style="color:#adb5bd;">0</span> evaluated, no demand · <span style="color:#0d6efd; font-weight:bold;">bold blue</span> = demand
    </div>`;
    html += `<div style="margin-top: 4px; font-size: 12px; color: #6c757d;">Total O-D trips: <b>${od.totalBoardings.toLocaleString()}</b></div>`;
    container.innerHTML = html;
    document.getElementById('matrixModal').classList.add('show');
};

// ─────────────────────────────────────────────────────────────
// Ridership Calibration (modal handlers)
// ─────────────────────────────────────────────────────────────
let calibOpenB0 = null;
let calibPreviewActive = false;

function openGlobalCalibrationModal() {
    if (state.isViewingShared) return;
    calibOpenB0 = state.sliders?.b0 ?? 1.5;
    calibPreviewActive = false;
    populateGlobalCalibration();
    document.getElementById('globalCalibrationModal').classList.add('show');
}

function closeGlobalCalibrationModal() {
    if (calibPreviewActive) {
        state.sliders.b0 = calibOpenB0;
        bumpModelVersion();
        drawAllRoutes();
        recalculateModel();
        syncSlidersToDOM();
    }
    calibPreviewActive = false;
    document.getElementById('globalCalibrationModal').classList.remove('show');
}

document.getElementById('openGlobalCalibrationBtn')?.addEventListener('click', openGlobalCalibrationModal);
document.getElementById('closeGlobalCalibrationBtn')?.addEventListener('click', closeGlobalCalibrationModal);

document.getElementById('calibPreviewBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    const result = solveBeta0();
    if (!result) return alert("Enter annual ridership for at least one route with non-zero model output.");
    const clamped = Math.max(0.1, Math.min(10, result.solved));
    state.sliders.b0 = clamped;
    calibPreviewActive = true;
    bumpModelVersion();
    drawAllRoutes();
    recalculateModel();
    syncSlidersToDOM();
    updateCalibSummary(result);
});

document.getElementById('calibrateWorkspaceBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    const result = solveBeta0();
    if (!result) return alert("Enter annual ridership for at least one route with non-zero model output.");
    const clamped = Math.max(0.1, Math.min(10, result.solved));
    state.sliders.b0 = clamped;
    calibPreviewActive = false;
    bumpModelVersion();
    drawAllRoutes();
    recalculateModel();
    syncSlidersToDOM();
    saveState();
    document.getElementById('globalCalibrationModal').classList.remove('show');
});

document.getElementById('calibResetBtn')?.addEventListener('click', () => {
    state.sliders.b0 = calibOpenB0;
    calibPreviewActive = false;
    bumpModelVersion();
    drawAllRoutes();
    recalculateModel();
    syncSlidersToDOM();
    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            const r = state.operators[op].routes[rte];
            if (r.category === "current") r.annualRidership = 0;
        }
    }
    populateGlobalCalibration();
});

// ─────────────────────────────────────────────────────────────
// DOM Wiring
// ─────────────────────────────────────────────────────────────
document.getElementById('workspaceSelect')?.addEventListener('change', (e) => { const id = e.target.value; if (!id) return; localStorage.setItem('myWorkspaceId', id); window.location.href = `${window.location.pathname}?workspace=${id}`; });
document.getElementById('addStopToggle')?.addEventListener('click', window.toggleAddMode);
document.getElementById('routeSelect')?.addEventListener('change', (e) => { 
    if (state.isViewingShared) return; 
    if (!e.target.value) { 
        state.activeOperatorName = null; 
        state.activeRouteName = null; 
        saveState(); 
        window.updateUI(); 
    } else { 
        const [op, rte] = e.target.value.split('||'); 
        window.selectRoute(op, rte); 
    } 
});
document.getElementById('deselectRouteBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    if (!state.activeRouteName && !state.activeOperatorName) return;
    state.activeOperatorName = null;
    state.activeRouteName = null;
    saveState();
    window.updateUI();
});
document.getElementById('colorModeSelect')?.addEventListener('change', (e) => { state.globalColorMode = e.target.value; drawAllRoutes(); saveState(); });
document.getElementById('catchmentToggle')?.addEventListener('change', (e) => { state.showCatchment = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('inventoryToggle')?.addEventListener('change', (e) => { state.inventoryMode = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('populationGridToggle')?.addEventListener('change', (e) => { state.showPopulationGrid = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('openCalibrationBtn')?.addEventListener('click', () => {
    syncSlidersToDOM();
    document.getElementById('calibrationModal').classList.add('show');
});
document.getElementById('closeCalibrationBtn')?.addEventListener('click', () => { document.getElementById('calibrationModal').classList.remove('show'); });

// Workspace buttons
document.getElementById('renameWorkspaceBtn')?.addEventListener('click', window.renameWorkspace);
document.getElementById('forkWorkspaceBtn')?.addEventListener('click', window.forkWorkspace);
document.getElementById('newWorkspaceBtn')?.addEventListener('click', window.createEmptyWorkspace);
document.getElementById('deleteWorkspaceBtn')?.addEventListener('click', window.deleteWorkspace);
document.getElementById('toggleAdvancedBtn')?.addEventListener('click', window.toggleAdvancedInput);
document.getElementById('loadWorkspaceBtn')?.addEventListener('click', window.loadWorkspaceById);
document.getElementById('shareBtn')?.addEventListener('click', window.copyShareLink);

// Route / operator creation
document.getElementById('newRouteBtn')?.addEventListener('click', window.createNewRoute);
document.getElementById('newOperatorBtn')?.addEventListener('click', window.createNewOperator);

// Route settings
document.getElementById('closeRouteSettingsBtn')?.addEventListener('click', () => {
    document.getElementById('routeSettingsModal').classList.remove('show');
    window.currentSettingsContext = null;
});

document.getElementById('applyRouteSettingsBtn')?.addEventListener('click', () => {
    if (!window.currentSettingsContext) return;
    if (state.isViewingShared) return;
    if (state.isWorkspaceLocked) return;
    
    const { op, rte } = window.currentSettingsContext;
    const newName = document.getElementById('rs_name').value.trim();
    const newCategory = document.getElementById('rs_category').value;
    const newOperator = document.getElementById('rs_operator').value;
    const newColor = document.getElementById('rs_color').value;
    
    if (!newName) { alert("Route name cannot be empty."); return; }
    if (!state.operators[newOperator]) { alert("Target operator no longer exists."); return; }
    
    const nameChanged = newName !== rte;
    const opChanged = newOperator !== op;
    
    if (nameChanged || opChanged) {
        if (state.operators[newOperator]?.routes[newName]) {
            alert("A route with that name already exists in the target operator.");
            return;
        }
    }
    
    const route = state.operators[op].routes[rte];
    route.category = newCategory;
    route.color = newColor;
    
    if (opChanged) {
        delete state.operators[op].routes[rte];
        state.operators[newOperator].routes[newName] = route;
        if (state.activeOperatorName === op && state.activeRouteName === rte) {
            state.activeOperatorName = newOperator;
            state.activeRouteName = newName;
        }
    } else if (nameChanged) {
        state.operators[op].routes[newName] = route;
        delete state.operators[op].routes[rte];
        if (state.activeOperatorName === op && state.activeRouteName === rte) {
            state.activeRouteName = newName;
        }
    }
    
    saveState();
    window.updateUI();
    document.getElementById('routeSettingsModal').classList.remove('show');
    window.currentSettingsContext = null;
});

// Overlap modal
document.getElementById('openOverlapBtn')?.addEventListener('click', window.openOverlapModal);
document.getElementById('closeOverlapModalBtn')?.addEventListener('click', () => {
    document.getElementById('overlapModal').classList.remove('show');
});
document.getElementById('runOverlapAnalysisBtn')?.addEventListener('click', window.runOverlapAnalysis);

// O-D matrix modal
document.getElementById('openMatrixBtn')?.addEventListener('click', window.openMatrixModal);
document.getElementById('closeMatrixModalBtn')?.addEventListener('click', () => {
    document.getElementById('matrixModal').classList.remove('show');
});

// Global lock
document.getElementById('globalLockBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    state.isWorkspaceLocked = !state.isWorkspaceLocked;
    window.updateUI();
    saveState(true);
});

// Clear current route
document.getElementById('clearBtn')?.addEventListener('click', () => {
    if (!state.activeOperatorName || !state.activeRouteName) return;
    window.clearRouteStops(state.activeOperatorName, state.activeRouteName);
});

// Sliders (β0/β1/β2)
['b0', 'b1', 'b2'].forEach(id => {
    document.getElementById('modal_' + id)?.addEventListener('input', (e) => { 
        const val = parseFloat(e.target.value); 
        state.sliders[id] = val; 
        bumpModelVersion();
        
        if(document.getElementById('modal_v' + id.slice(1))) document.getElementById('modal_v' + id.slice(1)).innerText = id === 'b0' ? val.toFixed(1) : val.toFixed(2);
        if(document.getElementById('v' + id.slice(1))) document.getElementById('v' + id.slice(1)).innerText = id === 'b0' ? val.toFixed(1) : val.toFixed(2);
        if(document.getElementById(id)) document.getElementById(id).value = val;
        
        drawAllRoutes(); recalculateModel(); saveState(); 
    });
});

// Trip penalty inputs
document.getElementById('tp_minKm')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v < 0) return;
    if (v >= state.tripPenalty.fullKm) return;
    state.tripPenalty.minKm = v;
    bumpModelVersion();
    drawAllRoutes(); recalculateModel(); saveState();
});

document.getElementById('tp_fullKm')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v <= state.tripPenalty.minKm) return;
    state.tripPenalty.fullKm = v;
    bumpModelVersion();
    drawAllRoutes(); recalculateModel(); saveState();
});

// Attraction weights
['w_edu', 'w_health', 'w_retail', 'w_food', 'w_office', 'w_massive'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => {
        saveState();
        recalculateModel();
    });
});

document.querySelectorAll('.section-header').forEach(header => {
    header.addEventListener('click', () => { const targetId = header.getAttribute('data-target'); if (targetId) toggleSection(targetId); });
});

updateUI();