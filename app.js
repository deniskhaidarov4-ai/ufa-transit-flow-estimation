import { state } from './state.js';
import { map, drawAllRoutes, initLayerGroups, updateAllLayerVisibilities } from './map.js';
import { getValidSegments, recalculateModel, computeRouteOD, solveBeta0, bumpModelVersion, bumpStopVersion, invalidateAllRouteCache } from './math.js';
import { fetchPopulation, fetchPOIs, fetchRoadPath, getDistance } from './api.js';
import { initAuth, saveState, loadWorkspaceList, setupRealtimeListener, auth, db } from './firebase.js';

initAuth();

window.addEventListener('stateUpdated', () => { window.updateUI(); syncSlidersToDOM(); });

function toggleSection(sectionId) {
    const el = document.getElementById(sectionId);
    if (!el) return;
    const icon = document.getElementById(sectionId.replace('Section', 'Icon'));
    if (el.classList.contains('collapsed')) { el.classList.remove('collapsed'); if(icon) icon.innerText = "▼"; }
    else { el.classList.add('collapsed'); if(icon) icon.innerText = "▶"; }
}
window.toggleSection = toggleSection;

window.canEditActiveRoute = function() { 
    if (!state.activeRouteName) return false;
    if (state.isViewingShared) return false;
    if (state.isWorkspaceLocked) return false;
    return true;
};

let isUpdatingPaths = false;
window.updateRoutePaths = async function() {
    if (isUpdatingPaths) return; 
    isUpdatingPaths = true;

    const activeOp = state.activeOperatorName;
    const activeRte = state.activeRouteName;
    if (!activeOp || !activeRte) { isUpdatingPaths = false; return; }
    
    const route = state.operators[activeOp].routes[activeRte];
    let pathsUpdated = false; 
    
    for (let i = 0; i < route.stopRefs.length - 1; i++) {
        const s1 = state.stopDatabase[route.stopRefs[i].id]; 
        const s2 = state.stopDatabase[route.stopRefs[i+1].id];
        
        if (!s2.pathFromPrev || s2.pathPrevFromId !== s1.id) { 
            if (pathsUpdated) await new Promise(r => setTimeout(r, 1100)); 
            
            const path = await fetchRoadPath(s1, s2); 
            s2.pathFromPrev = path; 
            s2.pathPrevFromId = s1.id; 
            bumpStopVersion(s2.id);
            pathsUpdated = true;
        }
    }
    
    drawAllRoutes(); 
    recalculateModel();
    
    if (pathsUpdated) {
        window.saveState();
    }
    
    isUpdatingPaths = false;
};

window.saveState = saveState;
window.loadWorkspaceList = loadWorkspaceList;

