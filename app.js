import { initializeApp } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { getFirestore, doc, setDoc, getDoc, getDocs, collection, query, where, updateDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";

// --- FIREBASE INITIALIZATION ---
const firebaseConfig = {
    apiKey: "AIzaSyAU-yVukYVcHxFEqW_QDYKta_pAQ514J-k",
    authDomain: "ufa-transit-estimator.firebaseapp.com",
    projectId: "ufa-transit-estimator",
    storageBucket: "ufa-transit-estimator.firebasestorage.app",
    messagingSenderId: "927384310047",
    appId: "1:927384310047:web:ed259e7a8d86787194e02a"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

setPersistence(auth, browserLocalPersistence).catch((error) => {
    console.error("Auth persistence error:", error);
});

window.firebaseAuth = auth;
window.firebaseDb = db;
window.firebaseDoc = doc;
window.firebaseSetDoc = setDoc;
window.firebaseGetDoc = getDoc;
window.firebaseGetDocs = getDocs;
window.firebaseCollection = collection;
window.firebaseQuery = query;
window.firebaseWhere = where;
window.firebaseUpdateDoc = updateDoc;
window.firebaseOnSnapshot = onSnapshot;

// --- AUTHENTICATION LOGIC ---
document.getElementById('loginBtn').addEventListener('click', async () => {
    const email = document.getElementById('authEmail').value;
    const pass = document.getElementById('authPassword').value;
    const status = document.getElementById('authStatus');
    
    status.style.color = "#6c757d";
    status.innerText = "Logging in...";
    
    try {
        await signInWithEmailAndPassword(auth, email, pass);
    } catch (e) {
        status.style.color = "#dc3545";
        status.innerText = "Error: " + e.message;
    }
});

document.getElementById('logoutBtn').addEventListener('click', async () => {
    await signOut(auth);
    window.location.href = window.location.pathname;
});

onAuthStateChanged(auth, (user) => {
    if (user) {
        document.getElementById('authModal').classList.remove('show');
        document.getElementById('userStatusBar').style.display = 'flex';
        window.currentUserId = user.uid;
        window.currentUserEmail = user.email;
        window.dispatchEvent(new Event('firebaseReady'));
    } else {
        document.getElementById('authModal').classList.add('show');
        document.getElementById('userStatusBar').style.display = 'none';
        window.currentUserId = null;
    }
});

// --- MAIN APP LOGIC ---
const PROJECT_OWNER_EMAIL = "deniskhaidarov4@gmail.com"; 
const urlParams = new URLSearchParams(window.location.search);
const workspaceUrlId = urlParams.get('workspace');
let isViewingShared = false;
let activeWorkspaceId = null;

const map = L.map('map').setView([54.735, 55.958], 12);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap contributors'
}).addTo(map);

let stopDatabase = {}; 
let nextStopId = 1;

let operators = {
    "Default Operator": {
        visible: true,
        routes: {
            "Route 1": { stopRefs: [], visible: true, locked: false, creator: "", category: "current", color: "#0d6efd", actualRidership: 0 }
        }
    }
};

let activeRouteName = null;
let activeOperatorName = null;
let isWorkspaceLocked = false;
let globalColorMode = 'flow';
let showCatchment = false;
let isAddMode = false; 

let routeLayerGroups = {};  
let globalMarkerLayer = L.layerGroup().addTo(map); 
let catchmentLayer = L.layerGroup().addTo(map);

let isFirebaseReady = false;
let saveTimeout = null;
let allMyWorkspaces = [];
let currentWorkspaceOwnerId = null;
let currentWorkspaceEditors = [];

// Real-time sync state
let activeUnsubscribe = null; 
let isSavingLocally = false;  

const waypointIcon = L.divIcon({
    className: 'custom-waypoint',
    html: '<div class="custom-waypoint-icon"></div>',
    iconSize: [12, 12],
    iconAnchor: [6, 6]
});

// --- UI TOGGLES ---
function toggleSection(sectionId) {
    const el = document.getElementById(sectionId);
    const icon = document.getElementById(sectionId.replace('Section', 'Icon'));
    if (el.classList.contains('collapsed')) {
        el.classList.remove('collapsed');
        icon.innerText = "▼";
    } else {
        el.classList.add('collapsed');
        icon.innerText = "▶";
    }
}

function toggleColorMode(mode) {
    globalColorMode = mode;
    drawAllRoutes();
    saveState();
}

function toggleCatchment(isChecked) {
    showCatchment = isChecked;
    drawAllRoutes();
    saveState();
}

// --- DRAGGABLE MODAL LOGIC ---
function makeDraggable(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    const header = modal.querySelector('.drag-handle');
    if (!header) return;

    let isDragging = false, startX, startY, startLeft, startTop;

    header.onmousedown = (e) => {
        isDragging = true;
        startX = e.clientX;
        startY = e.clientY;
        
        // Get current position
        const rect = modal.getBoundingClientRect();
        startLeft = rect.left;
        startTop = rect.top;
        
        // Remove the transform centering so we can move it freely
        modal.style.transform = 'none';
        modal.style.left = startLeft + 'px';
        modal.style.top = startTop + 'px';
        
        document.onmouseup = () => { isDragging = false; document.onmouseup = null; document.onmousemove = null; };
        document.onmousemove = (e) => {
            if (!isDragging) return;
            e.preventDefault();
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            modal.style.left = (startLeft + dx) + 'px';
            modal.style.top = (startTop + dy) + 'px';
        };
    };
}

// Initialize dragging for new modals
makeDraggable('calibrationModalContent');
makeDraggable('globalCalibrationModalContent');

// Open/Close Modals
document.getElementById('openCalibrationBtn').addEventListener('click', () => {
    // Sync sliders
    document.getElementById('modal_b0').value = document.getElementById('b0').value;
    document.getElementById('modal_b1').value = document.getElementById('b1').value;
    document.getElementById('modal_b2').value = document.getElementById('b2').value;
    document.getElementById('modal_v0').innerText = document.getElementById('v0').innerText;
    document.getElementById('modal_v1').innerText = document.getElementById('v1').innerText;
    document.getElementById('modal_v2').innerText = document.getElementById('v2').innerText;
    
    document.getElementById('calibrationModal').classList.add('show');
});
document.getElementById('closeCalibrationBtn').addEventListener('click', () => {
    document.getElementById('calibrationModal').classList.remove('show');
});

document.getElementById('openGlobalCalibrationBtn').addEventListener('click', () => {
    populateGlobalCalibration();
    document.getElementById('globalCalibrationModal').classList.add('show');
});
document.getElementById('closeGlobalCalibrationBtn').addEventListener('click', () => {
    document.getElementById('globalCalibrationModal').classList.remove('show');
});

// Link Modal Sliders to Hidden Main Sliders
['b0', 'b1', 'b2'].forEach(id => {
    document.getElementById('modal_' + id).addEventListener('input', (e) => {
        const val = e.target.value;
        document.getElementById(id).value = val; // Update main hidden slider
        document.getElementById('modal_v' + id.slice(1)).innerText = parseFloat(val).toFixed(id === 'b0' ? 1 : 2);
        document.getElementById('v' + id.slice(1)).innerText = parseFloat(val).toFixed(id === 'b0' ? 1 : 2);
        
        drawAllRoutes();
        recalculateModel();
        saveState();
    });
});

// --- INVITE EDITOR ---
document.getElementById('inviteBtn').addEventListener('click', async () => {
    if (!activeWorkspaceId) return;
    if (currentWorkspaceOwnerId !== window.currentUserId) {
        alert("Only the workspace owner can invite editors.");
        return;
    }
    const email = prompt("Enter the email address of the colleague you want to invite as an editor:");
    if (!email || !email.includes('@')) return;

    try {
        const docRef = window.firebaseDoc(window.firebaseDb, "workspaces", activeWorkspaceId);
        const currentEditors = currentWorkspaceEditors || [];
        if (!currentEditors.includes(email)) {
            currentEditors.push(email);
        }
        await window.firebaseUpdateDoc(docRef, { editors: currentEditors });
        alert(`Invited ${email}. They must log into the app with this email to gain edit access.`);
        currentWorkspaceEditors = currentEditors;
    } catch (e) {
        alert("Error sending invite: " + e.message);
    }
});

