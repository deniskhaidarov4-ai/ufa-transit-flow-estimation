// baseline.js — v2.4.0: Pre-computes effective population and POI grids.
import { getDistance } from './geo.js';
import { state, POI_CATEGORIES } from './state.js';
import { populationGrid, getRawJSONPopulation } from './grid.js';

export let baselineGrid = null;
export let effectivePopGrid = null; // 4000x1405
export let effectivePoiGrid = null; // 1101x671x9

let _baselineGridPromise = null;
let _baselineGridFailed = false;
let _gridSizeWarned = false;
let _gridsComputed = false;

export function loadBaselineGrid() {
    if (_baselineGridPromise) return _baselineGridPromise;
    _baselineGridPromise = (async () => {
        try {
            const resp = await fetch('ufa_osm_baseline.json');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const json = await resp.json();
            if (!json.meta || !json.data || !Array.isArray(json.data)) throw new Error("Malformed baseline JSON");
            
            const { width, height } = json.meta;
            if (json.data.length !== width * height * 9) {
                throw new Error(`Malformed baseline JSON: data length ${json.data.length} != width*height*9 (${width * height * 9})`);
            }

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

function resolveGridStep(meta, adjLat) {
    const { north, south, west, east, width, height, gridSize } = meta;
    if (gridSize === undefined || gridSize === null) {
        return { dx: (east - west) / width, dy: (north - south) / height };
    }
    if (gridSize < 1) return { dx: gridSize, dy: gridSize };
    if (!_gridSizeWarned) {
        console.warn(`baseline.js: meta.gridSize=${gridSize} interpreted as METERS.`);
        _gridSizeWarned = true;
    }
    return {
        dx: gridSize / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180))),
        dy: gridSize / 111320
    };
}

function getNeighborPoiProportions(colB, rowFromNorthB) {
    if (!baselineGrid) return null;
    const { width, height, data } = baselineGrid;
    const radii = [1, 2];
    for (const r of radii) {
        let totalPois = 0;
        const sums = { office: 0, retail: 0, factory: 0, health: 0, edu: 0, park: 0, culture: 0, transport: 0 };
        for (let dr = -r; dr <= r; dr++) {
            for (let dc = -r; dc <= r; dc++) {
                if (dr === 0 && dc === 0) continue;
                const c = colB + dc;
                const row = rowFromNorthB + dr;
                if (c < 0 || c >= width || row < 0 || row >= height) continue;
                const actualRow = height - 1 - row;
                const idx = (actualRow * width + c) * 9;
                for (let k = 0; k < 8; k++) {
                    sums[POI_CATEGORIES[k]] += data[idx + k];
                    totalPois += data[idx + k];
                }
            }
        }
        if (totalPois > 0) return { sums, totalPois };
    }
    return null;
}

export function computeEffectiveGrids() {
    if (_gridsComputed) return;
    if (!populationGrid || !baselineGrid) return;
    
    const metaP = populationGrid.meta;
    const metaB = baselineGrid.meta;

    const lenP = metaP.width * metaP.height;
    const lenB = metaB.width * metaB.height;

    effectivePopGrid = new Float32Array(lenP);
    const ghostPopB = new Float32Array(lenB);
    
    // 1. Distribute GHSL pop into OSM cells and calculate effective pop
    for (let r = 0; r < metaP.height; r++) {
        for (let c = 0; c < metaP.width; c++) {
            const idxP = r * metaP.width + c;
            const rawPop = populationGrid.data[idxP] || 0;
            if (rawPop <= 0 || rawPop === Infinity || isNaN(rawPop)) continue;

            const colB = Math.min(metaB.width - 1, Math.floor((c / metaP.width) * metaB.width));
            const rowFromNorthB = Math.min(metaB.height - 1, Math.floor((r / metaP.height) * metaB.height));
            const actualRowB = metaB.height - 1 - rowFromNorthB;
            const idxB = actualRowB * metaB.width + colB;

            const resShare = baselineGrid.data[idxB * 9 + 8];
            const effPop = rawPop * (resShare || 0);
            
            effectivePopGrid[idxP] = effPop;
            ghostPopB[idxB] += (rawPop - effPop);
        }
    }

    // 2. Distribute ghost pop into POIs (top-down array)
    effectivePoiGrid = new Float32Array(lenB * 9);
    
    // Initialize with original baseline data (which is bottom-up)
    for (let r = 0; r < metaB.height; r++) {
        for (let c = 0; c < metaB.width; c++) {
            const actualRow = metaB.height - 1 - r;
            const idx = (actualRow * metaB.width + c) * 9;
            const pxIdx = (r * metaB.width + c) * 9;
            for (let k = 0; k < 9; k++) {
                effectivePoiGrid[pxIdx + k] = baselineGrid.data[idx + k];
            }
        }
    }

    for (let r = 0; r < metaB.height; r++) {
        for (let c = 0; c < metaB.width; c++) {
            const actualRowB = metaB.height - 1 - r;
            const idxB = actualRowB * metaB.width + c;
            const pxIdxB = r * metaB.width + c;
            
            // Cap ghost pop per cell to prevent runaway inflation
            const ghost = Math.min(ghostPopB[idxB], 50000); 
            if (ghost <= 0) continue;

            let totalLocal = 0;
            for (let k = 0; k < 8; k++) totalLocal += baselineGrid.data[idxB * 9 + k];

            if (totalLocal > 0) {
                for (let k = 0; k < 8; k++) {
                    effectivePoiGrid[pxIdxB * 9 + k] += ghost * (baselineGrid.data[idxB * 9 + k] / totalLocal);
                }
            } else {
                const neighbors = getNeighborPoiProportions(c, r);
                if (neighbors) {
                    for (let k = 0; k < 8; k++) {
                        effectivePoiGrid[pxIdxB * 9 + k] += ghost * (neighbors.sums[POI_CATEGORIES[k]] / neighbors.totalPois);
                    }
                }
            }
        }
    }
    
    _gridsComputed = true;
    console.log("Effective grids computed.");
    window.dispatchEvent(new Event('effectiveGridsReady'));
}

export function getEffectivePopulation(lat, lon) {
    if (!populationGrid || !effectivePopGrid) return null;
    const { meta } = populationGrid;
    const { north, south, west, east, width, height } = meta;
    
    const offX = state.populationGridOffset?.x || 0;
    const offY = state.populationGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;
    
    const dx = (east - west) / width;
    const dy = (north - south) / height;
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));
    
    let minRow = Math.max(0, Math.floor((north - (adjLat + latRad)) / dy));
    let maxRow = Math.min(height - 1, Math.ceil((north - (adjLat - latRad)) / dy));
    let minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / dx));
    let maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / dx));

    // Safeguard against runaway loops
    if (maxRow - minRow > 50) maxRow = minRow + 50;
    if (maxCol - minCol > 50) maxCol = minCol + 50;
    
    let total = 0;
    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * dy;
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * dx;
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                const idx = r * width + c;
                total += effectivePopGrid[idx];
            }
        }
    }
    return Math.floor(total);
}

