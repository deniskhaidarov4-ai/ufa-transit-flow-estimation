import { state, zeroPoiFields, copyPoiFields } from './state.js';
import { t } from './i18n.js';
import { map, drawAllRoutes } from './map.js';
import { recalculateModel, bumpStopVersion, invalidateSegmentsForStop, bumpSegmentCacheVersion } from './math.js';
import { fetchStopData } from './api.js';
import { saveState, queueHistoryAction } from './firebase.js';
import { setInteractionModeState } from './interactionMode.js';
import { boundaryRefusal } from './serviceSchedule.js';
import { findWaypointPaths, insertStopRefsAfter } from './waypointPaths.js';
import { stopFitsRoute, modeLabel } from './transitModes.js';
import { syncRouteStopsWithLines } from './trackCurves.js';
import { routeDesignSpeedKmH } from './trackModel.js';
import { invalidate, KINDS } from './invalidation.js';
import { refreshCachedPlaceNames } from './places.js';

function syncRouteStopsToLines(route) {
    if (!route) return;
    syncRouteStopsWithLines(route, state.stopDatabase, state.curveRules, state.trackLines,
        routeDesignSpeedKmH(route, state.modelConstants && state.modelConstants.speedKmH));
}

// A new route defaults to first=starting and last=ending. The arrays are kept even when empty:
// deleting them would let a reload re-apply the default and undo an explicit "no boundary" choice.
// While a route is being built by appending stops, an ending mark that was the old last stop follows
// the new terminus; a manually chosen interior ending mark is left where the planner put it.
function syncRouteBoundaryDefaults(route, previousLastId = null) {
    if (!route || !Array.isArray(route.stopRefs) || !route.stopRefs.length) return;
    const ids = route.stopRefs.filter(ref => ref && ref.id).map(ref => ref.id);
    if (!ids.length) return;
    const firstId = ids[0];
    const lastId = ids[ids.length - 1];
    if (!Array.isArray(route.startBoundaries)) route.startBoundaries = [firstId];
    if (!Array.isArray(route.endBoundaries)) {
        route.endBoundaries = [lastId];
    } else if (previousLastId && previousLastId !== lastId && route.endBoundaries.includes(previousLastId)) {
        route.endBoundaries = route.endBoundaries.map(id => id === previousLastId ? lastId : id);
    }
}

function findPathsBetween(fromId, toId) {
    return findWaypointPaths(state.stopDatabase, state.operators, fromId, toId);
}

function resolveInsertAfterIndex(route) {
    const refs = route && Array.isArray(route.stopRefs) ? route.stopRefs : [];
    if (!refs.length || !state._insertAfterStopId) return -1;
    const stored = state._insertAfterIndex;
    if (Number.isInteger(stored) && stored >= 0 && stored < refs.length && refs[stored]?.id === state._insertAfterStopId) return stored;
    return refs.findIndex(r => r && r.id === state._insertAfterStopId);
}

function setInsertAfterAnchor(stopId, index = null) {
    state._insertAfterStopId = stopId || null;
    state._insertAfterIndex = Number.isInteger(index) ? index : null;
    state._manageStopsSig = null;
}

window.setInsertAfterStop = function(stopId, index = null) {
    if (state.isViewingShared || !window.canEditActiveRoute()) return;
    const activeRoute = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName];
    const refs = activeRoute && Array.isArray(activeRoute.stopRefs) ? activeRoute.stopRefs : [];
    let idx = -1;
    if (Number.isInteger(index) && index >= 0 && index < refs.length && refs[index]?.id === stopId) idx = index;
    else idx = refs.findIndex(r => r && r.id === stopId);
    if (idx < 0) return;
    const wasActive = state._insertAfterStopId === stopId && resolveInsertAfterIndex(activeRoute) === idx;
    if (wasActive) {
        setInsertAfterAnchor(null);
        showModeToast('Insertion point cleared. New stops go to the end of the route.');
    } else {
        setInsertAfterAnchor(stopId, idx);
        const name = state.stopDatabase[stopId]?.name || stopId;
        showModeToast(`Adding stops after ${name}. Click Add to Active Route on a stop.`);
    }
    window.updateUI?.();
};

