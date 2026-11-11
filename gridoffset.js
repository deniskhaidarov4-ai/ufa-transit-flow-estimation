// gridoffset.js — v2.3.6: Grid alignment modal extracted from app.js.

import { state } from './state.js';
import { drawAllRoutes } from './map.js';
import { bumpModelVersion, bumpStopVersion, recalculateModel } from './math.js';
import { cancelVoronoiAndWait, runVoronoiRecompute, updateVoronoiPendingUI } from './voronoi.js';
import { getRawJSONPopulation } from './grid.js';
import { getBaselineData } from './baseline.js';
import { setBusyLabel } from './busy.js';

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

    drawAllRoutes(); window.saveState?.();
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