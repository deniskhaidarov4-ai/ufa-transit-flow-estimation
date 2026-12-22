// dictionaryTab.js — view and edit the English/Russian phrase pairs.
//
// Only a global admin can edit. Other users can view and search the phrases read-only.
// Save writes the override map to Firestore `config/i18n` { en, ru } (the rules allow
// only a global admin to write). The browser keeps a local cache for fast load.
// Plural entries are shown read-only because they carry one/few/many/other forms.
import {
    t, dictionaryEntries, previewDictionaryOverrides, applyDictionaryOverrides,
    dictionaryOverridesCount
} from './i18n.js';
import { saveDictionaryOverrides } from './firebase.js';
import { state } from './state.js';
import { escapeHtml } from './utils.js';

/** True only when the signed-in user is a global admin (or the bootstrap owner). */
export function dictionaryEditable() {
    return !!(state && state.isGlobalAdmin);
}

const PAGE_SIZE = 200;
let _search = '';
let _limit = PAGE_SIZE;
const _draft = new Map();
let _message = '';
let _error = false;
let _listening = false;
let _saving = false;

function ownerLabel(owner) {
    if (owner === 'code') return t('ui.dict.ownerCode');
    if (owner === 'markup') return t('ui.dict.ownerMarkup');
    if (owner === 'auto') return t('ui.dict.ownerAuto');
    if (owner === 'plural') return t('ui.dict.ownerPlural');
    return t('ui.dict.ownerBase');
}

function displayText(value) {
    if (value && typeof value === 'object') return JSON.stringify(value);
    return value == null ? '' : String(value);
}

function filteredEntries() {
    const entries = dictionaryEntries();
    const query = _search.trim().toLowerCase();
    if (!query) return { entries, matched: entries };
    const matched = entries.filter((entry) => {
        if (entry.key.toLowerCase().includes(query)) return true;
        if (displayText(entry.en).toLowerCase().includes(query)) return true;
        return displayText(entry.ru).toLowerCase().includes(query);
    });
    return { entries, matched };
}

function setMessage(text, isError = false) {
    _message = text;
    _error = !!isError;
    const el = document.getElementById('dictMessage');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
}

function renderDictionaryRows() {
    const host = document.getElementById('dictTableHost');
    if (!host) return;
    const canEdit = dictionaryEditable();
    const { entries, matched } = filteredEntries();
    const shown = matched.slice(0, _limit);
    const count = document.getElementById('dictCount');
    if (count) count.textContent = t('ui.dict.showing', { shown: matched.length, total: entries.length });

    if (!matched.length) {
        host.innerHTML = `<div class="view-note">${escapeHtml(t('ui.dict.noResults'))}</div>`;
        return;
    }

    const rows = shown.map((entry) => {
        const owner = entry.plural ? 'plural' : entry.owner;
        const draft = _draft.get(entry.key);
        const enValue = draft ? draft.en : displayText(entry.en);
        const ruValue = draft ? draft.ru : displayText(entry.ru);
        const enDisabled = !canEdit || !entry.editableEn;
        const ruDisabled = !canEdit || !entry.editableRu;
        const readOnlyTitle = canEdit ? '' : t('ui.dict.readOnlyNote');
        const enTitle = readOnlyTitle || (entry.owner === 'auto' ? t('ui.dict.autoEnglish') : '');
        const ruTitle = readOnlyTitle;
        const attrs = (disabled, title) => `${disabled ? ' disabled' : ''}${title ? ` title="${escapeHtml(title)}"` : ''}`;
        return `<tr data-dict-key="${escapeHtml(entry.key)}" data-plural="${entry.plural ? '1' : '0'}">
            <td><code>${escapeHtml(entry.key)}</code></td>
            <td><input type="text" class="dict-input" data-dict-en value="${escapeHtml(enValue)}"${attrs(enDisabled, enTitle)}></td>
            <td><input type="text" class="dict-input" data-dict-ru value="${escapeHtml(ruValue)}"${attrs(ruDisabled, ruTitle)}></td>
            <td class="hint small">${escapeHtml(ownerLabel(owner))}</td>
        </tr>`;
    }).join('');

    const remaining = matched.length - shown.length;
    const more = remaining > 0
        ? `<div style="padding:8px;"><button type="button" id="dictShowMoreBtn" class="cancel-btn" style="padding:4px 10px; font-size:12px;">${escapeHtml(t('ui.dict.showMore', { count: Math.min(PAGE_SIZE, remaining) }))}</button></div>`
        : '';
    host.innerHTML = `<div class="dict-table-wrap"><table class="dict-table">
        <thead><tr>
            <th>${escapeHtml(t('ui.dict.key'))}</th>
            <th>${escapeHtml(t('ui.dict.english'))}</th>
            <th>${escapeHtml(t('ui.dict.russian'))}</th>
            <th>${escapeHtml(t('ui.dict.source'))}</th>
        </tr></thead>
        <tbody>${rows}</tbody>
    </table></div>${more}`;
    host.querySelector('#dictShowMoreBtn')?.addEventListener('click', () => {
        _limit += PAGE_SIZE;
        renderDictionaryRows();
    });
}

function handleTableInput(ev) {
    const input = ev.target;
    if (!input || !input.closest) return;
    if (!input.matches('[data-dict-en], [data-dict-ru]')) return;
    const row = input.closest('tr[data-dict-key]');
    if (!row) return;
    if (!dictionaryEditable() || input.disabled || row.dataset.plural === '1') return;
    const enInput = row.querySelector('[data-dict-en]');
    const ruInput = row.querySelector('[data-dict-ru]');
    _draft.set(row.dataset.dictKey, { en: enInput.value, ru: ruInput.value });
}

