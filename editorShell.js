// editorShell.js — the small amount of modal plumbing the 2.4 editors share.
//
// Every 2.4 editor is the same shape: a modal, an editable COPY of some slice of state, a
// live validation banner, and Cancel/Save. Centralising that here means the five editors
// cannot drift apart in how they handle "you have unsaved changes" or "this is invalid, so
// Save is off" — the two behaviours most likely to be got wrong five separate times.
//
// The copy-then-commit discipline matters: every editor mutates a draft, and only Save
// writes into `state`. An editing bug therefore cannot leave the workspace half-changed,
// and Cancel is genuinely free.
//
// No framework, no build step (project constraint). DOM built with template strings and
// escapeHtml for anything user-supplied.

import { escapeHtml } from './utils.js';

let openCount = 0;

// A modal that owns one draft. `render` receives the draft and a re-render callback and
// returns HTML for the body; `onSave` receives the draft and returns an error string or
// null. Save stays disabled while `validate` reports problems.
export function openEditor({
    id,
    title,
    subtitle = '',
    width = '760px',
    draft,
    render,
    validate,
    onSave,
    saveLabel = 'Save',
    onClose = null
}) {
    const existing = document.getElementById(id);
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay show editor-overlay';
    overlay.id = id;
    overlay.innerHTML = `
        <div class="modal-content draggable-modal editor-content" style="width:${width};max-width:96vw;max-height:92vh;display:flex;flex-direction:column;">
            <h3 class="drag-handle" style="margin-bottom:2px;">${title}</h3>
            ${subtitle ? `<div class="hint" style="margin:0 0 6px;">${subtitle}</div>` : ''}
            <div class="editor-body" style="flex:1;overflow-y:auto;padding-right:4px;"></div>
            <div class="editor-banner" style="display:none;"></div>
            <div class="modal-actions" style="margin-top:10px;">
                <button class="cancel-btn editor-cancel" style="flex:1;">Cancel</button>
                <button class="confirm-btn editor-save" style="flex:2;">${saveLabel}</button>
            </div>
        </div>`;

    const body = overlay.querySelector('.editor-body');
    const banner = overlay.querySelector('.editor-banner');
    const saveBtn = overlay.querySelector('.editor-save');
    const cancelBtn = overlay.querySelector('.editor-cancel');

    let dirty = false;

    // A refresh replaces body.innerHTML, which destroys the input the planner is typing in
    // and throws the cursor away after one keystroke (reported on the Vehicles modal, owner
    // 2026-02-19: "don't let us put more than a single digit at a time"). Capture the caret,
    // re-render, put it back. Central on purpose: every editor that refreshes live would
    // otherwise need its own copy of this, and one of them would get it wrong.
    function captureFocus() {
        const el = document.activeElement;
        if (!el || !body.contains(el)) return null;
        const snap = {
            field: el.dataset ? (el.dataset.field ?? null) : null,
            index: el.dataset ? (el.dataset.index ?? null) : null,
            id: el.id || null
        };
        try {
            snap.start = el.selectionStart;
            snap.end = el.selectionEnd;
            snap.direction = el.selectionDirection;
        } catch (e) {
            // <input type="number"> throws on the selection API in some browsers.
        }
        return snap;
    }

    function restoreFocus(snap) {
        if (!snap) return;
        let el = null;
        if (snap.field != null && snap.index != null) {
            el = body.querySelector(`[data-field="${snap.field}"][data-index="${snap.index}"]`);
        } else if (snap.id) {
            el = body.querySelector(`#${snap.id}`);
        }
        if (!el) return;
        try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) { return; } }
        if (Number.isFinite(snap.start) && Number.isFinite(snap.end)) {
            try {
                el.setSelectionRange(snap.start, snap.end, snap.direction || 'none');
                return;
            } catch (e) {
                // A number field carries no selection range — fall through.
            }
        }
        // Re-assigning the value puts the caret at the END, so the next digit appends
        // instead of landing in front of the one just typed. This is the Vehicles fix.
        try { el.value = el.value; } catch (e) { /* nothing else to do */ }
    }

    function refresh() {
        const focusSnap = captureFocus();
        body.innerHTML = render(draft, refresh);
        const problems = (validate ? validate(draft) : []) || [];
        if (problems.length) {
            banner.style.display = 'block';
            banner.className = 'editor-banner bad';
            banner.innerHTML = problems.map(p => `⚠️ ${escapeHtml(p)}`).join('<br>');
            saveBtn.disabled = true;
            saveBtn.style.opacity = '0.5';
            saveBtn.textContent = saveLabel;
        } else {
            banner.style.display = 'none';
            // Reset the class as well as hiding: leaving `bad` on a hidden element means the
            // next thing that shows it inherits an error colour it did not earn.
            banner.className = 'editor-banner';
            banner.innerHTML = '';
            saveBtn.disabled = false;
            saveBtn.style.opacity = '1';
            saveBtn.textContent = saveLabel;
        }
        restoreFocus(focusSnap);
        // Save is also the "there is a problem" affordance when something is wrong but the
        // editor wants to explain rather than block; not used by 2.4.1 editors, kept simple.
    }

    function close() {
        overlay.remove();
        openCount = Math.max(0, openCount - 1);
        document.removeEventListener('keydown', onKey);
        if (onClose) onClose();
    }

    function onKey(e) {
        if (e.key === 'Escape' && overlay.contains(document.activeElement)) close();
    }

    cancelBtn.addEventListener('click', () => {
        if (dirty && !confirm('Discard your changes to this editor?')) return;
        close();
    });

    saveBtn.addEventListener('click', () => {
        const problems = (validate ? validate(draft) : []) || [];
        if (problems.length) { refresh(); return; }
        const error = onSave ? onSave(draft) : null;
        if (error) {
            banner.style.display = 'block';
            banner.className = 'editor-banner bad';
            banner.textContent = `⚠️ ${error}`;
            return;
        }
        dirty = false;
        close();
    });

    // Any input inside the body marks the draft dirty and re-renders so banners stay live.
    body.addEventListener('input', () => { dirty = true; });
    body.addEventListener('change', () => { dirty = true; });

    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    openCount++;
    refresh();
    // `body` and `overlay` are returned so an editor can attach DELEGATED listeners once:
    // refresh() replaces body.innerHTML, so per-element handlers would silently vanish.
    return { close, refresh, body, overlay, get dirty() { return dirty; } };
}

