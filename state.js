// v2.3.11.1: added state.gridsVersion for overlay cache invalidation (BUG-3).
// Removed dead isAddMode reference in ui.js (not here — state never had the field).
export const POI_CATEGORIES = ['office', 'retail', 'factory', 'health', 'edu', 'park', 'culture', 'transport'];

// v1 = pre-2.3.5b. v2 = 8-category POI schema. v3 = activeGridLayer. v4 = Baseline effective population & POI grids.
// v5 = compressed workspace storage envelope (workspaceCodec.js). The inner persisted state shape is unchanged; hydration.js records the migration.
export const SCHEMA_VERSION = 5;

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
    activeGridLayer: 'none',
    populationGridOffset: { x: 0, y: 0 },
    baselineGridOffset: { x: 0, y: 0 },
    _previewGridOffset: null,
    _previewBaselineOffset: null,
    _alignTarget: 'pop',
    inventoryMode: false,
    interactionMode: 'default', // 'default' | 'addStop' | 'inspectGrid'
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
    _chunkCount: 0,  // stored chunk count of the loaded workspace (0 = single document)
    sliders: { b0: 1.5, b1: 1.0, b2: 1.3 },
    tripPenalty: { minKm: 0.4, fullKm: 1.0 },
    modelConstants: { speedKmH: 18.0, waitTimeMin: 1.5, gravityScale: 0.01 },
    weights: { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 },
    ghostPopScale: 200,
    modelVersion: 1,
    gridsVersion: 0,          // v2.3.11.1 — bumped by computeEffectiveGrids, read by drawActiveGridLayer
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
    period: 'daily',
    globalMirrors: [],
    localMirrors: []
};

// ─────────────────────────────────────────────────────────────
// POI field helpers.
// ─────────────────────────────────────────────────────────────

export function getAttractionMass(stop) {
    if (!stop) return 0;
    let total = 0;
    for (const cat of POI_CATEGORIES) {
        total += (stop['pois_attraction_' + cat] || 0);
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
        
        const va = source['pois_attraction_' + cat];
        dest['pois_attraction_' + cat] = (va !== undefined && va !== null) ? va : 0;
    }
}

export function zeroPoiFields(stop) {
    if (!stop) return;
    for (const cat of POI_CATEGORIES) {
        stop['pois_' + cat] = 0;
        stop['pois_attraction_' + cat] = 0;
    }
}

Object.defineProperty(state, 'isSavingLocally', {
    get() { return this.pendingFetches > 0 || this._isSavingDebounced; },
    configurable: true
});

window.state = state;