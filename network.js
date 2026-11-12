// network.js — v2.4.0: path healing, segment refresh, OSM retry, and population
// backfill extracted from app.js. All four pipelines share the pendingFetches +
// setBusyLabel pattern.

import { state } from './state.js';
import { fetchRoadPath, fetchStopDataBatch } from './api.js';
import { bumpStopVersion, bumpModelVersion, getAffectedSegmentKeys, invalidateSegmentsForStop, bumpSegmentCacheVersion, recalculateModel } from './math.js';
import { drawAllRoutes } from './map.js';
import { getRawJSONPopulation, isPopulationGridLoaded } from './grid.js';
import { getBaselineData, getEffectivePopulation } from './baseline.js';
import { setBusyLabel } from './busy.js';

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
        bumpSegmentCacheVersion(); drawAllRoutes(); recalculateModel(); window.saveState?.();
    }
}

export async function updateRoutePaths() {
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
}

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
    if (fetched > 0) window.saveState?.();
}

export async function refreshAffectedSegments(stopId) {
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
}

// ── Population backfill ──
export function showPopulationErrorBanner() {
    const banner = document.getElementById('populationErrorBanner');
    if (banner) banner.style.display = 'block';
}

let isBackfillingJSON = false;
let backfillJSONQueued = false;

export async function backfillPopulationFromJSON() {
    if (!isPopulationGridLoaded()) return;
    if (isBackfillingJSON) { backfillJSONQueued = true; return; }
    isBackfillingJSON = true;
    let updated = 0;
    try {
        for (let id in state.stopDatabase) {
            const s = state.stopDatabase[id];
            if (!s || s.isWaypoint) continue;
            if (isNaN(s.lat) || isNaN(s.lon)) continue;
            
            const bl = getBaselineData(s.lat, s.lon);
            if (bl) {
                if (s.population !== bl.effectivePopulation || s.rawPopulation !== bl.rawPopulation || s.poisSource !== 'baseline') {
                    s.rawPopulation = bl.rawPopulation;
                    s.population = bl.effectivePopulation;
                    s.pois_office = bl.pois_office;
                    s.pois_retail = bl.pois_retail;
                    s.pois_factory = bl.pois_factory;
                    s.pois_health = bl.pois_health;
                    s.pois_edu = bl.pois_edu;
                    s.pois_park = bl.pois_park;
                    s.pois_culture = bl.pois_culture;
                    s.pois_transport = bl.pois_transport;
                    s.residentialRatio = bl.residentialRatio;
                    s.poisSource = 'baseline';
                    s.populationSource = 'json';
                    s.populationSourceReason = null;
                    bumpStopVersion(id); updated++;
                }
            } else {
                const rawPop = getRawJSONPopulation(s.lat, s.lon);
                if (rawPop === null) continue;
                const effPop = getEffectivePopulation(s.lat, s.lon);
                const newPop = effPop !== null ? effPop : rawPop;
                
                if (s.population !== newPop || s.rawPopulation !== rawPop || s.populationSource !== 'json') {
                    s.rawPopulation = rawPop;
                    s.population = newPop; 
                    s.populationSource = 'json'; 
                    s.populationSourceReason = null;
                    bumpStopVersion(id); updated++;
                }
            }
        }
        if (updated > 0) { bumpModelVersion(); recalculateModel(); window.saveState?.(); }
    } finally { isBackfillingJSON = false; }
    drawAllRoutes(); updateRetryButton();
    if (backfillJSONQueued) { backfillJSONQueued = false; await backfillPopulationFromJSON(); }
}

// ── Retry missing OSM data ──
let isRetryingOsm = false;
let retryAbortController = null;

export function countMissingOsmStops() {
    let count = 0;
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        if (isNaN(s.lat) || isNaN(s.lon)) continue;
        if (s.poisSource === 'osm') continue;
        if (s.poisSource === 'baseline') continue;
        count++;
    }
    return count;
}

export async function retryMissingOsmData() {
    if (isRetryingOsm) return;
    const missing = [];
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        if (isNaN(s.lat) || isNaN(s.lon)) continue;
        if (s.poisSource === 'osm' || s.poisSource === 'baseline') continue;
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
            s.rawPopulation = r.rawPopulation;
            s.population = r.population;
            s.populationSource = r.populationSource;
            s.pois_office = r.pois_office; s.pois_retail = r.pois_retail; s.pois_factory = r.pois_factory;
            s.pois_health = r.pois_health; s.pois_edu = r.pois_edu; s.pois_park = r.pois_park;
            s.pois_culture = r.pois_culture; s.pois_transport = r.pois_transport;
            s.poisSource = r.poisSource;
            s.residentialRatio = r.residentialRatio;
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
        if (updated > 0) { bumpModelVersion(); drawAllRoutes(); recalculateModel(); window.saveState?.(); }
        state.pendingFetches--; isRetryingOsm = false;
        retryAbortController = null;
        setBusyLabel('retry', null);
        updateRetryButton();
    }
}

export function updateRetryButton(done, total) {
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

// ── Retry button wiring ──
document.getElementById('retryMissingOsmBtn')?.addEventListener('click', async () => {
    if (isRetryingOsm) { if (retryAbortController) retryAbortController.abort(); return; }
    await retryMissingOsmData();
});

window.updateRoutePaths = updateRoutePaths;
window.refreshAffectedSegments = refreshAffectedSegments;
window.backfillPopulationFromJSON = backfillPopulationFromJSON;
window.retryMissingOsmData = retryMissingOsmData;
window.countMissingOsmStops = countMissingOsmStops;
window.updateRetryButton = updateRetryButton;