// Insert a stop (and any chosen waypoint chain) after anchorIdx. Empty routes use anchorIdx -1.
function insertStopAfterAnchor(route, anchorIdx, stopId, chain) {
    const inserted = insertStopRefsAfter(route.stopRefs, anchorIdx, stopId, chain);
    syncRouteBoundaryDefaults(route, inserted.previousLastId);
    // The active insertion stop moves to the stop just added, so the next addition chains after it.
    setInsertAfterAnchor(stopId, inserted.stopIndex);
}

function commitStopAddition(route, anchorIdx, stopId, chain, routeKey) {
    const stop = state.stopDatabase[stopId];
    insertStopAfterAnchor(route, anchorIdx, stopId, chain);
    syncRouteStopsToLines(route);
    queueHistoryAction('stop_add_to_route', { stopId, stopName: (stop && stop.name) || stopId, routeKey });
    saveState();
    drawAllRoutes();
    recalculateModel({ deferAllocation: true });
    window.updateRoutePaths();
    map.closePopup();
}

// v2.3.11.1 (A10): small toast helper for interaction-mode feedback.
function showModeToast(text) {
    const existing = document.getElementById('_modeToast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.id = '_modeToast';
    toast.style.cssText = 'position: fixed; top: 80px; left: 50%; transform: translateX(-50%); background: #e7f1ff; color: #0d6efd; padding: 10px 18px; border-radius: 6px; font-size: 13px; font-weight: bold; box-shadow: 0 2px 10px rgba(0,0,0,0.2); z-index: 5000; border-left: 4px solid #0d6efd;';
    toast.innerText = text;
    document.body.appendChild(toast);
    setTimeout(() => { const el = document.getElementById('_modeToast'); if (el) el.remove(); }, 3000);
}
window.showModeToast = showModeToast;

window.setInteractionMode = function(mode) {
    const allowedModes = ['default', 'addStop', 'moveStop', 'inspectGrid'];
    const next = allowedModes.includes(mode) ? mode : 'default';
    const hasMyRoute = !!(state.activeRouteName && state._activeRouteMine);

    if (next === 'addStop') {
        if (!hasMyRoute && !state.inventoryMode) return alert(t('ui.alert.selectRouteOrInventory'));
        if (!window.canEditWorkspace()) return alert(t('ui.alert.locked'));
        if (hasMyRoute && !window.canEditActiveRoute()) return alert(t('ui.alert.locked'));
    }
    if (next === 'moveStop') {
        if (!window.canEditWorkspace()) return alert(t('ui.alert.locked'));
    }

    state.interactionMode = next;
    setInteractionModeState(next);

    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(`mode_${next}`)?.classList.add('active');

    const mapContainer = document.getElementById('map');
    if (next === 'addStop') mapContainer.style.cursor = 'crosshair';
    else if (next === 'moveStop') mapContainer.style.cursor = 'move';
    else if (next === 'inspectGrid') mapContainer.style.cursor = 'default';
    else mapContainer.style.cursor = '';
};

window.moveStopInRoute = function(index, direction) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; 
    const refs = route.stopRefs; 
    if (index + direction < 0 || index + direction >= refs.length) return; 
    const temp = refs[index]; 
    refs[index] = refs[index + direction]; 
    refs[index + direction] = temp; 
    saveState(); 
    drawAllRoutes(); 
    recalculateModel({ deferAllocation: true }); 
    window.updateRoutePaths(); 
};

window.moveStopToPosition = function(oldIndex, newIndex) {
    if (state.isViewingShared || !window.canEditActiveRoute()) return;
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    const refs = route.stopRefs;
    if (oldIndex === newIndex || oldIndex < 0 || oldIndex >= refs.length || newIndex < 0 || newIndex >= refs.length) return;
    
    const item = refs.splice(oldIndex, 1)[0];
    refs.splice(newIndex, 0, item);
    
    saveState();
    drawAllRoutes();
    recalculateModel({ deferAllocation: true });
    window.updateRoutePaths();
};