window.updateUI = function() {
    initLayerGroups(); 
    
    const headerEl = document.getElementById('activeRouteHeader'); 
    const noRouteMsg = document.getElementById('noRouteMessage'); 
    const routeInsights = document.getElementById('routeInsights');
    if (headerEl) {
        if (state.activeRouteName) { headerEl.innerText = `📊 Active Route: ${state.activeRouteName}`; if(noRouteMsg) noRouteMsg.style.display = "none"; if(routeInsights) routeInsights.style.display = "flex"; }
        else { headerEl.innerText = `📊 Active Route: None`; if(noRouteMsg) noRouteMsg.style.display = "block"; if(routeInsights) routeInsights.style.display = "none"; if (state.isAddMode) window.toggleAddMode(); }
    }

    const clearBtn = document.getElementById('clearBtn');
    if (clearBtn) {
        const activeRoute = (state.activeRouteName && state.activeOperatorName)
            ? state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]
            : null;
        clearBtn.style.display = (activeRoute && activeRoute.category === "proposed") ? "block" : "none";
    }
    
    const lockBtn = document.getElementById('globalLockBtn');
    if(lockBtn) {
        if (state.isWorkspaceLocked) { lockBtn.classList.add('locked'); lockBtn.innerText = "🔒 Locked"; }
        else { lockBtn.classList.remove('locked'); lockBtn.innerText = "🔓 Lock All"; }
    }
    
    const select = document.getElementById('routeSelect');
    if (select) {
        select.innerHTML = "<option value=''>-- Deselect / View Overview --</option>";
        for (let op in state.operators) { 
            const group = document.createElement('optgroup'); group.label = op; 
            for (let rte in state.operators[op].routes) { 
                const opt = document.createElement('option'); opt.value = `${op}||${rte}`; opt.innerText = rte; 
                if (op === state.activeOperatorName && rte === state.activeRouteName) opt.selected = true; 
                group.appendChild(opt); 
            } 
            select.appendChild(group); 
        }
    }
    
    const tree = document.getElementById('visibilityTree');
    if (tree) {
        tree.innerHTML = "";
        for (let op in state.operators) {
            const opDiv = document.createElement('div'); opDiv.className = 'operator-group';
            const opHeader = document.createElement('div'); opHeader.className = 'operator-header';
            const opCheckbox = document.createElement('input'); opCheckbox.type = 'checkbox'; opCheckbox.checked = state.operators[op].visible; opCheckbox.onchange = (e) => window.toggleOperatorVisibility(op, e.target.checked);
            const opLabel = document.createElement('label'); opLabel.innerText = op;
            opHeader.appendChild(opCheckbox); opHeader.appendChild(opLabel); opDiv.appendChild(opHeader);
            for (let rte in state.operators[op].routes) {
                const route = state.operators[op].routes[rte];
                const rteDiv = document.createElement('div');
                rteDiv.className = `route-item ${op === state.activeOperatorName && rte === state.activeRouteName ? 'active-route' : ''}`;
                
                const rteCheckbox = document.createElement('input');
                rteCheckbox.type = 'checkbox';
                rteCheckbox.checked = route.visible;
                rteCheckbox.onchange = (e) => { e.stopPropagation(); window.toggleRouteVisibility(op, rte, e.target.checked); };
                
                const colorDot = document.createElement('span');
                colorDot.className = 'color-dot';
                colorDot.style.backgroundColor = route.color || '#0d6efd';
                colorDot.onclick = (e) => { e.stopPropagation(); window.openRouteSettings(op, rte); };
                
                const rteLabel = document.createElement('label');
                rteLabel.innerHTML = `${rte} <span class="badge ${route.category}">${route.category}</span>`;
                rteLabel.querySelector('.badge').addEventListener('click', (e) => { e.stopPropagation(); window.toggleRouteCategory(op, rte); });
                
                const actionsDiv = document.createElement('div');
                actionsDiv.className = 'route-actions';
                
                const forkIcon = document.createElement('span');
                forkIcon.className = 'route-action-btn';
                forkIcon.innerText = '🔀';
                forkIcon.title = 'Fork as Proposed';
                forkIcon.onclick = (e) => { e.stopPropagation(); window.forkRoute(op, rte); };
                actionsDiv.appendChild(forkIcon);
                
                if (route.category === 'proposed') {
                    const delIcon = document.createElement('span');
                    delIcon.className = 'route-action-btn';
                    delIcon.innerText = '🗑️';
                    delIcon.title = 'Delete Proposed Route';
                    delIcon.onclick = (e) => { e.stopPropagation(); window.deleteRoute(op, rte); };
                    actionsDiv.appendChild(delIcon);
                }
                
                const settingsIcon = document.createElement('span');
                settingsIcon.className = 'settings-icon';
                settingsIcon.innerText = '⚙️';
                settingsIcon.onclick = (e) => { e.stopPropagation(); window.openRouteSettings(op, rte); };
                
                rteDiv.onclick = (e) => {
                    if (e.target === rteCheckbox) return;
                    if (e.target === colorDot) return;
                    if (e.target.tagName === 'SPAN') return;
                    if (actionsDiv.contains(e.target)) return;
                    window.selectRoute(op, rte);
                };
                
                rteDiv.appendChild(rteCheckbox);
                rteDiv.appendChild(colorDot);
                rteDiv.appendChild(rteLabel);
                rteDiv.appendChild(actionsDiv);
                rteDiv.appendChild(settingsIcon);
                opDiv.appendChild(rteDiv);
            }
            tree.appendChild(opDiv);
        }
    }
    drawAllRoutes(); recalculateModel();
};

