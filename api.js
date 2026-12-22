import { state, POI_CATEGORIES } from './state.js';
import { getDistance } from './geo.js';
import { getRawJSONPopulation } from './grid.js';
import { getBaselineData, getEffectivePopulation } from './baseline.js';
import { fetchOverpassBatch } from './overpass.js';

// Segment paths are stored in Leaflet/model order: [lat, lon]. OSRM returns GeoJSON
// geometry in [lon, lat], so fetchRoadPath converts it before returning. A short-lived
// build saved some paths in GeoJSON order; repair any such path once, when it is read,
// by comparing its endpoints with the two stops it connects.
const _orientedRoadPaths = new WeakSet();

export function repairRoadPathOrientation(path, prevId, nextId) {
    if (!Array.isArray(path) || path.length < 2) return path;
    if (_orientedRoadPaths.has(path)) return path;
    const from = state.stopDatabase?.[prevId];
    const to = state.stopDatabase?.[nextId];
    if (!from || !to) return path;
    const fromLat = Number(from.trajectoryLat !== undefined && from.trajectoryLat !== null ? from.trajectoryLat : from.lat);
    const fromLon = Number(from.trajectoryLon !== undefined && from.trajectoryLon !== null ? from.trajectoryLon : from.lon);
    const toLat = Number(to.trajectoryLat !== undefined && to.trajectoryLat !== null ? to.trajectoryLat : to.lat);
    const toLon = Number(to.trajectoryLon !== undefined && to.trajectoryLon !== null ? to.trajectoryLon : to.lon);
    const first = path[0];
    const last = path[path.length - 1];
    if (![fromLat, fromLon, toLat, toLon, Number(first?.[0]), Number(first?.[1]), Number(last?.[0]), Number(last?.[1])].every(Number.isFinite)) {
        return path;
    }
    const normalErr = getDistance(Number(first[0]), Number(first[1]), fromLat, fromLon)
        + getDistance(Number(last[0]), Number(last[1]), toLat, toLon);
    const swappedErr = getDistance(Number(first[1]), Number(first[0]), fromLat, fromLon)
        + getDistance(Number(last[1]), Number(last[0]), toLat, toLon);
    _orientedRoadPaths.add(path);
    if (normalErr > 0.05 && swappedErr < normalErr * 0.25 && swappedErr < 0.5) {
        const fixed = path.map(point => (Array.isArray(point) && point.length >= 2 ? [point[1], point[0]] : point));
        _orientedRoadPaths.add(fixed);
        return fixed;
    }
    return path;
}

