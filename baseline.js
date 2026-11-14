// baseline.js — v2.3.11.1.4 (C6): async compute via Web Worker.
//
// computeEffectiveGrids() is now async. It uses gridworker.js when
// available, falling back to a synchronous implementation on worker
// failure. Callers MUST await it before reading effectivePopGrid /
// rawPoiGrid / attractionPoiGrid.
//
// The sync fallback (_computeEffectiveGridsSync) is the previous
// implementation, preserved verbatim so behavior is identical when the
// worker is unavailable.

import { getDistance, getMercatorY } from './geo.js';
import { state, POI_CATEGORIES } from './state.js';
import { populationGrid, getRawJSONPopulation } from './grid.js';

export let baselineGrid = null;
export let effectivePopGrid = null;
export let rawPoiGrid = null;
export let attractionPoiGrid = null;

let _baselineGridPromise = null;
let _baselineGridFailed = false;
let _gridsSig = null;

// Worker plumbing (v2.3.11.1.4)
let _worker = null;
let _workerReady = false;
let _workerInitPromise = null;
let _workerInitFailed = false;
let _initResolve = null;
let _initReject = null;
let _currentSig = null;
let _activeResolve = null;
let _activeReject = null;
let _computing = false;
let _pendingCallers = [];

// ─────────────────────────────────────────────────────────────
// Grid loading (unchanged)
// ─────────────────────────────────────────────────────────────

export function loadBaselineGrid() {
    if (_baselineGridPromise) return _baselineGridPromise;
    _baselineGridPromise = (async () => {
        try {
            const resp = await fetch('ufa_osm_baseline.json');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const json = await resp.json();
            if (!json.meta || !json.data || !Array.isArray(json.data)) throw new Error("Malformed baseline JSON");

            const { width, height } = json.meta;
            if (json.data.length !== width * height * 9) {
                throw new Error(`Malformed baseline JSON: data length ${json.data.length} != width*height*9 (${width * height * 9})`);
            }

            baselineGrid = json;
            window.baselineGrid = json;
            console.log(`Baseline grid loaded: ${json.meta.width}×${json.meta.height}, ${json.data.length} data points.`);
            return json;
        } catch (e) {
            _baselineGridFailed = true;
            console.warn("Baseline grid failed to load:", e);
            throw e;
        }
    })();
    return _baselineGridPromise;
}

export function isBaselineGridLoaded() { return baselineGrid !== null; }
export function isBaselineGridFailed() { return _baselineGridFailed; }

// ─────────────────────────────────────────────────────────────
// Sync fallback (identical to the pre-C6 computeEffectiveGrids body)
// ─────────────────────────────────────────────────────────────

function getNeighborWeightedProportions(colB, rowFromNorthB) {
    if (!baselineGrid) return null;
    const { width, height } = baselineGrid.meta;
    const data = baselineGrid.data;
    const weights = state.weights || { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 };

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
                    const w = Number(data[idx + k] || 0) * (weights[cat] || 0);
                    sums[cat] += w;
                    totalWeighted += w;
                }
            }
        }
        if (totalWeighted > 0) return { sums, totalWeighted };
    }
    return null;
}

function _computeSig() {
    const w = state.weights || {};
    const wParts = Object.keys(w).sort().map(k => `${k}=${w[k]}`).join(',');
    const popOff = state.populationGridOffset || { x: 0, y: 0 };
    const baseOff = state.baselineGridOffset || { x: 0, y: 0 };
    return `${wParts}|gps=${state.ghostPopScale != null ? state.ghostPopScale : 200}|po=${popOff.x},${popOff.y}|bo=${baseOff.x},${baseOff.y}`;
}

