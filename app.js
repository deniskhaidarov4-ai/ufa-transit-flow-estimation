import { state } from './state.js';
import { drawAllRoutes } from './map.js';
import { recalculateModel, computeRouteOD, solveBeta0, bumpModelVersion, bumpStopVersion, getAffectedSegmentKeys, invalidateSegmentsForStop, bumpSegmentCacheVersion } from './math.js';
import { fetchRoadPath, fetchStopData, fetchStopDataBatch } from './api.js';
import { getDistance } from './geo.js';
import { loadPopulationGrid, isPopulationGridLoaded, getRawJSONPopulation, populationGrid } from './grid.js';
import { loadBaselineGrid, getBaselineData } from './baseline.js';
import { initAuth, saveState, loadWorkspaceList, fetchGlobalConfig, saveGlobalConfigToDb } from './firebase.js';
import { updateUI, syncSlidersToDOM, populateGlobalCalibration, updateCalibSummary, toggleSection } from './ui.js';
import { openMatrixModal } from './matrix.js';
import { openNetworkDemandModal } from './places.js';
import { getNetworkSummary, getProposedMaximalDemand } from './allocation.js';
import { computeVoronoiExclusiveAsync } from './geometry.js';
import { getCombinedMirrors, DEFAULT_MIRRORS } from './overpass.js';
import './routes.js';
import './stops.js';
import './workspace.js';

let _pendingFetches = state.pendingFetches || 0;
const _busyLabels = new Map();

function refreshBusyIndicator() {
    const el = document.getElementById('busyIndicator');
    if (!el) return;
    const labels = [..._busyLabels.values()].filter(l => l);
    const hasWork = _pendingFetches > 0 || labels.length > 0;
    el.classList.toggle('show', hasWork);
    if (!hasWork) return;
    el.textContent = labels.length === 0 ? "⟳ Working…" : "⟳ " + labels.join(" · ");
}

function setBusyLabel(key, label) {
    if (label === null || label === undefined) _busyLabels.delete(key);
    else _busyLabels.set(key, label);
    refreshBusyIndicator();
}
window.setBusyLabel = setBusyLabel;

Object.defineProperty(state, 'pendingFetches', {
    get() { return _pendingFetches; },
    set(v) { _pendingFetches = v; refreshBusyIndicator(); },
    configurable: true
});

window.canEditWorkspace = function() {
    if (state.isViewingShared) return false;
    if (state.isWorkspaceLocked) return false;
    return true;
};

window.canEditActiveRoute = function() { 
    if (!state.activeRouteName) return false;
    return window.canEditWorkspace();
};

window.getProposedMaximalDemand = getProposedMaximalDemand;
window._getNetworkSummary = getNetworkSummary;

// ─────────────────────────────────────────────────────────────
// Path Selection Modal
// ─────────────────────────────────────────────────────────────
window.openPathSelectionModal = function(fromId, toId, options) {
    const fromName = state.stopDatabase[fromId]?.name || fromId;
    const toName = state.stopDatabase[toId]?.name || toId;
    
    document.getElementById('psm_fromName').innerText = fromName;
    document.getElementById('psm_toName').innerText = toName;
    
    const list = document.getElementById('psm_optionsList');
    list.innerHTML = '';
    
    const allOptions = [...options, []]; 
    
    allOptions.forEach((path, idx) => {
        const li = document.createElement('label');
        li.className = `psm-option ${idx === 0 ? 'selected' : ''}`;
        
        let labelText = 'Direct connection (No waypoints)';
        if (path.length > 0) {
            const wNames = path.map(id => state.stopDatabase[id]?.name || id);
            labelText = `Via ${wNames.join(' ➡️ ')}`;
        }
        
        li.innerHTML = `
            <input type="radio" name="psm_path" value="${idx}" ${idx === 0 ? 'checked' : ''}>
            <span>${labelText}</span>
        `;
        
        li.addEventListener('click', () => {
            list.querySelectorAll('.psm-option').forEach(el => el.classList.remove('selected'));
            li.classList.add('selected');
            li.querySelector('input').checked = true;
        });
        
        list.appendChild(li);
    });

    document.getElementById('pathSelectionModal').classList.add('show');
};

document.getElementById('psmCancelBtn')?.addEventListener('click', () => {
    document.getElementById('pathSelectionModal').classList.remove('show');
    state._pendingStopAdd = null;
});

document.getElementById('psmConfirmBtn')?.addEventListener('click', () => {
    const selected = document.querySelector('input[name="psm_path"]:checked');
    if (!selected) return;
    const idx = parseInt(selected.value);
    if (state._pendingStopAdd) {
        const isDirect = idx === state._pendingStopAdd.options.length;
        window.confirmAddStopWithWaypoints(isDirect ? -1 : idx);
    }
});

// ─────────────────────────────────────────────────────────────
// Drawing Widget Wiring
// ─────────────────────────────────────────────────────────────
document.getElementById('dwCancelTop')?.addEventListener('click', window.cancelSegmentDraw);
document.getElementById('dwCancelBtn')?.addEventListener('click', window.cancelSegmentDraw);
document.getElementById('dwSaveBtn')?.addEventListener('click', window.commitSegmentDraw);

document.getElementById('dwUndoBtn')?.addEventListener('click', () => {
    if (state.drawingVertices.length > 2) {
        state.drawingVertices.splice(state.drawingVertices.length - 2, 1);
        if (window.undoDrawingVertex) window.undoDrawingVertex();
    }
});