// --- SHARE BUTTON LOGIC ---
document.getElementById('shareBtn').addEventListener('click', () => {
    if (!activeWorkspaceId) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?workspace=${activeWorkspaceId}`;
    navigator.clipboard.writeText(shareUrl).then(() => {
        alert("Workspace link copied!\n\nAnyone with this link can view this workspace (Read-Only).\n\nTo allow editing, use the 👥 Invite button.");
    }).catch(err => {
        alert("Failed to copy link: " + err);
    });
});

// --- WORKSPACE MANAGEMENT ---
async function loadWorkspaceList() {
    if (!window.currentUserId) return;
    
    const select = document.getElementById('workspaceSelect');
    select.innerHTML = "<option value=''>Loading...</option>";
    
    try {
        const qOwn = window.firebaseQuery(window.firebaseCollection(window.firebaseDb, "workspaces"), window.firebaseWhere("ownerId", "==", window.currentUserId));
        const snapOwn = await window.firebaseGetDocs(qOwn);
        
        const qEditor = window.firebaseQuery(window.firebaseCollection(window.firebaseDb, "workspaces"), window.firebaseWhere("editors", "array-contains", window.currentUserEmail));
        const snapEditor = await window.firebaseGetDocs(qEditor);
        
        allMyWorkspaces = [];
        
        snapOwn.forEach(doc => {
            const data = doc.data();
            let wsName = "Untitled Workspace";
            try {
                const parsed = JSON.parse(data.data);
                if (parsed.workspaceName) wsName = parsed.workspaceName;
            } catch(e) {}
            allMyWorkspaces.push({ id: doc.id, name: wsName, role: 'owner' });
        });
        
        snapEditor.forEach(doc => {
            const data = doc.data();
            let wsName = "Untitled Workspace";
            try {
                const parsed = JSON.parse(data.data);
                if (parsed.workspaceName) wsName = parsed.workspaceName;
            } catch(e) {}
            if (!allMyWorkspaces.find(w => w.id === doc.id)) {
                allMyWorkspaces.push({ id: doc.id, name: wsName + " (Shared)", role: 'editor' });
            }
        });

        if (allMyWorkspaces.length === 0) {
            const newId = 'ws_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
            await window.firebaseSetDoc(window.firebaseDoc(window.firebaseDb, "workspaces", newId), { 
                ownerId: window.currentUserId,
                editors: [],
                data: JSON.stringify({ workspaceName: "My First Workspace", operators: {}, stopDatabase: {} })
            });
            allMyWorkspaces.push({ id: newId, name: "My First Workspace", role: 'owner' });
        }

        select.innerHTML = "";
        allMyWorkspaces.forEach(ws => {
            const opt = document.createElement('option');
            opt.value = ws.id;
            opt.innerText = ws.name;
            select.appendChild(opt);
        });

        if (workspaceUrlId && allMyWorkspaces.find(w => w.id === workspaceUrlId)) {
            activeWorkspaceId = workspaceUrlId;
            isViewingShared = false;
        } else if (localStorage.getItem('myWorkspaceId') && allMyWorkspaces.find(w => w.id === localStorage.getItem('myWorkspaceId'))) {
            activeWorkspaceId = localStorage.getItem('myWorkspaceId');
            isViewingShared = false;
        } else {
            activeWorkspaceId = allMyWorkspaces[0].id;
            isViewingShared = false;
        }

        select.value = activeWorkspaceId;
        localStorage.setItem('myWorkspaceId', activeWorkspaceId);
        
        await setupRealtimeListener();

    } catch (e) {
        console.error("Error loading workspace list:", e);
        select.innerHTML = "<option value=''>Error loading</option>";
    }
}

document.getElementById('workspaceSelect').addEventListener('change', (e) => {
    const selectedId = e.target.value;
    if (!selectedId) return;
    localStorage.setItem('myWorkspaceId', selectedId);
    window.location.href = `${window.location.pathname}?workspace=${selectedId}`;
});

document.getElementById('newWorkspaceBtn').addEventListener('click', async () => {
    if (!window.currentUserId) return;
    const name = prompt("Enter a name for your new workspace:", "New Scenario");
    if (!name) return;

    const newId = 'ws_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
    try {
        await window.firebaseSetDoc(window.firebaseDoc(window.firebaseDb, "workspaces", newId), { 
            ownerId: window.currentUserId,
            editors: [],
            data: JSON.stringify({ workspaceName: name, operators: {}, stopDatabase: {} })
        });
        localStorage.setItem('myWorkspaceId', newId);
        window.location.href = `${window.location.pathname}?workspace=${newId}`;
    } catch (e) {
        alert("Error creating workspace: " + e.message);
    }
});

document.getElementById('renameWorkspaceBtn').addEventListener('click', async () => {
    if (!activeWorkspaceId) return;
    if (currentWorkspaceOwnerId !== window.currentUserId) {
        alert("Only the workspace owner can rename it.");
        return;
    }
    const currentWs = allMyWorkspaces.find(w => w.id === activeWorkspaceId);
    const currentName = currentWs ? currentWs.name : "Workspace";
    const newName = prompt("Rename this workspace:", currentName);
    if (!newName || newName === currentName) return;

    try {
        const docRef = window.firebaseDoc(window.firebaseDb, "workspaces", activeWorkspaceId);
        const docSnap = await window.firebaseGetDoc(docRef);
        if (docSnap.exists()) {
            const state = JSON.parse(docSnap.data().data);
            state.workspaceName = newName;
            await window.firebaseSetDoc(docRef, { data: JSON.stringify(state), ownerId: window.currentUserId, editors: currentWorkspaceEditors });
            
            currentWs.name = newName;
            document.getElementById('workspaceSelect').selectedOptions[0].innerText = newName;
            alert("Workspace renamed!");
        }
    } catch (e) {
        alert("Error renaming workspace: " + e.message);
    }
});

document.getElementById('loadWorkspaceBtn').addEventListener('click', () => {
    const inputId = document.getElementById('workspaceIdInput').value.trim();
    if (!inputId) { alert("Please paste a Workspace ID."); return; }
    localStorage.setItem('myWorkspaceId', inputId);
    window.location.href = `${window.location.pathname}?workspace=${inputId}`;
});

document.getElementById('toggleAdvancedBtn').addEventListener('click', () => {
    const el = document.getElementById('advancedInputBlock');
    el.style.display = el.style.display === 'block' ? 'none' : 'block';
});

function toggleAddMode() {
    if (!activeRouteName) {
        alert("Please select a route first before adding stops.");
        return;
    }
    if (!canEditActiveRoute()) {
        alert("This route is locked or you are in read-only mode.");
        return;
    }
    isAddMode = !isAddMode;
    const btn = document.getElementById('addStopToggle');
    if (isAddMode) {
        btn.classList.add('active');
        btn.innerText = "👆 Add Stop / Waypoint Mode: ON (Click Map)";
        map.getContainer().style.cursor = 'crosshair';
    } else {
        btn.classList.remove('active');
        btn.innerText = "👆 Add Stop / Waypoint Mode: OFF";
        map.getContainer().style.cursor = '';
    }
}

document.getElementById('addStopToggle').addEventListener('click', toggleAddMode);

// --- MATRIX MODAL ---
function openMatrixModal() {
    if (!activeRouteName) return;
    const routeRefs = operators[activeOperatorName].routes[activeRouteName].stopRefs;
    const segments = getValidSegments(routeRefs);
    
    if (segments.length === 0) {
        alert("Not enough stops to generate a matrix.");
        return;
    }

    const b0 = parseFloat(document.getElementById('b0').value);
    const b1 = parseFloat(document.getElementById('b1').value);
    const b2 = parseFloat(document.getElementById('b2').value);

    const stops = [];
    segments.forEach(seg => {
        if (!stops.find(s => s.id === seg.startId)) stops.push({ id: seg.startId, name: stopDatabase[seg.startId].name });
        if (!stops.find(s => s.id === seg.endId)) stops.push({ id: seg.endId, name: stopDatabase[seg.endId].name });
    });

    let html = `<table class="matrix-table"><thead><tr><th>Origin \\ Dest</th>`;
    stops.forEach(s => html += `<th>${s.name}</th>`);
    html += `</tr></thead><tbody>`;

    for (let i = 0; i < segments.length; i++) {
        const originId = segments[i].startId;
        const o = stopDatabase[originId];
        
        let maxJ = i;
        for (let k = i; k < segments.length; k++) {
            maxJ = k;
            if (segments[k].isEndStop) break;
        }

        html += `<tr><td>${o.name}</td>`;
        
        for (let j = 0; j < stops.length; j++) {
            const destId = stops[j].id;
            let flow = 0;
            
            const destSegIdx = segments.findIndex(seg => seg.endId === destId);
            
            if (destSegIdx >= i && destSegIdx <= maxJ) {
                const d = stopDatabase[destId];
                let time = 0;
                for (let k = i; k <= destSegIdx; k++) time += (segments[k].dist / 18.0) * 60.0 + 1.5;
                const massFactor = Math.pow(o.population * d.pois, b1);
                flow = Math.max(0, Math.floor((massFactor / Math.pow(time, b2)) * b0 * 0.01));
            }
            
            if (flow > 0) {
                html += `<td class="matrix-cell-val">${flow}</td>`;
            } else {
                html += `<td class="matrix-cell-zero">-</td>`;
            }
        }
        html += `</tr>`;
    }
    
    html += `</tbody></table>`;
    document.getElementById('matrixContainer').innerHTML = html;
    document.getElementById('matrixModal').classList.add('show');
}

function closeMatrixModal() {
    document.getElementById('matrixModal').classList.remove('show');
}

document.getElementById('openMatrixBtn').addEventListener('click', openMatrixModal);
document.getElementById('closeMatrixModalBtn').addEventListener('click', closeMatrixModal);

// --- ROUTE SETTINGS MODAL ---
function openRouteSettings(op, rte) {
    if (isViewingShared) return;
    if (window.currentUserEmail !== PROJECT_OWNER_EMAIL && operators[op].routes[rte].creator !== window.currentUserEmail) {
        alert("Only the creator or Owner can edit settings.");
        return;
    }
    const route = operators[op].routes[rte];
    
    document.getElementById('rs_name').value = rte;
    document.getElementById('rs_category').value = route.category || "current";
    document.getElementById('rs_color').value = route.color || "#0d6efd";
    
    const opSelect = document.getElementById('rs_operator');
    opSelect.innerHTML = "";
    for (let o in operators) {
        const opt = document.createElement('option');
        opt.value = o; opt.innerText = o;
        if (o === op) opt.selected = true;
        opSelect.appendChild(opt);
    }
    
    document.getElementById('routeSettingsModal').classList.add('show');
    window.currentSettingsContext = { op, rte };
}

function closeRouteSettings() {
    document.getElementById('routeSettingsModal').classList.remove('show');
    window.currentSettingsContext = null;
}

document.getElementById('closeRouteSettingsBtn').addEventListener('click', closeRouteSettings);

document.getElementById('applyRouteSettingsBtn').addEventListener('click', () => {
    if (!window.currentSettingsContext) return;
    const { op, rte } = window.currentSettingsContext;
    const newName = document.getElementById('rs_name').value.trim();
    const newCat = document.getElementById('rs_category').value;
    const newOp = document.getElementById('rs_operator').value;
    const newColor = document.getElementById('rs_color').value;

    if (!newName) { alert("Name cannot be empty."); return; }
    
    if (newOp !== op && operators[newOp].routes[newName]) {
        alert("A route with this name already exists in the target operator.");
        return;
    }

    const route = operators[op].routes[rte];
    route.category = newCat;
    route.color = newColor;

    if (newOp !== op) {
        operators[newOp].routes[newName] = route;
        delete operators[op].routes[rte];
        if (Object.keys(operators[op].routes).length === 0 && op !== "Default Operator") delete operators[op];
        
        const oldKey = `${op}||${rte}`;
        const newKey = `${newOp}||${newName}`;
        routeLayerGroups[newKey] = routeLayerGroups[oldKey];
        delete routeLayerGroups[oldKey];
        
        activeOperatorName = newOp;
        activeRouteName = newName;
    } else if (newName !== rte) {
        operators[op].routes[newName] = route;
        delete operators[op].routes[rte];
        
        const oldKey = `${op}||${rte}`;
        const newKey = `${op}||${newName}`;
        routeLayerGroups[newKey] = routeLayerGroups[oldKey];
        delete routeLayerGroups[oldKey];
        
        activeRouteName = newName;
    }

    closeRouteSettings();
    saveState();
    updateUI();
});

// --- CATCHMENT OVERLAP ---
function openOverlapModal() {
    if (!activeRouteName) return;
    const select = document.getElementById('overlapTargetSelect');
    select.innerHTML = "";
    
    let hasOptions = false;
    for (let op in operators) {
        for (let rte in operators[op].routes) {
            if (op === activeOperatorName && rte === activeRouteName) continue;
            const opt = document.createElement('option');
            opt.value = `${op}||${rte}`;
            opt.innerText = `${op} - ${rte}`;
            select.appendChild(opt);
            hasOptions = true;
        }
    }
    
    if (!hasOptions) {
        alert("No other routes exist to compare against.");
        return;
    }
    
    document.getElementById('overlapResults').style.display = 'none';
    document.getElementById('overlapModal').classList.add('show');
}

function closeOverlapModal() {
    document.getElementById('overlapModal').classList.remove('show');
}

document.getElementById('openOverlapBtn').addEventListener('click', openOverlapModal);
document.getElementById('closeOverlapModalBtn').addEventListener('click', closeOverlapModal);

document.getElementById('runOverlapAnalysisBtn').addEventListener('click', () => {
    const targetKey = document.getElementById('overlapTargetSelect').value;
    if (!targetKey) return;
    const [targetOp, targetRte] = targetKey.split('||');

    const activeStops = operators[activeOperatorName].routes[activeRouteName].stopRefs.map(s => stopDatabase[s.id]).filter(s => s && !s.isWaypoint);
    const targetStops = operators[targetOp].routes[targetRte].stopRefs.map(s => stopDatabase[s.id]).filter(s => s && !s.isWaypoint);

    if (activeStops.length === 0 || targetStops.length === 0) {
        document.getElementById('overlapResults').innerText = "One of the routes has no stops.";
        document.getElementById('overlapResults').style.display = 'block';
        return;
    }

    let matches = 0;
    activeStops.forEach(s1 => {
        const hasOverlap = targetStops.some(s2 => getDistance(s1.lat, s1.lon, s2.lat, s2.lon) < 0.8);
        if (hasOverlap) matches++;
    });

    const percentage = Math.round((matches / activeStops.length) * 100);
    
    document.getElementById('overlapResults').innerHTML = `
        <div style="font-weight: bold; margin-bottom: 5px;">Results:</div>
        <div><b>${percentage}%</b> of <i>${activeRouteName}</i>'s stops are within 800m of a stop on <i>${targetRte}</i>.</div>
        <div style="margin-top: 5px; font-size: 11px; color: #6c757d;">(${matches} out of ${activeStops.length} stops overlap)</div>
    `;
    document.getElementById('overlapResults').style.display = 'block';
});

// --- GLOBAL CALIBRATION LOGIC ---
function populateGlobalCalibration() {
    const container = document.getElementById('globalCalibrationList');
    if (!container) return;
    container.innerHTML = "";

    let hasRoutes = false;

    for (let op in operators) {
        for (let rte in operators[op].routes) {
            const route = operators[op].routes[rte];
            if (route.category !== "current") continue;
            
            hasRoutes = true;
            const div = document.createElement('div');
            div.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 5px; font-size: 13px;";
            
            div.innerHTML = `
                <span style="flex-grow: 1; font-weight: bold; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${rte}</span>
                <input type="number" id="calib_${op}_${rte}" value="${route.actualRidership || ''}" placeholder="Actual riders" style="width: 90px; padding: 4px; border-radius: 4px; border: 1px solid #ced4da;" data-op="${op}" data-rte="${rte}">
            `;
            container.appendChild(div);
        }
    }

    if (!hasRoutes) {
        container.innerHTML = `<div class="hint" style="margin: 0;">No routes marked as "Current" exist in this workspace. Create a current route to calibrate.</div>`;
    }
}

// Event delegation for dynamically generated calibration inputs
document.getElementById('globalCalibrationList').addEventListener('change', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type === 'number') {
        const op = e.target.getAttribute('data-op');
        const rte = e.target.getAttribute('data-rte');
        if (!operators[op] || !operators[op].routes[rte]) return;
        const num = parseFloat(e.target.value);
        operators[op].routes[rte].actualRidership = isNaN(num) ? 0 : num;
        saveState();
    }
});

document.getElementById('calibrateWorkspaceBtn').addEventListener('click', () => {
    if (isViewingShared) return;

    let totalRatioWeight = 0;
    let totalWeight = 0;
    
    const currentB0 = parseFloat(document.getElementById('b0').value);
    const b1 = parseFloat(document.getElementById('b1').value);
    const b2 = parseFloat(document.getElementById('b2').value);

    for (let op in operators) {
        for (let rte in operators[op].routes) {
            const route = operators[op].routes[rte];
            const actual = parseFloat(route.actualRidership);
            
            if (route.category === "current" && !isNaN(actual) && actual > 0) {
                const segments = getValidSegments(route.stopRefs);
                let rawTotal = 0;
                
                for (let i = 0; i < segments.length; i++) {
                    const o = stopDatabase[segments[i].startId];
                    let maxJ = i;
                    for (let k = i; k < segments.length; k++) {
                        maxJ = k;
                        if (segments[k].isEndStop) break;
                    }
                    for (let j = i; j <= maxJ; j++) {
                        const d = stopDatabase[segments[j].endId];
                        let time = 0;
                        for (let k = i; k <= j; k++) time += (segments[k].dist / 18.0) * 60.0 + 1.5;
                        const massFactor = Math.pow(o.population * d.pois, b1);
                        rawTotal += Math.max(0, Math.floor((massFactor / Math.pow(time, b2)) * currentB0 * 0.01));
                    }
                }

                if (rawTotal > 0) {
                    const ratio = actual / rawTotal;
                    totalRatioWeight += (ratio * actual);
                    totalWeight += actual;
                }
            }
        }
    }

    if (totalWeight === 0) {
        alert("No valid 'Actual Ridership' data found. Please input numbers for your Current routes.");
        return;
    }

    const averageRatio = totalRatioWeight / totalWeight;
    const newB0 = Math.min(10, Math.max(0.1, currentB0 * averageRatio));

    document.getElementById('b0').value = newB0;
    document.getElementById('v0').innerText = newB0.toFixed(1);
    document.getElementById('modal_b0').value = newB0;
    document.getElementById('modal_v0').innerText = newB0.toFixed(1);

    saveState();
    drawAllRoutes();
    recalculateModel();

    alert(`Workspace Calibrated!\n\nWeighted Average Adjustment: ×${averageRatio.toFixed(2)}\nβ0 adjusted from ${currentB0.toFixed(1)} to ${newB0.toFixed(1)}.`);
});

// --- LOCKING LOGIC ---
function canEditActiveRoute() {
    if (!activeRouteName) return false;
    if (isViewingShared) return false;
    if (isWorkspaceLocked) return false;
    
    const route = operators[activeOperatorName].routes[activeRouteName];
    if (route.locked) {
        if (window.currentUserEmail === PROJECT_OWNER_EMAIL) return true;
        if (route.creator === window.currentUserEmail) return true;
        return false;
    }
    return true;
}

document.getElementById('globalLockBtn').addEventListener('click', () => {
    if (isViewingShared) return;
    if (window.currentUserEmail !== PROJECT_OWNER_EMAIL) {
        alert("Only the Project Owner can toggle the global workspace lock.");
        return;
    }
    isWorkspaceLocked = !isWorkspaceLocked;
    saveState();
    updateUI();
});

function toggleRouteLock(op, rte) {
    if (isViewingShared) return;
    const route = operators[op].routes[rte];
    if (window.currentUserEmail !== PROJECT_OWNER_EMAIL && route.creator !== window.currentUserEmail) {
        alert("Only the creator or Owner can lock/unlock this route.");
        return;
    }
    route.locked = !route.locked;
    saveState();
    updateUI();
}

function toggleRouteCategory(op, rte) {
    if (isViewingShared) return;
    if (window.currentUserEmail !== PROJECT_OWNER_EMAIL && operators[op].routes[rte].creator !== window.currentUserEmail) {
        alert("Only the creator or Owner can change the category.");
        return;
    }
    const route = operators[op].routes[rte];
    route.category = route.category === "current" ? "proposed" : "current";
    saveState();
    updateUI();
}

// --- CLOUD SAVE & REAL-TIME LISTENER ---
async function saveState() {
    if (isViewingShared || !isFirebaseReady || !activeWorkspaceId) return;
    if (!canEditActiveRoute()) return;
    
    isSavingLocally = true;

    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(async () => {
        const state = {
            workspaceName: (allMyWorkspaces.find(w => w.id === activeWorkspaceId) || {}).name || "Workspace",
            stopDatabase,
            nextStopId,
            operators,
            activeRouteName,
            activeOperatorName,
            isWorkspaceLocked,
            globalColorMode,
            showCatchment,
            ownerId: currentWorkspaceOwnerId,
            weights: {
                edu: document.getElementById('w_edu').value,
                health: document.getElementById('w_health').value,
                retail: document.getElementById('w_retail').value,
                food: document.getElementById('w_food').value,
                office: document.getElementById('w_office').value
            },
            sliders: {
                b0: document.getElementById('b0').value,
                b1: document.getElementById('b1').value,
                b2: document.getElementById('b2').value
            }
        };

        try {
            await window.firebaseSetDoc(window.firebaseDoc(window.firebaseDb, "workspaces", activeWorkspaceId), { 
                data: JSON.stringify(state), 
                ownerId: currentWorkspaceOwnerId,
                editors: currentWorkspaceEditors
            });
            console.log("☁️ Saved to workspace:", activeWorkspaceId);
        } catch (e) {
            console.error("Error saving to cloud:", e);
        } finally {
            setTimeout(() => { isSavingLocally = false; }, 1500);
        }
    }, 1000);
}

// --- REAL-TIME SYNC LISTENER ---
function setupRealtimeListener() {
    if (activeUnsubscribe) activeUnsubscribe(); 

    const docRef = window.firebaseDoc(window.firebaseDb, "workspaces", activeWorkspaceId);
    
    activeUnsubscribe = window.firebaseOnSnapshot(docRef, (docSnap) => {
        if (isSavingLocally) return;

        if (docSnap.exists()) {
            const docData = docSnap.data();
            currentWorkspaceOwnerId = docData.ownerId;
            currentWorkspaceEditors = docData.editors || [];

            const isOwner = docData.ownerId === window.currentUserId;
            const isEditor = currentWorkspaceEditors.includes(window.currentUserEmail);
            
            if (isOwner || isEditor) {
                isViewingShared = false; 
                document.getElementById('userStatusBar').style.display = 'flex';
                document.getElementById('inviteBtn').style.display = isOwner ? 'inline-block' : 'none';
            } else {
                isViewingShared = true;
                document.getElementById('userStatusBar').style.display = 'none';
                const banner = document.getElementById('shareStatusBanner');
                banner.style.display = 'block';
                banner.className = '';
                banner.innerText = "👁️ Read-Only View — You are viewing a shared workspace.";
            }

            const state = JSON.parse(docData.data);
            
            if (state.operators) {
                for (let op in state.operators) {
                    for (let rte in state.operators[op].routes) {
                        const route = state.operators[op].routes[rte];
                        if (route.stopIds && !route.stopRefs) {
                            route.stopRefs = route.stopIds.map(id => ({ id, isEndStop: false }));
                            delete route.stopIds;
                        }
                    }
                }
            }

            stopDatabase = state.stopDatabase || {};
            nextStopId = state.nextStopId || 1;
            operators = state.operators || { "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, locked: false, creator: "", category: "current", color: "#0d6efd", actualRidership: 0 } } } };
            activeRouteName = state.activeRouteName || null;
            activeOperatorName = state.activeOperatorName || null;
            isWorkspaceLocked = state.isWorkspaceLocked || false;
            globalColorMode = state.globalColorMode || 'flow';
            showCatchment = state.showCatchment || false;
            
            document.getElementById('colorModeSelect').value = globalColorMode;
            document.getElementById('catchmentToggle').checked = showCatchment;
            
            if (state.weights) {
                document.getElementById('w_edu').value = state.weights.edu;
                document.getElementById('w_health').value = state.weights.health;
                document.getElementById('w_retail').value = state.weights.retail;
                document.getElementById('w_food').value = state.weights.food;
                document.getElementById('w_office').value = state.weights.office;
            }
            
            if (state.sliders) {
                document.getElementById('b0').value = state.sliders.b0;
                document.getElementById('b1').value = state.sliders.b1;
                document.getElementById('b2').value = state.sliders.b2;
                document.getElementById('v0').innerText = parseFloat(state.sliders.b0).toFixed(1);
                document.getElementById('v1').innerText = parseFloat(state.sliders.b1).toFixed(2);
                document.getElementById('v2').innerText = parseFloat(state.sliders.b2).toFixed(2);
                
                // Also update modal sliders if they are open
                document.getElementById('modal_b0').value = state.sliders.b0;
                document.getElementById('modal_b1').value = state.sliders.b1;
                document.getElementById('modal_b2').value = state.sliders.b2;
                document.getElementById('modal_v0').innerText = parseFloat(state.sliders.b0).toFixed(1);
                document.getElementById('modal_v1').innerText = parseFloat(state.sliders.b1).toFixed(2);
                document.getElementById('modal_v2').innerText = parseFloat(state.sliders.b2).toFixed(2);
            }

            initLayerGroups();
            updateUI();
            populateGlobalCalibration();
            updateAllLayerVisibilities();

            if (docData.ownerId !== window.currentUserId) {
                const banner = document.getElementById('shareStatusBanner');
                banner.innerText = "👁️ Map updated by another user.";
                setTimeout(() => {
                    if (isViewingShared) banner.innerText = "👁️ Read-Only View — You are viewing a shared workspace.";
                }, 3000);
            }
        }
    }, (error) => {
        console.error("Real-time listener error:", error);
    });
}

window.addEventListener('firebaseReady', async () => {
    isFirebaseReady = true;
    await loadWorkspaceList();
});

// --- APP LOGIC ---
function initLayerGroups() {
    for (let op in operators) {
        for (let rte in operators[op].routes) {
            const key = `${op}||${rte}`;
            if (!routeLayerGroups[key]) {
                routeLayerGroups[key] = L.layerGroup();
            }
        }
    }
}

function updateUI() {
    initLayerGroups();
    populateGlobalCalibration();
    
    const headerEl = document.getElementById('activeRouteHeader');
    const noRouteMsg = document.getElementById('noRouteMessage');
    const routeInsights = document.getElementById('routeInsights');

    if (activeRouteName) {
        headerEl.innerText = `📊 Active Route: ${activeRouteName}`;
        noRouteMsg.style.display = "none";
        routeInsights.style.display = "flex";
    } else {
        headerEl.innerText = `📊 Active Route: None`;
        noRouteMsg.style.display = "block";
        routeInsights.style.display = "none";
        if (isAddMode) toggleAddMode(); 
    }

    if (isWorkspaceLocked) {
        document.getElementById('globalLockBtn').classList.add('locked');
        document.getElementById('globalLockBtn').innerText = "🔒 Locked";
    } else {
        document.getElementById('globalLockBtn').classList.remove('locked');
        document.getElementById('globalLockBtn').innerText = "🔓 Lock All";
    }

    const select = document.getElementById('routeSelect');
    select.innerHTML = "<option value=''>-- Deselect / View Overview --</option>";
    for (let op in operators) {
        const group = document.createElement('optgroup');
        group.label = op;
        for (let rte in operators[op].routes) {
            const opt = document.createElement('option');
            opt.value = `${op}||${rte}`;
            opt.innerText = rte + (operators[op].routes[rte].locked ? " (Locked)" : "");
            if (op === activeOperatorName && rte === activeRouteName) opt.selected = true;
            group.appendChild(opt);
        }
        select.appendChild(group);
    }

    const tree = document.getElementById('visibilityTree');
    tree.innerHTML = "";
    
    for (let op in operators) {
        const opDiv = document.createElement('div');
        opDiv.className = 'operator-group';
        
        const opHeader = document.createElement('div');
        opHeader.className = 'operator-header';
        
        const opCheckbox = document.createElement('input');
        opCheckbox.type = 'checkbox';
        opCheckbox.checked = operators[op].visible;
        opCheckbox.onchange = (e) => toggleOperatorVisibility(op, e.target.checked);
        
        const opLabel = document.createElement('label');
        opLabel.innerText = op;
        
        opHeader.appendChild(opCheckbox);
        opHeader.appendChild(opLabel);
        opDiv.appendChild(opHeader);

        for (let rte in operators[op].routes) {
            const route = operators[op].routes[rte];
            const rteDiv = document.createElement('div');
            rteDiv.className = `route-item ${op === activeOperatorName && rte === activeRouteName ? 'active-route' : ''}`;
            
            const rteCheckbox = document.createElement('input');
            rteCheckbox.type = 'checkbox';
            rteCheckbox.checked = route.visible;
            rteCheckbox.onchange = (e) => {
                e.stopPropagation();
                toggleRouteVisibility(op, rte, e.target.checked);
            };
            
            const colorDot = document.createElement('span');
            colorDot.className = 'color-dot';
            colorDot.style.backgroundColor = route.color || '#0d6efd';
            colorDot.title = "Change Route Color";
            colorDot.onclick = (e) => {
                e.stopPropagation();
                openRouteSettings(op, rte);
            };

            const rteLabel = document.createElement('label');
            rteLabel.innerHTML = `${rte} <span class="badge ${route.category}">${route.category}</span>`;
            rteLabel.querySelector('.badge').addEventListener('click', (e) => {
                e.stopPropagation();
                toggleRouteCategory(op, rte);
            });
            
            const lockIcon = document.createElement('span');
            lockIcon.className = 'lock-icon';
            lockIcon.innerText = route.locked ? "🔒" : "🔓";
            lockIcon.onclick = (e) => {
                e.stopPropagation();
                toggleRouteLock(op, rte);
            };

            const settingsIcon = document.createElement('span');
            settingsIcon.className = 'settings-icon';
            settingsIcon.innerText = "⚙️";
            settingsIcon.title = "Route Settings";
            settingsIcon.onclick = (e) => {
                e.stopPropagation();
                openRouteSettings(op, rte);
            };
            
            rteDiv.onclick = (e) => {
                if(e.target !== rteCheckbox && e.target !== lockIcon && e.target !== colorDot && e.target !== settingsIcon && e.target.tagName !== 'SPAN') selectRoute(op, rte);
            };
            
            rteDiv.appendChild(rteCheckbox);
            rteDiv.appendChild(colorDot);
            rteDiv.appendChild(rteLabel);
            rteDiv.appendChild(lockIcon);
            rteDiv.appendChild(settingsIcon);
            opDiv.appendChild(rteDiv);
        }
        tree.appendChild(opDiv);
    }

    drawAllRoutes();
    recalculateModel();
}

function selectRoute(op, rte) {
    if (isViewingShared) return;
    activeOperatorName = op;
    activeRouteName = rte;
    
    if (!operators[op].visible) {
        operators[op].visible = true;
        updateAllLayerVisibilities();
    }
    if (!operators[op].routes[rte].visible) {
        operators[op].routes[rte].visible = true;
        updateAllLayerVisibilities();
    }
    saveState();
    updateUI();
}

document.getElementById('routeSelect').addEventListener('change', (e) => {
    if (isViewingShared) return;
    if (!e.target.value) {
        activeOperatorName = null;
        activeRouteName = null;
        saveState();
        updateUI();
    } else {
        const [op, rte] = e.target.value.split('||');
        selectRoute(op, rte);
    }
});

function updateAllLayerVisibilities() {
    for (let op in operators) {
        for (let rte in operators[op].routes) {
            const key = `${op}||${rte}`;
            const isVisible = operators[op].visible && operators[op].routes[rte].visible;
            if (isVisible && !map.hasLayer(routeLayerGroups[key])) {
                map.addLayer(routeLayerGroups[key]);
            } else if (!isVisible && map.hasLayer(routeLayerGroups[key])) {
                map.removeLayer(routeLayerGroups[key]);
            }
        }
    }
    if (!map.hasLayer(globalMarkerLayer)) map.addLayer(globalMarkerLayer);
    if (!map.hasLayer(catchmentLayer)) map.addLayer(catchmentLayer);
    if (!isViewingShared) saveState();
}

function toggleOperatorVisibility(op, isVisible) {
    operators[op].visible = isVisible;
    updateAllLayerVisibilities();
}

function toggleRouteVisibility(op, rte, isVisible) {
    operators[op].routes[rte].visible = isVisible;
    updateAllLayerVisibilities();
}

document.getElementById('newOperatorBtn').addEventListener('click', () => {
    if (isViewingShared) return;
    const newOp = prompt("Enter Operator name:", "New Operator");
    if (!newOp || newOp.trim() === "") return;
    if (operators[newOp.trim()]) { alert("Operator already exists."); return; }
    operators[newOp.trim()] = { visible: true, routes: {} };
    saveState();
    updateUI();
});

document.getElementById('newRouteBtn').addEventListener('click', () => {
    if (isViewingShared) return;
    const targetOp = activeOperatorName || prompt("Enter Operator name to add this route to:", "Default Operator");
    if (!targetOp) return;
    if (!operators[targetOp]) operators[targetOp] = { visible: true, routes: {} };

    const newRte = prompt(`Enter Route name for ${targetOp}:`, `New Route`);
    if (!newRte || newRte.trim() === "") return;
    if (operators[targetOp].routes[newRte.trim()]) { alert("Route already exists."); return; }

    operators[targetOp].routes[newRte.trim()] = { 
        stopRefs: [], visible: true, locked: false, creator: window.currentUserEmail, category: "proposed", color: "#6c757d", actualRidership: 0
    };
    selectRoute(targetOp, newRte.trim());
});

document.getElementById('deleteBtn').addEventListener('click', () => {
    if (isViewingShared) return;
    if (!activeRouteName) return;
    if (!canEditActiveRoute()) { alert("Route is locked."); return; }
    if (confirm(`Delete route ${activeRouteName}?`)) {
        const key = `${activeOperatorName}||${activeRouteName}`;
        map.removeLayer(routeLayerGroups[key]);
        delete routeLayerGroups[key];
        delete operators[activeOperatorName].routes[activeRouteName];
        
        if (Object.keys(operators[activeOperatorName].routes).length === 0 && activeOperatorName !== "Default Operator") {
            delete operators[activeOperatorName];
        }
        
        activeOperatorName = null;
        activeRouteName = null;
        saveState(); updateUI();
    }
});

document.getElementById('clearBtn').addEventListener('click', () => {
    if (isViewingShared) return;
    if (!activeRouteName) return;
    if (!canEditActiveRoute()) { alert("Route is locked."); return; }
    if(confirm(`Clear all stops from ${activeRouteName}?`)) {
        operators[activeOperatorName].routes[activeRouteName].stopRefs = [];
        saveState(); drawAllRoutes(); recalculateModel();
    }
});

// --- STOP ACTIONS ---
function moveStopInRoute(index, direction) {
    if (isViewingShared) return;
    if (!canEditActiveRoute()) return;
    const route = operators[activeOperatorName].routes[activeRouteName];
    const refs = route.stopRefs;
    if (index + direction < 0 || index + direction >= refs.length) return;

    const temp = refs[index];
    refs[index] = refs[index + direction];
    refs[index + direction] = temp;

    saveState();
    recalculateModel();
    updateRoutePaths();
}

function toggleEndStop(index) {
    if (isViewingShared) return;
    if (!canEditActiveRoute()) return;
    const route = operators[activeOperatorName].routes[activeRouteName];
    route.stopRefs[index].isEndStop = !route.stopRefs[index].isEndStop;
    saveState();
    recalculateModel();
    updateUI();
}

async function updateRoutePaths() {
    const route = operators[activeOperatorName].routes[activeRouteName];
    for (let i = 0; i < route.stopRefs.length - 1; i++) {
        const s1 = stopDatabase[route.stopRefs[i].id];
        const s2 = stopDatabase[route.stopRefs[i+1].id];
        if (!s2.pathFromPrev || s2.pathPrevFromId !== s1.id) {
            const path = await fetchRoadPath(s1, s2);
            s2.pathFromPrev = path;
            s2.pathPrevFromId = s1.id;
        }
    }
    drawAllRoutes();
    recalculateModel();
}

function toggleStopType(stopId) {
    if (isViewingShared) return;
    if (!canEditActiveRoute()) return;
    const s = stopDatabase[stopId];
    s.isWaypoint = !s.isWaypoint;
    if (!s.isWaypoint && !s.population) {
        fetchPopulation(s.lat, s.lon).then(pop => { s.population = pop; drawAllRoutes(); recalculateModel(); });
        fetchPOIs(s.lat, s.lon).then(pois => { s.pois = pois; drawAllRoutes(); recalculateModel(); });
    }
    saveState();
    drawAllRoutes();
    recalculateModel();
}

function addStopToActiveRoute(stopId) {
    if (isViewingShared) return;
    if (!canEditActiveRoute()) return;
    const activeRoute = operators[activeOperatorName].routes[activeRouteName];
    if (activeRoute.stopRefs.length > 0 && activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id === stopId) return;

    activeRoute.stopRefs.push({ id: stopId, isEndStop: false });
    saveState();
    updateRoutePaths();
    map.closePopup();
}

function removeStopFromRoute(stopId) {
    if (isViewingShared) return;
    if (!canEditActiveRoute()) return;
    const routeStops = operators[activeOperatorName].routes[activeRouteName].stopRefs;
    const index = routeStops.findIndex(r => r.id === stopId);
    if (index > -1) {
        routeStops.splice(index, 1);
        saveState();
        updateRoutePaths();
    }
}

function deleteStopGlobally(stopId) {
    if (isViewingShared) return;
    if (!canEditActiveRoute()) return;
    if (!confirm("Delete this stop entirely from all routes?")) return;
    
    for (let op in operators) {
        for (let rte in operators[op].routes) {
            const refs = operators[op].routes[rte].stopRefs;
            const idx = refs.findIndex(r => r.id === stopId);
            if (idx > -1) refs.splice(idx, 1);
        }
    }
    delete stopDatabase[stopId];
    saveState(); drawAllRoutes(); recalculateModel();
}

function renameStop(stopId) {
    if (isViewingShared) return;
    if (!canEditActiveRoute()) return;
    const stop = stopDatabase[stopId];
    if (!stop) return;
    const newName = prompt(`Rename ${stop.name}:`, stop.name);
    if (!newName || newName.trim() === "") return;
    stop.name = newName.trim();
    saveState(); drawAllRoutes(); recalculateModel();
}

// --- O-D GRAVITY MODEL LOGIC ---
function getValidSegments(routeStopRefs) {
    const segments = [];
    let currentStartId = null;
    let currentDist = 0;

    for (let i = 0; i < routeStopRefs.length; i++) {
        const ref = routeStopRefs[i];
        const s = stopDatabase[ref.id];
        if (!s) continue;
        
        if (i > 0) {
            const prev = stopDatabase[routeStopRefs[i-1].id];
            currentDist += getRoadDistance(s.pathFromPrev, prev, s);
        }

        if (!s.isWaypoint) {
            if (currentStartId !== null) {
                segments.push({ startId: currentStartId, endId: s.id, dist: currentDist, isEndStop: ref.isEndStop });
            }
            currentStartId = s.id;
            currentDist = 0;
        }
    }
    return segments;
}

function recalculateModel() {
    const tableBody = document.querySelector("#segmentsTable tbody");
    tableBody.innerHTML = "";
    
    const manageContainer = document.getElementById("manageStopsContainer");
    const manageList = document.getElementById("manageStopsList");
    manageList.innerHTML = "";

    if (!activeRouteName) return;
    
    const routeStopRefs = operators[activeOperatorName].routes[activeRouteName].stopRefs;
    const canEdit = canEditActiveRoute();

    if (routeStopRefs.length === 0) {
        manageContainer.style.display = "none";
        document.getElementById("totalRidership").innerText = "0";
        document.getElementById("totalDistance").innerText = "0.0 km";
        return;
    } else {
        manageContainer.style.display = "block";
        routeStopRefs.forEach((ref, i) => {
            const s = stopDatabase[ref.id];
            if (!s) return;
            const row = document.createElement('div');
            row.className = "stop-list-item";
            
            let actions = "";
            if (canEdit) {
                actions = `
                    <div class="stop-actions">
                        <button class="reorder-btn move-up-btn" ${i === 0 ? 'disabled' : ''}>⬆️</button>
                        <button class="reorder-btn move-down-btn" ${i === routeStopRefs.length - 1 ? 'disabled' : ''}>⬇️</button>
                        <button class="reorder-btn toggle-type-btn" title="Switch Stop/Waypoint">🔄</button>
                        <a class="delete-link remove-stop-link">remove</a>
                    </div>
                `;
            }
            
            let endStopBadge = "";
            if (ref.isEndStop) {
                endStopBadge = `<span class="end-stop-icon" title="This is an end-stop">🛑</span>`;
            } else if (canEdit) {
                endStopBadge = `<span class="end-stop-icon inactive" style="color:#ced4da" title="Make End-Stop">⚪</span>`;
            }

            row.innerHTML = `
                <div class="stop-info">
                    <span class="stop-name" ${canEdit ? `title="Rename"` : ""}>${s.name} ${s.isWaypoint ? '(Waypoint)' : ''} ${endStopBadge}</span>
                    ${!s.isWaypoint ? `<small>(Pop: ${s.population} | POI: ${s.pois})</small>` : ''}
                </div>
                ${actions}
            `;
            
            if (canEdit) {
                const moveUp = row.querySelector('.move-up-btn');
                const moveDown = row.querySelector('.move-down-btn');
                const toggleType = row.querySelector('.toggle-type-btn');
                const removeBtn = row.querySelector('.remove-stop-link');
                const endStopIcon = row.querySelector('.end-stop-icon');
                const nameEl = row.querySelector('.stop-name');

                if (moveUp) moveUp.addEventListener('click', () => moveStopInRoute(i, -1));
                if (moveDown) moveDown.addEventListener('click', () => moveStopInRoute(i, 1));
                if (toggleType) toggleType.addEventListener('click', () => toggleStopType(ref.id));
                if (removeBtn) removeBtn.addEventListener('click', () => removeStopFromRoute(ref.id));
                if (endStopIcon) endStopIcon.addEventListener('click', () => toggleEndStop(i));
                if (nameEl) nameEl.addEventListener('click', () => renameStop(ref.id));
            }
            
            manageList.appendChild(row);
        });
    }

    const segments = getValidSegments(routeStopRefs);
    if (segments.length === 0) {
        document.getElementById("totalRidership").innerText = "0";
        document.getElementById("totalDistance").innerText = "0.0 km";
        return;
    }

    let totalDistance = 0;
    segments.forEach(seg => totalDistance += seg.dist);
    document.getElementById("totalDistance").innerText = `${totalDistance.toFixed(1)} km`;

    const b0 = parseFloat(document.getElementById('b0').value);
    const b1 = parseFloat(document.getElementById('b1').value);
    const b2 = parseFloat(document.getElementById('b2').value);

    let totalBoardings = 0;
    const segmentLoads = new Array(segments.length).fill(0);

    for (let i = 0; i < segments.length; i++) {
        const originId = segments[i].startId;
        const o = stopDatabase[originId];
        
        let maxJ = i;
        for (let k = i; k < segments.length; k++) {
            maxJ = k;
            if (segments[k].isEndStop) break;
        }

        for (let j = i; j <= maxJ; j++) {
            const destId = segments[j].endId;
            const d = stopDatabase[destId];

            let time = 0;
            for (let k = i; k <= j; k++) time += (segments[k].dist / 18.0) * 60.0 + 1.5;

            const massFactor = Math.pow(o.population * d.pois, b1);
            const timePenalty = Math.pow(time, b2);
            
            let flow = Math.max(0, Math.floor((massFactor / timePenalty) * b0 * 0.01));
            totalBoardings += flow;

            for (let k = i; k <= j; k++) segmentLoads[k] += flow;
        }
    }

    for (let i = 0; i < segments.length; i++) {
        const s1 = stopDatabase[segments[i].startId];
        const s2 = stopDatabase[segments[i].endId];
        const load = segmentLoads[i];

        let color = "#198754"; 
        if (load > 250) color = "#fd7e14"; 
        if (load > 700) color = "#dc3545"; 
        
        const row = `<tr>
            <td>${s1.name} ➡️ ${s2.name}</td>
            <td>${segments[i].dist.toFixed(2)}</td>
            <td style="font-weight:bold; color:${color};">${load.toLocaleString()}</td>
        </tr>`;
        tableBody.innerHTML += row;
    }
    document.getElementById("totalRidership").innerText = `${totalBoardings.toLocaleString()}`;
}

// --- SLIDERS ---
const sliders = ['b0', 'b1', 'b2'];
sliders.forEach(id => {
    document.getElementById(id).addEventListener('input', (e) => {
        let displayVal = parseFloat(e.target.value);
        document.getElementById('v' + id.slice(1)).innerText = id !== 'b0' ? displayVal.toFixed(2) : displayVal.toFixed(1);
        drawAllRoutes();
        recalculateModel();
        saveState();
    });
});

function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; 
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * 
              Math.sin(dLon/2) * Math.sin(dLon/2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function getRoadDistance(path, s1, s2) {
    if (!path || path.length < 2) return getDistance(s1.lat, s1.lon, s2.lat, s2.lon);
    let total = 0;
    for (let i = 0; i < path.length - 1; i++) {
        total += getDistance(path[i][0], path[i][1], path[i+1][0], path[i+1][1]);
    }
    return total;
}

async function fetchPopulation(lat, lon) {
    const url = `https://api.worldpop.org/v1/wopr/stats?iso3=RUS&ver=1.2&lat=${lat}&lon=${lon}&radius=400`;
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000); 
        const response = await fetch(url, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!response.ok) throw new Error("API error");
        const data = await response.json();
        if (data.data && data.data.stat) return Math.floor(data.data.stat);
        if (data.taskid) {
            for (let i = 0; i < 10; i++) {
                await new Promise(r => setTimeout(r, 1500)); 
                const taskRes = await fetch(`https://api.worldpop.org/v1/tasks/${data.taskid}`);
                const taskData = await taskRes.json();
                if (taskData.status === 'finished' && taskData.data && taskData.data.stat) return Math.floor(taskData.data.stat);
                if (taskData.status === 'failed') break;
            }
        }
        throw new Error("Timeout");
    } catch (error) {
        const distFromCenter = getDistance(lat, lon, 54.735, 55.958);
        let basePop = distFromCenter < 2 ? 3500 : distFromCenter < 5 ? 2200 : distFromCenter < 10 ? 1200 : 400;
        return Math.max(100, basePop + Math.floor(Math.random() * 400) - 200);
    }
}

