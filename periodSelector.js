// periodSelector.js — "which slice of the day am I looking at?"
//
// 2.4.2's last piece. The day is computed once and split into windows; this control decides which
// window the map, the route loads and the partner view DESCRIBE. It changes nothing about how the
// day is built, so selecting a period cannot move the daily total — the gate holds by construction
// rather than by care.
//
// Two honesty rules are built into the readout:
//   - The chosen window is SHOWN with its clock, not just its name, because "Evening peak" means
//     nothing to a planner who cannot see that it is 16:00–19:00 in this workspace.
//   - The cost of the selected window is measured and printed beside the daily cost. A period is a
//     second solve, not a filter, and the person who has to wait for it deserves to know by how much.
import { state } from './state.js';
import { setPeriod, activePeriodId, periodWindows, getNetworkSummary } from './allocation.js';

let lastCost = null;
// The daily solve is the yardstick. Measuring it on every switch would spend more time proving
// the comparison than making it, so it is measured once per session and reused.
let _dailyMs = null;

function clockLabel(minutes) {
    const total = ((Math.round(Number(minutes) || 0) % 1440) + 1440) % 1440;
    const h = Math.floor(total / 60);
    const m = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatCount(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return Math.round(n).toLocaleString();
}

export function renderPeriodSelector() {
    const host = document.getElementById('periodButtons');
    const note = document.getElementById('periodNote');
    if (!host) return;

    const windows = periodWindows();
    const active = activePeriodId();
    const buttons = [{ id: 'daily', label: 'Whole day', emoji: '📅', from: null, to: null }, ...windows];

    host.innerHTML = buttons.map(period => {
        const on = period.id === active;
        const title = period.from == null ? 'The whole day, as one figure' : `${clockLabel(period.from)}–${clockLabel(period.to)}`;
        return `<button class="mini-btn" data-period="${period.id}" title="${title}"`
            + ` style="padding:2px 7px;${on ? 'font-weight:700;background:#e9ecef;border-color:#495057;' : ''}">`
            + `${period.emoji || ''} ${period.label}</button>`;
    }).join(' ');

    host.querySelectorAll('[data-period]').forEach(btn => {
        btn.addEventListener('click', async (ev) => {
            ev.preventDefault();
            await choosePeriod(btn.dataset.period);
        });
    });

    renderPeriodNote(note, active, windows);
}

function renderPeriodNote(note, active, windows) {
    if (!note) return;
    if (active === 'daily') {
        const summary = safeSummary();
        note.innerHTML = summary
            ? `All four windows added together · <b>${formatCount(summary.totalServed)}</b> riders/day served`
            : 'Whole day selected.';
        return;
    }
    const period = windows.find(p => p.id === active);
    const summary = safeSummary();
    const head = period
        ? `${clockLabel(period.from)}–${clockLabel(period.to)}`
        : active;
    const riders = summary ? ` · <b>${formatCount(summary.totalServed)}</b> riders in this window` : '';
    const cost = lastCost && lastCost.id === active
        ? ` · solved in ${Math.round(lastCost.ms)} ms (whole day ${Math.round(lastCost.dailyMs)} ms)`
        : '';
    note.innerHTML = `${head}${riders}${cost}`
        + `<br><span style="color:#6c757d;">Route choice follows this window's own departures; the day is unchanged.</span>`;
}

function safeSummary() {
    try {
        return getNetworkSummary();
    } catch (e) {
        console.warn('Period note could not read the network summary:', e);
        return null;
    }
}

/**
 * Repaint only the sentence under the window buttons. The shell calls this after any model edit
 * (tabs.js scheduleRefresh), so the daily figure cannot stay frozen at the value it had at boot,
 * before the demand matrix existed. The buttons themselves are not rebuilt here: the active window
 * did not move.
 */
export function refreshPeriodNote() {
    const note = document.getElementById('periodNote');
    if (!note) return;
    renderPeriodNote(note, activePeriodId(), periodWindows());
}

/** Switch the window, re-solve, redraw, and record what it cost. */
export async function choosePeriod(id) {
    const next = String(id || 'daily');
    if (activePeriodId() === next) {
        renderPeriodSelector();
        return null;
    }
    // The daily figure is what everything is compared against, so it is measured on the SAME code
    // path, once, rather than quoted from a different run.
    let dailyMs = _dailyMs;
    if (next !== 'daily' && dailyMs == null) {
        const dailyStart = performance.now();
        setPeriod('daily');
        try { getNetworkSummary(); } catch (e) { /* the cost is reported either way */ }
        dailyMs = performance.now() - dailyStart;
        _dailyMs = dailyMs;
    }

    setPeriod(next);
    const start = performance.now();
    let summary = null;
    try {
        summary = getNetworkSummary();
    } catch (e) {
        console.error('Period solve failed:', e);
    }
    const ms = performance.now() - start;
    lastCost = next === 'daily' ? null : { id: next, ms, dailyMs: dailyMs ?? ms };

    renderPeriodSelector();
    try {
        window.drawAllRoutes?.();
        window.recalculateModel?.();
    } catch (e) {
        console.warn('Period redraw failed:', e);
    }
    window.saveState?.();
    return { id: next, ms, dailyMs, summary };
}

export function initPeriodSelector() {
    renderPeriodSelector();
    // The workspace decides which windows exist, so the control has to redraw when it is replaced.
    window.renderPeriodSelector = renderPeriodSelector;
    window.refreshPeriodNote = refreshPeriodNote;
    window.choosePeriod = choosePeriod;
}

if (typeof window !== 'undefined') {
    window.setPeriod = setPeriod;
}