document.getElementById('dwResetBtn')?.addEventListener('click', () => {
    const key = state.drawingSegmentKey;
    if (!key) return;
    
    const parts = key.split('||');
    const s1 = state.stopDatabase[parts[0]];
    const s2 = state.stopDatabase[parts[1]];

    delete state.segmentOverrides[key];
    
    if (s1) { delete s1.trajectoryLat; delete s1.trajectoryLon; }
    if (s2) { delete s2.trajectoryLat; delete s2.trajectoryLon; }
    
    if (state.segmentCache[key]) delete state.segmentCache[key];
    
    bumpSegmentCacheVersion();
    window.cancelSegmentDraw();
    drawAllRoutes();
    recalculateModel();
    saveState();
    
    if (state.activeRouteName && state.activeOperatorName) {
        window.updateRoutePaths();
    }
});

// ─────────────────────────────────────────────────────────────
// needsReview Modal Handler
// ─────────────────────────────────────────────────────────────
let _activeReviewKey = null;

window.openReviewModal = function(key) {
    _activeReviewKey = key;
    document.getElementById('needsReviewModal').classList.add('show');
};

document.getElementById('reviewCancelBtn')?.addEventListener('click', () => {
    document.getElementById('needsReviewModal').classList.remove('show');
    _activeReviewKey = null;
});

document.getElementById('reviewOsrmBtn')?.addEventListener('click', () => {
    if (_activeReviewKey && state.segmentOverrides[_activeReviewKey]) {
        delete state.segmentOverrides[_activeReviewKey];
        bumpSegmentCacheVersion();
        drawAllRoutes(); recalculateModel(); saveState();
    }
    document.getElementById('needsReviewModal').classList.remove('show');
    _activeReviewKey = null;
});

document.getElementById('reviewEditBtn')?.addEventListener('click', () => {
    const key = _activeReviewKey;
    document.getElementById('needsReviewModal').classList.remove('show');
    _activeReviewKey = null;
    if (!key) return;
    if (state.segmentOverrides[key]) delete state.segmentOverrides[key];
    bumpSegmentCacheVersion();
    window.startSegmentDraw(key);
});

// ─────────────────────────────────────────────────────────────
// Voronoi orchestration.
// ─────────────────────────────────────────────────────────────
let _voronoiJob = null;
let _voronoiDebounce = null;
let _voronoiPendingRerun = false;
let _voronoiGeneration = 0;

function countPendingVoronoi() {
    let n = 0;
    for (const id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        if (s.exclusivePopulation === undefined) n++;
    }
    return n;
}

function updateVoronoiPendingUI() {
    const banner = document.getElementById('voronoiPendingBanner');
    if (!banner) return;
    const pending = countPendingVoronoi();
    if (pending === 0) {
        banner.style.display = 'none';
    } else {
        banner.style.display = 'block';
        const text = document.getElementById('voronoiPendingText');
        if (text) text.innerText = pending;
    }
}
window.updateVoronoiPendingUI = updateVoronoiPendingUI;

async function runVoronoiRecompute() {
    if (_voronoiJob) {
        _voronoiPendingRerun = true;
        return;
    }
    if (!populationGrid) return;

    const stops = [];
    for (const id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        const lat = parseFloat(s.lat);
        const lon = parseFloat(s.lon);
        if (isNaN(lat) || isNaN(lon)) continue;
        stops.push({ id, lat, lon });
    }
    if (stops.length === 0) { updateVoronoiPendingUI(); return; }

    const gen = ++_voronoiGeneration;
    _voronoiJob = { gen };
    const isCancelled = () => _voronoiGeneration !== gen;

    setBusyLabel('voronoi', `Refining places (0%)`);
    updateVoronoiPendingUI();

    try {
        const exclusive = await computeVoronoiExclusiveAsync(stops, populationGrid, state.populationGridOffset, (done, total) => {
            if (isCancelled()) return;
            const pct = Math.floor(done / total * 100);
            setBusyLabel('voronoi', `Refining places (${pct}%)`);
        }, isCancelled);

        if (isCancelled() || !exclusive) return;

        let changed = false;
        for (const id in exclusive) {
            const s = state.stopDatabase[id];
            if (!s) continue;
            if (s.exclusivePopulation !== exclusive[id]) {
                s.exclusivePopulation = exclusive[id];
                bumpStopVersion(id);
                changed = true;
            }
        }
        if (changed) {
            bumpModelVersion();
            drawAllRoutes();
            recalculateModel();
            saveState();
        }
    } catch (e) {
        console.error("Voronoi recompute failed:", e);
    } finally {
        if (_voronoiJob && _voronoiJob.gen === gen) {
            _voronoiJob = null;
            setBusyLabel('voronoi', null);
            updateVoronoiPendingUI();
            if (_voronoiPendingRerun) {
                _voronoiPendingRerun = false;
                setTimeout(() => runVoronoiRecompute(), 0);
            }
        }
    }
}

async function cancelVoronoiAndWait() {
    if (_voronoiDebounce) { clearTimeout(_voronoiDebounce); _voronoiDebounce = null; }
    _voronoiPendingRerun = false;
    if (!_voronoiJob) return;
    const targetGen = _voronoiJob.gen;
    _voronoiGeneration++;
    while (_voronoiJob && _voronoiJob.gen === targetGen) {
        await new Promise(r => setTimeout(r, 25));
    }
    _voronoiPendingRerun = false;
}

window.scheduleVoronoiRecompute = function() {
    if (_voronoiDebounce) clearTimeout(_voronoiDebounce);
    updateVoronoiPendingUI();
    _voronoiDebounce = setTimeout(() => {
        _voronoiDebounce = null;
        runVoronoiRecompute();
    }, 1500);
};