async function fetchPOIs(lat, lon) {
    const query = `[out:json][timeout:10];(node(around:400,${lat},${lon})["shop"];node(around:400,${lat},${lon})["amenity"];node(around:400,${lat},${lon})["office"];node(around:400,${lat},${lon})["tourism"];);out tags;`;
    try {
        const response = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'data=' + encodeURIComponent(query)
        });
        const data = await response.json();
        
        if (data && data.elements) {
            let weightedScore = 0;
            const wEdu = parseFloat(document.getElementById('w_edu').value) || 4;
            const wHealth = parseFloat(document.getElementById('w_health').value) || 3;
            const wRetail = parseFloat(document.getElementById('w_retail').value) || 2;
            const wFood = parseFloat(document.getElementById('w_food').value) || 1;
            const wOffice = parseFloat(document.getElementById('w_office').value) || 3.5;

            data.elements.forEach(el => {
                const tags = el.tags || {};
                if (tags.amenity === 'university' || tags.amenity === 'college' || tags.amenity === 'school') weightedScore += wEdu;
                else if (tags.amenity === 'hospital' || tags.amenity === 'clinic' || tags.amenity === 'pharmacy') weightedScore += wHealth;
                else if (tags.shop) weightedScore += wRetail;
                else if (tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bar' || tags.amenity === 'fast_food') weightedScore += wFood;
                else if (tags.office || tags.amenity === 'bank' || tags.amenity === 'post_office') weightedScore += wOffice;
                else weightedScore += 1; 
            });
            return Math.round(weightedScore);
        }
        return 0;
    } catch(e) { 
        return Math.floor(Math.random() * 40) + 5; 
    }
}

