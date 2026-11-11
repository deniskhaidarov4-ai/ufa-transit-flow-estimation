import { state } from './state.js';
import { getDistance } from './geo.js';
import { getRawJSONPopulation, isPopulationGridFailed, populationGrid } from './grid.js';
import { getBaselineData, isBaselineGridLoaded } from './baseline.js';
import { fetchOverpassBatch, fetchOverpassWithRetry, combineSignals } from './overpass.js';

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
    const w = state.weights;
    return (s.pois_office || 0) * w.office + 
           (s.pois_retail || 0) * w.retail + 
           (s.pois_factory || 0) * w.factory + 
           (s.pois_health || 0) * w.health + 
           (s.pois_edu || 0) * w.edu + 
           (s.pois_park || 0) * w.park + 
           (s.pois_culture || 0) * w.culture + 
           (s.pois_transport || 0) * w.transport;
}

function parseStopOSMData(osmElements) {
    if (!osmElements) {
        return { pois_office: 0, pois_retail: 0, pois_factory: 0, pois_health: 0, pois_edu: 0, pois_park: 0, pois_culture: 0, pois_transport: 0, poisSource: 'estimate', residentialRatio: null };
    }
    let totalBuildings = 0;
    let residentialBuildings = 0;
    let pois_office = 0, pois_retail = 0, pois_factory = 0, pois_health = 0, pois_edu = 0, pois_park = 0, pois_culture = 0, pois_transport = 0;

    osmElements.forEach(el => {
        const tags = el.tags || {};
        if (tags.building) {
            totalBuildings++;
            if (['residential', 'apartments', 'house', 'dormitory', 'yes'].includes(tags.building)) {
                residentialBuildings++;
            }
        }
        
        if (tags.shop || tags.amenity || tags.office || tags.tourism || tags.leisure || tags.landuse) {
            if (tags.amenity === 'university' || tags.amenity === 'college' || tags.amenity === 'school') { pois_edu++; }
            else if (tags.amenity === 'hospital' || tags.amenity === 'clinic' || tags.amenity === 'pharmacy' || tags.healthcare) { pois_health++; }
            else if (tags.shop || tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bar' || tags.amenity === 'fast_food') { pois_retail++; }
            else if (tags.office || tags.amenity === 'bank' || tags.amenity === 'post_office') { pois_office++; }
            else if (tags.man_made === 'works' || tags.landuse === 'industrial' || tags.building === 'industrial') { pois_factory++; }
            else if (tags.leisure === 'park' || tags.landuse === 'recreation_ground') { pois_park++; }
            else if (tags.amenity === 'theatre' || tags.amenity === 'cinema' || tags.amenity === 'stadium' || tags.leisure === 'sports_centre') { pois_culture++; }
            else if (tags.railway === 'station' || tags.aeroway === 'aerodrome' || tags.amenity === 'bus_station') { pois_transport++; }
        }
    });

    let residentialRatio = null;
    if (totalBuildings > 0) residentialRatio = residentialBuildings / totalBuildings;
    return { pois_office, pois_retail, pois_factory, pois_health, pois_edu, pois_park, pois_culture, pois_transport, poisSource: 'osm', residentialRatio };
}

export async function fetchStopDataBatch(stops, onProgress, onResult, abortSignal) {
    const osmDataList = await fetchOverpassBatch(stops, onProgress, abortSignal);
    const results = new Array(stops.length).fill(null);

    for (let i = 0; i < stops.length; i++) {
        const hadOsm = osmDataList[i] !== null;
        if (abortSignal?.aborted && !hadOsm) break;

        const s = stops[i];
        
        let rawPopulation = getRawJSONPopulation(s.lat, s.lon);
        let populationSource = 'json';
        if (rawPopulation === null) {
            rawPopulation = estimatePopulation(s.lat, s.lon);
            populationSource = 'estimate';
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
            pois_office: parsed.pois_office,
            pois_retail: parsed.pois_retail,
            pois_factory: parsed.pois_factory,
            pois_health: parsed.pois_health,
            pois_edu: parsed.pois_edu,
            pois_park: parsed.pois_park,
            pois_culture: parsed.pois_culture,
            pois_transport: parsed.pois_transport,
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
