import { initializeApp } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { getFirestore, doc, setDoc, getDoc, getDocs, collection, query, where, updateDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";

// ... (Firebase init and auth - standard, keep as is) ...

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

setPersistence(auth, browserLocalPersistence).catch((error) => { console.error("Auth persistence error:", error); });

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

document.getElementById('loginBtn').addEventListener('click', async () => {
    const email = document.getElementById('authEmail').value;
    const pass = document.getElementById('authPassword').value;
    const status = document.getElementById('authStatus');
    status.style.color = "#6c757d";
    status.innerText = "Logging in...";
    try { await signInWithEmailAndPassword(auth, email, pass); } 
    catch (e) { status.style.color = "#dc3545"; status.innerText = "Error: " + e.message; }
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
    "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, locked: false, creator: "", category: "current", color: "#0d6efd", actualRidership: 0 } } }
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
let activeUnsubscribe = null; 
let isSavingLocally = false;  

const waypointIcon = L.divIcon({ className: 'custom-waypoint', html: '<div class="custom-waypoint-icon"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });

function toggleSection(sectionId) {
    const el = document.getElementById(sectionId);
    if (!el) return;
    const icon = document.getElementById(sectionId.replace('Section', 'Icon'));
    if (el.classList.contains('collapsed')) { el.classList.remove('collapsed'); if(icon) icon.innerText = "▼"; }
    else { el.classList.add('collapsed'); if(icon) icon.innerText = "▶"; }
}

function toggleColorMode(mode) { globalColorMode = mode; drawAllRoutes(); saveState(); }
function toggleCatchment(isChecked) { showCatchment = isChecked; drawAllRoutes(); saveState(); }

function makeDraggable(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    const header = modal.querySelector('.drag-handle');
    if (!header) return;
    let isDragging = false, startX, startY, startLeft, startTop;
    header.onmousedown = (e) => {
        isDragging = true; startX = e.clientX; startY = e.clientY;
        const rect = modal.getBoundingClientRect();
        startLeft = rect.left; startTop = rect.top;
        modal.style.transform = 'none'; modal.style.left = startLeft + 'px'; modal.style.top = startTop + 'px';
        document.onmouseup = () => { isDragging = false; document.onmouseup = null; document.onmousemove = null; };
        document.onmousemove = (e) => {
            if (!isDragging) return;
            e.preventDefault();
            const dx = e.clientX - startX; const dy = e.clientY - startY;
            modal.style.left = (startLeft + dx) + 'px'; modal.style.top = (startTop + dy) + 'px';
        };
    };
}

makeDraggable('calibrationModalContent');
makeDraggable('globalCalibrationModalContent');

document.getElementById('openCalibrationBtn').addEventListener('click', () => {
    document.getElementById('modal_b0').value = document.getElementById('b0')?.value || 1.5;
    document.getElementById('modal_b1').value = document.getElementById('b1')?.value || 1.0;
    document.getElementById('modal_b2').value = document.getElementById('b2')?.value || 1.3;
    document.getElementById('modal_v0').innerText = document.getElementById('v0')?.innerText || "1.5";
    document.getElementById('modal_v1').innerText = document.getElementById('v1')?.innerText || "1.00";
    document.getElementById('modal_v2').innerText = document.getElementById('v2')?.innerText || "1.30";
    document.getElementById('calibrationModal').classList.add('show');
});
document.getElementById('closeCalibrationBtn').addEventListener('click', () => document.getElementById('calibrationModal').classList.remove('show'));

document.getElementById('openGlobalCalibrationBtn').addEventListener('click', () => { populateGlobalCalibration(); document.getElementById('globalCalibrationModal').classList.add('show'); });
document.getElementById('closeGlobalCalibrationBtn').addEventListener('click', () => document.getElementById('globalCalibrationModal').classList.remove('show'));

['b0', 'b1', 'b2'].forEach(id => {
    document.getElementById('modal_' + id)?.addEventListener('input', (e) => {
        const val = e.target.value;
        const mainSlider = document.getElementById(id);
        if (mainSlider) mainSlider.value = val;
        const displaySpan = document.getElementById('modal_v' + id.slice(1));
        const mainSpan = document.getElementById('v' + id.slice(1));
        if(displaySpan) displaySpan.innerText = parseFloat(val).toFixed(id === 'b0' ? 1 : 2);
        if(mainSpan) mainSpan.innerText = parseFloat(val).toFixed(id === 'b0' ? 1 : 2);
        drawAllRoutes(); recalculateModel(); saveState();
    });
});

// (All other event listeners and functions remain the same as the previous version)
// ... [Keep all the existing logic for Workspace Management, Modals, Stop Actions, etc.] ...

// Critical fix: ensure the route insights section is unhidden if activeRouteName exists
function updateUI() {
    initLayerGroups();
    populateGlobalCalibration();
    
    const headerEl = document.getElementById('activeRouteHeader');
    const noRouteMsg = document.getElementById('noRouteMessage');
    const routeInsights = document.getElementById('routeInsights');

    if (headerEl) {
        if (activeRouteName) {
            headerEl.innerText = `📊 Active Route: ${activeRouteName}`;
            if(noRouteMsg) noRouteMsg.style.display = "none";
            if(routeInsights) routeInsights.style.display = "flex";
        } else {
            headerEl.innerText = `📊 Active Route: None`;
            if(noRouteMsg) noRouteMsg.style.display = "block";
            if(routeInsights) routeInsights.style.display = "none";
            if (isAddMode) toggleAddMode(); 
        }
    }

    if (isWorkspaceLocked) {
        const btn = document.getElementById('globalLockBtn');
        if (btn) { btn.classList.add('locked'); btn.innerText = "🔒 Locked"; }
    } else {
        const btn = document.getElementById('globalLockBtn');
        if (btn) { btn.classList.remove('locked'); btn.innerText = "🔓 Lock All"; }
    }

    const select = document.getElementById('routeSelect');
    if (select) {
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
    }

    const tree = document.getElementById('visibilityTree');
    if (tree) {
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
                rteCheckbox.onchange = (e) => { e.stopPropagation(); toggleRouteVisibility(op, rte, e.target.checked); };
                const colorDot = document.createElement('span');
                colorDot.className = 'color-dot';
                colorDot.style.backgroundColor = route.color || '#0d6efd';
                colorDot.title = "Change Route Color";
                colorDot.onclick = (e) => { e.stopPropagation(); openRouteSettings(op, rte); };
                const rteLabel = document.createElement('label');
                rteLabel.innerHTML = `${rte} <span class="badge ${route.category}">${route.category}</span>`;
                rteLabel.querySelector('.badge').addEventListener('click', (e) => { e.stopPropagation(); toggleRouteCategory(op, rte); });
                const lockIcon = document.createElement('span');
                lockIcon.className = 'lock-icon';
                lockIcon.innerText = route.locked ? "🔒" : "🔓";
                lockIcon.onclick = (e) => { e.stopPropagation(); toggleRouteLock(op, rte); };
                const settingsIcon = document.createElement('span');
                settingsIcon.className = 'settings-icon';
                settingsIcon.innerText = "⚙️";
                settingsIcon.title = "Route Settings";
                settingsIcon.onclick = (e) => { e.stopPropagation(); openRouteSettings(op, rte); };
                rteDiv.onclick = (e) => { if(e.target !== rteCheckbox && e.target !== lockIcon && e.target !== colorDot && e.target !== settingsIcon && e.target.tagName !== 'SPAN') selectRoute(op, rte); };
                rteDiv.appendChild(rteCheckbox);
                rteDiv.appendChild(colorDot);
                rteDiv.appendChild(rteLabel);
                rteDiv.appendChild(lockIcon);
                rteDiv.appendChild(settingsIcon);
                opDiv.appendChild(rteDiv);
            }
            tree.appendChild(opDiv);
        }
    }

    drawAllRoutes();
    recalculateModel();
}

// Add the section folding listeners
document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.section-header').forEach(header => {
        header.addEventListener('click', () => {
            const targetId = header.getAttribute('data-target');
            if (targetId) toggleSection(targetId);
        });
    });
});

// Global exposure
window.toggleSection = toggleSection;
window.toggleColorMode = toggleColorMode;
window.toggleCatchment = toggleCatchment;
window.toggleAddMode = toggleAddMode;
window.moveStopInRoute = moveStopInRoute;
window.toggleEndStop = toggleEndStop;
window.toggleStopType = toggleStopType;
window.addStopToActiveRoute = addStopToActiveRoute;
window.removeStopFromRoute = removeStopFromRoute;
window.deleteStopGlobally = deleteStopGlobally;
window.renameStop = renameStop;

updateUI();