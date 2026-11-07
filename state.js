export const state = {
    currentUserId: null,
    currentUserEmail: null,
    isViewingShared: false,
    activeWorkspaceId: null,
    stopDatabase: {}, 
    nextStopId: 1,
    operators: {
        "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, locked: false, creator: "", category: "current", color: "#0d6efd", actualRidership: 0 } } }
    },
    activeRouteName: null,
    activeOperatorName: null,
    isWorkspaceLocked: false,
    globalColorMode: 'flow',
    showCatchment: false,
    isAddMode: false, 
    routeLayerGroups: {},  
    allMyWorkspaces: [],
    currentWorkspaceOwnerId: null,
    currentWorkspaceEditors: [],
    activeUnsubscribe: null, 
    isSavingLocally: false,
    isFirebaseReady: false,
    sliders: { b0: 1.5, b1: 1.0, b2: 1.3 } // Centralized slider state
};