function _computeEffectiveGridsSync() {
    if (!populationGrid || !baselineGrid) return;

    const metaP = populationGrid.meta;
    const metaB = baselineGrid.meta;

    const lenP = metaP.width * metaP.height;
    const lenB = metaB.width * metaB.height;

    effectivePopGrid = new Float32Array(lenP);
    rawPoiGrid = new Float32Array(lenB * 8);
    attractionPoiGrid = new Float32Array(lenB * 8);
    const ghostPopB = new Float32Array(lenB);

    const popOffX = state.populationGridOffset?.x || 0;
    const popOffY = state.populationGridOffset?.y || 0;
    const baseOffX = state.baselineGridOffset?.x || 0;
    const baseOffY = state.baselineGridOffset?.y || 0;

    const yTopB = getMercatorY(metaB.north + baseOffY);
    const yBotB = getMercatorY(metaB.south + baseOffY);
    const yDeltaB = yTopB - yBotB;

    for (let r = 0; r < metaP.height; r++) {
        for (let c = 0; c < metaP.width; c++) {
            const idxP = r * metaP.width + c;
            const rawPop = Number(populationGrid.data[idxP] || 0);
            if (rawPop <= 0) continue;

            const cellLat = metaP.north - (r + 0.5) * ((metaP.north - metaP.south) / metaP.height);
            const cellLon = metaP.west + (c + 0.5) * ((metaP.east - metaP.west) / metaP.width);

            const trueLat = cellLat + popOffY;
            const trueLon = cellLon + popOffX;
            const yPoint = getMercatorY(trueLat);

            const rowFromNorthB = Math.floor((yTopB - yPoint) / yDeltaB * metaB.height);
            const colB = Math.floor((trueLon - (metaB.west + baseOffX)) / (metaB.east - metaB.west) * metaB.width);

            if (colB >= 0 && colB < metaB.width && rowFromNorthB >= 0 && rowFromNorthB < metaB.height) {
                const actualRowB = metaB.height - 1 - rowFromNorthB;
                const idxB = actualRowB * metaB.width + colB;

                const resShare = Number(baselineGrid.data[idxB * 9 + 8] || 0);
                const effPop = rawPop * resShare;

                effectivePopGrid[idxP] = effPop;
                ghostPopB[idxB] += (rawPop - effPop);
            }
        }
    }

    const weights = state.weights || { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 };

    for (let r = 0; r < metaB.height; r++) {
        for (let c = 0; c < metaB.width; c++) {
            const actualRowB = metaB.height - 1 - r;
            const idxB = actualRowB * metaB.width + c;
            const pxIdxB = r * metaB.width + c;

            const ghost = ghostPopB[idxB];
            let totalLocalWeighted = 0;
            const weighted = new Array(8).fill(0);

            for (let k = 0; k < 8; k++) {
                const cat = POI_CATEGORIES[k];
                const raw = Number(baselineGrid.data[idxB * 9 + k] || 0);
                rawPoiGrid[pxIdxB * 8 + k] = raw;
                const w = weights[cat] !== undefined && weights[cat] !== null ? weights[cat] : 1.0;
                weighted[k] = raw * w;
                totalLocalWeighted += weighted[k];
            }

            const scaledGhost = ghost / (state.ghostPopScale || 200);

            if (totalLocalWeighted > 0) {
                for (let k = 0; k < 8; k++) {
                    attractionPoiGrid[pxIdxB * 8 + k] = weighted[k] + (scaledGhost * (weighted[k] / totalLocalWeighted));
                }
            } else {
                const neighbors = getNeighborWeightedProportions(c, r);
                if (neighbors) {
                    for (let k = 0; k < 8; k++) {
                        const cat = POI_CATEGORIES[k];
                        attractionPoiGrid[pxIdxB * 8 + k] = scaledGhost * (neighbors.sums[cat] / neighbors.totalWeighted);
                    }
                } else {
                    for (let k = 0; k < 8; k++) {
                        attractionPoiGrid[pxIdxB * 8 + k] = rawPoiGrid[pxIdxB * 8 + k];
                    }
                }
            }
        }
    }

    _gridsSig = _computeSig();
    state.gridsVersion = (state.gridsVersion || 0) + 1;
    console.log(`Effective grids computed (sync fallback, v${state.gridsVersion}).`);
}

// ─────────────────────────────────────────────────────────────
// Worker plumbing (v2.3.11.1.4)
// ─────────────────────────────────────────────────────────────