// ── Path healing ──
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
        if (!state.segmentOverrides[key] && !state.segmentCache[key]) { 
            if (pathsUpdated) await new Promise(r => setTimeout(r, 1100)); 
            const p1 = { lat: s1.trajectoryLat !== undefined ? s1.trajectoryLat : s1.lat, lon: s1.trajectoryLon !== undefined ? s1.trajectoryLon : s1.lon };
            const p2 = { lat: s2.trajectoryLat !== undefined ? s2.trajectoryLat : s2.lat, lon: s2.trajectoryLon !== undefined ? s2.trajectoryLon : s2.lon };
            const path = await fetchRoadPath(p1, p2); 
            if (path) { state.segmentCache[key] = path; pathsUpdated = true; }
        }
    }
    if (pathsUpdated) {
        bumpSegmentCacheVersion(); drawAllRoutes(); recalculateModel(); window.saveState();
    }
}

window.updateRoutePaths = async function() {
    const op = state.activeOperatorName;
    const rte = state.activeRouteName;
    if (!op || !rte) return;
    if (isUpdatingPaths) { pendingUpdateRoute = { op, rte }; return; }
    isUpdatingPaths = true;
    state.pendingFetches++;
    setBusyLabel('road', "Fetching road path");
    try {
        await doUpdateRoutePaths(op, rte);
        while (pendingUpdateRoute) {
            const pending = pendingUpdateRoute; pendingUpdateRoute = null;
            await doUpdateRoutePaths(pending.op, pending.rte);
        }
    } finally {
        state.pendingFetches--; setBusyLabel('road', null); isUpdatingPaths = false;
    }
};

// ── Segment refresh ──
let isRefreshingSegments = false;
const pendingDirtyStops = new Set();

async function doRefreshForStop(stopId) {
    if (!state.stopDatabase[stopId]) return;
    const keys = getAffectedSegmentKeys(stopId);
    invalidateSegmentsForStop(stopId);
    let fetched = 0;
    for (const key of keys) {
        if (state.segmentOverrides[key]) continue;
        if (state.segmentCache[key]) continue;
        const parts = key.split('||');
        const s1 = state.stopDatabase[parts[0]];
        const s2 = state.stopDatabase[parts[1]];
        if (!s1 || !s2) continue;
        if (fetched > 0) await new Promise(r => setTimeout(r, 1100));
        const p1 = { lat: s1.trajectoryLat !== undefined ? s1.trajectoryLat : s1.lat, lon: s1.trajectoryLon !== undefined ? s1.trajectoryLon : s1.lon };
        const p2 = { lat: s2.trajectoryLat !== undefined ? s2.trajectoryLat : s2.lat, lon: s2.trajectoryLon !== undefined ? s2.trajectoryLon : s2.lon };
        const path = await fetchRoadPath(p1, p2);
        if (path && Array.isArray(path) && path.length >= 2) { state.segmentCache[key] = path; fetched++; }
    }
    if (fetched > 0) bumpSegmentCacheVersion();
    drawAllRoutes(); recalculateModel();
    if (fetched > 0) window.saveState();
}

window.refreshAffectedSegments = async function(stopId) {
    if (isRefreshingSegments) { pendingDirtyStops.add(stopId); invalidateSegmentsForStop(stopId); return; }
    isRefreshingSegments = true;
    state.pendingFetches++;
    setBusyLabel('road', "Fetching road path");
    try {
        let currentId = stopId;
        while (currentId) {
            try { await doRefreshForStop(currentId); } catch (e) { console.error(e); }
            if (pendingDirtyStops.size > 0) {
                currentId = pendingDirtyStops.values().next().value;
                pendingDirtyStops.delete(currentId);
            } else currentId = null;
        }
    } finally {
        state.pendingFetches--; setBusyLabel('road', null); isRefreshingSegments = false;
    }
};

// ── Population backfill ──
function showPopulationErrorBanner() {
    const banner = document.getElementById('populationErrorBanner');
    if (banner) banner.style.display = 'block';
}

let isBackfillingJSON = false;
let backfillJSONQueued = false;

async function backfillPopulationFromJSON() {
    if (!isPopulationGridLoaded()) return;
    if (isBackfillingJSON) { backfillJSONQueued = true; return; }
    isBackfillingJSON = true;
    let updated = 0;
    try {
        for (let id in state.stopDatabase) {
            const s = state.stopDatabase[id];
            if (!s || s.isWaypoint) continue;
            if (isNaN(s.lat) || isNaN(s.lon)) continue;
            const rawPop = getRawJSONPopulation(s.lat, s.lon);
            if (rawPop === null) continue;
            const newPop = (s.residentialRatio !== null && s.residentialRatio !== undefined) ? Math.floor(rawPop * s.residentialRatio) : rawPop;
            if (s.population !== newPop || s.rawPopulation !== rawPop || s.populationSource !== 'json') {
                s.rawPopulation = rawPop;
                s.population = newPop; 
                s.populationSource = 'json'; 
                s.populationSourceReason = null;
                bumpStopVersion(id); updated++;
            }
        }
        if (updated > 0) { bumpModelVersion(); recalculateModel(); window.saveState(); }
    } finally { isBackfillingJSON = false; }
    drawAllRoutes(); updateRetryButton();
    if (backfillJSONQueued) { backfillJSONQueued = false; await backfillPopulationFromJSON(); }
}
window.backfillPopulationFromJSON = backfillPopulationFromJSON;
window.backfillPopulation = backfillPopulationFromJSON;

// ── Retry missing OSM data ──
let isRetryingOsm = false;
let retryAbortController = null;