function setSaving(on) {
    _saving = on;
    const saveBtn = document.getElementById('dictSaveBtn');
    const resetBtn = document.getElementById('dictResetBtn');
    if (saveBtn) saveBtn.disabled = on;
    if (resetBtn) resetBtn.disabled = on;
}

function showEditError(result) {
    if (result.code === 'placeholder') setMessage(t('ui.dict.placeholderMismatch', { key: result.key }), true);
    else if (result.code === 'empty') setMessage(t('ui.dict.emptyField'), true);
    else if (result.code === 'readonly') setMessage(t('ui.dict.readOnlyNote'), true);
    else setMessage(t('ui.dict.saveFailed'), true);
}

async function saveEdits() {
    if (!dictionaryEditable()) {
        setMessage(t('ui.dict.readOnlyNote'), true);
        return;
    }
    if (_saving) return;
    const entries = new Map(dictionaryEntries().map((entry) => [entry.key, entry]));
    const changes = [];
    for (const [key, draft] of _draft) {
        const current = entries.get(key);
        if (!current || current.plural) continue;
        const en = current.editableEn ? draft.en.trim() : displayText(current.en);
        const ru = draft.ru.trim();
        if (en === displayText(current.en) && ru === displayText(current.ru)) continue;
        changes.push({ key, en, ru });
    }
    if (!changes.length) {
        setMessage(t('ui.dict.noChanges'));
        return;
    }
    const plan = previewDictionaryOverrides(changes);
    if (!plan.ok) {
        showEditError(plan);
        return;
    }
    setSaving(true);
    let saved = false;
    try {
        saved = await saveDictionaryOverrides(plan.overrides);
    } finally {
        setSaving(false);
    }
    if (!saved) {
        setMessage(t('ui.dict.cloudSaveFailed'), true);
        return;
    }
    _draft.clear();
    applyDictionaryOverrides(plan.overrides);
    setMessage(t('ui.dict.saved', { count: plan.count }));
}

async function resetEdits() {
    if (!dictionaryEditable()) {
        setMessage(t('ui.dict.readOnlyNote'), true);
        return;
    }
    if (_saving) return;
    setSaving(true);
    let saved = false;
    try {
        saved = await saveDictionaryOverrides({ en: {}, ru: {} });
    } finally {
        setSaving(false);
    }
    if (!saved) {
        setMessage(t('ui.dict.cloudSaveFailed'), true);
        return;
    }
    _draft.clear();
    applyDictionaryOverrides({ en: {}, ru: {} });
    setMessage(t('ui.dict.resetDone'));
}

export function renderDictionaryTab() {
    if (typeof document === 'undefined') return;
    const host = document.getElementById('dictionaryHost');
    if (!host) return;
    const overrides = dictionaryOverridesCount();
    const canEdit = dictionaryEditable();
    if (!canEdit) _draft.clear();
    const editButtons = canEdit
        ? `<span class="scenario-spacer"></span>
            <button type="button" id="dictSaveBtn" class="confirm-btn" style="padding:6px 12px; font-size:12px;">${escapeHtml(t('ui.dict.save'))}</button>
            <button type="button" id="dictResetBtn" class="cancel-btn" style="padding:6px 12px; font-size:12px;">${escapeHtml(t('ui.dict.reset'))}</button>`
        : '';
    host.innerHTML = `<div class="answers-page">
        <header class="view-head">
            <div>
                <h2>${escapeHtml(t('ui.dict.heading'))}</h2>
                <div class="view-note">${escapeHtml(t('ui.dict.note'))}</div>
                ${canEdit ? '' : `<div class="editor-banner" id="dictReadOnlyBanner">${escapeHtml(t('ui.dict.readOnlyNote'))}</div>`}
            </div>
        </header>
        <div class="dict-toolbar">
            <input id="dictSearch" type="search" placeholder="${escapeHtml(t('ui.dict.searchPlaceholder'))}" value="${escapeHtml(_search)}" aria-label="${escapeHtml(t('ui.dict.searchPlaceholder'))}">
            <span id="dictCount" class="hint small"></span>
            <span class="hint small">${escapeHtml(t('ui.dict.overrideCount', { count: overrides }))}</span>
            ${editButtons}
        </div>
        <div id="dictMessage" class="dict-message${_error ? ' is-error' : ''}">${escapeHtml(_message)}</div>
        <div id="dictTableHost"></div>
    </div>`;

    const search = host.querySelector('#dictSearch');
    search?.addEventListener('input', () => {
        _search = search.value || '';
        _limit = PAGE_SIZE;
        renderDictionaryRows();
    });
    host.querySelector('#dictSaveBtn')?.addEventListener('click', saveEdits);
    host.querySelector('#dictResetBtn')?.addEventListener('click', resetEdits);
    const tableHost = host.querySelector('#dictTableHost');
    tableHost?.addEventListener('input', handleTableInput);
    renderDictionaryRows();
}

export function mountDictionaryTab() {
    if (typeof document === 'undefined') return;
    if (!_listening && typeof window !== 'undefined') {
        _listening = true;
        const rerenderIfActive = () => {
            const panel = document.getElementById('tabPanel-dictionary');
            if (panel && panel.classList.contains('is-active') && document.getElementById('dictionaryHost')?.innerHTML) {
                renderDictionaryTab();
            }
        };
        window.addEventListener('languageChanged', rerenderIfActive);
        window.addEventListener('rolesChanged', rerenderIfActive);
    }
    renderDictionaryTab();
}
