// baseline.js — v2.3.3.1: Overture static baseline grid loader and 400m aggregation.
// Fixed Y-axis flip: Python writes South-to-North, JS now reads correctly.
import { getDistance } from './geo.js';

export let baselineGrid = null;
let _baselineGridPromise = null;
let _baselineGridFailed = false;

export function loadBaselineGrid() {
    if (_baselineGridPromise) return _baselineGridPromise;
    _baselineGridPromise = (async () => {
        try {
            const resp = await fetch('ufa_osm_baseline.json');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const json = await resp.json();
            if (!json.meta || !json.data || !Array.isArray(json.data)) throw new Error("Malformed baseline JSON");
            baselineGrid = json;
            window.baselineGrid = json;
            console.log(`Baseline grid loaded: ${json.meta.width}×${json.meta.height}, ${json.data.length} data points.`);
            return json;
        } catch (e) {
            _baselineGridFailed = true;
            console.warn("Baseline grid failed to load:", e);
            throw e;
        }
    })();
    return _baselineGridPromise;
}

export function isBaselineGridLoaded() { return baselineGrid !== null; }
export function isBaselineGridFailed() { return _baselineGridFailed; }

export function getBaselineData(lat, lon) {
    if (!baselineGrid) return null;
    const { meta, data } = baselineGrid;
    const { north, south, west, east, width, height, gridSize } = meta;

    if (lat > north || lat < south || lon < west || lon > east) return null;
    
    const dx = gridSize;
    const dy = gridSize;
    
    // 400m radius math
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(lat * Math.PI / 180)));
    
    const minRow = Math.max(0, Math.floor((north - (lat + latRad)) / dy));
    const maxRow = Math.min(height - 1, Math.ceil((north - (lat - latRad)) / dy));
    const minCol = Math.max(0, Math.floor(((lon - lonRad) - west) / dx));
    const maxCol = Math.min(width - 1, Math.ceil(((lon + lonRad) - west) / dx));
    
    let edu = 0, health = 0, retail = 0, food = 0, office = 0;
    let bldgTotal = 0, bldgRes = 0;
    let foundAny = false;

    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * dy;
        
        // v2.3.3.1 Fix: Python script wrote rows from South to North. 
        // We must flip the row index to read from North to South.
        const actualRow = height - 1 - r;

        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * dx;
            if (getDistance(lat, lon, pLat, pLon) * 1000 <= 400) {
                foundAny = true;
                const idx = (actualRow * width + c) * 7;
                edu += data[idx + 0];
                health += data[idx + 1];
                retail += data[idx + 2];
                food += data[idx + 3];
                office += data[idx + 4];
                bldgTotal += data[idx + 5];
                bldgRes += data[idx + 6];
            }
        }
    }

    if (!foundAny) return null;

    return {
        pois_edu: edu,
        pois_health: health,
        pois_retail: retail,
        pois_food: food,
        pois_office: office,
        pois_massive: 0,
        residentialRatio: bldgTotal > 0 ? (bldgRes / bldgTotal) : null
    };
}