// simulationPanel.js — the sidebar clock, and the buses it puts on the map.
//
// Owner, 2026-02-19: "Can we put the simulation time selector on the sidebar? And synchronize the
// routes."
//
// So the clock lives in the sidebar, next to the route list it applies to, and every route that is
// switched on answers it at once. That is the difference from the movement preview, which is a
// one-route schedule check.
//
// The panel is deliberately thin: it reads the clock (simulationClock), asks simulationBuses where
// the vehicles are, and hands the result to the map layer. No arithmetic here, so what is drawn
// cannot disagree with the timetable.
//
// Leaflet is imported LAZILY. This module is loaded by app.js on every page, and a static import
// of busLayer would pull the whole map into the sidebar's import graph — which is exactly the
// mistake persistence.js exists to prevent.

import { state } from './state.js';
import { simulationMinute, setSimulationMinute, onSimulationMinute, DEFAULT_SIMULATION_MINUTE, SIMULATION_STEP_MINUTES } from './simulationClock.js';
import { busesAt } from './simulationBuses.js';
import { minutesToTime, timeToMinutes } from './demandProfiles.js';
import { escapeHtml } from './utils.js';

let layerApi = null;
let enabled = false;
let lastResult = { buses: [], drawn: [], withoutService: [], routeCount: 0 };

async function loadLayer() {
    if (layerApi) return layerApi;
    try {
        layerApi = await import('./busLayer.js');
    } catch (e) {
        console.warn('[simulation] map layer unavailable', e);
        layerApi = null;
    }
    return layerApi;
}

function elements() {
    return {
        input: document.getElementById('simulationTimeInput'),
        toggle: document.getElementById('simulationBusesToggle'),
        summary: document.getElementById('simulationSummary'),
        step: document.getElementById('simulationStepBtn')
    };
}

function describe(result, minute) {
    if (!result.routeCount) return 'No routes are switched on, so there is nothing to draw.';
    if (!result.buses.length) {
        return `No vehicle is on the road at ${minutesToTime(minute)}.`;
    }
    const parts = [`<b>${result.buses.length}</b> vehicle${result.buses.length === 1 ? '' : 's'} on ${result.drawn.length} route${result.drawn.length === 1 ? '' : 's'} at <b>${minutesToTime(minute)}</b>.`];
    if (result.withoutService.length) {
        parts.push(`No service set for ${escapeHtml(result.withoutService.join(', '))}, so those routes show nothing.`);
    }
    const noLevel = result.buses.filter(bus => bus.load && bus.load.known && bus.load.level == null).length;
    const unknown = result.buses.filter(bus => !bus.load || !bus.load.known).length;
    let loadText = 'Circle colour is the load band: green 1–3, amber 4, red 5. Hollow grey means the head count is not known at this minute. Hover a circle for the number on board and the capacity it was measured against.';
    if (noLevel) loadText += ` ${noLevel} vehicle${noLevel === 1 ? ' has' : 's have'} a head count but no assigned vehicle, so no band.`;
    if (unknown) loadText += ` ${unknown} vehicle${unknown === 1 ? ' has' : 's have'} no solved row at this minute, so no number.`;
    parts.push(`<span class="dim">${escapeHtml(loadText)}</span>`);
    return parts.join(' ');
}

export function refreshSimulation() {
    const { summary } = elements();
    const minute = simulationMinute();

    if (!enabled) {
        lastResult = { buses: [], drawn: [], withoutService: [], routeCount: 0 };
        if (summary) summary.innerHTML = 'Off. The map shows routes, not vehicles.';
        return;
    }

    lastResult = busesAt(minute, state.activeDayTypeId);
    if (summary) summary.innerHTML = describe(lastResult, minute);

    loadLayer().then(api => {
        if (!api) {
            if (summary) summary.innerHTML = 'The map is not ready, so vehicles cannot be drawn yet.';
            return;
        }
        if (!enabled) return;
        // One group for the whole simulation: every visible route, drawn together, replaced as a
        // set. Replacing the set is what keeps two routes from erasing each other.
        // The descriptor carries the level AND the head count behind it; busLayer draws the band and
        // writes the number into the tooltip, so a colour can always be checked against its evidence.
        const drawn = api.drawBuses('simulation', lastResult.buses, { loadOf: bus => bus.load });
        // Focus once, when the layer first puts something on the map: later the planner is
        // probably panning, and yanking the view every five minutes is unusable.
        if (drawn && !api._focused) {
            api.focusOnPoints(lastResult.buses);
            api._focused = true;
        }
    });
}

export function setSimulationEnabled(next) {
    enabled = Boolean(next);
    const { toggle } = elements();
    if (toggle) toggle.textContent = enabled ? '🚌 Vehicles: on' : '🚌 Vehicles: off';
    if (!enabled) {
        loadLayer().then(api => {
            if (api) { api.clearBuses('simulation'); api._focused = false; }
        });
    } else {
        // A fresh switch-on should show the planner where the buses are.
        loadLayer().then(api => { if (api) api._focused = false; });
    }
    refreshSimulation();
}

export function initSimulationPanel() {
    const { input, toggle, step } = elements();
    if (!input || !toggle) return null;

    input.value = minutesToTime(simulationMinute());

    input.addEventListener('input', () => {
        const minutes = timeToMinutes(input.value);
        if (Number.isFinite(minutes)) setSimulationMinute(minutes);
    });

    if (step) {
        step.addEventListener('click', () => {
            const next = (simulationMinute() + SIMULATION_STEP_MINUTES) % 1440;
            setSimulationMinute(next);
            input.value = minutesToTime(next);
        });
    }

    toggle.addEventListener('click', () => setSimulationEnabled(!enabled));

    // One clock, several readers. The panel keeps its own field in step, so scrubbing in the
    // movement preview and typing in the sidebar cannot drift apart.
    onSimulationMinute(minute => {
        if (input.value !== minutesToTime(minute)) input.value = minutesToTime(minute);
        refreshSimulation();
    });

    state.simulationMinute = simulationMinute() || DEFAULT_SIMULATION_MINUTE;
    refreshSimulation();
    return { refresh: refreshSimulation, setEnabled: setSimulationEnabled };
}

// Called by the route list when a route is switched on or off, so the buses follow the map
// without the planner having to touch the clock.
if (typeof window !== 'undefined') {
    // Called by the route list when a route is switched on or off, and by the movement preview
    // when it wants the map to follow its own clock.
    window.refreshSimulationBuses = () => refreshSimulation();
    window.setSimulationBusesEnabled = (on) => setSimulationEnabled(on);
}
