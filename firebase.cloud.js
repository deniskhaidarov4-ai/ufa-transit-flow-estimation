import { state, SCHEMA_VERSION, POI_CATEGORIES, zeroPoiFields } from './state.js';
import { USE_LOCAL_BACKEND } from './backendHost.js';
import { initLayerGroups, updateAllLayerVisibilities } from './map.js';
import { applyHydratedWorkspace, migrateStopDatabase, runBeta0MigrationIfNeeded } from './hydration.js';
import { computeEffectiveGrids } from './baseline.js';

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, setDoc, getDoc, getDocs, collection, query, where, updateDoc, onSnapshot, deleteDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// v2.3.11.5: config moved to firebaseProject.js and selected by hostname, so a
// dev host talks to the dev project and only the production host talks to prod.
import { selectedFirebaseConfig, selectedProjectName } from './firebaseProject.js';
const firebaseConfig = selectedFirebaseConfig();
if (!USE_LOCAL_BACKEND) {
    console.log(`[firebase] project selected: ${selectedProjectName()} (${firebaseConfig.projectId})`);
}

// v2.3.11.5 dev seam. When the local backend is selected we must NOT
// initialize Firebase at all — no connection, no writes, nothing. The rule
// comes from backendHost.js so this can never drift from firebase.js's
// choice of backend.
// Expose the choice for diagnostics: it must never be ambiguous which project a
// session is writing to.
window.__firebaseInfo = {
    backend: USE_LOCAL_BACKEND ? 'local' : 'cloud',
    project: USE_LOCAL_BACKEND ? null : selectedProjectName(),
    projectId: USE_LOCAL_BACKEND ? null : firebaseConfig.projectId
};

const app = USE_LOCAL_BACKEND ? null : initializeApp(firebaseConfig);
export const auth = USE_LOCAL_BACKEND ? null : getAuth(app);
export const db = USE_LOCAL_BACKEND ? null : getFirestore(app);

if (!USE_LOCAL_BACKEND) {
    setPersistence(auth, browserLocalPersistence).catch((error) => { console.error(error); });
}

export { migrateStopDatabase };

// v2.3.11.1.4 (C6) — generation guard for async post-hydration work.
// A second snapshot firing while the first is computing invalidates the
// first's pending UI updates.
let _hydrationGeneration = 0;

export async function fetchGlobalConfig() {
    try {
        const docSnap = await getDoc(doc(db, "config", "global"));
        if (docSnap.exists()) {
            const data = docSnap.data();
            if (data.overpassMirrors && Array.isArray(data.overpassMirrors)) {
                state.globalMirrors = data.overpassMirrors;
            }
        }
    } catch (e) {
        console.warn("Could not fetch global mirrors from Firebase:", e);
    }
}

export async function saveGlobalConfigToDb(mirrors) {
    try {
        await setDoc(doc(db, "config", "global"), { overpassMirrors: mirrors });
        return true;
    } catch (e) {
        console.error("Failed to save global config:", e);
        return false;
    }
}

// v2.3.11.5: payload shape moved to workspacePayload.js so the local dev
// backend builds byte-identical payloads. Imported (not just re-exported)
// because saveState() below calls it — `export ... from` would not bind
// a local name here.
import { buildWorkspacePayload } from './workspacePayload.js';
export { buildWorkspacePayload };

