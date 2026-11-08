// grid.js — GHSL population grid loader and lookups.
// Extracted from api.js. Owns the populationGrid live binding and the
// 400 m catchment sampling that feeds fetchStopData().
// NOTE: the reload-repaint race in app.js (grid overlay not showing when
// checkbox is already checked on reload) is intentionally preserved here;
// it is fixed in the next patch, not in this extraction.

import { state } from './state.js';
import { getDistance } from './geo.js';

// ─────────────────────────────────────────────────────────────
// Population grid (local JSON, lazy-loaded at bootstrap)
// meta.north / meta.west are the OUTER EDGES of pixel (0,0).
// ─────────────────────────────────────────────────────────────
export let populationGrid = null;
let _populationGridPromise = null;
let _populationGridFailed = false;
let _populationGridError = null;

export function loadPopulationGrid() {
    if (_populationGridPromise) return _populationGridPromise;
    _populationGridPromise = (async () => {
        try {
            const resp = await fetch('ufa_population.json');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const json = await resp.json();
            if (!json.meta || !json.data || !Array.isArray(json.data)) throw new Error("Malformed population JSON");
            const { north, south, west, east, width, height } = json.meta;
            if ([north, south, west, east, width, height].some(v => typeof v !== 'number')) throw new Error("Malformed meta block");
            if (json.data.length !== width * height) throw new Error(`data length ${json.data.length} != width*height ${width * height}`);
            populationGrid = json;
            window.populationGrid = json;
            console.log(`Population grid loaded: ${width}×${height}, ${json.data.length} pixels.`);
            return json;
        } catch (e) {
            _populationGridFailed = true;
            _populationGridError = e.message || String(e);
            throw e;
        }
    })();
    return _populationGridPromise;
}

export function isPopulationGridLoaded() { return populationGrid !== null; }
export function isPopulationGridFailed() { return _populationGridFailed; }
export function getPopulationGridError() { return _populationGridError; }

export function getRawJSONPopulation(lat, lon) {
    if (!populationGrid) return null;
    const { meta, data } = populationGrid;
    const { north, south, west, east, width, height } = meta;
    
    // Always use the real offset for the math. The preview is just visual.
    const offX = state.populationGridOffset?.x || 0;
    const offY = state.populationGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;
    const dx = (east - west) / width;
    const dy = (north - south) / height;
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));
    const minRow = Math.max(0, Math.floor((north - (adjLat + latRad)) / dy));
    const maxRow = Math.min(height - 1, Math.ceil((north - (adjLat - latRad)) / dy));
    const minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / dx));
    const maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / dx));
    let total = 0;
    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * dy;
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * dx;
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                const v = data[r * width + c];
                if (typeof v === 'number' && v > 0) total += v;
            }
        }
    }
    return Math.floor(total);
}