import { getDistance } from './geo.js';
import { getRawJSONPopulation, isPopulationGridFailed, populationGrid } from './grid.js';
import { fetchOverpassWithRetry } from './overpass.js';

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

// ─────────────────────────────────────────────────────────────
// Public fetchers — Unified Data Fetch with Land-Use Logic
// ─────────────────────────────────────────────────────────────
export async function fetchStopData(lat, lon) {
    let population = 0, pois = 0;
    let populationSource = "estimate", populationSourceReason = "pending";
    let poisSource = "estimate", residentialRatio = null;

    // 1. Base Population from JSON
    const jsonPop = getRawJSONPopulation(lat, lon);
    if (jsonPop !== null) {
        population = jsonPop;
        populationSource = "json";
        populationSourceReason = null;
    } else if (isPopulationGridFailed()) {
        populationSourceReason = "error";
    } else if (populationGrid) {
        populationSourceReason = "outside";
    }

    // 2. Overpass Query (Buildings + POIs)
    const query = `[out:json][timeout:15];(way["building"](around:400,${lat},${lon});node["shop"](around:400,${lat},${lon});node["amenity"](around:400,${lat},${lon});node["office"](around:400,${lat},${lon});node["tourism"](around:400,${lat},${lon}););out tags center;`;
    const osmData = await fetchOverpassWithRetry(query, lat, lon);

    if (osmData && osmData.elements) {
        // Success! Calculate residential ratio and advanced POIs
        let totalBuildings = 0;
        let residentialBuildings = 0;
        let weightedScore = 0;
        
        const wEdu = parseFloat(document.getElementById('w_edu')?.value) || 4;
        const wHealth = parseFloat(document.getElementById('w_health')?.value) || 3;
        const wRetail = parseFloat(document.getElementById('w_retail')?.value) || 2;
        const wFood = parseFloat(document.getElementById('w_food')?.value) || 1;
        const wOffice = parseFloat(document.getElementById('w_office')?.value) || 3.5;
        const wMassive = parseFloat(document.getElementById('w_massive')?.value) || 10;

        osmData.elements.forEach(el => {
            const tags = el.tags || {};
            if (tags.building) {
                totalBuildings++;
                if (['residential', 'apartments', 'house', 'dormitory', 'yes'].includes(tags.building)) {
                    residentialBuildings++;
                }
            }
            
            if (tags.shop || tags.amenity || tags.office || tags.tourism) {
                let weight = 1;
                if (tags.amenity === 'university' || tags.amenity === 'college') weight = wEdu * wMassive;
                else if (tags.amenity === 'school') weight = wEdu * (wMassive / 2);
                else if (tags.amenity === 'hospital') weight = wHealth * wMassive;
                else if (tags.amenity === 'clinic' || tags.amenity === 'pharmacy') weight = wHealth;
                else if (tags.shop) weight = wRetail;
                else if (tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bar' || tags.amenity === 'fast_food') weight = wFood;
                else if (tags.office || tags.amenity === 'bank' || tags.amenity === 'post_office') weight = wOffice;
                else if (tags.amenity === 'industrial' || tags.building === 'industrial' || tags.building === 'factory') weight = 0;
                weightedScore += weight;
            }
        });

        if (totalBuildings > 0) {
            residentialRatio = residentialBuildings / totalBuildings;
            // Adjust JSON population based on residential share
            if (populationSource === "json") {
                population = Math.floor(population * residentialRatio);
            }
        }

        pois = Math.round(weightedScore);
        poisSource = "osm";
    } else {
        // Overpass failed: Fallback to estimated POIs, no residential ratio, raw JSON pop
        pois = estimatePOIs(lat, lon);
        poisSource = "estimate";
        residentialRatio = null;
    }

    // 3. WorldPop Fallback (Only if outside JSON and no OSM data)
    if (populationSourceReason === "outside" && !osmData) {
        try {
            const url = `https://api.worldpop.org/v1/wopr/stats?iso3=RUS&ver=3.0&lat=${lat}&lon=${lon}&radius=400`;
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 3000);
            const response = await fetch(url, { signal: controller.signal });
            clearTimeout(timeoutId);
            if (response.ok) {
                const wData = await response.json();
                if (wData.data && wData.data.stat) {
                    population = Math.floor(wData.data.stat);
                    populationSource = "worldpop";
                    populationSourceReason = null;
                }
            }
        } catch (_) {}
    }

    // Final fallback for population if all else failed
    if (populationSource !== "json" && populationSource !== "worldpop") {
        population = estimatePopulation(lat, lon);
        populationSource = "estimate";
    }

    return {
        population,
        populationSource,
        populationSourceReason,
        pois,
        poisSource,
        residentialRatio
    };
}

// Returns null on OSRM failure so callers can SKIP the cache write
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