function countMissingOsmStops() {
    let count = 0;
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        if (isNaN(s.lat) || isNaN(s.lon)) continue;
        if (s.poisSource === 'osm') continue;
        count++;
    }
    return count;
}
window.countMissingOsmStops = countMissingOsmStops;

async function retryMissingOsmData() {
    if (isRetryingOsm) return;
    const missing = [];
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        if (isNaN(s.lat) || isNaN(s.lon)) continue;
        if (s.poisSource === 'osm') continue;
        missing.push({ id, lat: s.lat, lon: s.lon });
    }
    if (missing.length === 0) return;

    isRetryingOsm = true;
    state.pendingFetches++;
    const controller = new AbortController();
    retryAbortController = controller;
    updateRetryButton(0, missing.length);
    setBusyLabel('retry', `Retrying OSM (0/${missing.length})`);

    let updated = 0;
    const processResult = (idx, r) => {
        if (!r) return;
        const id = missing[idx].id;
        const s = state.stopDatabase[id];
        if (!s) return;
        if (r.poisSource === 'osm') {
            s.rawPopulation = r.rawPopulation; s.population = r.population; s.populationSource = r.populationSource;
            s.pois_office = r.pois_office; s.pois_retail = r.pois_retail; s.pois_factory = r.pois_factory;
            s.pois_health = r.pois_health; s.pois_edu = r.pois_edu; s.pois_park = r.pois_park;
            s.pois_culture = r.pois_culture; s.pois_transport = r.pois_transport;
            s.poisSource = r.poisSource; s.residentialRatio = r.residentialRatio;
            bumpStopVersion(id); updated++;
        }
    };

    try {
        await fetchStopDataBatch(missing, (done, total) => {
            if (controller.signal.aborted) return;
            updateRetryButton(done, total);
            setBusyLabel('retry', `Retrying OSM (${done}/${total})`);
        }, processResult, controller.signal);
    } catch (e) { if (e.name !== 'AbortError') console.error("Retry error:", e); }
    finally {
        if (updated > 0) { bumpModelVersion(); drawAllRoutes(); recalculateModel(); window.saveState(); }
        state.pendingFetches--; isRetryingOsm = false;
        retryAbortController = null;
        setBusyLabel('retry', null);
        updateRetryButton();
    }
}
window.retryMissingOsmData = retryMissingOsmData;

function updateRetryButton(done, total) {
    const btn = document.getElementById('retryMissingOsmBtn');
    if (!btn) return;
    if (isRetryingOsm) {
        btn.innerText = `⏹ Stop Retrying (${done || 0}/${total || 0})…`;
        btn.disabled = false; btn.style.display = 'block'; return;
    }
    if (typeof done === 'number' && typeof total === 'number' && total > 0 && done < total) {
        btn.innerText = `🔄 Retrying (${done}/${total})…`; btn.style.display = 'block'; return;
    }
    const count = countMissingOsmStops();
    if (count === 0) { btn.style.display = 'none'; btn.disabled = false; }
    else { btn.style.display = 'block'; btn.disabled = false; btn.innerText = `🔄 Retry Missing OSM Data (${count})`; }
}
window.updateRetryButton = updateRetryButton;

// ─────────────────────────────────────────────────────────────
// Network Settings (Overpass Mirrors)
// ─────────────────────────────────────────────────────────────

const ADMIN_EMAIL = "admin@example.com"; // REPLACE WITH YOUR EMAIL

function renderMirrorList(containerId, mirrors, isLocal) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';
    
    mirrors.forEach((url, idx) => {
        const row = document.createElement('div');
        row.className = 'mirror-row';
        
        const dot = document.createElement('div');
        dot.className = 'status-dot';
        
        const input = document.createElement('input');
        input.value = url;
        input.readOnly = !isLocal && state.currentUserEmail !== ADMIN_EMAIL;
        
        row.appendChild(dot);
        row.appendChild(input);
        
        if (isLocal) {
            input.addEventListener('change', (e) => {
                const newVal = e.target.value.trim();
                if (newVal) mirrors[idx] = newVal;
                else mirrors.splice(idx, 1);
                saveLocalMirrors();
                renderMirrorList(containerId, mirrors, isLocal);
            });
            
            const delBtn = document.createElement('button');
            delBtn.innerText = '✖';
            delBtn.style.cssText = 'background: none; border: none; color: #dc3545; cursor: pointer; font-weight: bold; font-size: 14px; padding: 0 4px;';
            delBtn.onclick = () => {
                mirrors.splice(idx, 1);
                saveLocalMirrors();
                renderMirrorList(containerId, mirrors, isLocal);
            };
            row.appendChild(delBtn);
        }
        
        container.appendChild(row);
    });
}

function saveLocalMirrors() {
    localStorage.setItem('ufa_local_mirrors', JSON.stringify(state.localMirrors));
}

async function testMirrors(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const rows = container.querySelectorAll('.mirror-row');
    
    for (const row of rows) {
        const dot = row.querySelector('.status-dot');
        const input = row.querySelector('input');
        let url = input.value.trim();
        
        if (!url) continue;
        if (!url.startsWith('http')) url = 'https://' + url;
        
        dot.className = 'status-dot testing';
        
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);
            
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: 'data=' + encodeURIComponent('[out:json];node(1);out;'),
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            
            if (resp.ok) {
                dot.className = 'status-dot success';
            } else {
                dot.className = 'status-dot error';
            }
        } catch (e) {
            dot.className = 'status-dot error';
        }
    }
}

