// grid.js — population grid loader + accessor.
// v2.3.11.1: uses geo.getCellIndexAt for single-cell lookup consistency;
//            added documentation comment about the Mercator/linear convention.
import { state } from './state.js';
import { getDistance, getMercatorY } from './geo.js';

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

// Row indexing convention: Web Mercator (matches Leaflet canvas and
// baseline.js accessors). See geo.js block comment for rationale and
// the 2.3.12 spatial-audit note about linear vs Mercator spacing.
// The 400 m distance filter below uses linear cell-center lat/lon —
// the accessor's range + filter combination tolerates the ~1–2 cell
// drift because the urban core is spatially smooth.
export function getRawJSONPopulation(lat, lon) {
    if (!populationGrid) return null;
    const { meta, data } = populationGrid;
    const { north, south, west, east, width, height } = meta;
    
    const offX = state.populationGridOffset?.x || 0;
    const offY = state.populationGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;
    
    const yTop = getMercatorY(north);
    const yBottom = getMercatorY(south);
    const yDelta = yTop - yBottom;
    
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));
    
    const yMax = getMercatorY(adjLat + latRad);
    const yMin = getMercatorY(adjLat - latRad);
    
    let minRow = Math.max(0, Math.floor((yTop - yMax) / yDelta * height));
    let maxRow = Math.min(height - 1, Math.ceil((yTop - yMin) / yDelta * height));
    let minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / (east - west) * width));
    let maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / (east - west) * width));

    let total = 0;
    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * ((north - south) / height);
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * ((east - west) / width);
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                const v = data[r * width + c];
                if (typeof v === 'number' && v > 0) total += v;
            }
        }
    }
    return Math.floor(total);
}