async function fetchRoadPath(s1, s2) {
    const url = `https://router.project-osrm.org/route/v1/driving/${s1.lon},${s1.lat};${s2.lon},${s2.lat}?overview=full&geometries=geojson`;
    try {
        const response = await fetch(url);
        const data = await response.json();
        if (data.routes && data.routes.length > 0) {
            return data.routes[0].geometry.coordinates.map(coord => [coord[1], coord[0]]);
        }
    } catch (e) { }
    return [[s1.lat, s1.lon], [s2.lat, s2.lon]];
}

map.on('click', async (e) => {
    if (!isAddMode) return; 
    if (!isFirebaseReady) return alert("Please log in first.");
    if (!activeRouteName) return alert("Please select a route to edit first.");
    if (!canEditActiveRoute()) return alert("Route is locked or you are in read-only mode.");

    const lat = e.latlng.lat;
    const lon = e.latlng.lng;
    const isShiftClick = e.originalEvent.shiftKey; 
    
    let existingStopId = null;
    for (let id in stopDatabase) {
        const s = stopDatabase[id];
        if (getDistance(lat, lon, s.lat, s.lon) < 0.05) { 
            existingStopId = id; break;
        }
    }

    const activeRoute = operators[activeOperatorName].routes[activeRouteName];

    if (existingStopId) {
        if (activeRoute.stopRefs.length === 0 || activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id !== existingStopId) {
            activeRoute.stopRefs.push({ id: existingStopId, isEndStop: false });
            saveState();
            updateRoutePaths();
        }
        return; 
    }

    const tempMarker = L.marker([lat, lon]).addTo(map).bindPopup("🛰️ Fetching...").openPopup();
    
    let population = 0, pois = 0;
    if (!isShiftClick) {
        const results = await Promise.all([fetchPopulation(lat, lon), fetchPOIs(lat, lon)]);
        population = results[0]; pois = results[1];
    }
    
    map.removeLayer(tempMarker); 
    
    const newId = `stop_${nextStopId++}`;
    stopDatabase[newId] = { 
        id: newId, lat, lon, population, pois, 
        name: isShiftClick ? `Waypoint ${nextStopId - 1}` : `Stop ${nextStopId - 1}`,
        isWaypoint: isShiftClick,
        pathFromPrev: null, pathPrevFromId: null
    };
    
    const isFirst = activeRoute.stopRefs.length === 0;
    activeRoute.stopRefs.push({ id: newId, isEndStop: isFirst });
    saveState();
    updateRoutePaths();
});