document.getElementById('openNetworkSettingsBtn')?.addEventListener('click', async () => {
    // Load local overrides from storage
    try {
        const stored = localStorage.getItem('ufa_local_mirrors');
        if (stored) state.localMirrors = JSON.parse(stored);
    } catch (e) {}

    // v2.3.5: await the live global config before seeding, so we never save defaults
    // over the real list when the bootstrap fetch hasn't resolved yet.
    try {
        await fetchGlobalConfig();
    } catch (e) {
        console.warn("Network Settings: could not refresh global mirrors — using cached values.", e);
    }

    // If global mirrors are still empty, seed the UI with the hardcoded defaults so the admin can see/edit them
    if (state.globalMirrors.length === 0) {
        state.globalMirrors = [...DEFAULT_MIRRORS];
    }
    
    renderMirrorList('globalMirrorsList', state.globalMirrors, false);
    renderMirrorList('localMirrorsList', state.localMirrors, true);
    
    const saveGlobalBtn = document.getElementById('saveGlobalMirrorsBtn');
    if (saveGlobalBtn) {
        saveGlobalBtn.style.display = (state.currentUserEmail === ADMIN_EMAIL) ? 'inline-block' : 'none';
    }
    
    document.getElementById('networkSettingsModal').classList.add('show');
});

document.getElementById('closeNetworkSettingsBtn')?.addEventListener('click', () => {
    document.getElementById('networkSettingsModal').classList.remove('show');
});

document.getElementById('addMirrorBtn')?.addEventListener('click', () => {
    const input = document.getElementById('newMirrorInput');
    let url = input.value.trim();
    
    if (url) {
        if (!url.startsWith('http')) url = 'https://' + url;
        state.localMirrors.push(url);
        input.value = '';
        saveLocalMirrors();
        renderMirrorList('localMirrorsList', state.localMirrors, true);
    }
});

// Allow pressing Enter in the input field to add
document.getElementById('newMirrorInput')?.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
        document.getElementById('addMirrorBtn')?.click();
    }
});

document.getElementById('saveLocalMirrorsBtn')?.addEventListener('click', () => {
    saveLocalMirrors();
    alert("Local overrides saved to your device.");
});

document.getElementById('testGlobalMirrorsBtn')?.addEventListener('click', () => testMirrors('globalMirrorsList'));
document.getElementById('testLocalMirrorsBtn')?.addEventListener('click', () => testMirrors('localMirrorsList'));

document.getElementById('saveGlobalMirrorsBtn')?.addEventListener('click', async () => {
    if (state.currentUserEmail !== ADMIN_EMAIL) return alert("Only the administrator can save global mirrors.");
    
    const container = document.getElementById('globalMirrorsList');
    const inputs = container.querySelectorAll('input');
    const newMirrors = Array.from(inputs).map(i => i.value.trim()).filter(Boolean);
    
    if (await saveGlobalConfigToDb(newMirrors)) {
        state.globalMirrors = newMirrors;
        alert("Global mirrors updated successfully.");
    } else {
        alert("Failed to update global mirrors. Check your Firebase permissions.");
    }
});

// ─────────────────────────────────────────────────────────────
// Grid offset controls
// ─────────────────────────────────────────────────────────────
function updateGridOffsetUI() {
    const isOwner = state.currentUserId && state.currentUserId === state.currentWorkspaceOwnerId;
    const btn = document.getElementById('openGridOffsetBtn');
    if (btn) btn.style.display = isOwner ? 'block' : 'none';

    const target = state._alignTarget || 'pop';
    document.getElementById('gridOffsetTarget').value = target;
    
    const activePreview = target === 'pop' ? state._previewGridOffset : state._previewBaselineOffset;
    const activeOffset = target === 'pop' ? state.populationGridOffset : state.baselineGridOffset;

    const current = activePreview || activeOffset || {x: 0, y: 0};
    document.getElementById('grid_offset_x').value = current.x;
    document.getElementById('grid_offset_y').value = current.y;
}

window.openGridOffsetModal = function() {
    if (state.currentUserId !== state.currentWorkspaceOwnerId) return;
    state._alignTarget = 'pop';
    state._previewGridOffset = { ...state.populationGridOffset };
    state._previewBaselineOffset = { ...state.baselineGridOffset };
    
    state.showPopulationGrid = true;
    state.showBaselineGrid = true;
    document.getElementById('populationGridToggle').checked = true;
    document.getElementById('baselineGridToggle').checked = true;
    
    updateGridOffsetUI(); drawAllRoutes();
    document.getElementById('gridOffsetModal').classList.add('show');
};

window.nudgeGrid = function(x, y) {
    if (state._alignTarget === 'pop') {
        if (!state._previewGridOffset) state._previewGridOffset = { ...state.populationGridOffset };
        state._previewGridOffset.x += x; state._previewGridOffset.y += y;
    } else {
        if (!state._previewBaselineOffset) state._previewBaselineOffset = { ...state.baselineGridOffset };
        state._previewBaselineOffset.x += x; state._previewBaselineOffset.y += y;
    }
    updateGridOffsetUI(); drawAllRoutes();
};

window.resetGridOffset = function() {
    if (state._alignTarget === 'pop') {
        state._previewGridOffset = { x: 0, y: 0 };
    } else {
        state._previewBaselineOffset = { x: 0, y: 0 };
    }
    updateGridOffsetUI(); drawAllRoutes();
};

