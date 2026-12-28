import { state } from './state.js';
import { initLayerGroups, drawAllRoutes } from './map.js';
import { modeLabel, normalizeMode } from './transitModes.js';
import { syncRouteSelectModePill } from './routeModePill.js';
import { routeTitle } from './routeIdentity.js';
import { recalculateModel, solveBeta0Async } from './math.js';
import { t, applyI18n } from './i18n.js';
import { setBusyLabel } from './busy.js';

let _uiRefreshTimer = null;

window.addEventListener('stateUpdated', () => { updateUI(); syncSlidersToDOM(); });
// A language switch repaints only the sidebar labels and tooltips this module owns. It must not
// call updateUI(): that redraws the map and recalculates the model, which a label change does not need.
window.addEventListener('languageChanged', () => { repaintSidebarLabels(); syncSlidersToDOM(); });

// Data values keep their stored form ('bus', 'current'); only the label a person reads is translated.
function modeTextOf(mode) {
    return t('mode.' + normalizeMode(mode));
}

function categoryText(category) {
    if (category === 'current') return t('sidebar.categoryCurrent');
    if (category === 'proposed') return t('sidebar.categoryProposed');
    return category;
}

export function toggleSection(sectionId) {
    const el = document.getElementById(sectionId);
    if (!el) return;
    const icon = document.getElementById(sectionId.replace('Section', 'Icon'));
    if (el.classList.contains('collapsed')) { el.classList.remove('collapsed'); if(icon) icon.innerText = "▼"; }
    else { el.classList.add('collapsed'); if(icon) icon.innerText = "▶"; }
}
window.toggleSection = toggleSection;

