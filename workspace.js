import { state } from './state.js';
import { saveState, db, buildWorkspacePayload } from './firebase.js';
import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";

function generateId() {
    return 'ws_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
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
        await setDoc(doc(db, "workspaces", newId), {
            ownerId: state.currentUserId,
            editors: [],
            data: JSON.stringify(payload)
        });
        localStorage.setItem('myWorkspaceId', newId);
        window.location.href = `${window.location.pathname}?workspace=${newId}`;
    } catch(e) {
        console.error(e);
        alert("Fork failed: " + e.message);
    }
};

window.createEmptyWorkspace = async function() {
    if (!state.currentUserId) return alert("Please log in first.");
    if (!state.isFirebaseReady) return alert("Not ready.");
    
    const userInput = prompt("Name for the new workspace:", "Untitled Workspace");
    if (userInput === null) return;
    const newName = userInput.trim();
    if (!newName) return alert("Name cannot be empty.");
    
    try {
        const newId = generateId();
        const emptyOperators = {
            "Default Operator": {
                visible: true,
                routes: {
                    "Route 1": {
                        stopRefs: [],
                        visible: true,
                        creator: state.currentUserEmail || "",
                        category: "current",
                        color: "#0d6efd",
                        annualRidership: 0
                    }
                }
            }
        };
        await setDoc(doc(db, "workspaces", newId), {
            ownerId: state.currentUserId,
            editors: [],
            data: JSON.stringify({
                workspaceName: newName,
                operators: emptyOperators,
                stopDatabase: {},
                nextStopId: 1,
                activeRouteName: null,
                activeOperatorName: null,
                isWorkspaceLocked: false,
                globalColorMode: 'flow',
                showCatchment: false,
                sliders: { b0: 1.5, b1: 1.0, b2: 1.3 },
                tripPenalty: { minKm: 0.4, fullKm: 1.0 },
                weights: { edu: 4, health: 3, retail: 2, food: 1, office: 3.5 }
            })
        });
        localStorage.setItem('myWorkspaceId', newId);
        window.location.href = `${window.location.pathname}?workspace=${newId}`;
    } catch(e) {
        console.error(e);
        alert("Creation failed: " + e.message);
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
    if (select) {
        const opt = Array.from(select.options).find(o => o.value === state.activeWorkspaceId);
        if (opt) opt.innerText = newName;
    }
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
    } catch(e) {
        console.error(e);
        alert("Load failed: " + e.message);
    }
};

window.copyShareLink = async function() {
    if (!state.activeWorkspaceId) return alert("No active workspace.");
    const url = `${window.location.origin}${window.location.pathname}?workspace=${state.activeWorkspaceId}`;
    try {
        await navigator.clipboard.writeText(url);
        const btn = document.getElementById('shareBtn');
        if (btn) {
            const orig = btn.innerText;
            btn.innerText = "✅ Copied";
            setTimeout(() => { btn.innerText = orig; }, 1500);
        }
    } catch(e) {
        prompt("Copy this link:", url);
    }
};