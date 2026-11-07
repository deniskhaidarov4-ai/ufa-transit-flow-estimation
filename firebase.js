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

export async function saveState() {
    if (state.isViewingShared || !state.isFirebaseReady || !state.activeWorkspaceId || !window.canEditActiveRoute()) return;
    state.isSavingLocally = true; clearTimeout(window.saveTimeout);
    window.saveTimeout = setTimeout(async () => {
        const dataToSave = {
            workspaceName: (state.allMyWorkspaces.find(w => w.id === state.activeWorkspaceId) || {}).name || "Workspace",
            stopDatabase: state.stopDatabase, nextStopId: state.nextStopId, operators: state.operators, activeRouteName: state.activeRouteName, activeOperatorName: state.activeOperatorName, isWorkspaceLocked: state.isWorkspaceLocked, globalColorMode: state.globalColorMode, showCatchment: state.showCatchment, ownerId: state.currentWorkspaceOwnerId,
            weights: { edu: document.getElementById('w_edu')?.value || 4, health: document.getElementById('w_health')?.value || 3, retail: document.getElementById('w_retail')?.value || 2, food: document.getElementById('w_food')?.value || 1, office: document.getElementById('w_office')?.value || 3.5 },
            sliders: { b0: document.getElementById('b0')?.value || 1.5, b1: document.getElementById('b1')?.value || 1.0, b2: document.getElementById('b2')?.value || 1.3 }
        };
        try { await setDoc(doc(db, "workspaces", state.activeWorkspaceId), { data: JSON.stringify(dataToSave), ownerId: state.currentWorkspaceOwnerId, editors: state.currentWorkspaceEditors }); } catch (e) { console.error(e); } finally { setTimeout(() => { state.isSavingLocally = false; }, 1500); }
    }, 1000);
}

