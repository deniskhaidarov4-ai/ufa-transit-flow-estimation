import { state } from './state.js';

export function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; const dLat = (lat2 - lat1) * Math.PI / 180; const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon/2) * Math.sin(dLon/2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

export function getRoadDistance(path, s1, s2) {
    if (!path || path.length < 2) return getDistance(s1.lat, s1.lon, s2.lat, s2.lon);
    let total = 0; for (let i = 0; i < path.length - 1; i++) { total += getDistance(path[i][0], path[i][1], path[i+1][0], path[i+1][1]); } return total;
}

// ─────────────────────────────────────────────────────────────
// Population grid (local JSON, lazy-loaded at bootstrap)
// meta.north / meta.west are the OUTER EDGES of pixel (0,0).
// ─────────────────────────────────────────────────────────────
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

export function getRawJSONPopulation(lat, lon) {
    if (!populationGrid) return null;
    const { meta, data } = populationGrid;
    const { north, south, west, east, width, height } = meta;
    
    // Always use the real offset for the math. The preview is just visual.
    const offX = state.populationGridOffset?.x || 0;
    const offY = state.populationGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;
    const dx = (east - west) / width;
    const dy = (north - south) / height;
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));
    const minRow = Math.max(0, Math.floor((north - (adjLat + latRad)) / dy));
    const maxRow = Math.min(height - 1, Math.ceil((north - (adjLat - latRad)) / dy));
    const minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / dx));
    const maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / dx));
    let total = 0;
    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * dy;
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * dx;
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                const v = data[r * width + c];
                if (typeof v === 'number' && v > 0) total += v;
            }
        }
    }
    return Math.floor(total);
}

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
// Overpass: Resilience, Fallback Mirrors, Caching
// ─────────────────────────────────────────────────────────────
const OVERPASS_MIRRORS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
];

const overpassCache = new Map();

async function fetchOverpassWithRetry(query, lat, lon) {
    const cacheKey = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (overpassCache.has(cacheKey)) return overpassCache.get(cacheKey);

    let attempt = 0;
    const maxRetries = OVERPASS_MIRRORS.length;
    
    while (attempt < maxRetries) {
        const url = OVERPASS_MIRRORS[attempt];
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 8000); // 8 seconds per mirror
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: 'data=' + encodeURIComponent(query),
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            
            if (response.status === 429 || response.status >= 500) {
                throw new Error(`Server busy (${response.status})`);
            }
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            
            const data = await response.json();
            overpassCache.set(cacheKey, data);
            return data;
        } catch (e) {
            console.warn(`Overpass attempt ${attempt + 1} failed on ${url}:`, e.message);
            attempt++;
            if (attempt < maxRetries) {
                // Exponential backoff with jitter
                const wait = (Math.pow(2, attempt) * 1000) + (Math.random() * 1000);
                await new Promise(r => setTimeout(r, wait));
            }
        }
    }
    return null; // All mirrors failed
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
    } else if (_populationGridFailed) {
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