function syncSlidersToDOM() {
    if(document.getElementById('colorModeSelect')) document.getElementById('colorModeSelect').value = state.globalColorMode;
    if(document.getElementById('catchmentToggle')) document.getElementById('catchmentToggle').checked = state.showCatchment;
    
    ['b0', 'b1', 'b2'].forEach(id => {
        if(document.getElementById(id)) document.getElementById(id).value = state.sliders[id];
        if(document.getElementById('v' + id.slice(1))) document.getElementById('v' + id.slice(1)).innerText = id === 'b0' ? state.sliders[id].toFixed(1) : state.sliders[id].toFixed(2);
        if(document.getElementById('modal_' + id)) document.getElementById('modal_' + id).value = state.sliders[id];
        if(document.getElementById('modal_v' + id.slice(1))) document.getElementById('modal_v' + id.slice(1)).innerText = id === 'b0' ? state.sliders[id].toFixed(1) : state.sliders[id].toFixed(2);
    });

    if (document.getElementById('tp_minKm')) document.getElementById('tp_minKm').value = state.tripPenalty.minKm;
    if (document.getElementById('tp_fullKm')) document.getElementById('tp_fullKm').value = state.tripPenalty.fullKm;
}

window.selectRoute = function(op, rte) {
    if (state.isViewingShared) return; 
    state.activeOperatorName = op; 
    state.activeRouteName = rte;
    if (!state.operators[op].visible) { state.operators[op].visible = true; updateAllLayerVisibilities(); }
    if (!state.operators[op].routes[rte].visible) { state.operators[op].routes[rte].visible = true; updateAllLayerVisibilities(); }
    saveState(); window.updateUI();
};

window.toggleOperatorVisibility = (op, isVisible) => { state.operators[op].visible = isVisible; updateAllLayerVisibilities(); saveState(); };
window.toggleRouteVisibility = (op, rte, isVisible) => { state.operators[op].routes[rte].visible = isVisible; updateAllLayerVisibilities(); saveState(); };
window.toggleRouteCategory = (op, rte) => { 
    if (state.isViewingShared) return; 
    const route = state.operators[op].routes[rte]; 
    route.category = route.category === "current" ? "proposed" : "current"; 
    saveState(); window.updateUI(); 
};

window.toggleAddMode = function() {
    if (!state.activeRouteName) return alert("Select a route first.");
    if (!window.canEditActiveRoute()) return alert("Locked.");
    state.isAddMode = !state.isAddMode; const btn = document.getElementById('addStopToggle');
    if (state.isAddMode) { btn.classList.add('active'); btn.innerText = "👆 Add Stop Mode: ON"; map.getContainer().style.cursor = 'crosshair'; }
    else { btn.classList.remove('active'); btn.innerText = "👆 Add Stop Mode: OFF"; map.getContainer().style.cursor = ''; }
};

window.openRouteSettings = function(op, rte) {
    if (state.isViewingShared) return;
    const route = state.operators[op].routes[rte];
    document.getElementById('rs_name').value = rte; document.getElementById('rs_category').value = route.category || "current"; document.getElementById('rs_color').value = route.color || "#0d6efd";
    const opSelect = document.getElementById('rs_operator'); opSelect.innerHTML = ""; for (let o in state.operators) { const opt = document.createElement('option'); opt.value = o; opt.innerText = o; if (o === op) opt.selected = true; opSelect.appendChild(opt); }
    document.getElementById('routeSettingsModal').classList.add('show'); window.currentSettingsContext = { op, rte };
};

