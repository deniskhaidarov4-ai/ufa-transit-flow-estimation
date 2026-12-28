// matrix.js — v2.3.1.8: Span check via full leg stop sequence.
//   leg.stopIds is deduped; on closed loops the closure duplicate disappears,
//   so indexOf-based span checks incorrectly marked the closing segment
//   (e.g. D→A on [A,B,C,D,A]) as out-of-span. getLegStopSequence preserves
//   the full ordered sequence including the closure, and isPairInSpan scans
//   all (i, j) pairs with i < j. Multi-leg ambiguity is unchanged
//   (deferred to 2.3.2 as documented).

import { state } from './state.js';
import { t } from './i18n.js';
import { computeRouteODAsync, getLegStopSequence, getAllocationSourceAsync } from './allocation.js';
import { legLabel } from './utils.js';

function resolveFilter(legs) {
    if (!legs || legs.length <= 1) return 'all';
    const f = state.matrixLegFilter;
    if (f === 'all') return 'all';
    if (typeof f === 'number' && f >= 0 && f < legs.length) return f;
    return 0;
}

function legMatrixDims(leg, od) {
    return { rowIds: [...leg.stopIds], colIds: [...leg.stopIds] };
}

// v2.3.1.8: Directionality check via full sequences. Returns true if any
// sequence has an occurrence of `so` strictly before an occurrence of `sd`.
function isPairInSpan(so, sd, sequences) {
    if (so === sd) return false;
    for (const seq of sequences) {
        for (let i = 0; i < seq.length; i++) {
            if (seq[i] !== so) continue;
            for (let j = i + 1; j < seq.length; j++) {
                if (seq[j] === sd) return true;
            }
        }
    }
    return false;
}

function renderLegToggle(toggleEl, od, activeFilter) {
    if (!toggleEl) return;
    if (!od.legs || od.legs.length <= 1) { toggleEl.innerHTML = ""; return; }
    const parts = [`<button data-leg="all" class="${activeFilter === 'all' ? 'active' : ''}">${t('ui.matrixAllLegs')}</button>`];
    for (const leg of od.legs) {
        const label = legLabel(leg);
        parts.push(`<button data-leg="${leg.index}" class="${activeFilter === leg.index ? 'active' : ''}">${label}</button>`);
    }
    toggleEl.innerHTML = parts.join("");
    toggleEl.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
            const v = btn.dataset.leg;
            state.matrixLegFilter = v === 'all' ? 'all' : parseInt(v);
            renderMatrix();
        });
    });
}

function renderViewToggle(toggleEl, activeView) {
    if (!toggleEl) return;
    const views = [
        { id: 'raw', label: t('ui.matrixMaximal') },
        { id: 'allocated', label: t('ui.matrixAllocated') },
        { id: 'share', label: t('ui.matrixShare') }
    ];
    toggleEl.innerHTML = views.map(v => `<button data-view="${v.id}" class="${activeView === v.id ? 'active' : ''}">${v.label}</button>`).join("");
    toggleEl.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
            state.matrixView = btn.dataset.view;
            renderMatrix();
        });
    });
}

// v2.3.1.8: sequences replaces currentLeg. Span is decided by scanning
// full ordered sequences (one per leg for 'all', one for filtered leg).
function renderCell(od, so, sd, sequences) {
    const universal = t('ui.matrixZeroTitle');
    if (so === sd) return { cls: 'matrix-cell-zero', text: '0', title: universal };

    if (!isPairInSpan(so, sd, sequences)) {
        return { cls: 'matrix-cell-zero', text: '—', title: t('ui.matrixOutOfSpanTitle') };
    }

    const bestVal = od.flowByOD?.[so]?.[sd];
    if (bestVal !== undefined && bestVal > 0) {
        return { cls: 'matrix-cell-val', text: bestVal.toLocaleString(), val: bestVal };
    }

    return { cls: 'matrix-cell-zero', text: '0', title: universal };
}

let _matrixOpen = false;
let _matrixRenderSeq = 0;

function renderMatrix() {
    const seq = ++_matrixRenderSeq;
    renderMatrixAsync(seq).catch((e) => { console.error('Matrix render failed:', e); });
}

