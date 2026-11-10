import { state } from './state.js';
import { initLayerGroups, drawAllRoutes, updateAllLayerVisibilities } from './map.js';
import { recalculateModel } from './math.js';

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { getFirestore, doc, setDoc, getDoc, getDocs, collection, query, where, updateDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyAU-yVukYVcHxFEqW_QDYKta_pAQ514J-k", authDomain: "ufa-transit-estimator.firebaseapp.com", projectId: "ufa-transit-estimator", storageBucket: "ufa-transit-estimator.firebasestorage.app", messagingSenderId: "927384310047", appId: "1:927384310047:web:ed259e7a8d86787194e02a"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

setPersistence(auth, browserLocalPersistence).catch((error) => { console.error(error); });

export function buildWorkspacePayload() {
    return {
        workspaceName: (state.allMyWorkspaces.find(w => w.id === state.activeWorkspaceId) || {}).name || "Workspace",
        stopDatabase: state.stopDatabase,
        nextStopId: state.nextStopId,
        operators: state.operators,
        activeRouteName: state.activeRouteName,
        activeOperatorName: state.activeOperatorName,
        isWorkspaceLocked: state.isWorkspaceLocked,
        globalColorMode: state.globalColorMode,
        showCatchment: state.showCatchment,
        showPopulationGrid: state.showPopulationGrid,
        populationGridOffset: state.populationGridOffset,
        inventoryMode: state.inventoryMode,
        segmentCache: state.segmentCache,
        ownerId: state.currentWorkspaceOwnerId,
        // Patch 2.1.4: weights come from state, not from DOM reads.
        weights: state.weights || { edu: 4, health: 3, retail: 2, food: 1, office: 3.5, massive: 10 },
        sliders: state.sliders,
        tripPenalty: state.tripPenalty,
        // v2.3.0: place display-name overrides (Network Demand).
        placeNameOverrides: state.placeNameOverrides || {}
    };
}

export async function saveState(force = false) {
    if (state.isViewingShared || !state.isFirebaseReady || !state.activeWorkspaceId) return;
    if (!force && !window.canEditWorkspace()) return;
    
    // Defense 1: Hydration Lock
    if (!state.isHydrated) {
        console.warn("Save blocked: Workspace is not hydrated yet.");
        return;
    }

    // Defense 2: Sanity Check
    if (!force && state._cloudStopCount > 0 && Object.keys(state.stopDatabase).length === 0) {
        console.warn("Sanity Check: Prevented saving an empty workspace over existing data.");
        alert("Safety check prevented overwriting the cloud with an empty workspace. If you truly want to delete everything, reload the page and do it again.");
        return;
    }

    // Defense 3 & 4: Local Backups
    const payload = buildWorkspacePayload();
    localStorage.setItem('backup_' + state.activeWorkspaceId, JSON.stringify(payload));

    state._isSavingDebounced = true;
    clearTimeout(window.saveTimeout);
    window.saveTimeout = setTimeout(async () => {
        try { 
            await setDoc(doc(db, "workspaces", state.activeWorkspaceId), { 
                data: JSON.stringify(payload), 
                ownerId: state.currentWorkspaceOwnerId, 
                editors: state.currentWorkspaceEditors 
            }); 
            state._cloudStopCount = Object.keys(state.stopDatabase).length;
        } catch (e) { 
            console.error(e); 
        } finally { 
            setTimeout(() => { state._isSavingDebounced = false; }, 2000); 
        }
    }, 1000);
}

// v2.3.0: hydration is now wrapped in try/catch. A parse or hydration failure
// leaves isHydrated = false (safety pillar: no half-hydrated writes), surfaces
// a banner, and keeps the listener alive. The half-hydrated in-memory state is
// never saved — the cloud doc remains the source of truth, and the user is
// prompted to Import Backup or contact the owner.
export function setupRealtimeListener() {
    if (state.activeUnsubscribe) state.activeUnsubscribe();
    state.activeUnsubscribe = onSnapshot(doc(db, "workspaces", state.activeWorkspaceId), (docSnap) => {
        if (state.isSavingLocally) return;
        if (!docSnap.exists()) return;
        try {
            state.isHydrated = false;

            const docData = docSnap.data(); state.currentWorkspaceOwnerId = docData.ownerId; state.currentWorkspaceEditors = docData.editors || [];
            const isOwner = docData.ownerId === state.currentUserId; const isEditor = state.currentWorkspaceEditors.includes(state.currentUserEmail);
            if (isOwner || isEditor) { state.isViewingShared = false; document.getElementById('userStatusBar').style.display = 'flex'; document.getElementById('inviteBtn').style.display = isOwner ? 'inline-block' : 'none'; }
            else { state.isViewingShared = true; document.getElementById('userStatusBar').style.display = 'none'; const banner = document.getElementById('shareStatusBanner'); banner.style.display = 'block'; banner.className = ''; banner.innerText = "👁️ Read-Only View"; }
            
            let parsed = JSON.parse(docData.data);

            // Defense 3: Local Backup Restore with Dismiss Flag
            if (!parsed.stopDatabase || Object.keys(parsed.stopDatabase).length === 0) {
                const ignoreFlag = localStorage.getItem('ignore_backup_' + state.activeWorkspaceId);
                if (!ignoreFlag) {
                    const localBackup = localStorage.getItem('backup_' + state.activeWorkspaceId);
                    if (localBackup) {
                        if (confirm("⚠️ The cloud workspace is empty, but a local backup was found. Restore it?\n\n(Click Cancel to ignore this backup permanently for this workspace.)")) {
                            parsed = JSON.parse(localBackup);
                            setTimeout(() => saveState(true), 500);
                        } else {
                            localStorage.setItem('ignore_backup_' + state.activeWorkspaceId, 'true');
                        }
                    }
                }
            }
            
            if (parsed.operators) { 
                for (let op in parsed.operators) { 
                    if (!parsed.operators[op].routes) parsed.operators[op].routes = {};
                    for (let rte in parsed.operators[op].routes) { 
                        const route = parsed.operators[op].routes[rte]; 
                        if (route.stopIds && Array.isArray(route.stopIds)) { 
                            route.stopRefs = route.stopIds.map(id => ({ id: typeof id === 'string' ? id : id.id, isEndStop: false })); 
                            delete route.stopIds; 
                        } 
                        else if (route.stopRefs && Array.isArray(route.stopRefs)) {
                            route.stopRefs = route.stopRefs.map(ref => {
                                if (typeof ref === 'string') return { id: ref, isEndStop: false };
                                return ref;
                            });
                        } else {
                            route.stopRefs = [];
                        }
                        delete route.locked;
                        delete route.actualRidership;
                        if (route.annualRidership === undefined) route.annualRidership = 0;
                    } 
                } 
            }
            
            state.stopDatabase = parsed.stopDatabase || {}; 
            state._cloudStopCount = Object.keys(state.stopDatabase).length;
            
            let hasCorruptedStops = false;
            for (let id in state.stopDatabase) {
                let s = state.stopDatabase[id];
                s.lat = parseFloat(s.lat);
                s.lon = parseFloat(s.lon);
                s.population = parseInt(s.population) || 0;
                s.pois = parseInt(s.pois) || 0;
                s.residentialRatio = s.residentialRatio !== undefined ? s.residentialRatio : null;
                s.dataVersion = 0;
                if (!s.stopType) s.stopType = "bus";
                if (!s.populationSource) s.populationSource = "estimate";
                if (s.populationSource === "estimate" && !s.populationSourceReason) s.populationSourceReason = "unknown";
                if (!s.poisSource) s.poisSource = "estimate";
                if (isNaN(s.lat) || isNaN(s.lon)) {
                    delete state.stopDatabase[id];
                    hasCorruptedStops = true;
                }
            }

            // Phase 2.1 migration: sweep legacy pathFromPrev into segmentCache
            state.segmentCache = parsed.segmentCache || {};
            let migratedPaths = false;
            for (let id in state.stopDatabase) {
                const s = state.stopDatabase[id];
                if (s.pathFromPrev && Array.isArray(s.pathFromPrev) && s.pathFromPrev.length > 0 && s.pathPrevFromId) {
                    const key = `${s.pathPrevFromId}||${id}`;
                    if (!state.segmentCache[key]) {
                        state.segmentCache[key] = s.pathFromPrev;
                        migratedPaths = true;
                    }
                }
                if (s.pathFromPrev !== undefined) { delete s.pathFromPrev; migratedPaths = true; }
                if (s.pathPrevFromId !== undefined) { delete s.pathPrevFromId; migratedPaths = true; }
            }
            if (migratedPaths) {
                console.log("Phase 2.1: migrated legacy path data into segmentCache.");
            }
            state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
            state.inventoryMode = parsed.inventoryMode || false;

            if (hasCorruptedStops || migratedPaths) {
                if (hasCorruptedStops) console.warn("Cleaned corrupted stops from memory. Saving to DB...");
                window.saveState();
            }

            state.nextStopId = parsed.nextStopId || 1;
            
            if (!parsed.operators || Object.keys(parsed.operators).length === 0) {
                if (Object.keys(state.stopDatabase).length > 0) {
                    const allStops = Object.keys(state.stopDatabase);
                    state.operators = {
                        "Recovered Operator": { visible: true, routes: { "Recovered Route": { stopRefs: allStops.map(id => ({ id, isEndStop: false })), visible: true, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", annualRidership: 0 } } }
                    };
                    state.activeRouteName = "Recovered Route";
                    state.activeOperatorName = "Recovered Operator";
                } else {
                    state.operators = { "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", annualRidership: 0 } } } };
                    state.activeRouteName = null;
                    state.activeOperatorName = null;
                }
            } else {
                state.operators = parsed.operators;
                state.activeRouteName = parsed.activeRouteName || null; 
                state.activeOperatorName = parsed.activeOperatorName || null;
                if (state.activeRouteName && !state.activeOperatorName) {
                    for (let op in state.operators) {
                        if (state.operators[op].routes[state.activeRouteName]) {
                            state.activeOperatorName = op;
                            break;
                        }
                    }
                }
            }
            
            state.isWorkspaceLocked = parsed.isWorkspaceLocked || false; 
            state.globalColorMode = parsed.globalColorMode || 'flow'; 
            state.showCatchment = parsed.showCatchment || false;
            state.showPopulationGrid = parsed.showPopulationGrid || false;
            state.populationGridOffset = parsed.populationGridOffset || { x: 0, y: 0 };
            
            if (parsed.sliders) { state.sliders = parsed.sliders; }
            if (parsed.tripPenalty) { state.tripPenalty = parsed.tripPenalty; }
            // Patch 2.1.4: weights → state.weights (DOM sync happens via stateUpdated)
            if (parsed.weights) {
                const wn = (v, d) => {
                    if (v === undefined || v === null || v === '') return d;
                    const n = parseFloat(v);
                    return isNaN(n) ? d : n;
                };
                state.weights = {
                    edu: wn(parsed.weights.edu, 4),
                    health: wn(parsed.weights.health, 3),
                    retail: wn(parsed.weights.retail, 2),
                    food: wn(parsed.weights.food, 1),
                    office: wn(parsed.weights.office, 3.5),
                    massive: wn(parsed.weights.massive, 10)
                };
            }

            // v2.3.0: place-name overrides are persisted as a plain object.
            state.placeNameOverrides = (parsed.placeNameOverrides && typeof parsed.placeNameOverrides === 'object')
                ? parsed.placeNameOverrides
                : {};
            // Invalidate place/rawOD caches lazily via signature — no explicit
            // reset needed; first computePlaces()/computeRawOD() read will
            // recompute since sig changed.

            state.routeODCache = {};

            if(document.getElementById('colorModeSelect')) document.getElementById('colorModeSelect').value = state.globalColorMode;
            if(document.getElementById('catchmentToggle')) document.getElementById('catchmentToggle').checked = state.showCatchment;
            if(document.getElementById('inventoryToggle')) document.getElementById('inventoryToggle').checked = state.inventoryMode;
            if(document.getElementById('populationGridToggle')) document.getElementById('populationGridToggle').checked = state.showPopulationGrid;
            
            // Hydration Lock released
            state.isHydrated = true;

            initLayerGroups(); window.updateUI(); updateAllLayerVisibilities();
            window.dispatchEvent(new Event('stateUpdated'));

            setTimeout(() => {
                if (state.activeRouteName && state.activeOperatorName) {
                    window.updateRoutePaths();
                }
            }, 500);
            // Patch 2.1.4: hydration triggers the cheap JSON-pop backfill only.
            // OSM retry is manual (button).
            setTimeout(() => {
                if (window.backfillPopulationFromJSON) window.backfillPopulationFromJSON();
            }, 150);
        } catch (e) {
            console.error("Hydration failed:", e);
            // isHydrated remains false — saves stay blocked, cloud data intact.
            // Reuse the population-error banner for visibility; its text is
            // overwritten for this failure mode. Page reload will restore the
            // default banner text.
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
            } catch (e) {
                console.warn("Recovery attempt failed for", cid, e);
            }
        }

        if (state.allMyWorkspaces.length === 0 && !workspaceUrlId) {
            const newId = 'ws_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
            const defaultOperators = { "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", annualRidership: 0 } } } };
            await setDoc(doc(db, "workspaces", newId), { ownerId: state.currentUserId, editors: [], data: JSON.stringify({ workspaceName: "My First Workspace", operators: defaultOperators, stopDatabase: {}, segmentCache: {}, inventoryMode: false }) });
            state.allMyWorkspaces.push({ id: newId, name: "My First Workspace", role: 'owner' });
        }

        if (workspaceUrlId && !state.allMyWorkspaces.find(w => w.id === workspaceUrlId)) {
            state.allMyWorkspaces.push({ id: workspaceUrlId, name: "Shared Workspace", role: 'viewer' });
        }

        select.innerHTML = ""; 
        state.allMyWorkspaces.forEach(ws => { const opt = document.createElement('option'); opt.value = ws.id; opt.innerText = ws.name; select.appendChild(opt); });

        if (workspaceUrlId) {
            state.activeWorkspaceId = workspaceUrlId;
            state.isViewingShared = false;
        }
        else if (localStorage.getItem('myWorkspaceId') && state.allMyWorkspaces.find(w => w.id === localStorage.getItem('myWorkspaceId'))) { 
            state.activeWorkspaceId = localStorage.getItem('myWorkspaceId'); 
            state.isViewingShared = false; 
        }
        else if (state.allMyWorkspaces.length > 0) { 
            state.activeWorkspaceId = state.allMyWorkspaces[0].id; 
            state.isViewingShared = false; 
        }

        select.value = state.activeWorkspaceId; 
        localStorage.setItem('myWorkspaceId', state.activeWorkspaceId);
        setupRealtimeListener();
    } catch (e) { console.error(e); select.innerHTML = "<option value=''>Error</option>"; }
}