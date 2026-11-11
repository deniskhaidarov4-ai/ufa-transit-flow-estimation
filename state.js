// v2.3.5b: POI categories are now a single named constant. All 8-term
// expressions across the codebase should iterate this list, not spell out
// the fields by hand. Adding a 9th category is a one-line change.
export const POI_CATEGORIES = ['office', 'retail', 'factory', 'health', 'edu', 'park', 'culture', 'transport'];

// v2.3.5b: workspace schema version. Bump when the persisted shape changes
// in a way that requires distinguishing old workspaces from new ones.
// v1 = pre-2.3.5b (no field). v2 = 8-category POI schema (current).
// v2.4.0 will introduce v3 when period data lands.
export const SCHEMA_VERSION = 2;

export const state = {
    currentUserId: null,
    currentUserEmail: null,
    isViewingShared: false,
    activeWorkspaceId: null,
    stopDatabase: {}, 
    nextStopId: 1,
    operators: {
        "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, creator: "", category: "current", color: "#0d6efd", annualRidership: 0 } } }
    },
    activeRouteName: null,
    activeOperatorName: null,
    isWorkspaceLocked: false,
    globalColorMode: 'flow',
    showCatchment: false,
    showPopulationGrid: false,
    showBaselineGrid: false,
    populationGridOffset: { x: 0, y: 0 },
    baselineGridOffset: { x: 0, y: 0 },
    _previewGridOffset: null,
    _previewBaselineOffset: null,
    _alignTarget: 'pop',
    inventoryMode: false,
    isAddMode: false, 
    routeLayerGroups: {},  
    allMyWorkspaces: [],
    currentWorkspaceOwnerId: null,
    currentWorkspaceEditors: [],
    activeUnsubscribe: null, 
    _isSavingDebounced: false,
    pendingFetches: 0,
    isFirebaseReady: false,
    isHydrated: false,
    _cloudStopCount: 0,
    sliders: { b0: 1.5, b1: 1.0, b2: 1.3 },
    tripPenalty: { minKm: 0.4, fullKm: 1.0 },
    modelConstants: { speedKmH: 18.0, waitTimeMin: 1.5, gravityScale: 0.01 },
    weights: { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 },
    modelVersion: 1,
    routeODCache: {},
    segmentCache: {},
    segmentOverrides: {},
    segmentCacheVersion: 0,
    placeNameOverrides: {},
    placeCache: { result: null, sig: null },
    rawODCache: { result: null, sig: null },
    allocationSensitivity: 5,
    allocatedCache: { sig: null, perRoute: {}, summary: null },
    matrixView: 'allocated',
    _migratedBeta0_2_3_1: false,
    _manageStopsSig: null,
    _legToggleSig: null,
    _expandedSegments: new Set(),
    drawingMode: false,
    drawingSegmentKey: null,
    drawingVertices: [],
    _pendingStopAdd: null,
    // v2.4.0 reservation: period will become 'AM' | 'PM' | 'midday' | 'evening'
    // and will be included in modelParamsFingerprint automatically.
    period: 'daily',
    // v2.3.4 Network Settings
    globalMirrors: [],
    localMirrors: []
};

// ─────────────────────────────────────────────────────────────
// POI field helpers. All read/write of the 8 category fields goes
// through these so that schema drift (the exact bug class that broke
// in v2.3.5's toggleStopType) cannot silently recur.
// ─────────────────────────────────────────────────────────────

export function stopPoiMass(stop, weights) {
    if (!stop) return 0;
    const w = weights || state.weights || {};
    let total = 0;
    for (const cat of POI_CATEGORIES) {
        total += (stop['pois_' + cat] || 0) * (w[cat] || 0);
    }
    return total;
}

export function stopPoiCount(stop) {
    if (!stop) return 0;
    let n = 0;
    for (const cat of POI_CATEGORIES) {
        n += (stop['pois_' + cat] || 0);
    }
    return n;
}

export function copyPoiFields(dest, source) {
    if (!dest || !source) return;
    for (const cat of POI_CATEGORIES) {
        const v = source['pois_' + cat];
        dest['pois_' + cat] = (v !== undefined && v !== null) ? v : 0;
    }
}

export function zeroPoiFields(stop) {
    if (!stop) return;
    for (const cat of POI_CATEGORIES) {
        stop['pois_' + cat] = 0;
    }
}

Object.defineProperty(state, 'isSavingLocally', {
    get() { return this.pendingFetches > 0 || this._isSavingDebounced; },
    configurable: true
});

window.state = state;