export function getBaselineData(lat, lon) {
    if (!baselineGrid || !effectivePoiGrid) return null;
    const { meta } = baselineGrid;
    const { north, south, west, east, width, height } = meta;

    const offX = state.baselineGridOffset?.x || 0;
    const offY = state.baselineGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;
    
    const { dx, dy } = resolveGridStep(meta, adjLat);
    
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));
    
    let minRow = Math.max(0, Math.floor((north - (adjLat + latRad)) / dy));
    let maxRow = Math.min(height - 1, Math.ceil((north - (adjLat - latRad)) / dy));
    let minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / dx));
    let maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / dx));

    // Safeguard against runaway loops
    if (maxRow - minRow > 50) maxRow = minRow + 50;
    if (maxCol - minCol > 50) maxCol = minCol + 50;
    
    let office = 0, retail = 0, factory = 0, health = 0, edu = 0, park = 0, culture = 0, transport = 0;
    let resShareSum = 0;
    let cellCount = 0;

    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * dy;
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * dx;
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                const idx = (r * width + c) * 9; // top-down
                office += effectivePoiGrid[idx + 0];
                retail += effectivePoiGrid[idx + 1];
                factory += effectivePoiGrid[idx + 2];
                health += effectivePoiGrid[idx + 3];
                edu += effectivePoiGrid[idx + 4];
                park += effectivePoiGrid[idx + 5];
                culture += effectivePoiGrid[idx + 6];
                transport += effectivePoiGrid[idx + 7];
                resShareSum += effectivePoiGrid[idx + 8];
                cellCount++;
            }
        }
    }

    if (cellCount === 0) return null;

    const effPop = getEffectivePopulation(lat, lon);
    const rawPop = getRawJSONPopulation(lat, lon);

    return {
        pois_office: office, pois_retail: retail, pois_factory: factory,
        pois_health: health, pois_edu: edu, pois_park: park,
        pois_culture: culture, pois_transport: transport,
        residentialRatio: resShareSum / cellCount,
        effectivePopulation: effPop !== null ? effPop : 0,
        rawPopulation: rawPop !== null ? rawPop : 0
    };
}