window.applyGridOffset = async function() {
    let popChanged = false;
    let baselineChanged = false;

    if (state._previewGridOffset) {
        if (state._previewGridOffset.x !== state.populationGridOffset.x || state._previewGridOffset.y !== state.populationGridOffset.y) {
            popChanged = true;
            state.populationGridOffset = { ...state._previewGridOffset };
            for (const id in state.stopDatabase) {
                const s = state.stopDatabase[id];
                if (!s || s.isWaypoint) continue;
                delete s.exclusivePopulation;
                bumpStopVersion(id);
            }
        }
    }

    if (state._previewBaselineOffset) {
        if (state._previewBaselineOffset.x !== state.baselineGridOffset.x || state._previewBaselineOffset.y !== state.baselineGridOffset.y) {
            baselineChanged = true;
            state.baselineGridOffset = { ...state._previewBaselineOffset };
        }
    }

    state._previewGridOffset = null;
    state._previewBaselineOffset = null;

    if (popChanged) {
        updateVoronoiPendingUI();
        await cancelVoronoiAndWait();
        await runVoronoiRecompute();
        let updated = 0;
        for (let id in state.stopDatabase) {
            const s = state.stopDatabase[id];
            if (!s || s.isWaypoint || isNaN(s.lat) || isNaN(s.lon)) continue;
            const rawPop = getRawJSONPopulation(s.lat, s.lon);
            if (rawPop !== null) {
                s.populationSource = "json"; s.populationSourceReason = null;
                s.rawPopulation = rawPop;
                s.population = (s.residentialRatio !== null && s.residentialRatio !== undefined) ? Math.floor(rawPop * s.residentialRatio) : rawPop;
                bumpStopVersion(id); updated++;
            }
        }
        if (updated > 0) { bumpModelVersion(); recalculateModel(); }
    }

    if (baselineChanged) {
        setBusyLabel('baseline_refresh', 'Refreshing baseline POIs');
        let updated = 0;
        for (let id in state.stopDatabase) {
            const s = state.stopDatabase[id];
            if (!s || s.isWaypoint || s.poisSource !== 'baseline') continue;
            const bl = getBaselineData(s.lat, s.lon);
            if (bl) {
                s.pois_office = bl.pois_office;
                s.pois_retail = bl.pois_retail;
                s.pois_factory = bl.pois_factory;
                s.pois_health = bl.pois_health;
                s.pois_edu = bl.pois_edu;
                s.pois_park = bl.pois_park;
                s.pois_culture = bl.pois_culture;
                s.pois_transport = bl.pois_transport;
                s.residentialRatio = bl.residentialRatio;
                bumpStopVersion(id);
                updated++;
            }
        }
        setBusyLabel('baseline_refresh', null);
        if (updated > 0) { bumpModelVersion(); recalculateModel(); }
    }

    drawAllRoutes(); saveState();
    document.getElementById('gridOffsetModal').classList.remove('show');
};

window.cancelGridOffset = function() {
    state._previewGridOffset = null;
    state._previewBaselineOffset = null;
    updateGridOffsetUI(); drawAllRoutes();
    document.getElementById('gridOffsetModal').classList.remove('show');
};

document.getElementById('openGridOffsetBtn')?.addEventListener('click', window.openGridOffsetModal);
document.getElementById('applyGridOffsetBtn')?.addEventListener('click', window.applyGridOffset);
document.getElementById('cancelGridOffsetBtn')?.addEventListener('click', window.cancelGridOffset);
document.getElementById('resetGridOffsetBtn')?.addEventListener('click', window.resetGridOffset);

document.getElementById('gridOffsetTarget')?.addEventListener('change', (e) => {
    state._alignTarget = e.target.value;
    updateGridOffsetUI();
});

document.getElementById('grid_offset_x')?.addEventListener('change', (e) => {
    const val = parseFloat(e.target.value) || 0;
    if (state._alignTarget === 'pop') {
        if (!state._previewGridOffset) state._previewGridOffset = { ...state.populationGridOffset };
        state._previewGridOffset.x = val;
    } else {
        if (!state._previewBaselineOffset) state._previewBaselineOffset = { ...state.baselineGridOffset };
        state._previewBaselineOffset.x = val;
    }
    drawAllRoutes();
});
document.getElementById('grid_offset_y')?.addEventListener('change', (e) => {
    const val = parseFloat(e.target.value) || 0;
    if (state._alignTarget === 'pop') {
        if (!state._previewGridOffset) state._previewGridOffset = { ...state.populationGridOffset };
        state._previewGridOffset.y = val;
    } else {
        if (!state._previewBaselineOffset) state._previewBaselineOffset = { ...state.baselineGridOffset };
        state._previewBaselineOffset.y = val;
    }
    drawAllRoutes();
});
window.addEventListener('stateUpdated', updateGridOffsetUI);