window.moveStopInRoute = function(index, direction) { if (state.isViewingShared || !window.canEditActiveRoute()) return; const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; const refs = route.stopRefs; if (index + direction < 0 || index + direction >= refs.length) return; const temp = refs[index]; refs[index] = refs[index + direction]; refs[index + direction] = temp; saveState(); recalculateModel(); window.updateRoutePaths(); };
window.toggleEndStop = function(index) { if (state.isViewingShared || !window.canEditActiveRoute()) return; const route = state.operators[state.activeOperatorName].routes[state.activeRouteName]; route.stopRefs[index].isEndStop = !route.stopRefs[index].isEndStop; saveState(); recalculateModel(); window.updateUI(); };
window.toggleStopType = function(stopId) { 
    if (state.isViewingShared || !window.canEditActiveRoute()) return; 
    const s = state.stopDatabase[stopId]; 
    s.isWaypoint = !s.isWaypoint; 
    bumpStopVersion(stopId);
    if (!s.isWaypoint) { 
        s.population = null; 
        s.pois = null;
        fetchPopulation(s.lat, s.lon).then(pop => { s.population = pop; bumpStopVersion(stopId); drawAllRoutes(); recalculateModel(); }); 
        fetchPOIs(s.lat, s.lon).then(pois => { s.pois = pois; bumpStopVersion(stopId); drawAllRoutes(); recalculateModel(); }); 
    } 
    saveState(); drawAllRoutes(); recalculateModel(); 
};
window.addStopToActiveRoute = function(stopId) { if (state.isViewingShared || !window.canEditActiveRoute()) return; const activeRoute = state.operators[state.activeOperatorName].routes[state.activeRouteName]; if (activeRoute.stopRefs.length > 0 && activeRoute.stopRefs[activeRoute.stopRefs.length - 1].id === stopId) return; activeRoute.stopRefs.push({ id: stopId, isEndStop: false }); saveState(); window.updateRoutePaths(); map.closePopup(); };
window.removeStopFromRoute = function(stopId) { if (state.isViewingShared || !window.canEditActiveRoute()) return; const routeStops = state.operators[state.activeOperatorName].routes[state.activeRouteName].stopRefs; const index = routeStops.findIndex(r => r.id === stopId); if (index > -1) { routeStops.splice(index, 1); saveState(); window.updateRoutePaths(); } };
window.deleteStopGlobally = function(stopId) { if (state.isViewingShared || !window.canEditActiveRoute()) return; if (!confirm("Delete stop globally?")) return; for (let op in state.operators) { for (let rte in state.operators[op].routes) { const refs = state.operators[op].routes[rte].stopRefs; const idx = refs.findIndex(r => r.id === stopId); if (idx > -1) refs.splice(idx, 1); } } delete state.stopDatabase[stopId]; saveState(); drawAllRoutes(); recalculateModel(); };
window.renameStop = function(stopId) { if (state.isViewingShared || !window.canEditActiveRoute()) return; const stop = state.stopDatabase[stopId]; if (!stop) return; const newName = prompt(`Rename ${stop.name}:`, stop.name); if (!newName || newName.trim() === "") return; stop.name = newName.trim(); saveState(); drawAllRoutes(); recalculateModel(); };

// ─────────────────────────────────────────────────────────────
// Per-route Fork / Delete / Clear
// ─────────────────────────────────────────────────────────────
window.forkRoute = function(op, rte) {
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const sourceRoute = state.operators[op]?.routes?.[rte];
    if (!sourceRoute) return;

    const baseName = rte.replace(/\s*\(Proposed(?:\s+\d+)?\)\s*$/i, '').trim();

    let newName;
    if (!state.operators[op].routes[`${baseName} (Proposed)`]) {
        newName = `${baseName} (Proposed)`;
    } else {
        let counter = 2;
        while (state.operators[op].routes[`${baseName} (Proposed ${counter})`]) counter++;
        newName = `${baseName} (Proposed ${counter})`;
    }

    const forkedRefs = sourceRoute.stopRefs.map(ref => ({ id: ref.id, isEndStop: !!ref.isEndStop }));

    state.operators[op].routes[newName] = {
        stopRefs: forkedRefs,
        visible: true,
        creator: state.currentUserEmail || "",
        category: "proposed",
        color: sourceRoute.color || "#0d6efd",
        annualRidership: 0
    };

    state.activeOperatorName = op;
    state.activeRouteName = newName;

    saveState();
    window.updateUI();
};

window.deleteRoute = function(op, rte) {
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    if (route.category !== "proposed") return alert("Only Proposed routes can be deleted.");
    if (!confirm(`Delete the proposed route "${rte}"? This cannot be undone.`)) return;

    const layerKey = `${op}||${rte}`;
    if (state.routeLayerGroups[layerKey]) {
        if (map.hasLayer(state.routeLayerGroups[layerKey])) map.removeLayer(state.routeLayerGroups[layerKey]);
        delete state.routeLayerGroups[layerKey];
    }
    delete state.routeODCache[layerKey];

    delete state.operators[op].routes[rte];

    if (state.activeOperatorName === op && state.activeRouteName === rte) {
        state.activeOperatorName = null;
        state.activeRouteName = null;
    }

    saveState();
    window.updateUI();
};

window.clearRouteStops = function(op, rte) {
    if (state.isViewingShared) return alert("Read-only view.");
    if (state.isWorkspaceLocked) return alert("Workspace is locked.");
    const route = state.operators[op]?.routes?.[rte];
    if (!route) return;
    if (route.category !== "proposed") return alert("Clear is available only on Proposed routes.");
    if (route.stopRefs.length === 0) return alert("This route has no stops to clear.");
    if (!confirm(`Clear all stops from "${rte}"? Stops will remain on the map.`)) return;

    route.stopRefs = [];

    saveState();
    window.updateUI();
};

