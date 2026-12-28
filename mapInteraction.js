// mapInteraction.js — map click handling (C1).
// Rendering lives in mapLayers.js; inspector popups in mapInspector.js.

import { state, copyPoiFields, zeroPoiFields } from './state.js';
import { map } from './leaflet.js';
import { getDistance } from './geo.js';
import { fetchStopData } from './api.js';
import { bumpStopVersion, recalculateModel } from './math.js';
import { drawAllRoutes } from './mapLayers.js';
import { openGridInspector } from './mapInspector.js';
import { getInteractionMode } from './interactionMode.js';
import { queueHistoryAction } from './firebase.js';
import { syncStopWithLine, routeLineSequenceOf } from './trackCurves.js';
import { routeDesignSpeedKmH } from './trackModel.js';
import { stopTypeForMode, normalizeMode } from './transitModes.js';
import { handleGeometryEditorMapClick, registerEditorStop } from './trackEditor.js';

function nearExistingStop(lat, lon) {
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        if (isNaN(s.lat) || isNaN(s.lon)) continue;
        if (getDistance(lat, lon, s.lat, s.lon) < 0.005) return true;
    }
    return false;
}

function createStopRecord(lat, lon, { isWaypoint = false, stopType = 'bus' } = {}) {
    const newId = `stop_${state.nextStopId++}`;
    state.stopDatabase[newId] = {
        id: newId, lat, lon, rawPopulation: 0, population: 0,
        populationSource: "estimate", populationSourceReason: "pending",
        poisSource: "estimate", residentialRatio: null,
        name: isWaypoint ? `Waypoint ${state.nextStopId - 1}` : `Stop ${state.nextStopId - 1}`,
        isWaypoint, stopType, dataVersion: 0
    };
    zeroPoiFields(state.stopDatabase[newId]);
    queueHistoryAction('stop_add', { stopId: newId, stopName: state.stopDatabase[newId].name });
    return newId;
}

function startStopPoiFetch(stopRef) {
    if (!stopRef) return;
    state.pendingFetches++;
    if (window.setBusyLabel) window.setBusyLabel('poi', "Fetching POI data");
    (async () => {
        try {
            const result = await fetchStopData(stopRef.lat, stopRef.lon);
            stopRef.rawPopulation = result.rawPopulation;
            stopRef.population = result.population;
            stopRef.populationSource = result.populationSource;
            stopRef.populationSourceReason = result.populationSourceReason;
            copyPoiFields(stopRef, result);
            stopRef.poisSource = result.poisSource;
            stopRef.residentialRatio = result.residentialRatio;
            bumpStopVersion(stopRef.id); drawAllRoutes(); recalculateModel({ deferAllocation: true }); window.saveState?.();
        } catch (err) { console.error("Background POI fetch failed:", err); }
        finally {
            state.pendingFetches--;
            if (window.setBusyLabel) window.setBusyLabel('poi', null);
            if (window.updateRetryButton) window.updateRetryButton();
        }
    })();
}

map.on('click', async (e) => {
    if (state.drawingMode) {
        state.drawingVertices.splice(state.drawingVertices.length - 1, 0, { lat: e.latlng.lat, lng: e.latlng.lng });
        if (window.renderDrawingUI) window.renderDrawingUI();
        return;
    }

    // The open geometry editor is a separate level above the Add/Move/Inspect toggles. Its
    // tool decides what a click does: add a point, add an orphan stop of the editor's mode,
    // nothing (Move a stop allows dragging a stop only), or edit connectors.
    const geometryClick = handleGeometryEditorMapClick(e.latlng);
    if (geometryClick && geometryClick.action !== 'stop') return;
    if (geometryClick) {
        if (!state.isFirebaseReady) return;
        if (!window.canEditWorkspace()) return;
        const lat = e.latlng.lat; const lon = e.latlng.lng;
        if (nearExistingStop(lat, lon)) return;
        const newId = createStopRecord(lat, lon, { stopType: geometryClick.mode });
        // The stop stays where the planner clicked and attaches to the active editor line at a
        // straight angle; the editor draws the dashed connector to the track.
        if (geometryClick.attach) registerEditorStop(newId, geometryClick.attach);
        window.saveState?.();
        drawAllRoutes();
        if (window.updateRetryButton) window.updateRetryButton();
        if (window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
        startStopPoiFetch(state.stopDatabase[newId]);
        return;
    }

    if (getInteractionMode() === 'inspectGrid') {
        await openGridInspector(e.latlng);
        return;
    }

    // 'addStop' adds new stops. 'moveStop' only enables dragging (in mapLayers.js).
    // 'default' and other modes open the stop popup when a stop is clicked.
    if (getInteractionMode() !== 'addStop' || !state.isFirebaseReady) return;
    if (!window.canEditWorkspace()) return;
    // A new stop joins the active route only when this user selected that route
    // (or created it). A route saved by another user must not capture the stop.
    const hasMyRoute = !!(state.activeRouteName && state._activeRouteMine);
    if (!hasMyRoute && !state.inventoryMode) return;
    const activeRoute = hasMyRoute
        ? state.operators?.[state.activeOperatorName]?.routes?.[state.activeRouteName]
        : null;

    const lat = e.latlng.lat; const lon = e.latlng.lng;
    // Shift-click makes a waypoint even in inventory mode without an owned route.
    const makeWaypoint = e.originalEvent.shiftKey;

    // Railroad, subway and ferry stops belong to their line geometry; the geometry editor creates
    // them. The ordinary Add Stop tool stays for bus and tram stops.
    if (!makeWaypoint && hasMyRoute && activeRoute && ['railroad', 'subway', 'ferry'].includes(normalizeMode(activeRoute.mode))) {
        if (window.showModeToast) window.showModeToast('Create railroad, subway and ferry stops in the geometry editor.');
        return;
    }

    if (!makeWaypoint && nearExistingStop(lat, lon)) return;

    const newId = createStopRecord(lat, lon, {
        isWaypoint: makeWaypoint,
        // A new stop takes the active route's mode when that mode is not road (bus/trolleybus).
        // Without a route, or with a road route, it stays a bus stop.
        stopType: makeWaypoint ? 'bus' : stopTypeForMode(activeRoute && activeRoute.mode)
    });

    if (hasMyRoute) {
        if (activeRoute) {
            activeRoute.stopRefs.push({ id: newId, isEndStop: false });
            // A stop placed on a route with a custom line snaps to the nearest point on that line
            // (within 40 m) and stores its chainage. A farther click stays off-line.
            if (!makeWaypoint && routeLineSequenceOf(activeRoute).length) {
                syncStopWithLine(activeRoute, state.stopDatabase[newId], state.curveRules, state.trackLines,
                    routeDesignSpeedKmH(activeRoute, state.modelConstants?.speedKmH));
            }
        }
        window.saveState?.();
        drawAllRoutes(); window.updateRoutePaths?.();
        // A direct stop or waypoint add on a route must also repaint the sidebar stop list.
        window.recalculateModel?.({ deferAllocation: true });
    } else { window.saveState?.(); drawAllRoutes(); }
    if (window.updateRetryButton) window.updateRetryButton();
    if (!makeWaypoint && window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
    if (makeWaypoint) return;

    startStopPoiFetch(state.stopDatabase[newId]);
});