window.openOverlapModal = function() {
    if (!state.activeRouteName || !state.activeOperatorName) return alert("Select a route first.");
    const select = document.getElementById('overlapTargetSelect');
    select.innerHTML = '';
    let count = 0;
    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            if (op === state.activeOperatorName && rte === state.activeRouteName) continue;
            const opt = document.createElement('option');
            opt.value = `${op}||${rte}`; opt.innerText = `${op} — ${rte}`;
            select.appendChild(opt); count++;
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
    if (!target) { resultsEl.style.display = 'block'; resultsEl.innerHTML = '⚠️ No comparison route selected.'; return; }
    const [targetOp, targetRte] = target.split('||');
    const activeRefs = state.operators[state.activeOperatorName]?.routes[state.activeRouteName]?.stopRefs || [];
    const targetRefs = state.operators[targetOp]?.routes[targetRte]?.stopRefs || [];
    const activeStops = activeRefs.map(r => state.stopDatabase[r.id]).filter(s => s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon));
    const targetStops = targetRefs.map(r => state.stopDatabase[r.id]).filter(s => s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon));
    if (activeStops.length === 0 || targetStops.length === 0) {
        resultsEl.style.display = 'block'; resultsEl.innerHTML = '⚠️ One of the routes has no valid stops to compare.'; return;
    }
    const overlaps = [];
    for (const s1 of activeStops) {
        for (const s2 of targetStops) {
            const dist = getDistance(s1.lat, s1.lon, s2.lat, s2.lon);
            if (dist <= 0.4) { overlaps.push({ active: s1.name, target: s2.name, dist }); break; }
        }
    }
    const pct = ((overlaps.length / activeStops.length) * 100).toFixed(1);
    let html = `<div style="font-weight: bold; margin-bottom: 8px; color: ${overlaps.length > 0 ? '#fd7e14' : '#198754'};">${overlaps.length} of ${activeStops.length} active stops (${pct}%) share 400m catchment with "${targetRte}"</div>`;
    if (overlaps.length > 0) {
        html += '<div style="max-height: 220px; overflow-y: auto;">';
        overlaps.forEach(o => { html += `<div style="padding: 4px 0; border-bottom: 1px solid #f1f3f5;">• <b>${o.active}</b> ↔ <b>${o.target}</b> <span style="color: #6c757d;">(${(o.dist * 1000).toFixed(0)} m)</span></div>`; });
        html += '</div>';
    }
    resultsEl.style.display = 'block'; resultsEl.innerHTML = html;
};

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
        bumpModelVersion(); drawAllRoutes(); recalculateModel(); syncSlidersToDOM();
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
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); syncSlidersToDOM();
    updateCalibSummary(result);
});

document.getElementById('calibrateWorkspaceBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    const result = solveBeta0();
    if (!result) return alert("Enter annual ridership for at least one route with non-zero model output.");
    const clamped = Math.max(0.1, Math.min(10, result.solved));
    state.sliders.b0 = clamped;
    calibPreviewActive = false;
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); syncSlidersToDOM(); saveState();
    document.getElementById('globalCalibrationModal').classList.remove('show');
});

document.getElementById('calibResetBtn')?.addEventListener('click', () => {
    state.sliders.b0 = calibOpenB0;
    calibPreviewActive = false;
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); syncSlidersToDOM();
    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            const r = state.operators[op].routes[rte];
            if (r.category === "current") r.annualRidership = 0;
        }
    }
    populateGlobalCalibration();
});

document.getElementById('workspaceSelect')?.addEventListener('change', (e) => { const id = e.target.value; if (!id) return; localStorage.setItem('myWorkspaceId', id); window.location.href = `${window.location.pathname}?workspace=${id}`; });
document.getElementById('addStopToggle')?.addEventListener('click', window.toggleAddMode);
document.getElementById('routeSelect')?.addEventListener('change', (e) => { 
    if (state.isViewingShared) return; 
    if (!e.target.value) { state.activeOperatorName = null; state.activeRouteName = null; saveState(); window.updateUI(); }
    else { const [op, rte] = e.target.value.split('||'); window.selectRoute(op, rte); } 
});
document.getElementById('deselectRouteBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    if (!state.activeRouteName && !state.activeOperatorName) return;
    state.activeOperatorName = null; state.activeRouteName = null;
    saveState(); window.updateUI();
});
document.getElementById('colorModeSelect')?.addEventListener('change', (e) => { state.globalColorMode = e.target.value; drawAllRoutes(); saveState(); });
document.getElementById('catchmentToggle')?.addEventListener('change', (e) => { state.showCatchment = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('inventoryToggle')?.addEventListener('change', (e) => { state.inventoryMode = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('populationGridToggle')?.addEventListener('change', (e) => { state.showPopulationGrid = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('baselineGridToggle')?.addEventListener('change', (e) => { state.showBaselineGrid = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('openCalibrationBtn')?.addEventListener('click', () => {
    syncSlidersToDOM();
    document.getElementById('calibrationModal').classList.add('show');
});
document.getElementById('closeCalibrationBtn')?.addEventListener('click', () => { document.getElementById('calibrationModal').classList.remove('show'); });

document.getElementById('openNetworkDemandBtn')?.addEventListener('click', openNetworkDemandModal);
document.getElementById('closeNetworkDemandBtn')?.addEventListener('click', () => {
    document.getElementById('networkDemandModal').classList.remove('show');
});

document.getElementById('retryMissingOsmBtn')?.addEventListener('click', async () => {
    if (isRetryingOsm) { if (retryAbortController) retryAbortController.abort(); return; }
    await retryMissingOsmData();
});

document.getElementById('renameWorkspaceBtn')?.addEventListener('click', window.renameWorkspace);
document.getElementById('forkWorkspaceBtn')?.addEventListener('click', window.forkWorkspace);
document.getElementById('newWorkspaceBtn')?.addEventListener('click', window.createEmptyWorkspace);
document.getElementById('deleteWorkspaceBtn')?.addEventListener('click', window.deleteWorkspace);
document.getElementById('toggleAdvancedBtn')?.addEventListener('click', window.toggleAdvancedInput);
document.getElementById('loadWorkspaceBtn')?.addEventListener('click', window.loadWorkspaceById);
document.getElementById('shareBtn')?.addEventListener('click', window.copyShareLink);

document.getElementById('newRouteBtn')?.addEventListener('click', window.createNewRoute);
document.getElementById('newOperatorBtn')?.addEventListener('click', window.createNewOperator);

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
            alert("A route with that name already exists in the target operator."); return;
        }
    }
    const route = state.operators[op].routes[rte];
    route.category = newCategory; route.color = newColor;
    if (opChanged) {
        delete state.operators[op].routes[rte];
        state.operators[newOperator].routes[newName] = route;
        if (state.activeOperatorName === op && state.activeRouteName === rte) {
            state.activeOperatorName = newOperator; state.activeRouteName = newName;
        }
    } else if (nameChanged) {
        state.operators[op].routes[newName] = route;
        delete state.operators[op].routes[rte];
        if (state.activeOperatorName === op && state.activeRouteName === rte) state.activeRouteName = newName;
    }
    saveState(); window.updateUI();
    document.getElementById('routeSettingsModal').classList.remove('show');
    window.currentSettingsContext = null;
});

document.getElementById('openOverlapBtn')?.addEventListener('click', window.openOverlapModal);
document.getElementById('closeOverlapModalBtn')?.addEventListener('click', () => {
    document.getElementById('overlapModal').classList.remove('show');
});
document.getElementById('runOverlapAnalysisBtn')?.addEventListener('click', window.runOverlapAnalysis);

document.getElementById('openMatrixBtn')?.addEventListener('click', openMatrixModal);
document.getElementById('closeMatrixModalBtn')?.addEventListener('click', () => {
    document.getElementById('matrixModal').classList.remove('show');
});

document.getElementById('globalLockBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    state.isWorkspaceLocked = !state.isWorkspaceLocked;
    window.updateUI(); saveState(true);
});

document.getElementById('clearBtn')?.addEventListener('click', () => {
    if (!state.activeOperatorName || !state.activeRouteName) return;
    window.clearRouteStops(state.activeOperatorName, state.activeRouteName);
});

const sliderBounds = {
    b0: { min: 0.1, max: 10, step: 0.1 },
    b1: { min: 0.5, max: 2.5, step: 0.05 },
    b2: { min: 0.5, max: 3.0, step: 0.05 }
};

['b0', 'b1', 'b2'].forEach(id => {
    const el = document.getElementById('modal_' + id);
    if (!el) return;
    el.addEventListener('change', (e) => {
        const raw = parseFloat(e.target.value);
        const bounds = sliderBounds[id];
        if (isNaN(raw)) { e.target.value = state.sliders[id]; return; }
        const clamped = Math.max(bounds.min, Math.min(bounds.max, raw));
        e.target.value = clamped;
        if (state.sliders[id] === clamped) return;
        state.sliders[id] = clamped;
        bumpModelVersion(); drawAllRoutes(); recalculateModel(); saveState();
    });
});

document.getElementById('allocation_sensitivity')?.addEventListener('change', (e) => {
    const raw = parseInt(e.target.value, 10);
    if (isNaN(raw)) { e.target.value = state.allocationSensitivity; return; }
    const clamped = Math.max(1, Math.min(10, raw));
    e.target.value = clamped;
    if (state.allocationSensitivity === clamped) return;
    state.allocationSensitivity = clamped;
    saveState(); drawAllRoutes(); recalculateModel();
});

document.getElementById('tp_minKm')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v < 0) { e.target.value = state.tripPenalty.minKm; return; }
    if (v >= state.tripPenalty.fullKm) { e.target.value = state.tripPenalty.minKm; return; }
    state.tripPenalty.minKm = v;
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); saveState();
});
document.getElementById('tp_fullKm')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v <= state.tripPenalty.minKm) { e.target.value = state.tripPenalty.fullKm; return; }
    state.tripPenalty.fullKm = v;
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); saveState();
});

