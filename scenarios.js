// scenarios.js — the scenario bar (2.5.1).
//
// A scenario is a named patch of the MODEL INPUTS, diffed against one `scenarioBase` (see
// scenarioStore.js). Saving does not duplicate the workspace; switching writes the rebuilt model
// inputs back into the same workspace and reloads. `scenarioBar.previous` is the single rollback
// point, so a switch can always be undone once even after a full reload.
//
// The bar is disabled in a shared view or a locked workspace. It is NOT a second save button:
// ordinary edits still autosave the working state, and a scenario only changes when 'Save' or
// 'Save as' is pressed.

import { state } from './state.js';
import { buildWorkspacePayload } from './workspacePayload.js';
import { replaceWorkspacePayload } from './firebase.js';
import { openScenarioZero } from './scenarioZero.js';
import { getDemandRate } from './demandwiring.js';
import {
    SCENARIO_MAX,
    applyModel,
    diffModel,
    makeScenario,
    makeScenarioId,
    modelFromPayload,
    normalizeScenarioBar,
    normalizeScenarioBase,
    normalizeScenarioName,
    normalizeScenarios,
    scenarioName,
    writeModelToPayload
} from './scenarioStore.js';

const NOTICE_KEY = 'ufa.scenario.notice';
let _selectedId = null;
let _busy = false;
// The last action notice. Rendering is called from several places (stateUpdated, busy toggles),
// so the text is held here rather than consumed from sessionStorage on every pass.
let _message = takeNotice();

const $ = (id) => document.getElementById(id);

function canEdit() {
    if (!state.isHydrated) return false;
    if (state.isViewingShared) return false;
    if (state.isWorkspaceLocked) return false;
    try {
        if (typeof window.canEditWorkspace === 'function' && !window.canEditWorkspace()) return false;
    } catch (_) { return false; }
    return true;
}

function notice(text) {
    try { sessionStorage.setItem(NOTICE_KEY, text); } catch (_) { /* private mode */ }
}

function takeNotice() {
    try {
        const text = sessionStorage.getItem(NOTICE_KEY);
        if (text) sessionStorage.removeItem(NOTICE_KEY);
        return text || '';
    } catch (_) { return ''; }
}

function workspaceMeta(payload) {
    return {
        ownerId: state.currentWorkspaceOwnerId,
        editors: state.currentWorkspaceEditors || [],
        name: payload.workspaceName || 'Workspace'
    };
}

function currentLabel() {
    return scenarioName(state.scenarios, state.scenarioBar?.activeId) || 'Working copy';
}

// The rate is captured as the EFFECTIVE number, not as 'absent'. A scenario must reproduce the
// rate it was built on; leaving null would make the same saved scenario mean different arithmetic
// if the wiring default ever changed, and it would make an empty patch indistinguishable from 2.0.
function currentModel(payload) {
    const model = modelFromPayload(payload);
    if (model.demandRate == null) model.demandRate = getDemandRate();
    return model;
}

function ensureBase() {
    if (state.scenarioBase) return state.scenarioBase;
    state.scenarioBase = currentModel(buildWorkspacePayload());
    return state.scenarioBase;
}

async function persist(payload) {
    const written = await replaceWorkspacePayload(state.activeWorkspaceId, JSON.stringify(payload), workspaceMeta(payload));
    if (!written) throw new Error('A newer save replaced this write; reload and try again.');
}

function reloadWith(noticeText) {
    notice(noticeText);
    window.location.reload();
}

function setBusy(flag) {
    _busy = flag;
    if (flag) _message = '';
    renderScenarioBar();
}

function describeError(e) {
    const msg = e && e.message ? e.message : String(e);
    if (/quota/i.test(msg)) return 'Storage is full. Delete a scenario or export the workspace before continuing.';
    return msg;
}

async function saveAsScenario() {
    if (_busy || !canEdit()) return;
    const suggested = `Scenario ${state.scenarios.length + 1}`;
    const raw = window.prompt('Save the current model inputs as a scenario.\n\nName:', suggested);
    if (raw == null) return;
    const name = normalizeScenarioName(raw);
    if (!name) { alert('A scenario needs a name.'); return; }
    const duplicate = state.scenarios.find(item => item.name.toLowerCase() === name.toLowerCase());
    if (duplicate && !confirm(`A scenario named "${duplicate.name}" already exists. Replace it?`)) return;
    if (!duplicate && state.scenarios.length >= SCENARIO_MAX) {
        alert(`This workspace already has ${SCENARIO_MAX} scenarios. Delete one before saving another.`);
        return;
    }

    try {
        setBusy(true);
        const base = ensureBase();
        const payload = buildWorkspacePayload();
        const model = currentModel(payload);
        const patch = diffModel(model, base);
        const now = Date.now();
        let id;
        if (duplicate) {
            id = duplicate.id;
            state.scenarios = state.scenarios.map(item => item.id === id
                ? { ...item, name, patch, updatedAt: now } : item);
        } else {
            id = makeScenarioId(now);
            state.scenarios = state.scenarios.concat([makeScenario({ id, name, patch, createdAt: now, updatedAt: now })]);
        }
        state.scenarios = normalizeScenarios(state.scenarios, base);
        state.scenarioBar = normalizeScenarioBar({ activeId: id, previous: state.scenarioBar?.previous || null }, state.scenarios, base);
        _selectedId = id;
        const next = buildWorkspacePayload();
        next.scenarioBase = base;
        next.scenarios = state.scenarios;
        if (state.scenarioBar) next.scenarioBar = state.scenarioBar;
        await persist(next);
        renderScenarioBar(`Saved "${name}". Ordinary edits autosave to the workspace; press Save to fold them into this scenario.`);
    } catch (e) {
        console.error('[scenario] save failed', e);
        alert('The scenario could not be saved: ' + describeError(e));
    } finally {
        setBusy(false);
    }
}

