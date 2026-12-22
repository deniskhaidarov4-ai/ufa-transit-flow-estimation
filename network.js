import { state, POI_CATEGORIES } from './state.js';
import { isCustomGeometryMode } from './transitModes.js';
import { fetchRoadPath, fetchStopDataBatch, repairRoadPathOrientation } from './api.js';
import { bumpStopVersion, getAffectedSegmentKeys, invalidateSegmentsForStop, bumpSegmentCacheVersion, recalculateModel } from './math.js';
import { createRoadPathService, isUsableRoadPath, pinRoadPathEndpoints } from './roadPathService.js';
import { drawAllRoutes } from './map.js';
import { getRawJSONPopulation, isPopulationGridLoaded } from './grid.js';
import { getBaselineData, getEffectivePopulation } from './baseline.js';
import { setBusyLabel } from './busy.js';
import { t } from './i18n.js';

// ── Path healing ──
// All road geometry goes through one shared queue in roadPathService.js. A key
// is fetched at most once at a time, requests are spaced for OSRM's rate limit,
// transient failures retry with backoff, and a newer stop position cancels the
// stale answer. A stalled request therefore cannot wedge later refreshes or
// freeze the UI.
let roadRepaintTimer = null;
let roadSaveTimer = null;
let roadPresentationDirty = false;
let roadSaveDirty = false;

