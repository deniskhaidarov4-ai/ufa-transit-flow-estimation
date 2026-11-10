// overpass.js — Overpass API transport layer.
// Patch 2.2.1: abort-signal threading. Per-mirror timeout and user cancel are
// combined via AbortSignal.any (fallback for older browsers). Batch fetching
// returns partial results on abort instead of throwing — the caller decides
// whether to keep or discard them.
// Patch 2.3.0: fetchOverpassBatch fires onProgress after each per-stop
// fallback completes (was once per chunk), so a chunk of N stops falling back
// reports N progress ticks — the modal/retry UI stays responsive during
// extended Overpass outages.

const OVERPASS_MIRRORS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
];

const MIRROR_TIMEOUT_MS = 15000;
const BATCH_CHUNK_SIZE = 10;
const CACHE_KEY_PRECISION = 5;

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

// ─────────────────────────────────────────────────────────────
// Abort helpers
// ─────────────────────────────────────────────────────────────
export function combineSignals(signals) {
    const active = signals.filter(Boolean);
    if (active.length === 0) return null;
    if (active.length === 1) return active[0];
    if (typeof AbortSignal.any === 'function') return AbortSignal.any(active);
    const controller = new AbortController();
    for (const sig of active) {
        if (sig.aborted) { controller.abort(); break; }
        sig.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return controller.signal;
}

function sleepAbortable(ms, abortSignal) {
    return new Promise((resolve, reject) => {
        if (abortSignal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        const id = setTimeout(resolve, ms);
        if (abortSignal) {
            abortSignal.addEventListener('abort', () => {
                clearTimeout(id);
                reject(new DOMException('Aborted', 'AbortError'));
            }, { once: true });
        }
    });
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

// ─────────────────────────────────────────────────────────────
// Single-attempt-with-retries. Throws DOMException('Aborted', 'AbortError')
// on user cancel — internal timeout aborts are counted as failed attempts
// (retried on the next mirror) rather than user cancellations.
// ─────────────────────────────────────────────────────────────
async function fetchWithRetry(query, abortSignal) {
    let attempt = 0;
    const maxRetries = OVERPASS_MIRRORS.length;
    while (attempt < maxRetries) {
        if (abortSignal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const url = OVERPASS_MIRRORS[attempt];
        let timeoutId = null;
        try {
            const controller = new AbortController();
            timeoutId = setTimeout(() => controller.abort(), MIRROR_TIMEOUT_MS);
            const signal = combineSignals([controller.signal, abortSignal]);
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: 'data=' + encodeURIComponent(query),
                signal
            });
            if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
            if (response.status === 429 || response.status >= 500) {
                throw new Error(`Server busy (${response.status})`);
            }
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } catch (e) {
            if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
            if (abortSignal?.aborted) throw new DOMException('Aborted', 'AbortError');
            if (e.name === 'AbortError') {
                console.warn(`Overpass attempt ${attempt + 1} timed out on ${url}`);
            } else {
                console.warn(`Overpass attempt ${attempt + 1} failed on ${url}:`, e.message);
            }
            attempt++;
            if (attempt < maxRetries) {
                const wait = (Math.pow(2, attempt) * 1000) + (Math.random() * 1000);
                await sleepAbortable(wait, abortSignal);
            }
        }
    }
    return null;
}

// ─────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────
export async function fetchOverpassWithRetry(query, lat, lon, abortSignal) {
    const key = cacheKey(lat, lon);
    if (overpassCache.has(key)) return overpassCache.get(key);
    const data = await fetchWithRetry(query, abortSignal);
    if (data) overpassCache.set(key, data);
    return data;
}

// Batched fetch. Returns partial results on abort — never throws on cancel.
// Coords already served from cache are returned immediately; only uncached
// coords are queried. Per-stop fallback if a batch chunk fails for reasons
// other than abort.
//
// onProgress fires as:
//   - one tick per chunk when the batch succeeds (advances by chunk size)
//   - one tick per stop when the batch falls back to per-stop (patch 2.3.0)
export async function fetchOverpassBatch(coords, onProgress, abortSignal) {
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

    let aborted = false;
    let completedCount = 0;
    for (let start = 0; start < uncachedIndices.length; start += BATCH_CHUNK_SIZE) {
        if (abortSignal?.aborted || aborted) break;
        const chunk = uncachedIndices.slice(start, start + BATCH_CHUNK_SIZE);
        const chunkCoords = chunk.map(i => coords[i]);

        let chunkSuccess = false;
        if (chunk.length > 1) {
            try {
                const batchData = await fetchWithRetry(buildBatchQuery(chunkCoords), abortSignal);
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
                    completedCount += chunk.length;
                    if (!aborted && onProgress) onProgress(completedCount, uncachedIndices.length);
                }
            } catch (e) {
                if (e.name === 'AbortError') { aborted = true; break; }
                // fall through to per-stop fallback
            }
        }

        if (!chunkSuccess) {
            for (const idx of chunk) {
                if (abortSignal?.aborted || aborted) break;
                const stopCoord = coords[idx];
                try {
                    const singleData = await fetchWithRetry(buildSingleQuery(stopCoord.lat, stopCoord.lon), abortSignal);
                    if (singleData && Array.isArray(singleData.elements)) {
                        results[idx] = singleData;
                        overpassCache.set(cacheKey(stopCoord.lat, stopCoord.lon), singleData);
                    }
                } catch (e) {
                    if (e.name === 'AbortError') { aborted = true; break; }
                }
                completedCount++;
                if (!aborted && onProgress) onProgress(completedCount, uncachedIndices.length);
            }
        }
    }

    return results;
}