async function saveActiveScenario() {
    if (_busy || !canEdit()) return;
    const active = state.scenarios.find(item => item.id === state.scenarioBar?.activeId);
    if (!active) return;
    try {
        setBusy(true);
        const base = ensureBase();
        const payload = buildWorkspacePayload();
        const patch = diffModel(currentModel(payload), base);
        const now = Date.now();
        state.scenarios = state.scenarios.map(item => item.id === active.id
            ? { ...item, patch, updatedAt: now } : item);
        state.scenarios = normalizeScenarios(state.scenarios, base);
        _selectedId = active.id;
        const next = buildWorkspacePayload();
        next.scenarioBase = base;
        next.scenarios = state.scenarios;
        if (state.scenarioBar) next.scenarioBar = state.scenarioBar;
        await persist(next);
        renderScenarioBar(`Updated "${active.name}".`);
    } catch (e) {
        console.error('[scenario] update failed', e);
        alert('The scenario could not be updated: ' + describeError(e));
    } finally {
        setBusy(false);
    }
}

async function switchScenario(id) {
    if (_busy || !canEdit() || !id) return;
    const target = state.scenarios.find(item => item.id === id);
    if (!target) return;
    if (id === state.scenarioBar?.activeId) { renderScenarioBar('That scenario is already active.'); return; }
    if (!confirm(`Switch to "${target.name}"?\n\nThe current model inputs are kept as the rollback point.`)) return;
    try {
        setBusy(true);
        const base = ensureBase();
        const payload = buildWorkspacePayload();
        const current = currentModel(payload);
        const targetModel = applyModel(base, target.patch);
        const previous = {
            activeId: state.scenarioBar?.activeId || null,
            label: currentLabel(),
            patch: diffModel(current, base)
        };
        writeModelToPayload(payload, targetModel);
        payload.scenarioBase = base;
        payload.scenarios = state.scenarios;
        payload.scenarioBar = normalizeScenarioBar({ activeId: id, previous }, state.scenarios, base);
        await persist(payload);
        reloadWith(`Switched to "${target.name}". Roll back any time from the scenario bar.`);
    } catch (e) {
        console.error('[scenario] switch failed', e);
        alert('The scenario could not be switched: ' + describeError(e));
        setBusy(false);
    }
}

async function rollbackScenario() {
    if (_busy || !canEdit()) return;
    const bar = state.scenarioBar;
    if (!bar || !bar.previous) return;
    if (!confirm(`Roll back to "${bar.previous.label}"?\n\nThe current model inputs become the new rollback point.`)) return;
    try {
        setBusy(true);
        const base = ensureBase();
        const payload = buildWorkspacePayload();
        const current = currentModel(payload);
        const targetModel = applyModel(base, bar.previous.patch);
        const previous = {
            activeId: bar.activeId || null,
            label: currentLabel(),
            patch: diffModel(current, base)
        };
        writeModelToPayload(payload, targetModel);
        payload.scenarioBase = base;
        payload.scenarios = state.scenarios;
        payload.scenarioBar = normalizeScenarioBar({ activeId: bar.previous.activeId, previous }, state.scenarios, base);
        await persist(payload);
        reloadWith(`Rolled back to "${bar.previous.label}".`);
    } catch (e) {
        console.error('[scenario] rollback failed', e);
        alert('The rollback could not be written: ' + describeError(e));
        setBusy(false);
    }
}

