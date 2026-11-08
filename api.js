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
let _populationGrid = null;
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
            _populationGrid = json;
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

export function isPopulationGridLoaded() { return _populationGrid !== null; }
export function isPopulationGridFailed() { return _populationGridFailed; }
export function getPopulationGridError() { return _populationGridError; }

function sumPopulationInRadius(lat, lon) {
    const { meta, data } = _populationGrid;
    const { north, south, west, east, width, height } = meta;
    // Outside the bbox entirely → no clamp, return null (caller decides fallback)
    if (lat > north || lat < south || lon < west || lon > east) return null;
    const dx = (east - west) / width;
    const dy = (north - south) / height;
    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(lat * Math.PI / 180)));
    const minRow = Math.max(0, Math.floor((north - (lat + latRad)) / dy));
    const maxRow = Math.min(height - 1, Math.ceil((north - (lat - latRad)) / dy));
    const minCol = Math.max(0, Math.floor(((lon - lonRad) - west) / dx));
    const maxCol = Math.min(width - 1, Math.ceil(((lon + lonRad) - west) / dx));
    let total = 0;
    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * dy;
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * dx;
            if (getDistance(lat, lon, pLat, pLon) * 1000 <= 400) {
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
// WorldPop — silent attempt, only for stops outside the JSON bbox.
// Currently blocked by CORS; kept structured so that if a relay is
// added later, stops automatically tag as "worldpop".
// ─────────────────────────────────────────────────────────────
async function tryWorldPop(lat, lon) {
    try {
        const url = `https://api.worldpop.org/v1/wopr/stats?iso3=RUS&ver=3.0&lat=${lat}&lon=${lon}&radius=400`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        let response;
        try { response = await fetch(url, { signal: controller.signal }); }
        finally { clearTimeout(timeoutId); }
        if (!response.ok) return null;
        const data = await response.json();
        if (data.data && data.data.stat) return Math.floor(data.data.stat);
        if (data.taskid) {
            for (let i = 0; i < 4; i++) {
                await new Promise(r => setTimeout(r, 1500));
                try {
                    const tr = await fetch(`https://api.worldpop.org/v1/tasks/${data.taskid}`);
                    const td = await tr.json();
                    if (td.status === 'finished' && td.data && td.data.stat) return Math.floor(td.data.stat);
                    if (td.status === 'failed') return null;
                } catch (_) { return null; }
            }
        }
        return null;
    } catch (_) {
        return null;
    }
}

// ─────────────────────────────────────────────────────────────
// Public fetchers — return { value, source, reason }
//   source: "json" | "worldpop" | "estimate"
//   reason: null | "outside" | "error" | "pending"
// ─────────────────────────────────────────────────────────────
export async function fetchPopulation(lat, lon) {
    if (_populationGrid) {
        const v = sumPopulationInRadius(lat, lon);
        if (v !== null) return { value: v, source: "json", reason: null };
        const wp = await tryWorldPop(lat, lon);
        if (wp !== null) return { value: wp, source: "worldpop", reason: null };
        return { value: estimatePopulation(lat, lon), source: "estimate", reason: "outside" };
    }
    if (_populationGridFailed) {
        return { value: estimatePopulation(lat, lon), source: "estimate", reason: "error" };
    }
    loadPopulationGrid().catch(() => {});
    return { value: estimatePopulation(lat, lon), source: "estimate", reason: "pending" };
}

export async function fetchPOIs(lat, lon) {
    const query = `[out:json][timeout:10];(node(around:400,${lat},${lon})["shop"];node(around:400,${lat},${lon})["amenity"];node(around:400,${lat},${lon})["office"];node(around:400,${lat},${lon})["tourism"];);out tags;`;
    try {
        const response = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'data=' + encodeURIComponent(query)
        });
        const data = await response.json();
        if (data && data.elements) {
            let weightedScore = 0;
            const wEdu = parseFloat(document.getElementById('w_edu')?.value) || 4;
            const wHealth = parseFloat(document.getElementById('w_health')?.value) || 3;
            const wRetail = parseFloat(document.getElementById('w_retail')?.value) || 2;
            const wFood = parseFloat(document.getElementById('w_food')?.value) || 1;
            const wOffice = parseFloat(document.getElementById('w_office')?.value) || 3.5;
            data.elements.forEach(el => {
                const tags = el.tags || {};
                if (tags.amenity === 'university' || tags.amenity === 'college' || tags.amenity === 'school') weightedScore += wEdu;
                else if (tags.amenity === 'hospital' || tags.amenity === 'clinic' || tags.amenity === 'pharmacy') weightedScore += wHealth;
                else if (tags.shop) weightedScore += wRetail;
                else if (tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bar' || tags.amenity === 'fast_food') weightedScore += wFood;
                else if (tags.office || tags.amenity === 'bank' || tags.amenity === 'post_office') weightedScore += wOffice;
                else weightedScore += 1;
            });
            return { value: Math.round(weightedScore), source: "osm", reason: null };
        }
        return { value: 0, source: "osm", reason: null };
    } catch (e) {
        return { value: estimatePOIs(lat, lon), source: "estimate", reason: "error" };
    }
}

// Returns null on OSRM failure so callers can SKIP the cache write
// and retry on the next healing opportunity.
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