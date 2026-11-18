// gridworker.js — v2.3.11.1.4 (C6)
//
// Dedicated Web Worker for computeEffectiveGrids. Fetches its own
// copies of the population and baseline JSONs from browser cache
// (same URLs main thread uses), converts data arrays to Float32Array,
// and runs the 5.6M cell computation off-thread.
//
// Messages:
//   IN:  { type: 'init' }
//   OUT: { type: 'init_ack' } | { type: 'init_error', error }
//
//   IN:  { type: 'compute', weights, ghostPopScale, popOffX, popOffY, baseOffX, baseOffY }
//        ghostPopScale is the v6 eight-key object (a v5 scalar is still accepted).
//   OUT: { type: 'progress', pct }
//        { type: 'done', effectivePopGrid, rawPoiGrid, attractionPoiGrid }
//        { type: 'error', error }
//
// No imports — non-module worker for broad browser compatibility.

const POI_CATEGORIES = ['office', 'retail', 'factory', 'health', 'edu', 'park', 'culture', 'transport'];

let popMeta = null;
let popData = null;
let baseMeta = null;
let baseData = null;
let weights = null;
// v6: one ghost divisor per category, index-aligned with POI_CATEGORIES.
let ghostScales = new Array(POI_CATEGORIES.length).fill(200);
let popOffX = 0, popOffY = 0, baseOffX = 0, baseOffY = 0;

// Mirrors state.normalizeGhostPopScale(). This worker has no imports by design
// (classic worker, broad browser compatibility), so the behaviour is duplicated:
// always produce 8 finite positive divisors from a v5 scalar or a v6 object.
function _normalizeScales(raw) {
    const out = new Array(POI_CATEGORIES.length).fill(200);
    if (raw && typeof raw === 'object') {
        for (let k = 0; k < POI_CATEGORIES.length; k++) {
            const v = Number(raw[POI_CATEGORIES[k]]);
            if (Number.isFinite(v) && v > 0) out[k] = v;
        }
    } else {
        const v = Number(raw);
        if (Number.isFinite(v) && v > 0) out.fill(v);
    }
    return out;
}

async function _init() {
    const popResp = await fetch('ufa_population.json');
    if (!popResp.ok) throw new Error(`population HTTP ${popResp.status}`);
    const popJson = await popResp.json();
    if (!popJson.meta || !Array.isArray(popJson.data)) throw new Error("Malformed population JSON");
    popMeta = popJson.meta;
    popData = new Float32Array(popJson.data);

    const baseResp = await fetch('ufa_osm_baseline.json');
    if (!baseResp.ok) throw new Error(`baseline HTTP ${baseResp.status}`);
    const baseJson = await baseResp.json();
    if (!baseJson.meta || !Array.isArray(baseJson.data)) throw new Error("Malformed baseline JSON");
    baseMeta = baseJson.meta;
    baseData = new Float32Array(baseJson.data);
}

function getNeighborWeightedProportions(colB, rowFromNorthB) {
    if (!baseData) return null;
    const { width, height } = baseMeta;
    const data = baseData;
    const weightsLocal = weights || {};
    const radii = [1];
    for (const r of radii) {
        let totalWeighted = 0;
        const sums = { office: 0, retail: 0, factory: 0, health: 0, edu: 0, park: 0, culture: 0, transport: 0 };
        for (let dr = -r; dr <= r; dr++) {
            for (let dc = -r; dc <= r; dc++) {
                if (dr === 0 && dc === 0) continue;
                const c = colB + dc;
                const row = rowFromNorthB + dr;
                if (c < 0 || c >= width || row < 0 || row >= height) continue;
                const actualRow = height - 1 - row;
                const idx = (actualRow * width + c) * 9;
                for (let k = 0; k < 8; k++) {
                    const cat = POI_CATEGORIES[k];
                    const w = Number(data[idx + k] || 0) * (weightsLocal[cat] || 0);
                    sums[cat] += w;
                    totalWeighted += w;
                }
            }
        }
        if (totalWeighted > 0) return { sums, totalWeighted };
    }
    return null;
}