async function deleteScenario() {
    if (_busy || !canEdit()) return;
    const id = _selectedId || state.scenarioBar?.activeId;
    const target = state.scenarios.find(item => item.id === id);
    if (!target) return;
    if (!confirm(`Delete the scenario "${target.name}"?\n\nThe workspace keeps the model inputs it has now; only the saved scenario is removed.`)) return;
    try {
        setBusy(true);
        const base = ensureBase();
        state.scenarios = state.scenarios.filter(item => item.id !== id);
        if (state.scenarioBar?.activeId === id) state.scenarioBar.activeId = null;
        if (state.scenarioBar?.previous?.activeId === id) state.scenarioBar.previous.activeId = null;
        if (!state.scenarios.length) {
            state.scenarioBase = null;
            state.scenarioBar = null;
            _selectedId = null;
        } else {
            state.scenarios = normalizeScenarios(state.scenarios, base);
            state.scenarioBar = normalizeScenarioBar(state.scenarioBar, state.scenarios, base);
            _selectedId = state.scenarioBar?.activeId || state.scenarios[0].id;
        }
        const next = buildWorkspacePayload();
        if (state.scenarioBase) next.scenarioBase = state.scenarioBase;
        if (state.scenarios.length) next.scenarios = state.scenarios;
        if (state.scenarioBar) next.scenarioBar = state.scenarioBar;
        else { delete next.scenarioBar; delete next.scenarios; delete next.scenarioBase; }
        await persist(next);
        renderScenarioBar(`Deleted "${target.name}".`);
    } catch (e) {
        console.error('[scenario] delete failed', e);
        alert('The scenario could not be deleted: ' + describeError(e));
    } finally {
        setBusy(false);
    }
}

export function renderScenarioBar(message = '') {
    if (message) _message = message;
    const bar = $('scenarioBar');
    if (!bar) return null;
    const editable = canEdit() && !_busy;
    const activeId = state.scenarioBar?.activeId || null;
    const select = $('scenarioSelect');
    if (!select) return null;
    const ids = state.scenarios.map(item => item.id);
    if (!_selectedId || !ids.includes(_selectedId)) _selectedId = activeId || ids[0] || null;
    select.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = state.scenarios.length ? 'Choose a scenario…' : 'No saved scenarios';
    placeholder.disabled = true;
    select.appendChild(placeholder);
    for (const item of state.scenarios) {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = (item.id === activeId ? '\u25cf ' : '') + item.name;
        if (item.id === _selectedId) option.selected = true;
        select.appendChild(option);
    }
    select.disabled = !editable || !state.scenarios.length;
    const hasSelection = !!_selectedId && ids.includes(_selectedId);
    const active = state.scenarios.find(item => item.id === activeId);
    const previous = state.scenarioBar?.previous;
    const switchBtn = $('scenarioSwitchBtn');
    if (switchBtn) switchBtn.disabled = !editable || !hasSelection || _selectedId === activeId;
    const saveBtn = $('scenarioSaveBtn');
    if (saveBtn) saveBtn.disabled = !editable || !active;
    const saveAsBtn = $('scenarioSaveAsBtn');
    if (saveAsBtn) saveAsBtn.disabled = !editable;
    const deleteBtn = $('scenarioDeleteBtn');
    if (deleteBtn) deleteBtn.disabled = !editable || !hasSelection;
    const rollbackBtn = $('scenarioRollbackBtn');
    if (rollbackBtn) rollbackBtn.disabled = !editable || !previous;
    const rateBtn = $('scenarioRateBtn');
    if (rateBtn) rateBtn.disabled = !state.isHydrated || _busy;
    const note = $('scenarioNote');
    if (note) {
        const shown = _message;
        const baseNote = active
            ? `Active: ${active.name}. Edits stay in the working copy until you press Save. Patches cover routes, timetable, fleet, demand, costs and shift rules.`
            : (state.scenarios.length ? 'Working copy — edits are not in a scenario until you save one.' : 'No scenarios yet. Scenario zero is the trip-rate band.');
        note.textContent = shown ? `${shown} ${baseNote}` : baseNote;
        note.title = previous ? `Rollback point: ${previous.label}` : 'No rollback point yet';
    }
    bar.classList.toggle('is-busy', _busy);
    return { editable, activeId, previous };
}

function init() {
    const select = $('scenarioSelect');
    if (!select) return;
    select.addEventListener('change', () => {
        _selectedId = select.value || null;
        renderScenarioBar();
    });
    $('scenarioSwitchBtn')?.addEventListener('click', () => switchScenario(_selectedId));
    $('scenarioSaveBtn')?.addEventListener('click', saveActiveScenario);
    $('scenarioSaveAsBtn')?.addEventListener('click', saveAsScenario);
    $('scenarioDeleteBtn')?.addEventListener('click', deleteScenario);
    $('scenarioRollbackBtn')?.addEventListener('click', rollbackScenario);
    $('scenarioRateBtn')?.addEventListener('click', () => openScenarioZero());
    // Hydration dispatches stateUpdated BEFORE its finally sets isHydrated = true, so an immediate
    // render still sees a read-only bar. Render once now and once on the next task, when the flag
    // has settled; the same pair also covers a later workspace switch.
    window.addEventListener('stateUpdated', () => {
        renderScenarioBar();
        setTimeout(() => renderScenarioBar(), 0);
    });
    renderScenarioBar();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

window.scenarioSave = saveActiveScenario;
window.scenarioSaveAs = saveAsScenario;
window.scenarioSwitch = switchScenario;
window.scenarioRollback = rollbackScenario;
window.scenarioDelete = deleteScenario;
window.renderScenarioBar = renderScenarioBar;
