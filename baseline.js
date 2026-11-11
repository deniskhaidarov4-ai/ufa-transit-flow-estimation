// baseline.js — v2.3.3.5: Aligned with populationGridOffset.
import { getDistance } from './geo.js';
import { state } from './state.js';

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

export function getBaselineData(lat, lon) {
    if (!baselineGrid) return null;
    const { meta, data } = baselineGrid;
    const { north, south, west, east, width, height, gridSize } = meta;

    // Apply the visual/mathematical offset
    const offX = state.populationGridOffset?.x || 0;
    const offY = state.populationGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;
    
    const dx = gridSize || ((east - west) / width);
    const dy = gridSize || ((north - south) / height);
    
    // 400m radius math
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
        
        // Python writes rows South-to-North. We flip to North-to-South.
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
        pois_office: office,
        pois_retail: retail,
        pois_factory: factory,
        pois_health: health,
        pois_edu: edu,
        pois_park: park,
        pois_culture: culture,
        pois_transport: transport,
        residentialRatio: resShareSum / cellCount
    };
}