// ─────────────────────────────────────────────────────────────
// Overlap Modal
// ─────────────────────────────────────────────────────────────
window.openOverlapModal = function() {
    if (!state.activeRouteName || !state.activeOperatorName) {
        return alert("Select a route first.");
    }
    const select = document.getElementById('overlapTargetSelect');
    select.innerHTML = '';
    let count = 0;
    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            if (op === state.activeOperatorName && rte === state.activeRouteName) continue;
            const opt = document.createElement('option');
            opt.value = `${op}||${rte}`;
            opt.innerText = `${op} — ${rte}`;
            select.appendChild(opt);
            count++;
        }
    }
    if (count === 0) {
        select.innerHTML = '<option value="">No other routes available</option>';
    }
    const resultsEl = document.getElementById('overlapResults');
    if (resultsEl) { resultsEl.style.display = 'none'; resultsEl.innerHTML = ''; }
    document.getElementById('overlapModal').classList.add('show');
};

window.runOverlapAnalysis = function() {
    const target = document.getElementById('overlapTargetSelect').value;
    const resultsEl = document.getElementById('overlapResults');
    if (!target) {
        resultsEl.style.display = 'block';
        resultsEl.innerHTML = '⚠️ No comparison route selected.';
        return;
    }
    const [targetOp, targetRte] = target.split('||');
    const activeRefs = state.operators[state.activeOperatorName]?.routes[state.activeRouteName]?.stopRefs || [];
    const targetRefs = state.operators[targetOp]?.routes[targetRte]?.stopRefs || [];
    const activeStops = activeRefs.map(r => state.stopDatabase[r.id]).filter(s => s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon));
    const targetStops = targetRefs.map(r => state.stopDatabase[r.id]).filter(s => s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon));
    
    if (activeStops.length === 0 || targetStops.length === 0) {
        resultsEl.style.display = 'block';
        resultsEl.innerHTML = '⚠️ One of the routes has no valid stops to compare.';
        return;
    }
    
    const overlaps = [];
    for (const s1 of activeStops) {
        for (const s2 of targetStops) {
            const dist = getDistance(s1.lat, s1.lon, s2.lat, s2.lon);
            if (dist <= 0.4) { overlaps.push({ active: s1.name, target: s2.name, dist }); break; }
        }
    }
    const pct = ((overlaps.length / activeStops.length) * 100).toFixed(1);
    
    let html = `<div style="font-weight: bold; margin-bottom: 8px; color: ${overlaps.length > 0 ? '#fd7e14' : '#198754'};">
        ${overlaps.length} of ${activeStops.length} active stops (${pct}%) share 400m catchment with "${targetRte}"
    </div>`;
    if (overlaps.length > 0) {
        html += '<div style="max-height: 220px; overflow-y: auto;">';
        overlaps.forEach(o => {
            html += `<div style="padding: 4px 0; border-bottom: 1px solid #f1f3f5;">
                • <b>${o.active}</b> ↔ <b>${o.target}</b>
                <span style="color: #6c757d;">(${(o.dist * 1000).toFixed(0)} m)</span>
            </div>`;
        });
        html += '</div>';
    }
    resultsEl.style.display = 'block';
    resultsEl.innerHTML = html;
};

// ─────────────────────────────────────────────────────────────
// O-D Matrix Modal (uses computeRouteOD)
// ─────────────────────────────────────────────────────────────
window.openMatrixModal = function() {
    if (!state.activeRouteName || !state.activeOperatorName) {
        return alert("Select a route first.");
    }
    const container = document.getElementById('matrixContainer');
    const od = computeRouteOD(state.activeOperatorName, state.activeRouteName);
    if (!od || od.segments.length === 0 || od.orderedIds.length === 0) {
        container.innerHTML = '<div class="hint">No valid segments to display.</div>';
        document.getElementById('matrixModal').classList.add('show');
        return;
    }

    const stopMap = {};
    od.orderedIds.forEach(id => {
        const s = state.stopDatabase[id];
        if (s) stopMap[id] = s.name || id;
    });

    let html = '<table class="matrix-table"><thead><tr><th>O \\ D</th>';
    od.orderedIds.forEach(dId => { html += `<th>${stopMap[dId]}</th>`; });
    html += '</tr></thead><tbody>';
    od.orderedIds.forEach(oId => {
        html += `<tr><td>${stopMap[oId]}</td>`;
        od.orderedIds.forEach(dId => {
            const cell = od.flowByOD[oId]?.[dId];
            if (cell === undefined) {
                // Not modeled here: below/on diagonal, or beyond an end-stop boundary
                html += `<td class="matrix-cell-zero">—</td>`;
            } else if (cell === 0) {
                // Evaluated, no demand (short-trip suppression or floor to zero)
                html += `<td class="matrix-cell-zero">0</td>`;
            } else {
                html += `<td class="matrix-cell-val">${cell.toLocaleString()}</td>`;
            }
        });
        html += '</tr>';
    });
    html += '</tbody></table>';
    html += `<div style="margin-top: 10px; font-size: 11px; color: #6c757d;">
        Legend: <span style="color:#adb5bd;">—</span> not modeled here · <span style="color:#adb5bd;">0</span> evaluated, no demand · <span style="color:#0d6efd; font-weight:bold;">bold blue</span> = demand
    </div>`;
    html += `<div style="margin-top: 4px; font-size: 12px; color: #6c757d;">Total O-D trips: <b>${od.totalBoardings.toLocaleString()}</b></div>`;
    container.innerHTML = html;
    document.getElementById('matrixModal').classList.add('show');
};

