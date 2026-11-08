// overpass.js — Overpass API transport layer.
// Extracted from api.js. Self-contained: exponential backoff with jitter,
// 3 fallback mirrors, per-coordinate in-memory cache.
// Math.random() here is jitter for retry backoff, NOT a fallback estimate —
// deterministic-fallback invariant in the protocol applies to population/POI
// estimates, not to transport-layer resilience. Preserved as-is from 2.1.3.

const OVERPASS_MIRRORS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
];

const overpassCache = new Map();

export async function fetchOverpassWithRetry(query, lat, lon) {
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