async function renderMatrixAsync(seq) {
    const container = document.getElementById('matrixContainer');
    if (!container) return;

    const [source, od] = await Promise.all([
        getAllocationSourceAsync(),
        computeRouteODAsync(state.activeOperatorName, state.activeRouteName, state.matrixView)
    ]);
    if (seq !== _matrixRenderSeq) return;
    const sourceLabel = (source === 'demand' || source === 'demand-period')
        ? t('ui.matrixDemandModel')
        : source === 'coverage-fallback'
            ? t('ui.matrixCoverageFallback')
            : t('ui.matrixCoverageLegacy');
    const titleEl = document.getElementById('matrixTitle');
    if (titleEl) titleEl.textContent = t('ui.matrix.titleWithSource', { source: sourceLabel });

    if (!od || od.orderedIds.length === 0) {
        container.innerHTML = `<div class="hint">${t('ui.matrixNoSegments')}</div>`;
        const viewToggle = document.getElementById('matrixViewToggle');
        if (viewToggle) viewToggle.innerHTML = '';
        const legToggle = document.getElementById('matrixLegToggle');
        if (legToggle) legToggle.innerHTML = '';
        return;
    }

    renderViewToggle(document.getElementById('matrixViewToggle'), state.matrixView);

    const filter = resolveFilter(od.legs);
    state.matrixLegFilter = filter;
    renderLegToggle(document.getElementById('matrixLegToggle'), od, filter);

    let rowIds, colIds, currentLeg = null, sequences;
    if (filter === 'all') { 
        rowIds = od.orderedIds; 
        colIds = od.orderedIds; 
        sequences = (od.legs || []).map(l => getLegStopSequence(l, od.segments));
    } else {
        currentLeg = (od.legs || [])[filter];
        if (!currentLeg) { container.innerHTML = `<div class="hint">${t('ui.matrixLegNoStops')}</div>`; return; }
        const dims = legMatrixDims(currentLeg, od);
        rowIds = dims.rowIds; 
        colIds = dims.colIds;
        sequences = [getLegStopSequence(currentLeg, od.segments)];
    }

    const stopMap = {};
    for (const id of new Set([...rowIds, ...colIds])) {
        const s = state.stopDatabase[id];
        if (s) stopMap[id] = s.name || id;
    }

    const parts = ['<table class="matrix-table"><thead><tr><th>O \\ D</th>'];
    for (const cId of colIds) parts.push(`<th>${stopMap[cId] || cId}</th>`);
    parts.push('</tr></thead><tbody>');

    let totalShown = 0;
    for (const oId of rowIds) {
        parts.push(`<tr><td>${stopMap[oId] || oId}</td>`);
        for (const dId of colIds) {
            const cell = renderCell(od, oId, dId, sequences);
            if (cell.val !== undefined) {
                totalShown += cell.val;
            }
            const titleAttr = cell.title ? ` title="${cell.title}"` : '';
            parts.push(`<td class="${cell.cls}"${titleAttr}>${cell.text}</td>`);
        }
        parts.push('</tr>');
    }
    parts.push('</tbody></table>');

    // v2.3.1.7: Hard-bind totals for Allocated view to guarantee exact sidebar sync
    if (state.matrixView === 'allocated') {
        if (filter === 'all') {
            totalShown = od.totalBoardings;
        } else {
            totalShown = od.legs[filter]?.boardings || 0;
        }
    }

    const viewLabel = state.matrixView === 'raw' ? t('ui.matrixMaximal') : state.matrixView === 'share' ? t('ui.matrixSharePercent') : t('ui.matrixAllocated');
    const legSuffix = filter === 'all' ? '' : t('ui.matrix.legSuffix', { leg: legLabel(od.legs[filter]) });
    
    let note = '';
    if (od.category === 'proposed') {
        note = `<div style="margin-top: 6px; font-size: 12px; color: #856404; background: #fff3cd; padding: 6px 8px; border-radius: 4px;">${t('ui.matrixProposedNote')}</div>`;
    }
    if (state.matrixView === 'share') {
        note += `<div style="margin-top: 6px; font-size: 11px; color: #6c757d;">${t('ui.matrixShareNote')}</div>`;
    }
    
    parts.push(`<div style="margin-top: 10px; font-size: 11px; color: #6c757d;">Legend: <span style="color:#adb5bd;">—</span> ${t('ui.matrixLegendOut')} · <span style="color:#adb5bd;">0</span> ${t('ui.matrixLegendZero')} · <span style="color:#0d6efd; font-weight:bold;">${t('ui.matrixLegendBold')}</span> = ${viewLabel}${legSuffix}</div>`);
    parts.push(`<div style="margin-top: 4px; font-size: 12px; color: #6c757d;">${t('ui.matrixTotalShown')} <b>${totalShown.toLocaleString()}</b>${state.matrixView === 'share' ? t('ui.matrixShareSum') : ''}</div>`);
    if (note) parts.push(note);

    container.innerHTML = parts.join("");
}

export function openMatrixModal() {
    if (!state.activeRouteName || !state.activeOperatorName) return alert(t('ui.alert.selectRoute'));
    _matrixOpen = true;
    document.getElementById('matrixModal').classList.add('show');
    renderMatrix();
}
if (typeof window !== 'undefined') {
    window.addEventListener('languageChanged', () => {
        if (_matrixOpen && document.getElementById('matrixModal')?.classList.contains('show')) renderMatrix();
    });
}
window.openMatrixModal = openMatrixModal;