window.promptStopPosition = function(index) {
    if (state.isViewingShared || !window.canEditActiveRoute()) return;
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    const refs = route.stopRefs;
    const current = index + 1;
    const input = prompt(t('ui.alert.moveStopPrompt', { count: refs.length }), current);
    if (input === null) return;
    const newPos = parseInt(input, 10);
    if (isNaN(newPos) || newPos < 1 || newPos > refs.length) return alert(t('ui.alert.invalidPosition'));
    if (newPos - 1 === index) return;
    window.moveStopToPosition(index, newPos - 1);
};

window.toggleEndStop = function(index) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; 
    route.stopRefs[index].isEndStop = !route.stopRefs[index].isEndStop; 
    saveState(); window.updateUI({ deferAllocation: true }); 
};

// A BOUNDARY is where a bus enters or leaves service. There are TWO independent sets — starting
// (where a run may begin) and ending (where it may end) — each capped at five. The first/last stops
// are ordinary candidates: a new route marks them by default, and the planner may untick either.
// A boundary is not a relief stop and not the end-stop mark. Returns {ok, reason} so a caller can
// report the cap; an empty array is stored deliberately, because "no boundary" is a decision and
// must survive a reload.
window.toggleBoundary = function(index, kind) {
    if (kind !== 'start' && kind !== 'end') return { ok: false, reason: 'unknown boundary kind' };
    if (state.isViewingShared || !window.canEditActiveRoute()) return { ok: false, reason: 'locked' };
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    const ref = route.stopRefs[index];
    if (!ref || !ref.id) return { ok: false, reason: 'no such stop' };
    const key = kind === 'start' ? 'startBoundaries' : 'endBoundaries';
    const list = Array.isArray(route[key]) ? route[key].slice() : [];
    const at = list.indexOf(ref.id);
    if (at >= 0) {
        list.splice(at, 1);
    } else {
        const refusal = boundaryRefusal(route, ref.id, kind);
        if (refusal) {
            if (typeof window.showModeToast === 'function') window.showModeToast('⚠️ ' + refusal);
            else alert(refusal);
            return { ok: false, reason: refusal };
        }
        list.push(ref.id);
    }
    // Keep the key even when empty: delete would make the next load think the planner never chose,
    // and the default would silently come back.
    route[key] = list;
    saveState(); window.updateUI({ deferAllocation: true });
    return { ok: true, count: list.length };
};

// One old name, kept for a caller that has not been updated: a v22 "block" mark is a starting mark.
window.toggleBlockBoundary = function(index) { return window.toggleBoundary(index, 'start'); };

// Change one stop between tram and bus. An explicit mode picks the button the planner pressed;
// without one the stop flips, so old callers keep working. Bus and tram stop behaviour is unchanged.
window.toggleStopMode = function(stopId, mode) {
    if (!window.canEditWorkspace()) return;
    const s = state.stopDatabase[stopId];
    if (!s || s.isWaypoint) return;
    const next = mode === 'tram' || mode === 'bus'
        ? mode
        : (s.stopType === 'tram' ? 'bus' : 'tram');
    if ((s.stopType || 'bus') === next) return;
    s.stopType = next;
    saveState(); drawAllRoutes(); map.closePopup();
};

