// overpass.js — Overpass API transport layer.
// Patch 2.1.4: batched query support for the retry button, 15s mirror timeout,
// 5-decimal cache key precision, per-stop fallback on batch failure.
// Math.random() in the backoff is jitter, not a deterministic fallback.

const OVERPASS_MIRRORS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
];

const MIRROR_TIMEOUT_MS = 15000;   // bumped from 8s (Patch 2.1.4)
const BATCH_CHUNK_SIZE = 10;
const CACHE_KEY_PRECISION = 5;     // bumped from 4 (Patch 2.1.4)

const overpassCache = new Map();

function cacheKey(lat, lon) {
    return `${lat.toFixed(CACHE_KEY_PRECISION)},${lon.toFixed(CACHE_KEY_PRECISION)}`;
}

function buildSingleQuery(lat, lon) {
    return `[out:json][timeout:15];(way["building"](around:400,${lat},${lon});node["shop"](around:400,${lat},${lon});node["amenity"](around:400,${lat},${lon});node["office"](around:400,${lat},${lon});node["tourism"](around:400,${lat},${lon}););out tags center;`;
}

function buildBatchQuery(coords) {
    const around = coords.map(c => `${c.lat},${c.lon}`).join(',');
    return `[out:json][timeout:60];(way["building"](around:400,${around});node["shop"](around:400,${around});node["amenity"](around:400,${around});node["office"](around:400,${around});node["tourism"](around:400,${around}););out tags center;`;
}

async function fetchWithRetry(query) {
    let attempt = 0;
    const maxRetries = OVERPASS_MIRRORS.length;
    while (attempt < maxRetries) {
        const url = OVERPASS_MIRRORS[attempt];
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), MIRROR_TIMEOUT_MS);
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
            return await response.json();
        } catch (e) {
            console.warn(`Overpass attempt ${attempt + 1} failed on ${url}:`, e.message);
            attempt++;
            if (attempt < maxRetries) {
                const wait = (Math.pow(2, attempt) * 1000) + (Math.random() * 1000);
                await new Promise(r => setTimeout(r, wait));
            }
        }
    }
    return null;
}

function distanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2)**2 + Math.cos(lat1 * Math.PI/180) * Math.cos(lat2 * Math.PI/180) * Math.sin(dLon/2)**2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function getElementCoords(el) {
    if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
        return { lat: el.lat, lon: el.lon };
    }
    if (el.center && typeof el.center.lat === 'number' && typeof el.center.lon === 'number') {
        return { lat: el.center.lat, lon: el.center.lon };
    }
    return null;
}

// ─── Single-stop fetch (used by drag / add-stop) ───
export async function fetchOverpassWithRetry(query, lat, lon) {
    const key = cacheKey(lat, lon);
    if (overpassCache.has(key)) return overpassCache.get(key);
    const data = await fetchWithRetry(query);
    if (data) overpassCache.set(key, data);
    return data;
}

// ─── Batched fetch ───
// coords: [{lat, lon}, ...]
// returns: array of {elements} | null, in the same order.
// onProgress(done, total) fires after each chunk (only for uncached work).
//
// Correctness invariant: a building inside two stops' 400m catchments arrives
// once from Overpass and is counted for both stops via per-stop haversine
// filtering below. This is the only new logic in the patch that could produce
// plausible-but-wrong numbers if broken — verify with overlapping stops.
export async function fetchOverpassBatch(coords, onProgress) {
    const results = new Array(coords.length).fill(null);
    const uncachedIndices = [];
    for (let i = 0; i < coords.length; i++) {
        const key = cacheKey(coords[i].lat, coords[i].lon);
        if (overpassCache.has(key)) {
            results[i] = overpassCache.get(key);
        } else {
            uncachedIndices.push(i);
        }
    }

    if (uncachedIndices.length === 0) {
        if (onProgress) onProgress(0, 0);
        return results;
    }

    for (let start = 0; start < uncachedIndices.length; start += BATCH_CHUNK_SIZE) {
        const chunk = uncachedIndices.slice(start, start + BATCH_CHUNK_SIZE);
        const chunkCoords = chunk.map(i => coords[i]);

        let chunkSuccess = false;
        if (chunk.length > 1) {
            const batchQuery = buildBatchQuery(chunkCoords);
            const batchData = await fetchWithRetry(batchQuery);
            if (batchData && Array.isArray(batchData.elements)) {
                for (let k = 0; k < chunk.length; k++) {
                    const idx = chunk[k];
                    const stopCoord = coords[idx];
                    const filtered = batchData.elements.filter(el => {
                        const c = getElementCoords(el);
                        if (!c) return false;
                        return distanceKm(stopCoord.lat, stopCoord.lon, c.lat, c.lon) <= 0.4;
                    });
                    const perStop = { elements: filtered };
                    results[idx] = perStop;
                    overpassCache.set(cacheKey(stopCoord.lat, stopCoord.lon), perStop);
                }
                chunkSuccess = true;
            }
        }

        if (!chunkSuccess) {
            // Fall back to per-stop for this chunk — preserves the old behavior
            // that a single bad stop doesn't fail its entire neighborhood.
            for (const idx of chunk) {
                const stopCoord = coords[idx];
                const singleData = await fetchWithRetry(buildSingleQuery(stopCoord.lat, stopCoord.lon));
                if (singleData && Array.isArray(singleData.elements)) {
                    results[idx] = singleData;
                    overpassCache.set(cacheKey(stopCoord.lat, stopCoord.lon), singleData);
                }
            }
        }

        if (onProgress) {
            onProgress(Math.min(start + BATCH_CHUNK_SIZE, uncachedIndices.length), uncachedIndices.length);
        }
    }

    return results;
}