export async function saveState(force = false) {
    if (state.isViewingShared || !state.isFirebaseReady || !state.activeWorkspaceId) return;
    if (!force && !window.canEditWorkspace()) return;
    if (!state.isHydrated) { console.warn("Save blocked: Workspace is not hydrated yet."); return; }
    if (!force && state._cloudStopCount > 0 && Object.keys(state.stopDatabase).length === 0) {
        const proceed = confirm(
            "Safety check: The cloud workspace has stops, but your local workspace is empty.\n\n" +
            "Overwrite the cloud with an empty workspace?\n\n" +
            "(Click Cancel to skip this save. Nothing is deleted.)"
        );
        if (!proceed) return;
    }

    const payloadStr = JSON.stringify(buildWorkspacePayload());
    localStorage.setItem('backup_' + state.activeWorkspaceId, payloadStr);

    state._isSavingDebounced = true;
    clearTimeout(window.saveTimeout);
    window.saveTimeout = setTimeout(async () => {
        try { 
            await setDoc(doc(db, "workspaces", state.activeWorkspaceId), { 
                data: payloadStr,
                ownerId: state.currentWorkspaceOwnerId, 
                editors: state.currentWorkspaceEditors 
            }); 
            state._cloudStopCount = Object.keys(state.stopDatabase).length;
        } catch (e) { console.error(e); }
        finally { setTimeout(() => { state._isSavingDebounced = false; }, 2000); }
    }, 1000);
}

export function setupRealtimeListener() {
    if (state.activeUnsubscribe) state.activeUnsubscribe();
    state.activeUnsubscribe = onSnapshot(doc(db, "workspaces", state.activeWorkspaceId), (docSnap) => {
        if (state.isSavingLocally) return;
        if (!docSnap.exists()) return;
        try {
            state.isHydrated = false;

            const docData = docSnap.data(); 
            state.currentWorkspaceOwnerId = docData.ownerId; 
            state.currentWorkspaceEditors = docData.editors || [];
            const isOwner = docData.ownerId === state.currentUserId; 
            const isEditor = state.currentWorkspaceEditors.includes(state.currentUserEmail);
            if (isOwner || isEditor) { 
                state.isViewingShared = false; 
                document.getElementById('userStatusBar').style.display = 'flex'; 
                document.getElementById('inviteBtn').style.display = isOwner ? 'inline-block' : 'none'; 
            }
            else { 
                state.isViewingShared = true; 
                document.getElementById('userStatusBar').style.display = 'none'; 
                const banner = document.getElementById('shareStatusBanner'); 
                banner.style.display = 'block'; banner.className = ''; banner.innerText = "👁️ Read-Only View"; 
            }
            
            let parsed = JSON.parse(docData.data);

            const incomingSchema = parsed.schemaVersion || 1;
            if (incomingSchema > SCHEMA_VERSION) {
                console.warn(`Workspace schema v${incomingSchema} is newer than this app (v${SCHEMA_VERSION}). Loading anyway — some features may not work.`);
            }

            if (!parsed.stopDatabase || Object.keys(parsed.stopDatabase).length === 0) {
                const ignoreFlag = localStorage.getItem('ignore_backup_' + state.activeWorkspaceId);
                if (!ignoreFlag) {
                    const localBackup = localStorage.getItem('backup_' + state.activeWorkspaceId);
                    if (localBackup) {
                        // v2.3.11.5: only offer a restore when the backup actually holds
                        // stops. A zero-stop workspace is legitimate (just created, not
                        // imported yet) and every save writes a backup, so an
                        // unconditional prompt fired on every reload of an empty one.
                        let backupStopCount = 0;
                        try { backupStopCount = Object.keys(JSON.parse(localBackup).stopDatabase || {}).length; }
                        catch (e) { backupStopCount = 0; }
                        if (backupStopCount > 0) {
                            if (confirm("⚠️ The cloud workspace is empty, but a local backup was found. Restore it?\n\n(Click Cancel to ignore this backup permanently for this workspace.)")) {
                                parsed = JSON.parse(localBackup);
                                setTimeout(() => saveState(true), 500);
                            } else {
                                localStorage.setItem('ignore_backup_' + state.activeWorkspaceId, 'true');
                            }
                        }
                    }
                }
            }

            const result = applyHydratedWorkspace(parsed);
            // applyHydratedWorkspace set isHydrated = true; grids are still
            // stale until the async compute finishes, so re-block here.
            state.isHydrated = false;

            const myGen = ++_hydrationGeneration;
            (async () => {
                try {
                    try { await computeEffectiveGrids(); } catch (e) { console.warn("Post-hydration computeEffectiveGrids failed:", e); }
                    if (myGen !== _hydrationGeneration) return;

                    if (result.hasCorruptedStops || result.migratedPaths || result.migratedCount > 0) {
                        if (result.hasCorruptedStops) console.warn(`Cleaned corrupted stops from memory. Saving to DB...`);
                        if (result.migratedCount > 0) console.log(`Migrated ${result.migratedCount} stop(s) to 8-category schema. Saving to DB...`);
                        saveState();
                    }

                    initLayerGroups(); 
                    window.updateUI(); 
                    updateAllLayerVisibilities();
                    window.dispatchEvent(new Event('stateUpdated'));

                    setTimeout(() => {
                        if (state.activeRouteName && state.activeOperatorName) window.updateRoutePaths?.();
                    }, 500);
                    setTimeout(() => {
                        window.backfillPopulationFromJSON?.();
                    }, 150);
                    setTimeout(() => { runBeta0MigrationIfNeeded(); }, 1500);

                    setTimeout(() => {
                        let anyPending = false;
                        for (const id in state.stopDatabase) {
                            const s = state.stopDatabase[id];
                            if (s && !s.isWaypoint && s.exclusivePopulation === undefined) { anyPending = true; break; }
                        }
                        if (anyPending && window.scheduleVoronoiRecompute) {
                            window.scheduleVoronoiRecompute();
                        } else if (window.updateVoronoiPendingUI) {
                            window.updateVoronoiPendingUI();
                        }
                    }, 2000);
                } finally {
                    if (myGen === _hydrationGeneration) state.isHydrated = true;
                }
            })();
        } catch (e) {
            console.error("Hydration failed:", e);
            state.isHydrated = true;
            const banner = document.getElementById('populationErrorBanner');
            if (banner) {
                banner.innerText = "⚠️ Workspace data could not be parsed. Use Import Backup to restore from local JSON, or contact the workspace owner.";
                banner.style.display = 'block';
            }
        }
    }, (error) => { console.error("Listener error:", error); });
}