export function updateUI(options = {}) {
    initLayerGroups(); 
    
    const headerEl = document.getElementById('activeRouteHeader'); 
    const noRouteMsg = document.getElementById('noRouteMessage'); 
    const routeInsights = document.getElementById('routeInsights');
    if (headerEl) {
        if (state.activeRouteName) { headerEl.innerText = `📊 Active Route: ${state.activeRouteName}`; if(noRouteMsg) noRouteMsg.style.display = "none"; if(routeInsights) routeInsights.style.display = "flex"; }
        else { headerEl.innerText = `📊 Active Route: None`; if(noRouteMsg) noRouteMsg.style.display = "block"; if(routeInsights) routeInsights.style.display = "none"; }
    }

    const clearBtn = document.getElementById('clearBtn');
    if (clearBtn) {
        const activeRoute = (state.activeRouteName && state.activeOperatorName)
            ? state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]
            : null;
        clearBtn.style.display = (activeRoute && activeRoute.category === "proposed") ? "block" : "none";
    }
    
    paintLockButton();
    
    if (window.updateRetryButton) window.updateRetryButton();
    
    const select = document.getElementById('routeSelect');
    if (select) {
        select.innerHTML = "";
        for (let op in state.operators) { 
            const group = document.createElement('optgroup'); group.label = op; 
            for (let rte in state.operators[op].routes) { 
                const opt = document.createElement('option'); opt.value = `${op}||${rte}`;
                const route = state.operators[op].routes[rte];
                opt.innerText = `${routeTitle(route, rte)} · ${modeTextOf(route && route.mode)}`;
                if (op === state.activeOperatorName && rte === state.activeRouteName) opt.selected = true; 
                group.appendChild(opt); 
            } 
            select.appendChild(group); 
        }
        syncRouteSelectModePill(select, document.getElementById('routeSelectMode'));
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
                opDeleteBtn.dataset.i18nTitle = 'sidebar.deleteOperatorTitle';
                opDeleteBtn.title = t('sidebar.deleteOperatorTitle');
                opDeleteBtn.onclick = (e) => { e.stopPropagation(); window.deleteOperator(op); };
                opHeader.appendChild(opDeleteBtn);
            }
            opDiv.appendChild(opHeader);
            for (let rte in state.operators[op].routes) {
                const route = state.operators[op].routes[rte];
                const rteDiv = document.createElement('div');
                rteDiv.className = `route-item ${op === state.activeOperatorName && rte === state.activeRouteName ? 'active-route' : ''}`;
                const rteCheckbox = document.createElement('input');
                rteCheckbox.type = 'checkbox'; rteCheckbox.checked = route.visible;
                rteCheckbox.onchange = (e) => { e.stopPropagation(); window.toggleRouteVisibility(op, rte, e.target.checked); };
                const colorDot = document.createElement('span');
                colorDot.className = 'color-dot'; colorDot.style.backgroundColor = '#' + String(route.color || '0d6efd').replace(/^#/, '');
                colorDot.onclick = (e) => { e.stopPropagation(); window.openRouteSettings(op, rte); };
                const rteLabel = document.createElement('label');
                const modeText = modeTextOf(route.mode);
                rteLabel.innerHTML = `${routeTitle(route, rte)} <span class="mode-badge" data-mode-key="${normalizeMode(route.mode)}" title="${t('sidebar.routeModeTitle', { mode: modeText })}">${modeText}</span> <span class="badge ${route.category}" data-category="${route.category}">${categoryText(route.category)}</span>`;
                rteLabel.querySelector('.badge').addEventListener('click', (e) => { e.stopPropagation(); window.toggleRouteCategory(op, rte); });
                const actionsDiv = document.createElement('div');
                actionsDiv.className = 'route-actions';
                const forkIcon = document.createElement('span');
                forkIcon.className = 'route-action-btn'; forkIcon.innerText = '🔀'; forkIcon.dataset.i18nTitle = 'sidebar.forkProposedTitle'; forkIcon.title = t('sidebar.forkProposedTitle');
                forkIcon.onclick = (e) => { e.stopPropagation(); window.forkRoute(op, rte); };
                actionsDiv.appendChild(forkIcon);
                if (route.category === 'proposed') {
                    const delIcon = document.createElement('span');
                    delIcon.className = 'route-action-btn'; delIcon.innerText = '🗑️'; delIcon.dataset.i18nTitle = 'sidebar.deleteProposedTitle'; delIcon.title = t('sidebar.deleteProposedTitle');
                    delIcon.onclick = (e) => { e.stopPropagation(); window.deleteRoute(op, rte); };
                    actionsDiv.appendChild(delIcon);
                }
                const settingsIcon = document.createElement('span');
                settingsIcon.className = 'settings-icon'; settingsIcon.innerText = '⚙️';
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

    // The calibration summary solves β0, and the map/model repaint can block the main thread for
    // hundreds of milliseconds on a large workspace. Defer that block by one task so the corner
    // flag paints first; coalesce repeated updates into the newest one.
    setBusyLabel('ui', 'Recalculating model');
    if (_uiRefreshTimer) clearTimeout(_uiRefreshTimer);
    _uiRefreshTimer = setTimeout(() => {
        _uiRefreshTimer = null;
        try {
            populateGlobalCalibration();
            drawAllRoutes(); recalculateModel(options);

            // 2.4.7: a model edit that repaints the map must also repaint the view the planner is
            // looking at. tabs.js owns that decision (active tab only, debounced), so this file
            // needs no import from it and the map-only path stays exactly as it was.
            if (typeof window.refreshTabViews === 'function') {
                try { window.refreshTabViews(); } catch (e) { console.warn('Tab refresh failed:', e); }
            }
        } catch (e) {
            console.error('UI refresh failed:', e);
        } finally {
            setBusyLabel('ui', null);
        }
    }, 0);
}
window.updateUI = updateUI;

function paintLockButton() {
    const lockBtn = document.getElementById('globalLockBtn');
    if (!lockBtn) return;
    if (state.isWorkspaceLocked) { lockBtn.classList.add('locked'); lockBtn.innerText = t('sidebar.locked'); }
    else { lockBtn.classList.remove('locked'); lockBtn.innerText = t('sidebar.lockAll'); }
}

// Text-only repaint for a language switch: the lock button, the retry button and the tooltips of the
// route tree that is already on screen. No model solve, no map redraw, no tree rebuild.
function repaintSidebarLabels() {
    paintLockButton();
    if (window.updateRetryButton) window.updateRetryButton();
    const tree = document.getElementById('visibilityTree');
    if (tree) {
        applyI18n(tree);
        tree.querySelectorAll('.mode-badge[data-mode-key]').forEach((el) => {
            const text = modeTextOf(el.dataset.modeKey);
            el.textContent = text;
            el.title = t('sidebar.routeModeTitle', { mode: text });
        });
        tree.querySelectorAll('.badge[data-category]').forEach((el) => {
            el.textContent = categoryText(el.dataset.category);
        });
    }
    // The route selector's mode word is a translated label too; the option values stay the same.
    const select = document.getElementById('routeSelect');
    if (select) {
        select.querySelectorAll('optgroup').forEach((group) => {
            group.querySelectorAll('option').forEach((opt) => {
                const rte = String(opt.value || '').split('||')[1];
                const route = state.operators?.[group.label]?.routes?.[rte];
                if (route) opt.innerText = `${routeTitle(route, rte)} · ${modeTextOf(route.mode)}`;
            });
        });
        syncRouteSelectModePill(select, document.getElementById('routeSelectMode'));
    }
}
window.repaintSidebarLabels = repaintSidebarLabels;

export function syncSlidersToDOM() {
    if(document.getElementById('colorModeSelect')) document.getElementById('colorModeSelect').value = state.globalColorMode;
    if(document.getElementById('catchmentToggle')) document.getElementById('catchmentToggle').checked = state.showCatchment;
    if(document.getElementById('inventoryToggle')) document.getElementById('inventoryToggle').checked = state.inventoryMode;
    
    if (document.getElementById('gridLayerSelect')) document.getElementById('gridLayerSelect').value = state.activeGridLayer || 'none';
    
    ['b0', 'b1', 'b2'].forEach(id => {
        const el = document.getElementById('modal_' + id);
        if (el) el.value = state.sliders[id];
    });

    if (document.getElementById('tp_minKm')) document.getElementById('tp_minKm').value = state.tripPenalty.minKm;
    if (document.getElementById('tp_fullKm')) document.getElementById('tp_fullKm').value = state.tripPenalty.fullKm;
    if (document.getElementById('tp_placeKm')) document.getElementById('tp_placeKm').value = state.tripPenalty.placeKm ?? state.tripPenalty.minKm ?? 0.4;
    if (document.getElementById('allocation_sensitivity')) document.getElementById('allocation_sensitivity').value = state.allocationSensitivity;
    if (document.getElementById('transferRoutingToggle')) document.getElementById('transferRoutingToggle').checked = state.transferRouting?.enabled === true;

    if (document.getElementById('model_speed')) document.getElementById('model_speed').value = state.modelConstants.speedKmH;
    if (document.getElementById('model_wait')) document.getElementById('model_wait').value = state.modelConstants.waitTimeMin;
    if (document.getElementById('model_scale')) document.getElementById('model_scale').value = state.modelConstants.gravityScale;
    if (document.getElementById('model_walkAccessKm')) {
        const walk = Number(state.modelConstants?.walkAccessKm);
        document.getElementById('model_walkAccessKm').value = Number.isFinite(walk) && walk > 0 ? walk : '';
        const hint = document.getElementById('walkAccessHint');
        if (hint) {
            const inForce = typeof window.getMaxAccessWalkKm === 'function' ? window.getMaxAccessWalkKm() : null;
            hint.innerHTML = Number.isFinite(Number(inForce))
                ? `${Number.isFinite(walk) && walk > 0 ? 'Set to' : 'Following the full-demand distance,'} <b>${Number(inForce).toFixed(2)} km</b>. Every stop reaches this far, and a cell with no stop within it is unserved.`
                : '';
        }
    }
    if (document.getElementById('model_observedTripKm')) document.getElementById('model_observedTripKm').value = state.modelConstants?.observedTripKm ?? '';
    if (typeof window.refreshObservedTripStatus === 'function') window.refreshObservedTripStatus();
    
    // v6: eight per-category ghost/attraction divisors.
    const ghostScaleKeys = ['office', 'retail', 'factory', 'health', 'edu', 'park', 'culture', 'transport'];
    ghostScaleKeys.forEach((key) => {
        const el = document.getElementById('gs_' + key);
        if (!el) return;
        const v = (state.ghostPopScale && typeof state.ghostPopScale === 'object')
            ? state.ghostPopScale[key]
            : state.ghostPopScale;
        if (v !== undefined && v !== null) el.value = v;
    });

    const weightIds = ['w_office', 'w_retail', 'w_factory', 'w_health', 'w_edu', 'w_park', 'w_culture', 'w_transport'];
    const weightKeys = ['office', 'retail', 'factory', 'health', 'edu', 'park', 'culture', 'transport'];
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
            nameEl.innerText = routeTitle(route, rte);
            const inputEl = document.createElement('input');
            inputEl.type = 'number'; inputEl.className = 'calib-row-input';
            inputEl.placeholder = 'Annual ridership';
            inputEl.value = route.annualRidership > 0 ? route.annualRidership : '';
            inputEl.dataset.op = op; inputEl.dataset.rte = rte;
            const metaEl = document.createElement('div');
            metaEl.className = 'calib-row-meta';
            metaEl.innerHTML = '<span class="derived"></span>';
            row.appendChild(nameEl); row.appendChild(inputEl); row.appendChild(metaEl);
            container.appendChild(row);

            let calibTimer = null;
            inputEl.addEventListener('input', () => {
                const v = parseFloat(inputEl.value);
                route.annualRidership = isNaN(v) || v < 0 ? 0 : v;
                updateCalibRowMeta(op, rte, metaEl);
                if (calibTimer) clearTimeout(calibTimer);
                calibTimer = setTimeout(updateCalibSummary, 300);
            });
            updateCalibRowMeta(op, rte, metaEl);
        }
    }
    if (!hasRoutes) container.innerHTML = `<div class="hint">No "Current" routes to calibrate.</div>`;
    updateCalibSummary();
}
window.populateGlobalCalibration = populateGlobalCalibration;