function _installWorkerMessageHandler() {
    if (!_worker) return;
    _worker.onmessage = (e) => {
        const msg = e.data;
        if (msg.type === 'init_ack') {
            const r = _initResolve;
            _initResolve = null; _initReject = null;
            if (r) r();
        } else if (msg.type === 'init_error') {
            const r = _initReject;
            _initResolve = null; _initReject = null;
            if (r) r(new Error(msg.error));
        } else if (msg.type === 'progress') {
            if (window.setBusyLabel) window.setBusyLabel('grid', `Computing grids (${msg.pct}%)`);
        } else if (msg.type === 'done') {
            effectivePopGrid = msg.effectivePopGrid;
            rawPoiGrid = msg.rawPoiGrid;
            attractionPoiGrid = msg.attractionPoiGrid;
            _gridsSig = _currentSig;
            state.gridsVersion = (state.gridsVersion || 0) + 1;
            if (window.setBusyLabel) window.setBusyLabel('grid', null);
            const r = _activeResolve;
            _activeResolve = null; _activeReject = null;
            if (r) r();
        } else if (msg.type === 'error') {
            if (window.setBusyLabel) window.setBusyLabel('grid', null);
            _workerReady = false;
            _workerInitFailed = true;
            try { _worker.terminate(); } catch (_) {}
            _worker = null;
            const r = _activeReject;
            _activeResolve = null; _activeReject = null;
            if (r) r(new Error(msg.error));
        }
    };
}

async function _ensureWorker() {
    if (_workerInitPromise) return _workerInitPromise;
    if (_workerReady) return;
    if (_workerInitFailed) return;
    if (typeof Worker === 'undefined') { _workerInitFailed = true; return; }

    try {
        _worker = new Worker('./gridworker.js');
    } catch (e) {
        console.warn('Worker creation failed:', e);
        _workerInitFailed = true;
        return;
    }

    _installWorkerMessageHandler();

    _workerInitPromise = new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn('Worker init timeout (30s) — falling back to sync compute');
            try { _worker.terminate(); } catch (_) {}
            _worker = null;
            _workerInitFailed = true;
            _workerInitPromise = null;
            _initResolve = null; _initReject = null;
            resolve();
        }, 30000);

        _initResolve = () => {
            clearTimeout(timeout);
            _workerReady = true;
            _workerInitPromise = null;
            resolve();
        };
        _initReject = (err) => {
            clearTimeout(timeout);
            console.warn('Worker init failed:', err);
            try { _worker.terminate(); } catch (_) {}
            _worker = null;
            _workerInitFailed = true;
            _workerInitPromise = null;
            resolve();
        };

        try {
            _worker.postMessage({ type: 'init' });
        } catch (err) {
            _initReject(err);
        }
    });

    return _workerInitPromise;
}

function _requestWorkerCompute(sig) {
    return new Promise((resolve, reject) => {
        _currentSig = sig;
        _activeResolve = resolve;
        _activeReject = reject;
        try {
            _worker.postMessage({
                type: 'compute',
                weights: state.weights,
                ghostPopScale: state.ghostPopScale,
                popOffX: state.populationGridOffset?.x || 0,
                popOffY: state.populationGridOffset?.y || 0,
                baseOffX: state.baselineGridOffset?.x || 0,
                baseOffY: state.baselineGridOffset?.y || 0
            });
        } catch (err) {
            _activeResolve = null; _activeReject = null;
            reject(err);
        }
    });
}

// ─────────────────────────────────────────────────────────────
// Public async compute
// ─────────────────────────────────────────────────────────────

export async function computeEffectiveGrids() {
    if (!populationGrid || !baselineGrid) return;

    if (_computing) {
        return new Promise((resolve, reject) => {
            _pendingCallers.push({ resolve, reject });
        });
    }

    if (_gridsSig === _computeSig()) return;

    await _ensureWorker();

    if (!_workerReady) {
        _computeEffectiveGridsSync();
        return;
    }

    _computing = true;
    try {
        let firstIteration = true;
        do {
            const callers = firstIteration ? [] : _pendingCallers.splice(0);
            firstIteration = false;

            const sig = _computeSig();
            if (_gridsSig !== sig) {
                await _requestWorkerCompute(sig);
            }
            callers.forEach(c => c.resolve());
        } while (_pendingCallers.length > 0);
    } catch (e) {
        const callers = _pendingCallers.splice(0);
        callers.forEach(c => c.reject(e));
        throw e;
    } finally {
        _computing = false;
    }
}