// ─────────────────────────────────────────────────────────────
// Ridership Calibration
// ─────────────────────────────────────────────────────────────
window.populateGlobalCalibration = function() {
    const container = document.getElementById('globalCalibrationList'); if (!container) return;
    container.innerHTML = "";
    let hasRoutes = false;

    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            const route = state.operators[op].routes[rte];
            if (route.category !== "current") continue;
            hasRoutes = true;

            const row = document.createElement('div');
            row.className = 'calib-row';

            const nameEl = document.createElement('div');
            nameEl.className = 'calib-row-name';
            nameEl.innerText = rte;

            const inputEl = document.createElement('input');
            inputEl.type = 'number';
            inputEl.className = 'calib-row-input';
            inputEl.placeholder = 'Annual ridership';
            inputEl.value = route.annualRidership > 0 ? route.annualRidership : '';
            inputEl.dataset.op = op;
            inputEl.dataset.rte = rte;

            const metaEl = document.createElement('div');
            metaEl.className = 'calib-row-meta';
            metaEl.innerHTML = '<span class="derived"></span><span class="required"></span>';

            row.appendChild(nameEl);
            row.appendChild(inputEl);
            row.appendChild(metaEl);
            container.appendChild(row);

            inputEl.addEventListener('input', () => {
                const v = parseFloat(inputEl.value);
                route.annualRidership = isNaN(v) || v < 0 ? 0 : v;
                updateCalibRowMeta(op, rte, metaEl);
                updateCalibSummary();
            });

            updateCalibRowMeta(op, rte, metaEl);
        }
    }
    if (!hasRoutes) {
        container.innerHTML = `<div class="hint">No "Current" routes to calibrate.</div>`;
    }
    updateCalibSummary();
};

function updateCalibRowMeta(op, rte, metaEl) {
    const route = state.operators[op]?.routes?.[rte];
    if (!route || !metaEl) return;
    const annual = parseFloat(route.annualRidership) || 0;
    const daily = annual / 365;
    const od = computeRouteOD(op, rte);
    const modelCurrent = od ? od.totalBoardings : 0;
    const currentB0 = state.sliders?.b0 ?? 1.5;
    const requiredB0 = (daily > 0 && modelCurrent > 0) ? (currentB0 * daily / modelCurrent) : null;

    const derivedEl = metaEl.querySelector('.derived');
    const requiredEl = metaEl.querySelector('.required');
    if (derivedEl) derivedEl.innerText = annual > 0 ? `≈ ${Math.round(daily).toLocaleString()} / weekday` : '—';
    if (requiredEl) requiredEl.innerText = requiredB0 !== null ? `Required β0: ${requiredB0.toFixed(2)}` : '';
}

function updateCalibSummary(solvedOverride) {
    const summaryEl = document.getElementById('calibSummary');
    if (!summaryEl) return;
    const result = solvedOverride !== undefined ? solvedOverride : solveBeta0();
    if (result === null || (result && result.solved === null)) {
        summaryEl.style.display = 'none';
        return;
    }
    const solved = result.solved;
    const count = result.count;
    const currentB0 = state.sliders?.b0 ?? 1.5;
    const clamped = Math.max(0.1, Math.min(10, solved));
    const warning = clamped !== solved ? ' ⚠️ (clamped to slider range)' : '';
    summaryEl.style.display = 'block';
    summaryEl.innerHTML = `Current β0: <b>${currentB0.toFixed(2)}</b> → Solved β0: <b>${solved.toFixed(2)}</b>${warning}<br><small style="color:#6c757d;">Ridership-weighted fit across ${count} route(s).</small>`;
}