window.toggleStopType = function(stopId) { 
    if (!window.canEditWorkspace()) return; 
    const s = state.stopDatabase[stopId]; 
    if (!s) return;
    s.isWaypoint = !s.isWaypoint; 
    if (s.isWaypoint && state._insertAfterStopId === stopId) setInsertAfterAnchor(null);
    delete s.exclusivePopulation;
    bumpStopVersion(stopId);
    // v2.3.11.1 (A8): capture version after the bump; discard fetch results
    // if another operation supersedes them (rapid toggle, drag, etc.).
    const expectedVersion = s.dataVersion;
    if (!s.isWaypoint) { 
        s.population = null;
        s.populationSource = null;
        s.populationSourceReason = null;
        s.poisSource = null;
        zeroPoiFields(s);
        fetchStopData(s.lat, s.lon).then(result => { 
            const s2 = state.stopDatabase[stopId];
            if (!s2 || s2.dataVersion !== expectedVersion) return;  // stale
            s2.rawPopulation = result.rawPopulation;
            s2.population = result.population;
            s2.populationSource = result.populationSource;
            s2.populationSourceReason = result.populationSourceReason;
            copyPoiFields(s2, result);
            s2.poisSource = result.poisSource;
            s2.residentialRatio = result.residentialRatio;
            bumpStopVersion(stopId); drawAllRoutes(); recalculateModel({ deferAllocation: true }); saveState();
        }).catch(err => console.error("toggleStopType fetchStopData failed:", err));
    } 
    saveState(); drawAllRoutes(); recalculateModel({ deferAllocation: true }); 
    if (window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
};

window.addStopToActiveRoute = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const activeRoute = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName];
    if (!activeRoute) return;
    const stop = state.stopDatabase[stopId];
    if (!stop) return;
    if (!stopFitsRoute(stop, activeRoute)) {
        return alert(t('ui.alert.stopModeMismatch', { stop: modeLabel(stop.stopType || 'bus'), route: modeLabel(activeRoute.mode) }));
    }
    const refs = activeRoute.stopRefs;
    const selectedAnchorIdx = resolveInsertAfterIndex(activeRoute);
    const anchorIdx = selectedAnchorIdx >= 0 ? selectedAnchorIdx : refs.length - 1;
    if (anchorIdx >= 0 && refs[anchorIdx].id === stopId && anchorIdx === refs.length - 1) return;
    if (anchorIdx >= 0 && refs[anchorIdx + 1] && refs[anchorIdx + 1].id === stopId) return;

    if (refs.length === 0) {
        commitStopAddition(activeRoute, -1, stopId, [], state.activeRouteName);
        return;
    }

    const anchorId = refs[anchorIdx].id;
    const paths = findPathsBetween(anchorId, stopId);
    if (paths.length === 0) {
        commitStopAddition(activeRoute, anchorIdx, stopId, [], state.activeRouteName);
    } else if (paths.length === 1) {
        commitStopAddition(activeRoute, anchorIdx, stopId, paths[0], state.activeRouteName);
    } else {
        // v2.3.11.1 (A2): capture target operator/route and the insertion point so we can
        // validate at confirm time. Guards against another tab hydrating and replacing
        // state.operators while the modal is open.
        state._pendingStopAdd = { op: state.activeOperatorName, rte: state.activeRouteName, fromId: anchorId, anchorIndex: anchorIdx, toId: stopId, options: paths };
        window.openPathSelectionModal(anchorId, stopId, paths);
    }
};

window.confirmAddStopWithWaypoints = function(selectedPathIndex) {
    const pending = state._pendingStopAdd;
    if (!pending) return;

    // v2.3.11.1 (A2): validate the target route still exists before applying.
    // A multi-tab edit or a workspace switch could have removed it while the
    // modal was open.
    const targetRoute = state.operators[pending.op]?.routes?.[pending.rte];
    if (!targetRoute) {
        state._pendingStopAdd = null;
        const psm = document.getElementById('pathSelectionModal');
        if (psm) psm.classList.remove('show');
        alert(t('ui.alert.targetRouteGone'));
        return;
    }

    const refs = targetRoute.stopRefs;
    let anchorIdx = -1;
    if (Number.isInteger(pending.anchorIndex) && pending.anchorIndex >= 0 && pending.anchorIndex < refs.length && refs[pending.anchorIndex]?.id === pending.fromId) {
        anchorIdx = pending.anchorIndex;
    }
    if (anchorIdx < 0) anchorIdx = refs.findIndex(r => r && r.id === pending.fromId);
    if (anchorIdx < 0) anchorIdx = refs.length - 1;

    const chain = (selectedPathIndex >= 0 && selectedPathIndex < pending.options.length) ? pending.options[selectedPathIndex] : [];
    insertStopAfterAnchor(targetRoute, anchorIdx, pending.toId, chain);
    syncRouteStopsToLines(targetRoute);
    
    state._pendingStopAdd = null;
    document.getElementById('pathSelectionModal').classList.remove('show');
    
    queueHistoryAction('stop_add_to_route', { stopId: pending.toId, stopName: (state.stopDatabase[pending.toId] && state.stopDatabase[pending.toId].name) || pending.toId, routeKey: pending.rte });    saveState(); 
    drawAllRoutes(); 
    recalculateModel({ deferAllocation: true }); 
    window.updateRoutePaths(); 
    map.closePopup();
};