document.getElementById('model_speed')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v <= 0) { e.target.value = state.modelConstants.speedKmH; return; }
    state.modelConstants.speedKmH = v;
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); saveState();
});
document.getElementById('model_wait')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v < 0) { e.target.value = state.modelConstants.waitTimeMin; return; }
    state.modelConstants.waitTimeMin = v;
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); saveState();
});
document.getElementById('model_scale')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v <= 0) { e.target.value = state.modelConstants.gravityScale; return; }
    state.modelConstants.gravityScale = v;
    bumpModelVersion(); drawAllRoutes(); recalculateModel(); saveState();
});

const weightIds = ['w_office', 'w_retail', 'w_factory', 'w_health', 'w_edu', 'w_park', 'w_culture', 'w_transport'];
const weightKeys = ['office', 'retail', 'factory', 'health', 'edu', 'park', 'culture', 'transport'];
weightIds.forEach((id, i) => {
    document.getElementById(id)?.addEventListener('change', (e) => {
        const v = parseFloat(e.target.value);
        if (isNaN(v)) { e.target.value = state.weights[weightKeys[i]]; return; }
        state.weights[weightKeys[i]] = v;
        saveState(); recalculateModel();
    });
});

document.querySelectorAll('.section-header').forEach(header => {
    header.addEventListener('click', () => { const targetId = header.getAttribute('data-target'); if (targetId) toggleSection(targetId); });
});

window.addEventListener('stateUpdated', () => { updateVoronoiPendingUI(); });

// ─────────────────────────────────────────────────────────────
// BOOTSTRAP
// ─────────────────────────────────────────────────────────────
window.saveState = saveState;
window.loadWorkspaceList = loadWorkspaceList;

initAuth();

fetchGlobalConfig().then(() => {
    console.log("Global mirrors loaded from Firebase.");
});

setBusyLabel('grid', "Loading population data");
loadPopulationGrid().then(async () => {
    setBusyLabel('grid', null);
    await backfillPopulationFromJSON();
}).catch((e) => {
    console.error("Population grid load failed:", e);
    setBusyLabel('grid', null);
    showPopulationErrorBanner();
});

setBusyLabel('baseline', "Loading baseline data");
loadBaselineGrid().then(() => {
    setBusyLabel('baseline', null);
    drawAllRoutes();
}).catch((e) => {
    console.warn("Baseline load failed:", e);
    setBusyLabel('baseline', null);
});

updateUI();
updateVoronoiPendingUI();