let calibOpenB0 = null;
let calibPreviewActive = false;

function openGlobalCalibrationModal() {
    calibOpenB0 = state.sliders?.b0 ?? 1.5;
    calibPreviewActive = false;
    window.populateGlobalCalibration();
    document.getElementById('globalCalibrationModal').classList.add('show');
}

function closeGlobalCalibrationModal() {
    if (calibPreviewActive) {
        state.sliders.b0 = calibOpenB0;
        bumpModelVersion();
        drawAllRoutes();
        recalculateModel();
        syncSlidersToDOM();
    }
    calibPreviewActive = false;
    document.getElementById('globalCalibrationModal').classList.remove('show');
}

document.getElementById('openGlobalCalibrationBtn')?.addEventListener('click', openGlobalCalibrationModal);
document.getElementById('closeGlobalCalibrationBtn')?.addEventListener('click', closeGlobalCalibrationModal);

document.getElementById('calibPreviewBtn')?.addEventListener('click', () => {
    const result = solveBeta0();
    if (!result) return alert("Enter annual ridership for at least one route with non-zero model output.");
    const clamped = Math.max(0.1, Math.min(10, result.solved));
    state.sliders.b0 = clamped;
    calibPreviewActive = true;
    bumpModelVersion();
    drawAllRoutes();
    recalculateModel();
    syncSlidersToDOM();
    updateCalibSummary(result);
});

document.getElementById('calibrateWorkspaceBtn')?.addEventListener('click', () => {
    const result = solveBeta0();
    if (!result) return alert("Enter annual ridership for at least one route with non-zero model output.");
    const clamped = Math.max(0.1, Math.min(10, result.solved));
    state.sliders.b0 = clamped;
    calibPreviewActive = false;
    bumpModelVersion();
    drawAllRoutes();
    recalculateModel();
    syncSlidersToDOM();
    saveState();
    document.getElementById('globalCalibrationModal').classList.remove('show');
});

document.getElementById('calibResetBtn')?.addEventListener('click', () => {
    state.sliders.b0 = calibOpenB0;
    calibPreviewActive = false;
    bumpModelVersion();
    drawAllRoutes();
    recalculateModel();
    syncSlidersToDOM();
    for (let op in state.operators) {
        for (let rte in state.operators[op].routes) {
            const r = state.operators[op].routes[rte];
            if (r.category === "current") r.annualRidership = 0;
        }
    }
    window.populateGlobalCalibration();
});

// ─────────────────────────────────────────────────────────────
// DOM Wiring
// ─────────────────────────────────────────────────────────────
document.getElementById('workspaceSelect')?.addEventListener('change', (e) => { const id = e.target.value; if (!id) return; localStorage.setItem('myWorkspaceId', id); window.location.href = `${window.location.pathname}?workspace=${id}`; });
document.getElementById('addStopToggle')?.addEventListener('click', window.toggleAddMode);
document.getElementById('routeSelect')?.addEventListener('change', (e) => { if (state.isViewingShared) return; if (!e.target.value) { state.activeOperatorName = null; state.activeRouteName = null; saveState(); window.updateUI(); } else { const [op, rte] = e.target.value.split('||'); window.selectRoute(op, rte); } });
document.getElementById('colorModeSelect')?.addEventListener('change', (e) => { state.globalColorMode = e.target.value; drawAllRoutes(); saveState(); });
document.getElementById('catchmentToggle')?.addEventListener('change', (e) => { state.showCatchment = e.target.checked; drawAllRoutes(); saveState(); });
document.getElementById('openCalibrationBtn')?.addEventListener('click', () => {
    syncSlidersToDOM();
    document.getElementById('calibrationModal').classList.add('show');
});
document.getElementById('closeCalibrationBtn')?.addEventListener('click', () => { document.getElementById('calibrationModal').classList.remove('show'); });

// Route settings
document.getElementById('closeRouteSettingsBtn')?.addEventListener('click', () => {
    document.getElementById('routeSettingsModal').classList.remove('show');
    window.currentSettingsContext = null;
});

