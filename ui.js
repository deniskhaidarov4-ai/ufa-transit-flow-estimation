import { state } from './state.js';
import { initLayerGroups, drawAllRoutes } from './map.js';
import { recalculateModel, computeRouteOD, solveBeta0 } from './math.js';

window.addEventListener('stateUpdated', () => { updateUI(); syncSlidersToDOM(); });

export function toggleSection(sectionId) {
    const el = document.getElementById(sectionId);
    if (!el) return;
    const icon = document.getElementById(sectionId.replace('Section', 'Icon'));
    if (el.classList.contains('collapsed')) { el.classList.remove('collapsed'); if(icon) icon.innerText = "▼"; }
    else { el.classList.add('collapsed'); if(icon) icon.innerText = "▶"; }
}
window.toggleSection = toggleSection;

export function updateUI() {
    initLayerGroups(); 
    populateGlobalCalibration();
    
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
    
    // Patch 2.1.4: keep retry-missing-OSM button in sync with state
    if (window.updateRetryButton) window.updateRetryButton();
    
    const select = document.getElementById('routeSelect');
    if (select) {
        select.innerHTML = "";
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
        const opCount = Object.keys(state.operators).length;
        for (let op in state.operators) {
            const opDiv = document.createElement('div'); opDiv.className = 'operator-group';
            const opHeader = document.createElement('div'); opHeader.className = 'operator-header';
            const opCheckbox = document.createElement('input'); opCheckbox.type = 'checkbox'; opCheckbox.checked = state.operators[op].visible; opCheckbox.onchange = (e) => window.toggleOperatorVisibility(op, e.target.checked);
            const opLabel = document.createElement('label'); opLabel.innerText = op;
            opHeader.appendChild(opCheckbox); opHeader.appendChild(opLabel);
            if (opCount > 1) {
                const opDeleteBtn = document.createElement('span');
                opDeleteBtn.className = 'route-action-btn';
                opDeleteBtn.innerText = '🗑️';
                opDeleteBtn.title = 'Delete Operator';
                opDeleteBtn.onclick = (e) => { e.stopPropagation(); window.deleteOperator(op); };
                opHeader.appendChild(opDeleteBtn);
            }
            opDiv.appendChild(opHeader);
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

    const wsIdText = document.getElementById('wsIdText');
    if (wsIdText) wsIdText.innerText = state.activeWorkspaceId || '—';

    drawAllRoutes(); recalculateModel();
}
window.updateUI = updateUI;

export function syncSlidersToDOM() {
    if(document.getElementById('colorModeSelect')) document.getElementById('colorModeSelect').value = state.globalColorMode;
    if(document.getElementById('catchmentToggle')) document.getElementById('catchmentToggle').checked = state.showCatchment;
    if(document.getElementById('inventoryToggle')) document.getElementById('inventoryToggle').checked = state.inventoryMode;
    if(document.getElementById('populationGridToggle')) document.getElementById('populationGridToggle').checked = state.showPopulationGrid;
    
    ['b0', 'b1', 'b2'].forEach(id => {
        if(document.getElementById(id)) document.getElementById(id).value = state.sliders[id];
        if(document.getElementById('v' + id.slice(1))) document.getElementById('v' + id.slice(1)).innerText = id === 'b0' ? state.sliders[id].toFixed(1) : state.sliders[id].toFixed(2);
        if(document.getElementById('modal_' + id)) document.getElementById('modal_' + id).value = state.sliders[id];
        if(document.getElementById('modal_v' + id.slice(1))) document.getElementById('modal_v' + id.slice(1)).innerText = id === 'b0' ? state.sliders[id].toFixed(1) : state.sliders[id].toFixed(2);
    });

    if (document.getElementById('tp_minKm')) document.getElementById('tp_minKm').value = state.tripPenalty.minKm;
    if (document.getElementById('tp_fullKm')) document.getElementById('tp_fullKm').value = state.tripPenalty.fullKm;

    // Patch 2.1.4: sync weights state → DOM
    const weightIds = ['w_edu', 'w_health', 'w_retail', 'w_food', 'w_office', 'w_massive'];
    const weightKeys = ['edu', 'health', 'retail', 'food', 'office', 'massive'];
    weightIds.forEach((id, i) => {
        const el = document.getElementById(id);
        const v = state.weights?.[weightKeys[i]];
        if (el && v !== undefined && v !== null) el.value = v;
    });
}
window.syncSlidersToDOM = syncSlidersToDOM;

export function populateGlobalCalibration() {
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
}
window.populateGlobalCalibration = populateGlobalCalibration;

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

export function updateCalibSummary(solvedOverride) {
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