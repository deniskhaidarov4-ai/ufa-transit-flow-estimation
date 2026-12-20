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
import { t } from './i18n.js';
import {
    BASELINE_ID,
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
    // null is a working copy, not Baseline: after deleting the active scenario the live inputs are
    // still those of the deleted scenario until the planner switches somewhere deliberately.
    return scenarioName(state.scenarios, state.scenarioBar?.activeId) || t('scenario.workingCopy');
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

async function captureBaselineSnapshot() {
    try {
        const mod = await import('./tabs.js');
        if (typeof mod.captureScenarioBaselineStats !== 'function') return null;
        return await mod.captureScenarioBaselineStats();
    } catch (e) {
        console.warn('[scenario] Baseline stats snapshot unavailable', e);
        return null;
    }
}

async function saveAsScenario() {
    if (_busy || !canEdit()) return;
    const suggested = `Scenario ${state.scenarios.length + 1}`;
    const raw = window.prompt(t('ui.alert.scenarioNamePrompt'), suggested);
    if (raw == null) return;
    const name = normalizeScenarioName(raw);
    if (!name) { alert(t('ui.alert.scenarioNeedsName')); return; }
    const duplicate = state.scenarios.find(item => item.name.toLowerCase() === name.toLowerCase());
    if (duplicate && !confirm(t('ui.alert.scenarioReplaceConfirm', { name: duplicate.name }))) return;
    if (!duplicate && state.scenarios.length >= SCENARIO_MAX) {
        alert(t('ui.alert.scenarioMax', { max: SCENARIO_MAX }));
        return;
    }

    try {
        setBusy(true);
        if (!state.scenarioBase || state.scenarioBar?.activeId === BASELINE_ID) {
            const snapshot = await captureBaselineSnapshot();
            if (snapshot) state.scenarioStatsBase = snapshot;
        }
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
        renderScenarioBar(t('scenario.msgSaved', { name }));
    } catch (e) {
        console.error('[scenario] save failed', e);
        alert(t('ui.alert.scenarioSaveFailed', { message: describeError(e) }));
    } finally {
        setBusy(false);
    }
}

// Baseline is the reference itself, so saving it means moving the reference to the model inputs on
// screen. Existing scenario patches are ABSOLUTE overrides of individual keys, so they keep meaning
// what they said: keys they pin stay pinned, everything else follows the new Baseline.
async function saveBaseline() {
    try {
        setBusy(true);
        const snapshot = await captureBaselineSnapshot();
        if (snapshot) state.scenarioStatsBase = snapshot;
        const payload = buildWorkspacePayload();
        const base = currentModel(payload);
        state.scenarioBase = base;
        state.scenarios = normalizeScenarios(state.scenarios, base);
        state.scenarioBar = normalizeScenarioBar({
            activeId: BASELINE_ID,
            previous: state.scenarioBar?.previous || null
        }, state.scenarios, base);
        _selectedId = BASELINE_ID;
        const next = buildWorkspacePayload();
        next.scenarioBase = base;
        if (state.scenarios.length) next.scenarios = state.scenarios;
        next.scenarioBar = state.scenarioBar;
        await persist(next);
        renderScenarioBar(t('scenario.msgBaselineUpdated'));
    } catch (e) {
        console.error('[scenario] baseline save failed', e);
        alert(t('ui.alert.baselineUpdateFailed', { message: describeError(e) }));
    } finally {
        setBusy(false);
    }
}

async function saveActiveScenario() {
    if (_busy || !canEdit()) return;
    if (state.scenarioBar?.activeId === BASELINE_ID) {
        await saveBaseline();
        return;
    }
    if (!state.scenarioBar?.activeId) {
        renderScenarioBar(t('scenario.msgNoActive'));
        return;
    }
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
        renderScenarioBar(t('scenario.msgUpdated', { name: active.name }));
    } catch (e) {
        console.error('[scenario] update failed', e);
        alert(t('ui.alert.scenarioUpdateFailed', { message: describeError(e) }));
    } finally {
        setBusy(false);
    }
}

async function switchScenario(id) {
    if (_busy || !canEdit() || !id) return;
    if (id === state.scenarioBar?.activeId) {
        renderScenarioBar(id === BASELINE_ID ? t('scenario.msgBaselineAlready') : t('scenario.msgAlreadyActive'));
        return;
    }
    const target = id === BASELINE_ID ? null : state.scenarios.find(item => item.id === id);
    if (id !== BASELINE_ID && !target) return;
    const targetName = target ? target.name : t('scenario.baseline');
    if (!confirm(t('ui.alert.scenarioSwitchConfirm', { name: targetName }))) return;
    try {
        setBusy(true);
        const base = ensureBase();
        // Leaving Baseline is the one moment its reference numbers can be captured while they are
        // still the live model. Doing it here means the deltas are ready on the first scenario open.
        if (!state.scenarioBase || state.scenarioBar?.activeId === BASELINE_ID) {
            const snapshot = await captureBaselineSnapshot();
            if (snapshot) state.scenarioStatsBase = snapshot;
        }
        const payload = buildWorkspacePayload();
        const current = currentModel(payload);
        const targetModel = target ? applyModel(base, target.patch) : applyModel(base, {});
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
        reloadWith(t('scenario.msgSwitched', { name: targetName }));
    } catch (e) {
        console.error('[scenario] switch failed', e);
        alert(t('ui.alert.scenarioSwitchFailed', { message: describeError(e) }));
        setBusy(false);
    }
}

