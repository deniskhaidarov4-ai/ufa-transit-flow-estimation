import { state, SCHEMA_VERSION } from './state.js';
import { saveState, db, buildWorkspacePayload, migrateStopDatabase } from './firebase.js';
import { syncSlidersToDOM } from './ui.js';
import { map, updateAllLayerVisibilities, drawAllRoutes } from './map.js';
import { computeEffectiveGrids } from './baseline.js';
import { doc, getDoc, setDoc, deleteDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

function generateId() {
    return 'ws_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
}

function blankWorkspacePayload(name, currentUserEmail) {
    return {
        schemaVersion: SCHEMA_VERSION,
        workspaceName: name,
        operators: {
            "Default Operator": {
                visible: true,
                routes: { "Route 1": { stopRefs: [], visible: true, creator: currentUserEmail || "", category: "current", color: "#0d6efd", annualRidership: 0 } }
            }
        },
        stopDatabase: {},
        segmentCache: {},
        segmentOverrides: {},
        inventoryMode: false,
        activeGridLayer: 'none',
        populationGridOffset: { x: 0, y: 0 },
        baselineGridOffset: { x: 0, y: 0 },
        nextStopId: 1,
        activeRouteName: null,
        activeOperatorName: null,
        isWorkspaceLocked: false,
        globalColorMode: 'flow',
        showCatchment: false,
        sliders: { b0: 1.5, b1: 1.0, b2: 1.3 },
        tripPenalty: { minKm: 0.4, fullKm: 1.0 },
        modelConstants: { speedKmH: 18.0, waitTimeMin: 1.5, gravityScale: 0.01 },
        weights: { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 },
        ghostPopScale: 200,
        placeNameOverrides: {},
        allocationSensitivity: 5,
        _migratedBeta0_2_3_1: false
    };
}

async function createBlankWorkspaceInDb(name) {
    const newId = generateId();
    await setDoc(doc(db, "workspaces", newId), {
        ownerId: state.currentUserId,
        editors: [],
        data: JSON.stringify(blankWorkspacePayload(name, state.currentUserEmail))
    });
    return newId;
}

window.forkWorkspace = async function() {
    if (!state.currentUserId) return alert("Please log in first.");
    if (!state.isFirebaseReady || !state.activeWorkspaceId) return alert("Workspace not loaded.");
    const sourceName = state.allMyWorkspaces.find(w => w.id === state.activeWorkspaceId)?.name || "Workspace";
    const userInput = prompt("Name for the forked workspace:", sourceName + " (Copy)");
    if (userInput === null) return;
    const newName = userInput.trim();
    if (!newName) return alert("Name cannot be empty.");
    try {
        const payload = buildWorkspacePayload();
        payload.workspaceName = newName;
        const newId = generateId();
        await setDoc(doc(db, "workspaces", newId), { ownerId: state.currentUserId, editors: [], data: JSON.stringify(payload) });
        localStorage.setItem('myWorkspaceId', newId);
        window.location.href = `${window.location.pathname}?workspace=${newId}`;
    } catch(e) { console.error(e); alert("Fork failed: " + e.message); }
};

window.createEmptyWorkspace = async function() {
    if (!state.currentUserId) return alert("Please log in first.");
    if (!state.isFirebaseReady) return alert("Not ready.");
    const userInput = prompt("Name for the new workspace:", "Untitled Workspace");
    if (userInput === null) return;
    const newName = userInput.trim();
    if (!newName) return alert("Name cannot be empty.");
    try {
        const newId = await createBlankWorkspaceInDb(newName);
        localStorage.setItem('myWorkspaceId', newId);
        window.location.href = `${window.location.pathname}?workspace=${newId}`;
    } catch(e) { console.error(e); alert("Creation failed: " + e.message); }
};

window.deleteWorkspace = async function() {
    if (!state.isFirebaseReady || !state.activeWorkspaceId) return alert("Workspace not loaded.");
    const current = state.allMyWorkspaces.find(w => w.id === state.activeWorkspaceId);
    if (!current) return alert("Workspace not found.");
    if (current.role !== 'owner') return alert("Only the workspace owner can delete it.");
    if (!confirm(`Delete workspace "${current.name}"? This cannot be undone.`)) return;
    const deletedId = state.activeWorkspaceId;
    try {
        await deleteDoc(doc(db, "workspaces", deletedId));
        localStorage.removeItem('backup_' + deletedId);
    } catch(e) { console.error(e); return alert("Delete failed: " + e.message); }
    state.allMyWorkspaces = state.allMyWorkspaces.filter(w => w.id !== deletedId);
    if (state.allMyWorkspaces.length > 0) {
        const next = state.allMyWorkspaces[0];
        localStorage.setItem('myWorkspaceId', next.id);
        window.location.href = `${window.location.pathname}?workspace=${next.id}`;
    } else {
        try {
            const newId = await createBlankWorkspaceInDb("New Workspace");
            localStorage.setItem('myWorkspaceId', newId);
            window.location.href = `${window.location.pathname}?workspace=${newId}`;
        } catch(e) { console.error(e); alert("Deleted, but could not create a fresh workspace: " + e.message); }
    }
};

window.renameWorkspace = function() {
    if (state.isViewingShared) return alert("Read-only view.");
    if (!state.isFirebaseReady || !state.activeWorkspaceId) return alert("Workspace not loaded.");
    const current = state.allMyWorkspaces.find(w => w.id === state.activeWorkspaceId);
    const currentName = current?.name || "Workspace";
    const userInput = prompt("Rename workspace:", currentName);
    if (userInput === null) return;
    const newName = userInput.trim();
    if (!newName || newName === currentName) return;
    if (current) current.name = newName;
    const select = document.getElementById('workspaceSelect');
    if (select) { const opt = Array.from(select.options).find(o => o.value === state.activeWorkspaceId); if (opt) opt.innerText = newName; }
    saveState(true);
};

window.toggleAdvancedInput = function() {
    const block = document.getElementById('advancedInputBlock');
    if (block) block.style.display = block.style.display === 'block' ? 'none' : 'block';
};

window.loadWorkspaceById = async function() {
    if (!state.isFirebaseReady) return alert("Not ready.");
    const input = document.getElementById('workspaceIdInput');
    if (!input) return;
    const id = input.value.trim();
    if (!id) return alert("Paste a workspace ID first.");
    try {
        const docRef = doc(db, "workspaces", id);
        const docSnap = await getDoc(docRef);
        if (!docSnap.exists()) return alert("Workspace not found.");
        localStorage.setItem('myWorkspaceId', id);
        window.location.href = `${window.location.pathname}?workspace=${id}`;
    } catch(e) { console.error(e); alert("Load failed: " + e.message); }
};

window.copyShareLink = async function() {
    if (!state.activeWorkspaceId) return alert("No active workspace.");
    const url = `${window.location.origin}${window.location.pathname}?workspace=${state.activeWorkspaceId}`;
    try {
        await navigator.clipboard.writeText(url);
        const btn = document.getElementById('shareBtn');
        if (btn) { const orig = btn.innerText; btn.innerText = "✅ Copied"; setTimeout(() => { btn.innerText = orig; }, 1500); }
    } catch(e) { prompt("Copy this link:", url); }
};

window.exportWorkspace = function() {
    if (!state.activeWorkspaceId) return;
    const payload = buildWorkspacePayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workspace_${payload.workspaceName.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
};

window.importWorkspace = function(e) {
    const file = e.target.files[0];
    if (!file) return;

    // v2.3.11.1 (A5): guard against imports on read-only or locked workspaces.
    // Without this, editors of a locked workspace could bypass the lock via
    // saveState(force=true), and viewers could overwrite their in-memory
    // state only to find the save rejected.
    if (state.isViewingShared) { alert("Read-only view. Import is disabled."); e.target.value = ''; return; }
    if (state.isWorkspaceLocked) { alert("Workspace is locked. Unlock it first."); e.target.value = ''; return; }

    const reader = new FileReader();
    reader.onload = async (event) => {
        try {
            const parsed = JSON.parse(event.target.result);
            if (!parsed.stopDatabase || !parsed.operators) throw new Error("Invalid workspace JSON format.");
            if (!confirm("This will overwrite your current workspace with the file data. Proceed?")) return;

            const incomingSchema = parsed.schemaVersion || 1;
            if (incomingSchema > SCHEMA_VERSION) {
                console.warn(`Import: file schema v${incomingSchema} is newer than this app (v${SCHEMA_VERSION}). Loading anyway — some features may not work.`);
            }

            const rawStops = (parsed.stopDatabase && typeof parsed.stopDatabase === 'object') ? parsed.stopDatabase : {};
            const migrationResult = migrateStopDatabase(rawStops);
            state.stopDatabase = rawStops;
            if (migrationResult.corrupted > 0) {
                console.warn(`Import: removed ${migrationResult.corrupted} corrupted stop(s).`);
            }
            if (migrationResult.migrated > 0) {
                console.log(`Import: migrated ${migrationResult.migrated} stop(s) to 8-category schema (poisSource='migrated').`);
            }

            // v2.3.11.1 (import cleanup): drop stale route layer groups and any
            // leftover map state from the previous workspace. Without this,
            // routes that existed only in the old workspace keep their old
            // polylines on the map because drawAllRoutes only clears layers
            // for keys that still exist in state.operators.
            for (const key in state.routeLayerGroups) {
                const group = state.routeLayerGroups[key];
                if (group && map.hasLayer(group)) map.removeLayer(group);
                if (group) try { group.clearLayers(); } catch (_) {}
            }
            state.routeLayerGroups = {};
            try { map.closePopup(); } catch (_) {}
            state._pendingStopAdd = null;
            const psm = document.getElementById('pathSelectionModal');
            if (psm) psm.classList.remove('show');

            state.operators = parsed.operators;
            state.nextStopId = parsed.nextStopId || 1;
            state.segmentCache = parsed.segmentCache || {};
            state.segmentOverrides = parsed.segmentOverrides || {};
            state.sliders = parsed.sliders || { b0: 1.5, b1: 1.0, b2: 1.3 };
            state.tripPenalty = parsed.tripPenalty || { minKm: 0.4, fullKm: 1.0 };
            state.modelConstants = parsed.modelConstants || { speedKmH: 18.0, waitTimeMin: 1.5, gravityScale: 0.01 };
            state.populationGridOffset = parsed.populationGridOffset || { x: 0, y: 0 };
            state.baselineGridOffset = parsed.baselineGridOffset || { x: 0, y: 0 };
            
            state.isWorkspaceLocked = !!parsed.isWorkspaceLocked;
            state.globalColorMode = parsed.globalColorMode || 'flow';
            state.showCatchment = !!parsed.showCatchment;
            state.inventoryMode = !!parsed.inventoryMode;
            state.activeGridLayer = parsed.activeGridLayer || 'none';
            
            // v2.3.11.1 (A3): reset active route/operator to null if the
            // imported payload has no active route — otherwise the previous
            // workspace's active route persists and subsequent render calls
            // dereference a non-existent route.
            state.activeRouteName = parsed.activeRouteName || null;
            state.activeOperatorName = parsed.activeOperatorName || null;
            // If only one of the pair is set, try to reconcile (matches hydration.js behavior)
            if (state.activeRouteName && !state.activeOperatorName) {
                for (const op in state.operators) {
                    if (state.operators[op]?.routes?.[state.activeRouteName]) { state.activeOperatorName = op; break; }
                }
            }
            
            state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
            state.allocatedCache = { sig: null, perRoute: {}, summary: null };
            state.placeCache = { result: null, sig: null };
            state.rawODCache = { result: null, sig: null };
            state.matrixView = 'allocated';
            state._legFilterRouteKey = null;
            state._manageStopsSig = null;
            state._legToggleSig = null;
            state._expandedSegments = new Set();
            state.isHydrated = true;
            // v2.3.11.1 (BUG-7): keep the cloud-stop count in sync so the
            // "empty local vs non-empty cloud" safety prompt doesn't misfire
            // (or fail to fire) on the next save.
            state._cloudStopCount = Object.keys(state.stopDatabase).length;

            state.placeNameOverrides = (parsed.placeNameOverrides && typeof parsed.placeNameOverrides === 'object') ? parsed.placeNameOverrides : {};
            state.allocationSensitivity = typeof parsed.allocationSensitivity === 'number' ? parsed.allocationSensitivity : 5;
            state._migratedBeta0_2_3_1 = !!parsed._migratedBeta0_2_3_1;
            state.ghostPopScale = typeof parsed.ghostPopScale === 'number' ? parsed.ghostPopScale : 200;
            
            if (parsed.weights) {
                const wn = (v, d) => {
                    if (v === undefined || v === null || v === '') return d;
                    const n = parseFloat(v);
                    return isNaN(n) ? d : n;
                };
                state.weights = {
                    office: wn(parsed.weights.office, 3.5), 
                    retail: wn(parsed.weights.retail, 2.0), 
                    factory: wn(parsed.weights.factory, 2.0),
                    health: wn(parsed.weights.health, 3.0), 
                    edu: wn(parsed.weights.edu, 4.0), 
                    park: wn(parsed.weights.park, 1.0),
                    culture: wn(parsed.weights.culture, 2.0), 
                    transport: wn(parsed.weights.transport, 5.0)
                };
            }

            // v2.3.11.1: recompute effective grids with the imported weights /
            // ghostPopScale / offsets. Without this, the attraction grids still
            // reflect the previous workspace's parameters, so the inspector
            // and any subsequent backfill would read stale values.
            try { computeEffectiveGrids(); } catch (err) { console.warn("Post-import computeEffectiveGrids failed:", err); }

            saveState(true);
            window.updateUI();
            updateAllLayerVisibilities();
            syncSlidersToDOM();
            if (window.updateVoronoiPendingUI) window.updateVoronoiPendingUI();
            let anyPending = false;
            for (const id in state.stopDatabase) {
                const s = state.stopDatabase[id];
                if (s && !s.isWaypoint && s.exclusivePopulation === undefined) { anyPending = true; break; }
            }
            if (anyPending && window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
            alert("Workspace imported successfully.");
        } catch (err) { console.error(err); alert("Failed to import: " + err.message); }
    };
    reader.readAsText(file);
    e.target.value = ''; 
};

document.getElementById('exportWorkspaceBtn')?.addEventListener('click', window.exportWorkspace);
document.getElementById('importWorkspaceBtn')?.addEventListener('click', () => document.getElementById('importFileInput').click());
document.getElementById('importFileInput')?.addEventListener('change', window.importWorkspace);

document.getElementById('currentWorkspaceIdDisplay')?.addEventListener('click', async function() {
    if (!state.activeWorkspaceId) return;
    try {
        await navigator.clipboard.writeText(state.activeWorkspaceId);
        const hint = document.getElementById('wsIdCopyHint');
        if (hint) { hint.style.display = 'inline'; setTimeout(() => { hint.style.display = 'none'; }, 1200); }
    } catch(e) { }
});