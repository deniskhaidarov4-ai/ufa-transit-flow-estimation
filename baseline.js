// baseline.js — v2.3.6: Added effective POI caching and neighbor logic.
import { getDistance } from './geo.js';
import { state, POI_CATEGORIES } from './state.js';
import { getRawJSONPopulation } from './grid.js';

export let baselineGrid = null;
let _baselineGridPromise = null;
let _baselineGridFailed = false;
let _gridSizeWarned = false;

// Cache for the map heatmap so we don't recalculate 738k cells on every frame
let _effectiveGridCache = null;
let _effectiveGridSig = null;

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

export function getBaselineData(lat, lon) {
    if (!baselineGrid) return null;
    const { meta, data } = baselineGrid;
    const { north, south, west, east, width, height } = meta;

    const offX = state.baselineGridOffset?.x || 0;
    const offY = state.baselineGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;
    
    const { dx, dy } = resolveGridStep(meta, adjLat);
    
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));
    
    const minRow = Math.max(0, Math.floor((north - (adjLat + latRad)) / dy));
    const maxRow = Math.min(height - 1, Math.ceil((north - (adjLat - latRad)) / dy));
    const minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / dx));
    const maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / dx));
    
    let office = 0, retail = 0, factory = 0, health = 0, edu = 0, park = 0, culture = 0, transport = 0;
    let resShareSum = 0;
    let cellCount = 0;

    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * dy;
        const actualRow = height - 1 - r;
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * dx;
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                const idx = (actualRow * width + c) * 9;
                office += data[idx + 0];
                retail += data[idx + 1];
                factory += data[idx + 2];
                health += data[idx + 3];
                edu += data[idx + 4];
                park += data[idx + 5];
                culture += data[idx + 6];
                transport += data[idx + 7];
                resShareSum += data[idx + 8];
                cellCount++;
            }
        }
    }

    if (cellCount === 0) return null;

    return {
        pois_office: office, pois_retail: retail, pois_factory: factory,
        pois_health: health, pois_edu: edu, pois_park: park,
        pois_culture: culture, pois_transport: transport,
        residentialRatio: resShareSum / cellCount
    };
}

export function getNeighborPoiWeights(lat, lon) {
    if (!baselineGrid) return null;
    const { meta, data } = baselineGrid;
    const { north, south, west, east, width, height } = meta;
    
    const offX = state.baselineGridOffset?.x || 0;
    const offY = state.baselineGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;
    
    const { dx, dy } = resolveGridStep(meta, adjLat);
    
    const col = Math.floor((adjLon - west) / dx);
    const rowFromNorth = Math.floor((north - adjLat) / dy);
    
    const sums = { office: 0, retail: 0, factory: 0, health: 0, edu: 0, park: 0, culture: 0, transport: 0 };
    let validNeighbors = 0;

    for (let r = rowFromNorth - 1; r <= rowFromNorth + 1; r++) {
        for (let c = col - 1; c <= col + 1; c++) {
            if (r === rowFromNorth && c === col) continue;
            if (r < 0 || r >= height || c < 0 || c >= width) continue;
            
            const actualRow = height - 1 - r;
            const idx = (actualRow * width + c) * 9;
            
            let cellTotal = 0;
            for (let i = 0; i < 8; i++) {
                sums[POI_CATEGORIES[i]] += data[idx + i];
                cellTotal += data[idx + i];
            }
            if (cellTotal > 0) validNeighbors++;
        }
    }

    if (validNeighbors === 0) return null;
    return sums;
}

// v2.3.6: Centralized logic for redistributing GHSL noise into POIs.
export function getEffectivePois(lat, lon, rawPop, rawPois, residentialRatio) {
    const lostPop = Math.max(0, rawPop * (1 - (residentialRatio || 0)));
    if (lostPop <= 0) return { ...rawPois };

    const effective = { ...rawPois };
    let totalPois = 0;
    for (const cat of POI_CATEGORIES) totalPois += (effective['pois_' + cat] || 0);

    if (totalPois > 0) {
        for (const cat of POI_CATEGORIES) {
            effective['pois_' + cat] += lostPop * ((effective['pois_' + cat] || 0) / totalPois);
        }
    } else {
        const neighbors = getNeighborPoiWeights(lat, lon);
        if (neighbors) {
            let neighborTotal = 0;
            for (const cat of POI_CATEGORIES) neighborTotal += neighbors[cat];
            
            if (neighborTotal > 0) {
                for (const cat of POI_CATEGORIES) {
                    effective['pois_' + cat] += lostPop * (neighbors[cat] / neighborTotal);
                }
            } else {
                effective.pois_office += lostPop; // fallback
            }
        } else {
            effective.pois_office += lostPop; // fallback
        }
    }
    return effective;
}

// v2.3.6: Pre-calculates the whole grid for the heatmap so the UI doesn't freeze.
export function getEffectiveGridCache() {
    if (!baselineGrid) return null;
    const { meta, data } = baselineGrid;
    
    // Signature to detect if weights or offsets changed
    const sig = JSON.stringify(state.weights) + 
                (state.baselineGridOffset?.x || 0) + "_" + (state.baselineGridOffset?.y || 0) + "_" +
                (state.populationGridOffset?.x || 0) + "_" + (state.populationGridOffset?.y || 0);
    
    if (_effectiveGridSig === sig && _effectiveGridCache) return _effectiveGridCache;

    console.log("Calculating effective grid cache...");
    const result = new Float32Array(meta.width * meta.height * 9);
    
    for (let r = 0; r < meta.height; r++) {
        const actualRow = meta.height - 1 - r;
        for (let c = 0; c < meta.width; c++) {
            const idx = (r * meta.width + c) * 9;
            const pxIdx = (actualRow * meta.width + c) * 9;
            
            // Reconstruct lat/lon for this cell
            const lat = meta.south + (r + 0.5) * ((meta.north - meta.south) / meta.height);
            const lon = meta.west + (c + 0.5) * ((meta.east - meta.west) / meta.width);
            
            const rawPop = getRawJSONPopulation(lat, lon) || 0;
            const rawRatio = data[idx + 8];
            
            const rawPois = {
                pois_office: data[idx+0], pois_retail: data[idx+1], pois_factory: data[idx+2],
                pois_health: data[idx+3], pois_edu: data[idx+4], pois_park: data[idx+5],
                pois_culture: data[idx+6], pois_transport: data[idx+7]
            };
            
            const eff = getEffectivePois(lat, lon, rawPop, rawPois, rawRatio);
            
            for (let i = 0; i < 8; i++) {
                result[pxIdx + i] = eff['pois_' + POI_CATEGORIES[i]];
            }
            result[pxIdx + 8] = rawRatio;
        }
    }
    
    _effectiveGridCache = result;
    _effectiveGridSig = sig;
    console.log("Effective grid cache ready.");
    return result;
}