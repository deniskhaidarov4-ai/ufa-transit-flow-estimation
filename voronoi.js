// voronoi.js — v2.3.6: Voronoi orchestration extracted from app.js.

import { state } from './state.js';
import { populationGrid } from './grid.js';
import { computeVoronoiExclusiveAsync } from './geometry.js';
import { bumpModelVersion, bumpStopVersion, recalculateModel } from './math.js';
import { setBusyLabel } from './busy.js';
import { t } from './i18n.js';

let _voronoiJob = null;
let _voronoiDebounce = null;
let _voronoiPendingRerun = false;
let _voronoiRerunTimer = null;
let _voronoiGeneration = 0;
let _voronoiIdleWaiters = [];

export function voronoiIsPending() {
    return Boolean(_voronoiDebounce || _voronoiJob || _voronoiPendingRerun || _voronoiRerunTimer);
}

function settleVoronoiIdleWaiters() {
    if (voronoiIsPending()) return;
    const waiters = _voronoiIdleWaiters;
    _voronoiIdleWaiters = [];
    for (const resolve of waiters) {
        try { resolve(); } catch (e) { /* waiter already gone */ }
    }
}

// Resolve when no Voronoi refinement is scheduled or running. An allocation solve waits on this
// so the stop edit and the Voronoi result are solved together, once.
export function waitForVoronoiIdle() {
    if (!voronoiIsPending()) return Promise.resolve();
    return new Promise((resolve) => _voronoiIdleWaiters.push(resolve));
}

export function countPendingVoronoi() {
    let n = 0;
    for (const id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        if (s.exclusivePopulation === undefined) n++;
    }
    return n;
}

export function updateVoronoiPendingUI() {
    const banner = document.getElementById('voronoiPendingBanner');
    if (!banner) return;
    const pending = countPendingVoronoi();
    if (pending === 0) {
        banner.style.display = 'none';
    } else {
        banner.style.display = 'block';
        const text = document.getElementById('voronoiPendingText');
        if (text) text.innerText = pending;
        const label = document.getElementById('voronoiPendingLabel');
        if (label) label.textContent = t('sidebar.voronoiPending', { count: pending });
    }
}

if (typeof window !== 'undefined') {
    window.addEventListener('languageChanged', () => updateVoronoiPendingUI());
}

export async function runVoronoiRecompute() {
    if (_voronoiJob) {
        _voronoiPendingRerun = true;
        return;
    }
    if (!populationGrid) { settleVoronoiIdleWaiters(); return; }

    const stops = [];
    for (const id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        const lat = parseFloat(s.lat);
        const lon = parseFloat(s.lon);
        if (isNaN(lat) || isNaN(lon)) continue;
        stops.push({ id, lat, lon });
    }
    if (stops.length === 0) { updateVoronoiPendingUI(); settleVoronoiIdleWaiters(); return; }

    const gen = ++_voronoiGeneration;
    _voronoiJob = { gen };
    const isCancelled = () => _voronoiGeneration !== gen;

    setBusyLabel('voronoi', `Refining places (0%)`);
    updateVoronoiPendingUI();

    let changed = false;
    try {
        const exclusive = await computeVoronoiExclusiveAsync(stops, populationGrid, state.populationGridOffset, (done, total) => {
            if (isCancelled()) return;
            const pct = Math.floor(done / total * 100);
            setBusyLabel('voronoi', `Refining places (${pct}%)`);
        }, isCancelled);

        if (isCancelled() || !exclusive) return;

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
            // The map is a window hook so this module loads without Leaflet (the test harness).
            window.drawAllRoutes?.();
            recalculateModel({ deferAllocation: true });
            window.saveState?.();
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
                _voronoiRerunTimer = setTimeout(() => {
                    _voronoiRerunTimer = null;
                    runVoronoiRecompute();
                }, 0);
            } else {
                settleVoronoiIdleWaiters();
                // If a load view is open and no caller already waits for this solve, request ONE
                // solve that includes the Voronoi result. The map keeps its pending state instead.
                if (changed && window.isLoadViewActive?.() && !window.allocationSolveInFlight?.()) {
                    setTimeout(() => {
                        if (!window.isLoadViewActive?.()) return;
                        Promise.resolve(window.ensureAllocationFresh?.())
                            .then(() => { if (typeof window.refreshTabViews === 'function') window.refreshTabViews(); })
                            .catch((e) => console.error('Allocation refresh after Voronoi failed:', e));
                    }, 0);
                }
            }
        }
    }
}

export async function cancelVoronoiAndWait() {
    if (_voronoiDebounce) { clearTimeout(_voronoiDebounce); _voronoiDebounce = null; }
    if (_voronoiRerunTimer) { clearTimeout(_voronoiRerunTimer); _voronoiRerunTimer = null; }
    _voronoiPendingRerun = false;
    if (!_voronoiJob) { settleVoronoiIdleWaiters(); return; }
    const targetGen = _voronoiJob.gen;
    _voronoiGeneration++;
    while (_voronoiJob && _voronoiJob.gen === targetGen) {
        await new Promise(r => setTimeout(r, 25));
    }
    _voronoiPendingRerun = false;
    if (_voronoiRerunTimer) { clearTimeout(_voronoiRerunTimer); _voronoiRerunTimer = null; }
    settleVoronoiIdleWaiters();
}

export function scheduleVoronoiRecompute() {
    if (_voronoiDebounce) clearTimeout(_voronoiDebounce);
    updateVoronoiPendingUI();
    _voronoiDebounce = setTimeout(() => {
        _voronoiDebounce = null;
        runVoronoiRecompute();
    }, 1500);
}

window.scheduleVoronoiRecompute = scheduleVoronoiRecompute;
window.updateVoronoiPendingUI = updateVoronoiPendingUI;
window.waitForVoronoiIdle = waitForVoronoiIdle;