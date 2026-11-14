// workspacePayload.js — the serialized shape of a workspace.
//
// Extracted from firebase.js in v2.3.11.5 so both backends (cloud and the
// local dev backend) build identical payloads from one definition. This is
// the single source of truth for what a saved workspace contains: adding a
// field here adds it to every backend at once.
//
// Pure function of `state` — no Firebase, no DOM, no side effects.
import { state, SCHEMA_VERSION } from './state.js';

export function buildWorkspacePayload() {
    return {
        schemaVersion: SCHEMA_VERSION,
        workspaceName: (state.allMyWorkspaces.find(w => w.id === state.activeWorkspaceId) || {}).name || "Workspace",
        stopDatabase: state.stopDatabase,
        nextStopId: state.nextStopId,
        operators: state.operators,
        activeRouteName: state.activeRouteName,
        activeOperatorName: state.activeOperatorName,
        isWorkspaceLocked: state.isWorkspaceLocked,
        globalColorMode: state.globalColorMode,
        showCatchment: state.showCatchment,
        activeGridLayer: state.activeGridLayer,
        populationGridOffset: state.populationGridOffset,
        baselineGridOffset: state.baselineGridOffset,
        inventoryMode: state.inventoryMode,
        segmentCache: state.segmentCache,
        segmentOverrides: state.segmentOverrides || {},
        ownerId: state.currentWorkspaceOwnerId,
        weights: state.weights || { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 },
        ghostPopScale: state.ghostPopScale,
        sliders: state.sliders,
        tripPenalty: state.tripPenalty,
        modelConstants: state.modelConstants,
        placeNameOverrides: state.placeNameOverrides || {},
        allocationSensitivity: state.allocationSensitivity ?? 5,
        _migratedBeta0_2_3_1: state._migratedBeta0_2_3_1 || false
    };
}