// ─────────────────────────────────────────────────────────────
// Accessors (unchanged)
// ─────────────────────────────────────────────────────────────

export function getEffectivePopulation(lat, lon) {
    if (!populationGrid || !effectivePopGrid) return null;
    const { meta } = populationGrid;
    const { north, south, west, east, width, height } = meta;

    const offX = state.populationGridOffset?.x || 0;
    const offY = state.populationGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;

    const yTop = getMercatorY(north);
    const yBottom = getMercatorY(south);
    const yDelta = yTop - yBottom;

    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));

    const yMax = getMercatorY(adjLat + latRad);
    const yMin = getMercatorY(adjLat - latRad);

    let minRow = Math.max(0, Math.floor((yTop - yMax) / yDelta * height));
    let maxRow = Math.min(height - 1, Math.ceil((yTop - yMin) / yDelta * height));
    let minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / (east - west) * width));
    let maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / (east - west) * width));

    let total = 0;
    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * ((north - south) / height);
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * ((east - west) / width);
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                total += effectivePopGrid[r * width + c];
            }
        }
    }
    return Math.floor(total);
}

export function getBaselineData(lat, lon) {
    if (!baselineGrid || !rawPoiGrid || !attractionPoiGrid) return null;
    const { meta } = baselineGrid;
    const { north, south, west, east, width, height } = meta;

    const offX = state.baselineGridOffset?.x || 0;
    const offY = state.baselineGridOffset?.y || 0;
    const adjLat = lat - offY;
    const adjLon = lon - offX;

    if (adjLat > north || adjLat < south || adjLon < west || adjLon > east) return null;

    const yTop = getMercatorY(north);
    const yBottom = getMercatorY(south);
    const yDelta = yTop - yBottom;

    const latRad = 400 / 111320;
    const lonRad = 400 / (111320 * Math.max(0.1, Math.cos(adjLat * Math.PI / 180)));

    const yMax = getMercatorY(adjLat + latRad);
    const yMin = getMercatorY(adjLat - latRad);

    let minRow = Math.max(0, Math.floor((yTop - yMax) / yDelta * height));
    let maxRow = Math.min(height - 1, Math.ceil((yTop - yMin) / yDelta * height));
    let minCol = Math.max(0, Math.floor(((adjLon - lonRad) - west) / (east - west) * width));
    let maxCol = Math.min(width - 1, Math.ceil(((adjLon + lonRad) - west) / (east - west) * width));

    const raw = { office: 0, retail: 0, factory: 0, health: 0, edu: 0, park: 0, culture: 0, transport: 0 };
    const attr = { office: 0, retail: 0, factory: 0, health: 0, edu: 0, park: 0, culture: 0, transport: 0 };
    let cellCount = 0;

    for (let r = minRow; r <= maxRow; r++) {
        const pLat = north - (r + 0.5) * ((north - south) / height);
        for (let c = minCol; c <= maxCol; c++) {
            const pLon = west + (c + 0.5) * ((east - west) / width);
            if (getDistance(adjLat, adjLon, pLat, pLon) * 1000 <= 400) {
                const idx = (r * width + c);
                for (let k = 0; k < 8; k++) {
                    raw[POI_CATEGORIES[k]] += Number(rawPoiGrid[idx * 8 + k] || 0);
                    attr[POI_CATEGORIES[k]] += Number(attractionPoiGrid[idx * 8 + k] || 0);
                }
                cellCount++;
            }
        }
    }

    if (cellCount === 0) return null;

    const effPop = getEffectivePopulation(lat, lon);
    const rawPop = getRawJSONPopulation(lat, lon);

    const result = {
        rawPopulation: rawPop !== null ? rawPop : 0,
        effectivePopulation: effPop !== null ? effPop : 0,
        residentialRatio: null
    };

    if (result.rawPopulation > 0) {
        result.residentialRatio = result.effectivePopulation / result.rawPopulation;
    } else {
        result.residentialRatio = 0;
    }

    for (const cat of POI_CATEGORIES) {
        result['pois_' + cat] = raw[cat];
        result['pois_attraction_' + cat] = attr[cat];
    }

    return result;
}