function roadStopPoint(stop) {
    if (!stop) return null;
    const latValue = stop.trajectoryLat !== undefined && stop.trajectoryLat !== null ? stop.trajectoryLat : stop.lat;
    const lonValue = stop.trajectoryLon !== undefined && stop.trajectoryLon !== null ? stop.trajectoryLon : stop.lon;
    const lat = Number(latValue), lon = Number(lonValue);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

function getRoadEndpoints(key) {
    const parts = String(key || '').split('||');
    if (parts.length !== 2) return null;
    const from = roadStopPoint(state.stopDatabase?.[parts[0]]);
    const to = roadStopPoint(state.stopDatabase?.[parts[1]]);
    return from && to ? { from, to } : null;
}

function saveRoadNow() {
    if (roadSaveTimer) {
        clearTimeout(roadSaveTimer);
        roadSaveTimer = null;
    }
    if (!roadSaveDirty) return;
    roadSaveDirty = false;
    window.saveState?.();
}

function scheduleRoadSave() {
    roadSaveDirty = true;
    if (roadSaveTimer) return;
    roadSaveTimer = setTimeout(() => {
        roadSaveTimer = null;
        saveRoadNow();
    }, 150);
}

function flushRoadPresentation() {
    if (roadRepaintTimer) {
        clearTimeout(roadRepaintTimer);
        roadRepaintTimer = null;
    }
    if (roadPresentationDirty) {
        roadPresentationDirty = false;
        drawAllRoutes();
        recalculateModel();
    }
    saveRoadNow();
}

function scheduleRoadRepaint() {
    roadPresentationDirty = true;
    if (roadRepaintTimer) return;
    roadRepaintTimer = setTimeout(() => {
        roadRepaintTimer = null;
        flushRoadPresentation();
    }, 0);
}

function noteRoadPathChanged(bumpVersion = true) {
    if (bumpVersion) bumpSegmentCacheVersion();
    scheduleRoadRepaint();
    scheduleRoadSave();
}

const roadPaths = createRoadPathService({
    getEndpoints: key => getRoadEndpoints(key),
    hasOverride: key => !!state.segmentOverrides?.[key],
    hasCachedPath: key => isUsableRoadPath(state.segmentCache?.[key]),
    fetchPath: (from, to, signal) => fetchRoadPath(from, to, signal),
    storePath: (key, path) => {
        if (!state.segmentCache) state.segmentCache = {};
        state.segmentCache[key] = path;
        if (state.segmentFallbackCache) delete state.segmentFallbackCache[key];
    },
    onChanged: () => noteRoadPathChanged(true),
    onBusyChange: busy => {
        if (busy) {
            state.pendingFetches++;
            setBusyLabel('road', "Fetching road path");
        } else {
            state.pendingFetches = Math.max(0, (state.pendingFetches || 1) - 1);
            setBusyLabel('road', null);
        }
    },
    onFailure: (key, attempts) => {
        console.warn(`Road path fetch failed for ${key} after ${attempts} attempts`);
    }
});

function requestRoadKey(key, options = {}) {
    return roadPaths.request(key, options);
}

async function doUpdateRoutePaths(op, rte) {
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    if (isCustomGeometryMode(route.mode)) return;
    const refs = Array.isArray(route.stopRefs) ? route.stopRefs : [];
    const jobs = [];
    const seen = new Set();
    for (let i = 0; i < refs.length - 1; i++) {
        const fromId = refs[i]?.id;
        const toId = refs[i + 1]?.id;
        if (!fromId || !toId) continue;
        const s1 = state.stopDatabase[fromId];
        const s2 = state.stopDatabase[toId];
        if (!s1 || !s2) continue;
        const key = `${fromId}||${toId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (state.segmentOverrides?.[key]) continue;
        if (isUsableRoadPath(state.segmentCache?.[key])) continue;
        jobs.push(requestRoadKey(key, { force: false }));
    }
    if (jobs.length > 0) await Promise.all(jobs);
    flushRoadPresentation();
}

// updateRoutePaths keeps its (op, rte) signature for callers; the shared key
// queue gives concurrent calls the same FIFO/rate-limited behavior without
// blocking a newer stop move behind an older route.
export async function updateRoutePaths(op, rte) {
    if (op === undefined) op = state.activeOperatorName;
    if (rte === undefined) rte = state.activeRouteName;
    if (!op || !rte) return;
    const route = state.operators[op]?.routes?.[rte];
    if (!route || isCustomGeometryMode(route.mode)) return;
    await doUpdateRoutePaths(op, rte);
}

// ── Segment refresh ──
function keyUsedByRoadRoute(key) {
    const parts = String(key || '').split('||');
    if (parts.length !== 2) return false;
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey]?.routes || {};
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || isCustomGeometryMode(route.mode)) continue;
            const refs = Array.isArray(route.stopRefs) ? route.stopRefs : [];
            for (let i = 1; i < refs.length; i++) {
                if (refs[i - 1] && refs[i] && refs[i - 1].id === parts[0] && refs[i].id === parts[1]) return true;
            }
        }
    }
    return false;
}

export async function refreshAffectedSegments(stopId) {
    if (!state.stopDatabase?.[stopId]) return;
    const roadKeys = [...getAffectedSegmentKeys(stopId)].filter(keyUsedByRoadRoute);
    if (roadKeys.length === 0) {
        invalidateSegmentsForStop(stopId);
        drawAllRoutes();
        recalculateModel();
        return;
    }

    // Snapshot old road paths before invalidation, then pin them to the new stop
    // positions. This keeps the route connected while the fresh roads arrive.
    const oldPaths = new Map();
    for (const key of roadKeys) {
        if (state.segmentOverrides?.[key]) continue;
        const oldPath = state.segmentCache?.[key] || state.segmentFallbackCache?.[key];
        if (oldPath) oldPaths.set(key, oldPath);
    }

    const stop = state.stopDatabase[stopId];
    const stopLat = stop ? parseFloat(stop.lat) : NaN;
    const stopLon = stop ? parseFloat(stop.lon) : NaN;
    for (const key of roadKeys) {
        const override = state.segmentOverrides?.[key];
        if (!override || !Array.isArray(override.path) || override.path.length < 2) continue;
        if (!Number.isFinite(stopLat) || !Number.isFinite(stopLon)) continue;
        const parts = key.split('||');
        // Keep a drawn path visible; move its endpoint with the stop. The drag
        // handler marks it needsReview and the modal lets the user confirm it.
        if (parts[0] === stopId) override.path[0] = [stopLat, stopLon];
        if (parts[1] === stopId) override.path[override.path.length - 1] = [stopLat, stopLon];
    }

    // Clear cached road paths and trajectories for this stop, but keep overrides.
    invalidateSegmentsForStop(stopId, { keepOverrides: true });

    if (!state.segmentFallbackCache) state.segmentFallbackCache = {};
    for (const [key, oldPath] of oldPaths) {
        const parts = key.split('||');
        const endpoints = getRoadEndpoints(key);
        if (!endpoints) continue;
        const repaired = repairRoadPathOrientation(oldPath, parts[0], parts[1]);
        const pinned = pinRoadPathEndpoints(repaired, endpoints);
        if (pinned) state.segmentFallbackCache[key] = pinned;
    }

    // Immediate adjusted geometry/fallback; the worker replaces it with OSRM.
    noteRoadPathChanged(true);

    const jobs = [];
    const seen = new Set();
    for (const key of roadKeys) {
        if (seen.has(key)) continue;
        seen.add(key);
        if (state.segmentOverrides?.[key]) continue;
        if (!getRoadEndpoints(key)) continue;
        jobs.push(requestRoadKey(key, { force: true, resetBackoff: true }));
    }
    if (jobs.length > 0) await Promise.all(jobs);
    flushRoadPresentation();
}

export async function refreshRoadSegment(key) {
    if (!key || typeof key !== 'string' || key.split('||').length !== 2) return false;
    if (state.segmentOverrides?.[key]) return false;
    if (!getRoadEndpoints(key)) return false;
    if (state.segmentCache?.[key]) delete state.segmentCache[key];
    noteRoadPathChanged(true);
    const ok = await requestRoadKey(key, { force: true, resetBackoff: true });
    flushRoadPresentation();
    return ok;
}

if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('online', () => {
        roadPaths.retryFailedNow();
    });
}

// ── Population backfill ──
export function showPopulationErrorBanner() {
    const banner = document.getElementById('populationErrorBanner');
    if (banner) banner.style.display = 'block';
}

let isBackfillingJSON = false;
let backfillJSONQueued = false;

// v2.3.11.1.3 (C5): conservative diff-update backfill.
//
// For each stop, compare current state against fresh getBaselineData()
// output. Strict equality on every field — no epsilon, no assumptions.
// getBaselineData() is deterministic (same lat/lon + same grids + same
// offsets → bit-identical output), so if all 21 fields match, the stop
// genuinely has not changed and no write is needed.
//
// Skipping the write also skips bumpStopVersion(id), which means
// dataVersion stays put, which means the downstream caches (places, rawOD,
// allocation) do NOT invalidate. That downstream recompute is where most
// of the user-visible lag on weight changes actually lives — the field
// writes themselves are cheap. So the diff has outsize impact on
// perceived speed.
//
// When in doubt → write. All comparisons are ===. No fuzzy matching.
export async function backfillPopulationFromJSON() {
    if (!isPopulationGridLoaded()) return;
    if (isBackfillingJSON) { backfillJSONQueued = true; return; }
    isBackfillingJSON = true;
    let updated = 0;
    let scanned = 0;
    try {
        for (let id in state.stopDatabase) {
            const s = state.stopDatabase[id];
            if (!s || s.isWaypoint) continue;
            if (isNaN(s.lat) || isNaN(s.lon)) continue;
            scanned++;

            const bl = getBaselineData(s.lat, s.lon);
            if (bl) {
                // Strict equality on all 21 tracked fields. If everything matches,
                // the stop is truly unchanged — skip write + version bump.
                const changed =
                    s.rawPopulation !== bl.rawPopulation ||
                    s.population !== bl.effectivePopulation ||
                    s.residentialRatio !== bl.residentialRatio ||
                    s.poisSource !== 'baseline' ||
                    s.populationSource !== 'json' ||
                    s.populationSourceReason !== null ||
                    POI_CATEGORIES.some(cat =>
                        s['pois_' + cat] !== bl['pois_' + cat] ||
                        s['pois_attraction_' + cat] !== bl['pois_attraction_' + cat]
                    );

                if (!changed) continue;

                s.rawPopulation = bl.rawPopulation;
                s.population = bl.effectivePopulation;
                s.residentialRatio = bl.residentialRatio;
                for (const cat of POI_CATEGORIES) {
                    s['pois_' + cat] = bl['pois_' + cat];
                    s['pois_attraction_' + cat] = bl['pois_attraction_' + cat];
                }
                s.poisSource = 'baseline';
                s.populationSource = 'json';
                s.populationSourceReason = null;
                bumpStopVersion(id); updated++;
            } else {
                // Out-of-baseline-bounds path (raw JSON only). Same strict
                // equality: only write if something actually differs.
                const rawPop = getRawJSONPopulation(s.lat, s.lon);
                if (rawPop === null) continue;
                const effPop = getEffectivePopulation(s.lat, s.lon);
                const newPop = effPop !== null ? effPop : rawPop;

                const changed =
                    s.rawPopulation !== rawPop ||
                    s.population !== newPop ||
                    s.populationSource !== 'json' ||
                    s.populationSourceReason !== null;

                if (!changed) continue;

                s.rawPopulation = rawPop;
                s.population = newPop;
                s.populationSource = 'json';
                s.populationSourceReason = null;
                bumpStopVersion(id); updated++;
            }
        }
        if (updated > 0) { recalculateModel(); window.saveState?.(); }
        console.log(`[Backfill] ${scanned} scanned, ${updated} updated, ${scanned - updated} unchanged`);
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
            s.residentialRatio = r.residentialRatio;
            for (const cat of POI_CATEGORIES) {
                s['pois_' + cat] = r['pois_' + cat];
                s['pois_attraction_' + cat] = r['pois_attraction_' + cat];
            }
            s.poisSource = r.poisSource;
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
        if (updated > 0) { drawAllRoutes(); recalculateModel(); window.saveState?.(); }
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
        btn.innerText = t('sidebar.stopRetrying', { done: done || 0, total: total || 0 });
        btn.disabled = false; btn.style.display = 'block'; return;
    }
    if (typeof done === 'number' && typeof total === 'number' && total > 0 && done < total) {
        btn.innerText = t('sidebar.retrying', { done, total }); btn.style.display = 'block'; return;
    }
    const count = countMissingOsmStops();
    if (count === 0) { btn.style.display = 'none'; btn.disabled = false; }
    else { btn.style.display = 'block'; btn.disabled = false; btn.innerText = t('sidebar.retryOsmCount', { count }); }
}

document.getElementById('retryMissingOsmBtn')?.addEventListener('click', async () => {
    if (isRetryingOsm) { if (retryAbortController) retryAbortController.abort(); return; }
    await retryMissingOsmData();
});

window.updateRoutePaths = updateRoutePaths;
window.refreshAffectedSegments = refreshAffectedSegments;
window.refreshRoadSegment = refreshRoadSegment;
window.backfillPopulationFromJSON = backfillPopulationFromJSON;
window.retryMissingOsmData = retryMissingOsmData;
window.countMissingOsmStops = countMissingOsmStops;
window.updateRetryButton = updateRetryButton;