function drawAllRoutes() {
    globalMarkerLayer.clearLayers();
    catchmentLayer.clearLayers();
    const canEdit = canEditActiveRoute();

    if (showCatchment && activeRouteName) {
        const routeRefs = operators[activeOperatorName].routes[activeRouteName].stopRefs;
        const routeColor = operators[activeOperatorName].routes[activeRouteName].color || "#0d6efd";
        
        routeRefs.forEach(ref => {
            const s = stopDatabase[ref.id];
            if (s && !s.isWaypoint) {
                L.circle([s.lat, s.lon], {
                    radius: 400,
                    color: routeColor,
                    fillColor: routeColor,
                    fillOpacity: 0.15,
                    weight: 2,
                    dashArray: '4, 4'
                }).addTo(catchmentLayer);
            }
        });
    }

    for (let id in stopDatabase) {
        const s = stopDatabase[id];
        let isUsedByActive = false;
        if (activeRouteName) {
            isUsedByActive = operators[activeOperatorName].routes[activeRouteName].stopRefs.some(r => r.id === id);
        }

        let marker;
        if (s.isWaypoint) {
            marker = L.marker([s.lat, s.lon], { icon: waypointIcon }).addTo(globalMarkerLayer);
        } else {
            marker = L.marker([s.lat, s.lon]).addTo(globalMarkerLayer);
        }
        
        if (canEdit) {
            marker.dragging.enable();
            marker.on('dragend', async function(e) {
                const newLatLng = e.target.getLatLng();
                stopDatabase[id].lat = newLatLng.lat;
                stopDatabase[id].lon = newLatLng.lng;
                
                if (!stopDatabase[id].isWaypoint) {
                    const [newPop, newPois] = await Promise.all([fetchPopulation(newLatLng.lat, newLatLng.lng), fetchPOIs(newLatLng.lat, newLatLng.lng)]);
                    stopDatabase[id].population = newPop;
                    stopDatabase[id].pois = newPois;
                }
                
                for (let stId in stopDatabase) { stopDatabase[stId].pathFromPrev = null; }
                saveState(); updateRoutePaths();
            });
        } else {
            marker.dragging.disable();
        }

        let popupHTML = s.isWaypoint ? `<b>${s.name}</b> (Waypoint)<br>` : 
            `<b>${s.name}</b><br><span style="color:#198754;">Pop:</span> ${s.population.toLocaleString()}<br><span style="color:#0d6efd;">POIs:</span> ${s.pois.toLocaleString()}<br>`;
        
        if (canEdit) {
            if (isUsedByActive) {
                popupHTML += `
                    <button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button>
                    <button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button>
                    <button class="popup-btn danger remove-stop-btn" data-id="${id}">🗑️ Remove from Route</button>
                `;
            }
            popupHTML += `
                <button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button>
                <button class="popup-btn dark delete-stop-btn" data-id="${id}">💀 Delete Globally</button>
            `;
            
            if (!isUsedByActive) {
                popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🔗 Add to Active Route</button>`;
            }
        }
        marker.bindPopup(popupHTML);
        
        marker.on('popupopen', () => {
            const popupEl = marker.getPopup().getElement();
            
            const toggleBtn = popupEl.querySelector('.toggle-stop-type-btn');
            const renameBtn = popupEl.querySelector('.rename-stop-btn');
            const removeBtn = popupEl.querySelector('.remove-stop-btn');
            const deleteBtn = popupEl.querySelector('.delete-stop-btn');
            const addBtn = popupEl.querySelector('.add-stop-btn');

            if (toggleBtn) toggleBtn.addEventListener('click', () => toggleStopType(id));
            if (renameBtn) renameBtn.addEventListener('click', () => renameStop(id));
            if (removeBtn) removeBtn.addEventListener('click', () => removeStopFromRoute(id));
            if (deleteBtn) deleteBtn.addEventListener('click', () => deleteStopGlobally(id));
            if (addBtn) addBtn.addEventListener('click', () => addStopToActiveRoute(id));
        });
    }

    for (let op in operators) {
        for (let rte in operators[op].routes) {
            const key = `${op}||${rte}`;
            routeLayerGroups[key].clearLayers();
            const routeRefs = operators[op].routes[rte].stopRefs;
            const isActive = (op === activeOperatorName && rte === activeRouteName);
            const routeColor = operators[op].routes[rte].color || "#0d6efd";
            const isDashed = operators[op].routes[rte].category === "proposed";
            
            const segments = getValidSegments(routeRefs);
            const opacity = isActive ? 1.0 : 0.6;

            for (let seg of segments) {
                const s1 = stopDatabase[seg.startId];
                const s2 = stopDatabase[seg.endId];
                
                const fullLatLngs = [];
                let startIndex = routeRefs.findIndex(r => r.id === seg.startId);
                let endIndex = routeRefs.findIndex(r => r.id === seg.endId);
                
                for (let i = startIndex; i < endIndex; i++) {
                    const curr = stopDatabase[routeRefs[i].id];
                    const next = stopDatabase[routeRefs[i+1].id];
                    const path = next.pathFromPrev || [[curr.lat, curr.lon], [next.lat, next.lon]];
                    if (i === startIndex) fullLatLngs.push(...path);
                    else fullLatLngs.push(...path.slice(1));
                }

                let lineColor = routeColor;
                
                if (globalColorMode === 'flow') {
                    const time = (seg.dist / 18.0) * 60.0 + 1.5; 
                    const crossDemand = (s1.population * s2.pois) + (s2.population * s1.pois);
                    const massFactor = Math.pow(crossDemand, parseFloat(document.getElementById('b1').value));
                    const timePenalty = Math.pow(time, parseFloat(document.getElementById('b2').value));
                    const b0 = parseFloat(document.getElementById('b0').value);
                    let flow = Math.max(5, Math.floor((massFactor / timePenalty) * b0 * 0.01));
                    
                    lineColor = "#198754"; 
                    if (flow > 250) lineColor = "#fd7e14"; 
                    if (flow > 700) lineColor = "#dc3545"; 
                }

                const weight = isActive ? 8 : 4;
                
                const line = L.polyline(fullLatLngs, {
                    color: lineColor, 
                    weight: weight, 
                    opacity: opacity,
                    dashArray: isDashed ? '8, 8' : null
                }).addTo(routeLayerGroups[key]);
                
                if (isActive) line.bringToFront();
                
                line.bindTooltip(`${rte}: ${s1.name} ➡️ ${s2.name}<br>${seg.dist.toFixed(2)} km`);
            }
        }
    }
}

// --- SECTION FOLDING ---
document.querySelectorAll('.section-header').forEach(header => {
    header.addEventListener('click', () => {
        const targetId = header.getAttribute('data-target');
        if (targetId) toggleSection(targetId);
    });
});

updateUI();