// Time inputs: a planner types 08:30, not 510. Kept next to the slot grid so the two
// conversions live together.
export function timeInput(value, attrs = '') {
    const minutes = Number(value);
    const text = Number.isFinite(minutes)
        ? `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.round(minutes % 60)).padStart(2, '0')}`
        : '';
    return `<input type="time" step="900" value="${text}" ${attrs}>`;
}

// A one-line strip of the day showing where the share sits, so a planner can see a peak
// without reading eight numbers. Widths are percentages of 24h.
export function dayStrip(slots, { fromSlot = 0, toSlot = 96 } = {}) {
    const max = slots.reduce((m, v) => Math.max(m, v), 0);
    const cells = [];
    for (let s = fromSlot; s < toSlot; s++) {
        const v = slots[s] || 0;
        const height = max > 0 ? Math.round((v / max) * 100) : 0;
        const hour = Math.floor((s * 15) / 60);
        cells.push(`<div class="day-strip-cell" data-slot="${s}" title="${String(Math.floor(hour)).padStart(2, '0')}:${String((s * 15) % 60).padStart(2, '0')}" style="height:${height}%"></div>`);
    }
    return `<div class="day-strip">${cells.join('')}</div>`;
}

export function errorList(errors) {
    const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
    return list.map(e => `⚠️ ${escapeHtml(e)}`).join('<br>');
}