function _runCompute() {
    const lenP = popMeta.width * popMeta.height;
    const lenB = baseMeta.width * baseMeta.height;

    const effectivePopGrid = new Float32Array(lenP);
    const rawPoiGrid = new Float32Array(lenB * 8);
    const attractionPoiGrid = new Float32Array(lenB * 8);
    const ghostPopB = new Float32Array(lenB);

    // Pass 1: distribute GHSL pop into OSM cells.
    const totalP = popMeta.width * popMeta.height;
    const progressEvery1 = Math.max(1, Math.floor(totalP / 20));
    let lastReport1 = 0;
    for (let r = 0; r < popMeta.height; r++) {
        for (let c = 0; c < popMeta.width; c++) {
            const idxP = r * popMeta.width + c;
            const rawPop = Number(popData[idxP] || 0);
            if (rawPop <= 0) continue;

            const cellLat = popMeta.north - (r + 0.5) * ((popMeta.north - popMeta.south) / popMeta.height);
            const cellLon = popMeta.west + (c + 0.5) * ((popMeta.east - popMeta.west) / popMeta.width);
            const trueLat = cellLat + popOffY;
            const trueLon = cellLon + popOffX;

            // Linear latitude on both grids; see baseline.js.
            const rowFromNorthB = Math.floor(
                ((baseMeta.north + baseOffY) - trueLat) / (baseMeta.north - baseMeta.south) * baseMeta.height
            );
            const colB = Math.floor((trueLon - (baseMeta.west + baseOffX)) / (baseMeta.east - baseMeta.west) * baseMeta.width);

            if (colB >= 0 && colB < baseMeta.width && rowFromNorthB >= 0 && rowFromNorthB < baseMeta.height) {
                const actualRowB = baseMeta.height - 1 - rowFromNorthB;
                const idxB = actualRowB * baseMeta.width + colB;
                const resShare = Number(baseData[idxB * 9 + 8] || 0);
                const effPop = rawPop * resShare;
                effectivePopGrid[idxP] = effPop;
                ghostPopB[idxB] += (rawPop - effPop);
            }
        }
        const done = (r + 1) * popMeta.width;
        if (done - lastReport1 >= progressEvery1) {
            lastReport1 = done;
            self.postMessage({ type: 'progress', pct: Math.round(done / totalP * 50) });
        }
    }

    // Pass 2: distribute ghost pop into POIs and build attraction grid.
    const totalB = baseMeta.width * baseMeta.height;
    const progressEvery2 = Math.max(1, Math.floor(totalB / 20));
    let lastReport2 = 0;
    for (let r = 0; r < baseMeta.height; r++) {
        for (let c = 0; c < baseMeta.width; c++) {
            const actualRowB = baseMeta.height - 1 - r;
            const idxB = actualRowB * baseMeta.width + c;
            const pxIdxB = r * baseMeta.width + c;

            const ghost = ghostPopB[idxB];
            let totalLocalWeighted = 0;
            const weighted = new Array(8).fill(0);

            for (let k = 0; k < 8; k++) {
                const cat = POI_CATEGORIES[k];
                const raw = Number(baseData[idxB * 9 + k] || 0);
                rawPoiGrid[pxIdxB * 8 + k] = raw;
                const w = weights[cat] !== undefined && weights[cat] !== null ? weights[cat] : 1.0;
                weighted[k] = raw * w;
                totalLocalWeighted += weighted[k];
            }

            if (totalLocalWeighted > 0) {
                for (let k = 0; k < 8; k++) {
                    attractionPoiGrid[pxIdxB * 8 + k] = weighted[k] + (ghost / ghostScales[k]) * (weighted[k] / totalLocalWeighted);
                }
            } else {
                const neighbors = getNeighborWeightedProportions(c, r);
                if (neighbors) {
                    for (let k = 0; k < 8; k++) {
                        const cat = POI_CATEGORIES[k];
                        attractionPoiGrid[pxIdxB * 8 + k] = (ghost / ghostScales[k]) * (neighbors.sums[cat] / neighbors.totalWeighted);
                    }
                } else {
                    for (let k = 0; k < 8; k++) {
                        attractionPoiGrid[pxIdxB * 8 + k] = rawPoiGrid[pxIdxB * 8 + k];
                    }
                }
            }
        }
        const done = (r + 1) * baseMeta.width;
        if (done - lastReport2 >= progressEvery2) {
            lastReport2 = done;
            self.postMessage({ type: 'progress', pct: 50 + Math.round(done / totalB * 50) });
        }
    }

    self.postMessage(
        {
            type: 'done',
            effectivePopGrid,
            rawPoiGrid,
            attractionPoiGrid
        },
        [effectivePopGrid.buffer, rawPoiGrid.buffer, attractionPoiGrid.buffer]
    );
}

self.onmessage = async (e) => {
    const msg = e.data;
    if (msg.type === 'init') {
        try {
            await _init();
            self.postMessage({ type: 'init_ack' });
        } catch (err) {
            self.postMessage({ type: 'init_error', error: String(err && err.message || err) });
        }
        return;
    }
    if (msg.type === 'compute') {
        weights = msg.weights || {};
        ghostScales = _normalizeScales(msg.ghostPopScale);
        popOffX = msg.popOffX || 0;
        popOffY = msg.popOffY || 0;
        baseOffX = msg.baseOffX || 0;
        baseOffY = msg.baseOffY || 0;
        try {
            _runCompute();
        } catch (err) {
            self.postMessage({ type: 'error', error: String(err && err.message || err) });
        }
    }
};