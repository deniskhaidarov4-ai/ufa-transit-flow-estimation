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
    _previewGridOffset: null,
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
    weights: { edu: 4, health: 3, retail: 2, food: 1, office: 3.5, massive: 10 },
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
    // v2.3.2 — UI optimization signatures
    _manageStopsSig: null,
    _legToggleSig: null,
    _expandedSegments: new Set(),
    // v2.3.2 — Drawing Mode
    drawingMode: false,
    drawingSegmentKey: null,
    drawingVertices: [],
    // v2.3.2.5 — Path Selection Modal
    _pendingStopAdd: null
};

Object.defineProperty(state, 'isSavingLocally', {
    get() { return this.pendingFetches > 0 || this._isSavingDebounced; },
    configurable: true
});

window.state = state;