export function initAuth() {
    document.getElementById('loginBtn').addEventListener('click', async () => {
        const email = document.getElementById('authEmail').value; const pass = document.getElementById('authPassword').value; const status = document.getElementById('authStatus');
        status.style.color = "#6c757d"; status.innerText = "Logging in...";
        try { await signInWithEmailAndPassword(auth, email, pass); } catch (e) { status.style.color = "#dc3545"; status.innerText = "Error: " + e.message; }
    });
    document.getElementById('logoutBtn').addEventListener('click', async () => { await signOut(auth); window.location.href = window.location.pathname; });
    
    onAuthStateChanged(auth, (user) => {
        if (user) {
            document.getElementById('authModal').classList.remove('show'); document.getElementById('userStatusBar').style.display = 'flex';
            state.currentUserId = user.uid; state.currentUserEmail = user.email; state.isFirebaseReady = true;
            window.loadWorkspaceList();
        } else {
            document.getElementById('authModal').classList.add('show'); document.getElementById('userStatusBar').style.display = 'none';
            state.currentUserId = null;
        }
    });
}

export async function loadWorkspaceList() {
    if (!state.currentUserId) return; 
    const select = document.getElementById('workspaceSelect'); 
    if (!select) return; 
    select.innerHTML = "<option value=''>Loading...</option>";
    try {
        const qOwn = query(collection(db, "workspaces"), where("ownerId", "==", state.currentUserId));
        const snapOwn = await getDocs(qOwn);
        const qEditor = query(collection(db, "workspaces"), where("editors", "array-contains", state.currentUserEmail));
        const snapEditor = await getDocs(qEditor);
        
        state.allMyWorkspaces = [];
        snapOwn.forEach(doc => { const data = doc.data(); let wsName = "Untitled"; try { const parsed = JSON.parse(data.data); if (parsed.workspaceName) wsName = parsed.workspaceName; } catch(e) {} state.allMyWorkspaces.push({ id: doc.id, name: wsName, role: 'owner' }); });
        snapEditor.forEach(doc => { const data = doc.data(); let wsName = "Untitled"; try { const parsed = JSON.parse(data.data); if (parsed.workspaceName) wsName = parsed.workspaceName; } catch(e) {} if (!state.allMyWorkspaces.find(w => w.id === doc.id)) state.allMyWorkspaces.push({ id: doc.id, name: wsName + " (Shared)", role: 'editor' }); });

        const urlParams = new URLSearchParams(window.location.search); 
        const workspaceUrlId = urlParams.get('workspace');

        const knownIds = new Set(state.allMyWorkspaces.map(w => w.id));
        const recoveryCandidates = [localStorage.getItem('myWorkspaceId'), workspaceUrlId].filter(Boolean);
        for (const cid of recoveryCandidates) {
            if (knownIds.has(cid)) continue;
            try {
                const snap = await getDoc(doc(db, "workspaces", cid));
                if (!snap.exists()) continue;
                const d = snap.data();
                if (d.ownerId) continue;
                await updateDoc(doc(db, "workspaces", cid), { ownerId: state.currentUserId });
                let wsName = "Recovered Workspace";
                try { const parsed = JSON.parse(d.data); if (parsed.workspaceName) wsName = parsed.workspaceName + " (Recovered)"; } catch(e) {}
                state.allMyWorkspaces.push({ id: cid, name: wsName, role: 'owner' });
                knownIds.add(cid);
                console.log("Recovered orphaned workspace:", cid);
            } catch (e) { console.warn("Recovery attempt failed for", cid, e); }
        }

        if (state.allMyWorkspaces.length === 0 && !workspaceUrlId) {
            const newId = 'ws_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
            const defaultOperators = { "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", annualRidership: 0 } } } };
            await setDoc(doc(db, "workspaces", newId), { ownerId: state.currentUserId, editors: [], data: JSON.stringify({ schemaVersion: SCHEMA_VERSION, workspaceName: "My First Workspace", operators: defaultOperators, stopDatabase: {}, segmentCache: {}, inventoryMode: false }) });
            state.allMyWorkspaces.push({ id: newId, name: "My First Workspace", role: 'owner' });
        }

        if (workspaceUrlId && !state.allMyWorkspaces.find(w => w.id === workspaceUrlId)) {
            state.allMyWorkspaces.push({ id: workspaceUrlId, name: "Shared Workspace", role: 'viewer' });
        }

        select.innerHTML = ""; 
        state.allMyWorkspaces.forEach(ws => { const opt = document.createElement('option'); opt.value = ws.id; opt.innerText = ws.name; select.appendChild(opt); });

        if (workspaceUrlId) { state.activeWorkspaceId = workspaceUrlId; state.isViewingShared = false; }
        else if (localStorage.getItem('myWorkspaceId') && state.allMyWorkspaces.find(w => w.id === localStorage.getItem('myWorkspaceId'))) { state.activeWorkspaceId = localStorage.getItem('myWorkspaceId'); state.isViewingShared = false; }
        else if (state.allMyWorkspaces.length > 0) { state.activeWorkspaceId = state.allMyWorkspaces[0].id; state.isViewingShared = false; }

        select.value = state.activeWorkspaceId; 
        localStorage.setItem('myWorkspaceId', state.activeWorkspaceId);
        setupRealtimeListener();
    } catch (e) { console.error(e); select.innerHTML = "<option value=''>Error</option>"; }
}

// ─────────────────────────────────────────────────────────────────
// Workspace document helpers (v2.3.11.5 dev seam).
//
// workspace.js used to call doc()/getDoc()/setDoc()/deleteDoc() itself,
// importing the SDK straight from gstatic. That let it reach around this
// module, which made a local backend impossible and meant the cloud
// boundary was nominal rather than real. These wrappers restore it.
// ─────────────────────────────────────────────────────────────────
export function getWorkspaceDoc(id) {
    return getDoc(doc(db, "workspaces", id));
}

export function setWorkspaceDoc(id, data) {
    return setDoc(doc(db, "workspaces", id), data);
}

export function deleteWorkspaceDoc(id) {
    return deleteDoc(doc(db, "workspaces", id));
}