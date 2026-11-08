import { state } from './state.js';
import { getDistance } from './geo.js';
import { getRawJSONPopulation, isPopulationGridFailed, populationGrid } from './grid.js';
import { fetchOverpassBatch, fetchOverpassWithRetry, combineSignals } from './overpass.js';

// ─────────────────────────────────────────────────────────────
// Deterministic fallback estimates (lat/lon hash, not Math.random)
// ─────────────────────────────────────────────────────────────
function hash01(lat, lon) {
    const s = Math.sin(lat * 12.9898 + lon * 78.233) * 43758.5453;
    return Math.abs(s - Math.floor(s));
}

function estimatePopulation(lat, lon) {
    const d = getDistance(lat, lon, 54.735, 55.958);
    const base = d < 2 ? 3500 : d < 5 ? 2200 : d < 10 ? 1200 : 400;
    return Math.max(100, base + Math.floor(hash01(lat, lon) * 400) - 200);
}

function estimatePOIs(lat, lon) {
    return Math.floor(hash01(lat, lon) * 40) + 5;
}

function num(v, d) {
    if (v === undefined || v === null || v === '') return d;
    const n = parseFloat(v);
    return isNaN(n) ? d : n;
}

function resolveWeights() {
    const w = state.weights || {};
    return {
        edu: num(w.edu, 4),
        health: num(w.health, 3),
        retail: num(w.retail, 2),
        food: num(w.food, 1),
        office: num(w.office, 3.5),
        massive: num(w.massive, 10)
    };
}

// ─────────────────────────────────────────────────────────────
// OSM element parsing — pure, per-stop.
// ─────────────────────────────────────────────────────────────
function parseStopOSMData(osmElements, weights) {
    if (!osmElements) {
        return { pois: null, poisSource: 'estimate', residentialRatio: null };
    }
    let totalBuildings = 0;
    let residentialBuildings = 0;
    let weightedScore = 0;

    osmElements.forEach(el => {
        const tags = el.tags || {};
        if (tags.building) {
            totalBuildings++;
            if (['residential', 'apartments', 'house', 'dormitory', 'yes'].includes(tags.building)) {
                residentialBuildings++;
            }
        }
        if (tags.shop || tags.amenity || tags.office || tags.tourism) {
            let weight = 1;
            if (tags.amenity === 'university' || tags.amenity === 'college') weight = weights.edu * weights.massive;
            else if (tags.amenity === 'school') weight = weights.edu * (weights.massive / 2);
            else if (tags.amenity === 'hospital') weight = weights.health * weights.massive;
            else if (tags.amenity === 'clinic' || tags.amenity === 'pharmacy') weight = weights.health;
            else if (tags.shop) weight = weights.retail;
            else if (tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bar' || tags.amenity === 'fast_food') weight = weights.food;
            else if (tags.office || tags.amenity === 'bank' || tags.amenity === 'post_office') weight = weights.office;
            else if (tags.amenity === 'industrial' || tags.building === 'industrial' || tags.building === 'factory') weight = 0;
            weightedScore += weight;
        }
    });

    let residentialRatio = null;
    if (totalBuildings > 0) residentialRatio = residentialBuildings / totalBuildings;
    return { pois: Math.round(weightedScore), poisSource: 'osm', residentialRatio };
}

async function worldPopLookup(lat, lon, abortSignal) {
    try {
        const url = `https://api.worldpop.org/v1/wopr/stats?iso3=RUS&ver=3.0&lat=${lat}&lon=${lon}&radius=400`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        const signal = combineSignals([controller.signal, abortSignal]);
        const response = await fetch(url, { signal });
        clearTimeout(timeoutId);
        if (response.ok) {
            const wData = await response.json();
            if (wData.data && wData.data.stat) return Math.floor(wData.data.stat);
        }
    } catch (_) {}
    return null;
}

// ─────────────────────────────────────────────────────────────
// Batched fetch.
//   stops       — [{ lat, lon }, ...]
//   onProgress  — (done, total) fires after each completed chunk
//   onResult    — (index, result) fires as each stop's processed result is
//                 ready. Callers can persist results incrementally so an
//                 abort mid-run preserves whatever already completed.
//   abortSignal — optional; aborts the underlying fetches. Batch fetch
//                 returns partial results rather than throwing.
// ─────────────────────────────────────────────────────────────
export async function fetchStopDataBatch(stops, onProgress, onResult, abortSignal) {
    const weights = resolveWeights();

    const bases = stops.map(s => {
        const jsonPop = getRawJSONPopulation(s.lat, s.lon);
        if (jsonPop !== null) {
            return { population: jsonPop, populationSource: 'json', populationSourceReason: null };
        } else if (isPopulationGridFailed()) {
            return { population: 0, populationSource: 'estimate', populationSourceReason: 'error' };
        } else if (populationGrid) {
            return { population: 0, populationSource: 'estimate', populationSourceReason: 'outside' };
        }
        return { population: 0, populationSource: 'estimate', populationSourceReason: 'pending' };
    });

    const osmDataList = await fetchOverpassBatch(stops, onProgress, abortSignal);
    const results = new Array(stops.length).fill(null);

    for (let i = 0; i < stops.length; i++) {
        const hadOsm = osmDataList[i] !== null;
        // After abort, only process stops with real OSM data — no point
        // running the WorldPop fallback or recomputing estimates for stops
        // we're not going to retry in this run.
        if (abortSignal?.aborted && !hadOsm) break;

        const s = stops[i];
        const base = bases[i];
        const osmData = osmDataList[i];
        const parsed = parseStopOSMData(osmData?.elements, weights);

        let population = base.population;
        let populationSource = base.populationSource;
        let populationSourceReason = base.populationSourceReason;
        let pois = parsed.pois ?? estimatePOIs(s.lat, s.lon);
        let poisSource = parsed.poisSource;
        let residentialRatio = parsed.residentialRatio;

        if (parsed.poisSource === 'osm' && populationSource === 'json' && residentialRatio !== null) {
            population = Math.floor(population * residentialRatio);
        }

        if (!osmData && populationSourceReason === 'outside') {
            const wp = await worldPopLookup(s.lat, s.lon, abortSignal);
            if (wp !== null) {
                population = wp;
                populationSource = 'worldpop';
                populationSourceReason = null;
            }
        }

        if (populationSource !== 'json' && populationSource !== 'worldpop') {
            population = estimatePopulation(s.lat, s.lon);
            populationSource = 'estimate';
        }

        const result = {
            population,
            populationSource,
            populationSourceReason,
            pois,
            poisSource,
            residentialRatio
        };
        results[i] = result;
        if (onResult) onResult(i, result);
    }

    return results;
}

// Single-stop wrapper — preserves the old call signature for
// drag-move and add-stop paths. Not abortable (short, user-initiated).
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