document.getElementById('applyRouteSettingsBtn')?.addEventListener('click', () => {
    if (!window.currentSettingsContext) return;
    if (state.isViewingShared) return;
    
    const { op, rte } = window.currentSettingsContext;
    const newName = document.getElementById('rs_name').value.trim();
    const newCategory = document.getElementById('rs_category').value;
    const newOperator = document.getElementById('rs_operator').value;
    const newColor = document.getElementById('rs_color').value;
    
    if (!newName) { alert("Route name cannot be empty."); return; }
    if (!state.operators[newOperator]) { alert("Target operator no longer exists."); return; }
    
    const nameChanged = newName !== rte;
    const opChanged = newOperator !== op;
    
    if (nameChanged || opChanged) {
        if (state.operators[newOperator]?.routes[newName]) {
            alert("A route with that name already exists in the target operator.");
            return;
        }
    }
    
    const route = state.operators[op].routes[rte];
    route.category = newCategory;
    route.color = newColor;
    
    if (opChanged) {
        delete state.operators[op].routes[rte];
        state.operators[newOperator].routes[newName] = route;
        if (state.activeOperatorName === op && state.activeRouteName === rte) {
            state.activeOperatorName = newOperator;
            state.activeRouteName = newName;
        }
    } else if (nameChanged) {
        state.operators[op].routes[newName] = route;
        delete state.operators[op].routes[rte];
        if (state.activeOperatorName === op && state.activeRouteName === rte) {
            state.activeRouteName = newName;
        }
    }
    
    saveState();
    window.updateUI();
    document.getElementById('routeSettingsModal').classList.remove('show');
    window.currentSettingsContext = null;
});

// Overlap modal
document.getElementById('openOverlapBtn')?.addEventListener('click', window.openOverlapModal);
document.getElementById('closeOverlapModalBtn')?.addEventListener('click', () => {
    document.getElementById('overlapModal').classList.remove('show');
});
document.getElementById('runOverlapAnalysisBtn')?.addEventListener('click', window.runOverlapAnalysis);

// O-D matrix modal
document.getElementById('openMatrixBtn')?.addEventListener('click', window.openMatrixModal);
document.getElementById('closeMatrixModalBtn')?.addEventListener('click', () => {
    document.getElementById('matrixModal').classList.remove('show');
});

// Global lock
document.getElementById('globalLockBtn')?.addEventListener('click', () => {
    if (state.isViewingShared) return;
    state.isWorkspaceLocked = !state.isWorkspaceLocked;
    window.updateUI();
    saveState(true);
});

// Clear current route
document.getElementById('clearBtn')?.addEventListener('click', () => {
    if (!state.activeOperatorName || !state.activeRouteName) return;
    window.clearRouteStops(state.activeOperatorName, state.activeRouteName);
});

// Sliders (β0/β1/β2)
['b0', 'b1', 'b2'].forEach(id => {
    document.getElementById('modal_' + id)?.addEventListener('input', (e) => { 
        const val = parseFloat(e.target.value); 
        state.sliders[id] = val; 
        bumpModelVersion();
        
        if(document.getElementById('modal_v' + id.slice(1))) document.getElementById('modal_v' + id.slice(1)).innerText = id === 'b0' ? val.toFixed(1) : val.toFixed(2);
        if(document.getElementById('v' + id.slice(1))) document.getElementById('v' + id.slice(1)).innerText = id === 'b0' ? val.toFixed(1) : val.toFixed(2);
        if(document.getElementById(id)) document.getElementById(id).value = val;
        
        drawAllRoutes(); recalculateModel(); saveState(); 
    });
});

// Trip penalty inputs
document.getElementById('tp_minKm')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v < 0) return;
    if (v >= state.tripPenalty.fullKm) return;
    state.tripPenalty.minKm = v;
    bumpModelVersion();
    drawAllRoutes(); recalculateModel(); saveState();
});

document.getElementById('tp_fullKm')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (isNaN(v) || v <= state.tripPenalty.minKm) return;
    state.tripPenalty.fullKm = v;
    bumpModelVersion();
    drawAllRoutes(); recalculateModel(); saveState();
});

// Attraction weights
['w_edu', 'w_health', 'w_retail', 'w_food', 'w_office'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => {
        saveState();
        recalculateModel();
    });
});

document.querySelectorAll('.section-header').forEach(header => {
    header.addEventListener('click', () => { const targetId = header.getAttribute('data-target'); if (targetId) toggleSection(targetId); });
});

window.updateUI();