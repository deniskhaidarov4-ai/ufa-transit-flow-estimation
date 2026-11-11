import { state } from './state.js';
import { getDistance } from './geo.js';
import { getRawJSONPopulation, isPopulationGridFailed, populationGrid } from './grid.js';
import { getBaselineData, isBaselineGridLoaded } from './baseline.js';
import { fetchOverpassBatch, fetchOverpassWithRetry, combineSignals } from './overpass.js';

// v2.3.2: Centralized geometry retrieval.
// Priority: override -> cache -> null (caller falls back to OSRM).
export function getSegmentGeometry(prevId, nextId) {
    const key = `${prevId}||${nextId}`;
    if (state.segmentOverrides && state.segmentOverrides[key]) {
        return state.segmentOverrides[key].path;
    }
    if (state.segmentCache && state.segmentCache[key]) {
        return state.segmentCache[key];
    }
    return null;
}

// Deterministic fallback population estimate based on distance from city center.
// The base population decreases with distance (2km, 5km, 10km tiers), 
// with a stable ±100 hash jitter to avoid perfectly flat rings.
function hash01(lat, lon) {
    const s = Math.sin(lat * 12.9898 + lon * 78.233) * 43758.5453;
    return Math.abs(s - Math.floor(s));
}

function estimatePopulation(lat, lon) {
    const d = getDistance(lat, lon, 54.735, 55.958);
    const base = d < 2 ? 1200 : d < 5 ? 800 : d < 10 ? 400 : 100;
    return Math.max(50, base + Math.floor(hash01(lat, lon) * 200) - 100);
}

export function getWeightedPoiMass(s) {
    if (!s) return 0;
    const w = state.weights || { edu: 4, health: 3, retail: 2, food: 1, office: 3.5, massive: 10 };
    return (s.pois_edu || 0) * w.edu + 
           (s.pois_health || 0) * w.health + 
           (s.pois_retail || 0) * w.retail + 
           (s.pois_food || 0) * w.food + 
           (s.pois_office || 0) * w.office + 
           (s.pois_massive || 0) * w.massive;
}

function parseStopOSMData(osmElements) {
    if (!osmElements) {
        return { pois_edu: 0, pois_health: 0, pois_retail: 0, pois_food: 0, pois_office: 0, pois_massive: 0, poisSource: 'estimate', residentialRatio: null };
    }
    let totalBuildings = 0;
    let residentialBuildings = 0;
    let pois_edu = 0, pois_health = 0, pois_retail = 0, pois_food = 0, pois_office = 0, pois_massive = 0;

    osmElements.forEach(el => {
        const tags = el.tags || {};
        if (tags.building) {
            totalBuildings++;
            if (['residential', 'apartments', 'house', 'dormitory', 'yes'].includes(tags.building)) {
                residentialBuildings++;
            }
        }
        if (tags.shop || tags.amenity || tags.office || tags.tourism) {
            if (tags.amenity === 'university' || tags.amenity === 'college') { pois_edu++; pois_massive++; }
            else if (tags.amenity === 'school') { pois_edu++; }
            else if (tags.amenity === 'hospital') { pois_health++; pois_massive++; }
            else if (tags.amenity === 'clinic' || tags.amenity === 'pharmacy') { pois_health++; }
            else if (tags.shop) { pois_retail++; }
            else if (tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bar' || tags.amenity === 'fast_food') { pois_food++; }
            else if (tags.office || tags.amenity === 'bank' || tags.amenity === 'post_office') { pois_office++; }
        }
    });

    let residentialRatio = null;
    if (totalBuildings > 0) residentialRatio = residentialBuildings / totalBuildings;
    return { pois_edu, pois_health, pois_retail, pois_food, pois_office, pois_massive, poisSource: 'osm', residentialRatio };
}

export async function fetchStopDataBatch(stops, onProgress, onResult, abortSignal) {
    const osmDataList = await fetchOverpassBatch(stops, onProgress, abortSignal);
    const results = new Array(stops.length).fill(null);

    for (let i = 0; i < stops.length; i++) {
        const hadOsm = osmDataList[i] !== null;
        if (abortSignal?.aborted && !hadOsm) break;

        const s = stops[i];
        
        // Population base (GHSL only, no WorldPop)
        let rawPopulation = getRawJSONPopulation(s.lat, s.lon);
        let populationSource = 'json';
        if (rawPopulation === null) {
            if (isPopulationGridFailed()) {
                rawPopulation = estimatePopulation(s.lat, s.lon);
                populationSource = 'estimate';
            } else if (populationGrid) {
                rawPopulation = estimatePopulation(s.lat, s.lon);
                populationSource = 'estimate';
            } else {
                rawPopulation = estimatePopulation(s.lat, s.lon);
                populationSource = 'estimate';
            }
        }

        const osmData = osmDataList[i];
        let parsed = parseStopOSMData(osmData?.elements);
        
        if (parsed.poisSource !== 'osm') {
            const baseline = getBaselineData(s.lat, s.lon);
            if (baseline) {
                parsed = { ...baseline, poisSource: 'baseline' };
            } else {
                parsed.poisSource = 'estimate';
            }
        }

        let population = rawPopulation;
        let residentialRatio = parsed.residentialRatio;
        if (residentialRatio !== null && populationSource === 'json') {
            population = Math.floor(population * residentialRatio);
        }

        const result = {
            rawPopulation,
            population,
            populationSource,
            populationSourceReason: null,
            pois_edu: parsed.pois_edu,
            pois_health: parsed.pois_health,
            pois_retail: parsed.pois_retail,
            pois_food: parsed.pois_food,
            pois_office: parsed.pois_office,
            pois_massive: parsed.pois_massive,
            poisSource: parsed.poisSource,
            residentialRatio
        };
        results[i] = result;
        if (onResult) onResult(i, result);
    }

    return results;
}

export async function fetchStopData(lat, lon) {
    let result = null;
    await fetchStopDataBatch([{ lat, lon }], null, (idx, r) => { result = r; }, null);
    return result;
}

export async function fetchRoadPath(s1, s2) {
    const url = `https://router.project-osrm.org/route/v1/driving/${s1.lon},${s1.lat};${s2.lon},${s2.lat}?overview=full&geometries=geojson`;
    try {
        const response = await fetch(url);
        const data = await response.json();
        if (data.routes && data.routes.length > 0) {
            return data.routes[0].geometry.coordinates.map(coord => [coord[1], coord[0]]);
        }
    } catch (e) { }
    return null;
}