window.removeStopFromRoute = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const route = state.operators[state.activeOperatorName].routes[state.activeRouteName];
    const routeStops = route.stopRefs;
    const index = routeStops.findIndex(r => r.id === stopId); 
    if (index > -1) { 
        routeStops.splice(index, 1); 
        if (state._insertAfterStopId === stopId) setInsertAfterAnchor(null);
        // A boundary that is no longer on the route cannot be one. Drop it from BOTH sets; keep the
        // (possibly empty) key so the planner's remaining choices are not replaced by defaults.
        for (const key of ['startBoundaries', 'endBoundaries']) {
            if (Array.isArray(route[key])) {
                route[key] = route[key].filter(id => id !== stopId && routeStops.some(r => r.id === id));
            }
        }
        saveState(); 
        drawAllRoutes(); 
        recalculateModel({ deferAllocation: true });
        window.updateRoutePaths(); 
    } 
};

window.deleteStopGlobally = function(stopId) { 
    if (!window.canEditWorkspace()) return; 
    if (!confirm(t('ui.alert.deleteStopConfirm'))) return; 
    invalidateSegmentsForStop(stopId);
    let affectedRoute = null;
    for (let op in state.operators) { 
        for (let rte in state.operators[op].routes) { 
            const refs = state.operators[op].routes[rte].stopRefs; 
            const idx = refs.findIndex(r => r.id === stopId); 
            if (idx > -1) { refs.splice(idx, 1); if (!affectedRoute) affectedRoute = rte; } 
        } 
    } 
    const deletedStop = { stopId, stopName: (state.stopDatabase[stopId] && state.stopDatabase[stopId].name) || stopId };
    if (affectedRoute) deletedStop.routeKey = affectedRoute;
    queueHistoryAction('stop_remove', deletedStop);
    delete state.stopDatabase[stopId]; 
    for (const line of Array.isArray(state.trackLines) ? state.trackLines : []) {
        if (!line || !Array.isArray(line.stops)) continue;
        const kept = line.stops.filter(row => !(row && row.id === stopId));
        if (kept.length) line.stops = kept; else delete line.stops;
    }
    if (state._insertAfterStopId === stopId) setInsertAfterAnchor(null);
    bumpSegmentCacheVersion();
    queueHistoryAction('stop_remove_from_route', { stopId, stopName: (state.stopDatabase[stopId] && state.stopDatabase[stopId].name) || stopId, routeKey: state.activeRouteName });    saveState(); drawAllRoutes(); recalculateModel({ deferAllocation: true }); 
    if (state.activeRouteName && state.activeOperatorName) window.updateRoutePaths();
    if (window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
};

window.renameStop = function(stopId) { 
    if (!window.canEditWorkspace()) return; 
    const stop = state.stopDatabase[stopId]; 
    if (!stop) return; 
    const newName = prompt(t('ui.alert.renameStopPrompt', { name: stop.name }), stop.name); 
    if (!newName || newName.trim() === "") return; 
    const oldName = stop.name;
    stop.name = newName.trim();
    // A name is a label, not a model input. Do not bump the stop's dataVersion: places, rawOD,
    // demand wiring and the allocation stay fresh; only the map and tables repaint the new label.
    refreshCachedPlaceNames();
    invalidate(KINDS.LABEL, 'stop');
    queueHistoryAction('stop_rename', { stopId, stopName: stop.name, oldName, newName: stop.name }); 
    saveState(); drawAllRoutes(); recalculateModel(); 
};