export function setupRealtimeListener() {
    if (state.activeUnsubscribe) state.activeUnsubscribe();
    state.activeUnsubscribe = onSnapshot(doc(db, "workspaces", state.activeWorkspaceId), (docSnap) => {
        if (state.isSavingLocally) return;
        if (docSnap.exists()) {
            const docData = docSnap.data(); state.currentWorkspaceOwnerId = docData.ownerId; state.currentWorkspaceEditors = docData.editors || [];
            const isOwner = docData.ownerId === state.currentUserId; const isEditor = state.currentWorkspaceEditors.includes(state.currentUserEmail);
            if (isOwner || isEditor) { state.isViewingShared = false; document.getElementById('userStatusBar').style.display = 'flex'; document.getElementById('inviteBtn').style.display = isOwner ? 'inline-block' : 'none'; }
            else { state.isViewingShared = true; document.getElementById('userStatusBar').style.display = 'none'; const banner = document.getElementById('shareStatusBanner'); banner.style.display = 'block'; banner.className = ''; banner.innerText = "👁️ Read-Only View"; }
            
            const parsed = JSON.parse(docData.data);
            
            if (parsed.operators) { 
                for (let op in parsed.operators) { 
                    for (let rte in parsed.operators[op].routes) { 
                        const route = parsed.operators[op].routes[rte]; 
                        if (route.stopIds && !route.stopRefs) { 
                            route.stopRefs = route.stopIds.map(id => ({ id, isEndStop: false })); 
                            delete route.stopIds; 
                        } 
                    } 
                } 
            }
            
            // SANITIZE DATA: Remove stops with missing/invalid coordinates
            state.stopDatabase = parsed.stopDatabase || {}; 
            for (let id in state.stopDatabase) {
                let s = state.stopDatabase[id];
                s.lat = parseFloat(s.lat);
                s.lon = parseFloat(s.lon);
                if (isNaN(s.lat) || isNaN(s.lon)) {
                    console.warn("Removing stop with invalid coordinates:", id, s);
                    delete state.stopDatabase[id];
                    // Also remove from any routes
                    if (parsed.operators) {
                        for (let op in parsed.operators) {
                            for (let rte in parsed.operators[op].routes) {
                                if (parsed.operators[op].routes[rte].stopRefs) {
                                    parsed.operators[op].routes[rte].stopRefs = parsed.operators[op].routes[rte].stopRefs.filter(r => r.id !== id);
                                }
                            }
                        }
                    }
                } else {
                    s.population = parseInt(s.population) || 0;
                    s.pois = parseInt(s.pois) || 0;
                }
            }

            state.nextStopId = parsed.nextStopId || 1;
            
            if (!parsed.operators || Object.keys(parsed.operators).length === 0) {
                if (Object.keys(state.stopDatabase).length > 0) {
                    const allStops = Object.keys(state.stopDatabase);
                    state.operators = {
                        "Recovered Operator": { visible: true, routes: { "Recovered Route": { stopRefs: allStops.map(id => ({ id, isEndStop: false })), visible: true, locked: false, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", actualRidership: 0 } } }
                    };
                    state.activeRouteName = "Recovered Route";
                    state.activeOperatorName = "Recovered Operator";
                } else {
                    state.operators = { "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, locked: false, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", actualRidership: 0 } } } };
                    state.activeRouteName = null;
                    state.activeOperatorName = null;
                }
            } else {
                state.operators = parsed.operators;
                for (let op in state.operators) {
                    if (!state.operators[op].routes) state.operators[op].routes = {};
                    if (state.operators[op].visible === undefined) state.operators[op].visible = true;
                }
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
            
            state.isWorkspaceLocked = parsed.isWorkspaceLocked || false; state.globalColorMode = parsed.globalColorMode || 'flow'; state.showCatchment = parsed.showCatchment || false;
            
            if(document.getElementById('colorModeSelect')) document.getElementById('colorModeSelect').value = state.globalColorMode;
            if(document.getElementById('catchmentToggle')) document.getElementById('catchmentToggle').checked = state.showCatchment;
            
            if (parsed.weights) { if(document.getElementById('w_edu')) document.getElementById('w_edu').value = parsed.weights.edu; }
            if (parsed.sliders) {
                if(document.getElementById('b0')) document.getElementById('b0').value = parsed.sliders.b0;
                if(document.getElementById('b1')) document.getElementById('b1').value = parsed.sliders.b1;
                if(document.getElementById('b2')) document.getElementById('b2').value = parsed.sliders.b2;
                if(document.getElementById('v0')) document.getElementById('v0').innerText = parseFloat(parsed.sliders.b0).toFixed(1);
                if(document.getElementById('v1')) document.getElementById('v1').innerText = parseFloat(parsed.sliders.b1).toFixed(2);
                if(document.getElementById('v2')) document.getElementById('v2').innerText = parseFloat(parsed.sliders.b2).toFixed(2);
            }
            
            initLayerGroups(); window.updateUI(); window.populateGlobalCalibration(); updateAllLayerVisibilities();
            window.dispatchEvent(new Event('stateUpdated'));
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
    if (!state.currentUserId) return; const select = document.getElementById('workspaceSelect'); if (!select) return; select.innerHTML = "<option value=''>Loading...</option>";
    try {
        const qOwn = query(collection(db, "workspaces"), where("ownerId", "==", state.currentUserId));
        const snapOwn = await getDocs(qOwn);
        const qEditor = query(collection(db, "workspaces"), where("editors", "array-contains", state.currentUserEmail));
        const snapEditor = await getDocs(qEditor);
        
        state.allMyWorkspaces = [];
        snapOwn.forEach(doc => { const data = doc.data(); let wsName = "Untitled"; try { const parsed = JSON.parse(data.data); if (parsed.workspaceName) wsName = parsed.workspaceName; } catch(e) {} state.allMyWorkspaces.push({ id: doc.id, name: wsName, role: 'owner' }); });
        snapEditor.forEach(doc => { const data = doc.data(); let wsName = "Untitled"; try { const parsed = JSON.parse(data.data); if (parsed.workspaceName) wsName = parsed.workspaceName; } catch(e) {} if (!state.allMyWorkspaces.find(w => w.id === doc.id)) state.allMyWorkspaces.push({ id: doc.id, name: wsName + " (Shared)", role: 'editor' }); });

        if (state.allMyWorkspaces.length === 0) {
            const newId = 'ws_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
            const defaultOperators = { "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, locked: false, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", actualRidership: 0 } } } };
            await setDoc(doc(db, "workspaces", newId), { ownerId: state.currentUserId, editors: [], data: JSON.stringify({ workspaceName: "My First Workspace", operators: defaultOperators, stopDatabase: {} }) });
            state.allMyWorkspaces.push({ id: newId, name: "My First Workspace", role: 'owner' });
        }

        select.innerHTML = ""; state.allMyWorkspaces.forEach(ws => { const opt = document.createElement('option'); opt.value = ws.id; opt.innerText = ws.name; select.appendChild(opt); });

        const urlParams = new URLSearchParams(window.location.search); const workspaceUrlId = urlParams.get('workspace');
        if (workspaceUrlId && state.allMyWorkspaces.find(w => w.id === workspaceUrlId)) { state.activeWorkspaceId = workspaceUrlId; state.isViewingShared = false; }
        else if (localStorage.getItem('myWorkspaceId') && state.allMyWorkspaces.find(w => w.id === localStorage.getItem('myWorkspaceId'))) { state.activeWorkspaceId = localStorage.getItem('myWorkspaceId'); state.isViewingShared = false; }
        else { state.activeWorkspaceId = state.allMyWorkspaces[0].id; state.isViewingShared = false; }

        select.value = state.activeWorkspaceId; localStorage.setItem('myWorkspaceId', state.activeWorkspaceId);
        setupRealtimeListener();
    } catch (e) { console.error(e); select.innerHTML = "<option value=''>Error</option>"; }
}