function updateCalibRowMeta(op, rte, metaEl) {
    const route = state.operators[op]?.routes?.[rte];
    if (!route || !metaEl) return;
    const annual = parseFloat(route.annualRidership) || 0;
    const daily = annual / 365;
    const derivedEl = metaEl.querySelector('.derived');
    if (derivedEl) derivedEl.innerText = annual > 0 ? `≈ ${Math.round(daily).toLocaleString()} / weekday` : '—';
}

let _calibSummarySeq = 0;

export async function updateCalibSummary(solvedOverride) {
    const summaryEl = document.getElementById('calibSummary');
    if (!summaryEl) return;
    const seq = ++_calibSummarySeq;
    let result = solvedOverride;
    if (result === undefined) {
        try { result = await solveBeta0Async(); } catch (e) {
            console.warn('Calibration summary failed:', e);
            result = null;
        }
        if (seq !== _calibSummarySeq) return;
    }
    if (result === null || (result && result.solved === null)) {
        summaryEl.style.display = 'none';
        return;
    }
    const solved = result.solved;
    const count = result.count;
    const pairCount = result.servedPairs ?? 0;
    const currentB0 = state.sliders?.b0 ?? 1.5;
    const clamped = Math.max(0.1, Math.min(10, solved));
    const warning = clamped !== solved ? ' ⚠️ (Clamped to slider range. The true fit is outside 0.1 - 10.0)' : '';
    summaryEl.style.display = 'block';
    summaryEl.innerHTML = `Network β0: current <b>${currentB0.toFixed(2)}</b> → solved <b>${solved.toFixed(2)}</b>${warning}<br><small style="color:#6c757d;">Fitted to ${count} observed route${count === 1 ? '' : 's'} across ${pairCount} served place pair${pairCount === 1 ? '' : 's'}.</small>`;
}