async function rollbackScenario() {
    if (_busy || !canEdit()) return;
    const bar = state.scenarioBar;
    if (!bar || !bar.previous) return;
    if (!confirm(t('ui.alert.rollbackConfirm', { name: bar.previous.label }))) return;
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
        reloadWith(t('scenario.msgRolledBack', { name: bar.previous.label }));
    } catch (e) {
        console.error('[scenario] rollback failed', e);
        alert(t('ui.alert.rollbackFailed', { message: describeError(e) }));
        setBusy(false);
    }
}

async function deleteScenario() {
    if (_busy || !canEdit()) return;
    const id = _selectedId || state.scenarioBar?.activeId;
    if (id === BASELINE_ID) {
        renderScenarioBar(t('scenario.msgBaselineCannotDelete'));
        return;
    }
    const target = state.scenarios.find(item => item.id === id);
    if (!target) return;
    if (!confirm(t('ui.alert.scenarioDeleteConfirm', { name: target.name }))) return;
    try {
        setBusy(true);
        const base = ensureBase();
        state.scenarios = state.scenarios.filter(item => item.id !== id);
        if (state.scenarioBar?.activeId === id) state.scenarioBar.activeId = null;
        if (state.scenarioBar?.previous?.activeId === id) state.scenarioBar.previous.activeId = null;
        if (!state.scenarios.length) {
            // Baseline is permanent: deleting the last scenario keeps the reference so the bar can
            // still show what every future scenario is measured against.
            state.scenarioBase = base;
            // The last scenario is gone but its model inputs are still on screen. Leave those as a
            // working copy; Baseline remains saved and one Switch away, never silently overwritten.
            state.scenarioBar = normalizeScenarioBar({ activeId: null, previous: null }, [], base);
            _selectedId = BASELINE_ID;
        } else {
            state.scenarios = normalizeScenarios(state.scenarios, base);
            state.scenarioBar = normalizeScenarioBar(state.scenarioBar, state.scenarios, base);
            _selectedId = state.scenarioBar?.activeId || BASELINE_ID;
        }
        const next = buildWorkspacePayload();
        next.scenarioBase = state.scenarioBase;
        if (state.scenarios.length) next.scenarios = state.scenarios;
        else delete next.scenarios;
        if (state.scenarioBar) next.scenarioBar = state.scenarioBar;
        else delete next.scenarioBar;
        await persist(next);
        renderScenarioBar(t('scenario.msgDeleted', { name: target.name }));
    } catch (e) {
        console.error('[scenario] delete failed', e);
        alert(t('ui.alert.scenarioDeleteFailed', { message: describeError(e) }));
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
    const ids = [BASELINE_ID, ...state.scenarios.map(item => item.id)];
    if (!_selectedId || !ids.includes(_selectedId)) {
        _selectedId = activeId || (state.scenarios.length ? state.scenarios[0].id : BASELINE_ID);
    }
    select.innerHTML = '';
    const baseline = document.createElement('option');
    baseline.value = BASELINE_ID;
    baseline.textContent = (activeId === BASELINE_ID ? '\u25cf ' : '') + t('scenario.baseline');
    if (_selectedId === BASELINE_ID) baseline.selected = true;
    select.appendChild(baseline);
    for (const item of state.scenarios) {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = (item.id === activeId ? '\u25cf ' : '') + item.name;
        if (item.id === _selectedId) option.selected = true;
        select.appendChild(option);
    }
    if (!state.scenarios.length) {
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = t('scenario.noSaved');
        empty.disabled = true;
        select.appendChild(empty);
    }
    select.disabled = !editable;
    const hasSelection = !!_selectedId && ids.includes(_selectedId);
    const active = state.scenarios.find(item => item.id === activeId) || null;
    const previous = state.scenarioBar?.previous;
    const switchBtn = $('scenarioSwitchBtn');
    if (switchBtn) switchBtn.disabled = !editable || !hasSelection || _selectedId === activeId;
    const saveBtn = $('scenarioSaveBtn');
    if (saveBtn) saveBtn.disabled = !editable || !activeId;
    const saveAsBtn = $('scenarioSaveAsBtn');
    if (saveAsBtn) saveAsBtn.disabled = !editable;
    const deleteBtn = $('scenarioDeleteBtn');
    if (deleteBtn) deleteBtn.disabled = !editable || !hasSelection || _selectedId === BASELINE_ID;
    const rollbackBtn = $('scenarioRollbackBtn');
    if (rollbackBtn) rollbackBtn.disabled = !editable || !previous;
    const rateBtn = $('scenarioRateBtn');
    if (rateBtn) rateBtn.disabled = !state.isHydrated || _busy;
    const note = $('scenarioNote');
    if (note) {
        const shown = _message;
        const baseNote = active
            ? t('scenario.noteActive', { name: active.name })
            : (activeId === BASELINE_ID
                ? (state.scenarioBase
                    ? t('scenario.noteBaselineSaved')
                    : t('scenario.noteBaselineNoRef'))
                : t('scenario.noteWorkingCopy'));
        note.textContent = shown ? `${shown} ${baseNote}` : baseNote;
        note.title = previous ? t('scenario.rollbackPoint', { label: previous.label }) : t('scenario.noRollbackPoint');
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
    // A language switch re-renders the bar: the buttons come from the static markup, the select
    // options, the note and its tooltip are built here.
    window.addEventListener('languageChanged', () => renderScenarioBar());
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