export function getSegmentGeometry(prevId, nextId) {
    const key = `${prevId}||${nextId}`;
    const override = state.segmentOverrides && state.segmentOverrides[key];
    if (override) {
        const fixed = repairRoadPathOrientation(override.path, prevId, nextId);
        if (fixed !== override.path) override.path = fixed;
        return fixed;
    }
    if (state.segmentCache && state.segmentCache[key]) {
        const cached = state.segmentCache[key];
        const fixed = repairRoadPathOrientation(cached, prevId, nextId);
        if (fixed !== cached) state.segmentCache[key] = fixed;
        return fixed;
    }
    if (state.segmentFallbackCache && state.segmentFallbackCache[key]) {
        const fallback = state.segmentFallbackCache[key];
        const fixed = repairRoadPathOrientation(fallback, prevId, nextId);
        if (fixed !== fallback) state.segmentFallbackCache[key] = fixed;
        return fixed;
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

// v2.3.11.1 (A13): Multi-label classification — mirrors classify_poi in
// generate_osm_baseline.py (Python has authority). Previously this was an
// else-if chain (single-label), which produced discontinuous attraction
// mass at the bbox boundary between baseline-processed and Overpass-fallback
// stops. Now an element contributes to ALL matching categories, matching
// the Python pipeline.
function parseStopOSMData(osmElements) {
    if (!osmElements) {
        return { poisSource: 'estimate', residentialRatio: null };
    }
    let totalBuildings = 0;
    let residentialBuildings = 0;
    const rawPois = { office: 0, retail: 0, factory: 0, health: 0, edu: 0, park: 0, culture: 0, transport: 0 };

    osmElements.forEach(el => {
        const tags = el.tags || {};

        // Residential building counting (matches Python RESIDENTIAL_TAGS handling)
        if (tags.building) {
            totalBuildings++;
            if (['residential', 'apartments', 'house', 'dormitory'].includes(tags.building)) {
                residentialBuildings++;
            }
        }

        // Multi-label classification (Python: generate_osm_baseline.py → classify_poi)
        const amenity = tags.amenity;
        const shop = tags.shop;
        const office = tags.office;
        const tourism = tags.tourism;
        const leisure = tags.leisure;
        const landuse = tags.landuse;
        const man_made = tags.man_made;
        const aeroway = tags.aeroway;
        const healthcare = tags.healthcare;
        const building = tags.building;

        const categories = new Set();

        if (amenity === 'university' || amenity === 'college') categories.add('edu');
        if (amenity === 'hospital' || amenity === 'clinic' || amenity === 'doctors' || amenity === 'dentist' || healthcare) categories.add('health');
        if (shop || amenity === 'restaurant' || amenity === 'cafe' || amenity === 'bar' || amenity === 'fast_food' || amenity === 'marketplace' || amenity === 'pharmacy') categories.add('retail');
        if (office || amenity === 'bank' || amenity === 'post_office' || amenity === 'company' || amenity === 'government') categories.add('office');
        if (man_made === 'works' || landuse === 'industrial' || building === 'industrial') categories.add('factory');
        if (leisure === 'park' || leisure === 'garden' || leisure === 'playground' || landuse === 'recreation_ground') categories.add('park');
        if (amenity === 'theatre' || amenity === 'cinema' || amenity === 'stadium' || amenity === 'place_of_worship' || amenity === 'library' || leisure === 'sports_centre' || tourism === 'museum') categories.add('culture');
        if (amenity === 'bus_station' || aeroway === 'terminal' || building === 'train_station') categories.add('transport');

        for (const cat of categories) rawPois[cat]++;
    });

    let residentialRatio = null;
    if (totalBuildings > 0) residentialRatio = residentialBuildings / totalBuildings;
    return { rawPois, poisSource: 'osm', residentialRatio };
}

export async function fetchStopDataBatch(stops, onProgress, onResult, abortSignal) {
    const outsideBboxIndices = [];
    const results = new Array(stops.length).fill(null);

    for (let i = 0; i < stops.length; i++) {
        const s = stops[i];
        const bl = getBaselineData(s.lat, s.lon);
        if (bl) {
            const result = {
                rawPopulation: bl.rawPopulation,
                population: bl.effectivePopulation,
                populationSource: 'json',
                populationSourceReason: null,
                poisSource: 'baseline',
                residentialRatio: bl.residentialRatio
            };
            for (const cat of POI_CATEGORIES) {
                result['pois_' + cat] = bl['pois_' + cat];
                result['pois_attraction_' + cat] = bl['pois_attraction_' + cat];
            }
            results[i] = result;
            if (onResult) onResult(i, result);
        } else {
            outsideBboxIndices.push(i);
        }
    }

    if (outsideBboxIndices.length === 0) return results;

    const outsideStops = outsideBboxIndices.map(i => stops[i]);
    const osmDataList = await fetchOverpassBatch(outsideStops, onProgress, abortSignal);

    for (let k = 0; k < outsideBboxIndices.length; k++) {
        const i = outsideBboxIndices[k];
        const s = stops[i];
        const hadOsm = osmDataList[k] !== null;

        // v2.3.11.1 (A7): use `continue` rather than `break` so cached
        // Overpass results for later stops are still applied. Previously
        // an abort silently discarded every stop after the first uncached
        // one, even if those stops had already been returned by
        // fetchOverpassBatch from its cache.
        if (abortSignal?.aborted && !hadOsm) continue;

        let rawPopulation = getRawJSONPopulation(s.lat, s.lon);
        let populationSource = 'json';
        if (rawPopulation === null) {
            rawPopulation = estimatePopulation(s.lat, s.lon);
            populationSource = 'estimate';
        }

        const osmData = osmDataList[k];
        let parsed = parseStopOSMData(osmData?.elements);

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
            poisSource: parsed.poisSource || 'estimate',
            residentialRatio
        };
        
        for (const cat of POI_CATEGORIES) {
            const raw = parsed.rawPois ? (parsed.rawPois[cat] || 0) : 0;
            result['pois_' + cat] = raw;
            // Attraction for Overpass uses raw * weight (no ghost-pop distribution —
            // ghost pop is a baseline-only concept; documented in handoff as known
            // asymmetry for out-of-bbox stops. Not a bug for 2.3.11.1 scope.)
            result['pois_attraction_' + cat] = raw * (state.weights[cat] || 0);
        }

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

const ROAD_PATH_TIMEOUT_MS = 7000;

export async function fetchRoadPath(s1, s2, signal = null) {
    const url = `https://router.project-osrm.org/route/v1/driving/${s1.lon},${s1.lat};${s2.lon},${s2.lat}?overview=full&geometries=geojson`;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const onAbort = () => { if (controller) controller.abort(); };
    if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
        const work = (async () => {
            const response = await fetch(url, controller ? { signal: controller.signal } : undefined);
            if (response && response.ok === false) return null;
            const data = await response.json();
            const coords = data?.routes?.[0]?.geometry?.coordinates;
            if (!Array.isArray(coords) || coords.length < 2) return null;
            // OSRM GeoJSON coordinates are [lon, lat]; the app stores and draws [lat, lon].
            const path = [];
            for (const point of coords) {
                if (!Array.isArray(point) || point.length < 2) continue;
                const lat = Number(point[1]);
                const lon = Number(point[0]);
                if (Number.isFinite(lat) && Number.isFinite(lon)) path.push([lat, lon]);
            }
            if (path.length < 2) return null;
            // Guard against a reversed route: OSRM normally returns s1 -> s2 order.
            const p1Lat = Number(s1.lat), p1Lon = Number(s1.lon), p2Lat = Number(s2.lat), p2Lon = Number(s2.lon);
            if ([p1Lat, p1Lon, p2Lat, p2Lon].every(Number.isFinite)) {
                const first = path[0], last = path[path.length - 1];
                const forwardErr = getDistance(first[0], first[1], p1Lat, p1Lon) + getDistance(last[0], last[1], p2Lat, p2Lon);
                const reverseErr = getDistance(first[0], first[1], p2Lat, p2Lon) + getDistance(last[0], last[1], p1Lat, p1Lon);
                if (forwardErr > 0.05 && reverseErr < forwardErr * 0.25 && reverseErr < 0.5) path.reverse();
            }
            return path;
        })();
        // Race even if a fetch implementation ignores AbortController, so a stalled
        // request always resolves to null and the shared queue can move on.
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => {
                if (controller) controller.abort();
                resolve(null);
            }, ROAD_PATH_TIMEOUT_MS);
        });
        return await Promise.race([work, timeout]);
    } catch (e) {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
    }
}