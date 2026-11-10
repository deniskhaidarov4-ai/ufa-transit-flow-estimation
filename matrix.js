// matrix.js — v2.3.1: 3-way view toggle (Raw | Allocated | Share).
// Default Allocated. Cell states:
//   —: out of span (backwards, cross-leg, or barrier between place pairs)
//   0: evaluated, no allocation (not-best pair or intra-place)
//   N: best-pair allocation for its (leg, place pair)
//
// v2.3.1 fix: renderCell now checks route order and leg membership FIRST,
// so the lower triangle and cross-leg cells render as — instead of 0.

import { state } from './state.js';
import { computeRouteOD } from './allocation.js';
import { legLabel } from './utils.js';

function resolveFilter(legs) {
    if (!legs || legs.length <= 1) return 'all';
    const f = state.matrixLegFilter;
    if (f === 'all') return 'all';
    if (typeof f === 'number' && f >= 0 && f < legs.length) return f;
    return 0;
}

function legMatrixDims(leg, od) {
    const origins = new Set();
    const dests = new Set();
    for (const i of leg.segmentIndices) {
        const seg = od.segments[i];
        if (seg.isTerminalWaypoint) continue;
        origins.add(seg.startId);
        dests.add(seg.endId);
    }
    const rowIds = od.orderedIds.filter(id => origins.has(id));
    const colIds = od.orderedIds.filter(id => dests.has(id));
    return { rowIds, colIds };
}

function renderLegToggle(toggleEl, od, activeFilter) {
    if (!toggleEl) return;
    if (!od.legs || od.legs.length <= 1) { toggleEl.innerHTML = ""; return; }
    const parts = [`<button data-leg="all" class="${activeFilter === 'all' ? 'active' : ''}">All</button>`];
    for (const leg of od.legs) parts.push(`<button data-leg="${leg.index}" class="${activeFilter === leg.index ? 'active' : ''}">${legLabel(leg)}</button>`);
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
        { id: 'raw', label: 'Raw' },
        { id: 'allocated', label: 'Allocated' },
        { id: 'share', label: 'Share' }
    ];
    toggleEl.innerHTML = views.map(v => `<button data-view="${v.id}" class="${activeView === v.id ? 'active' : ''}">${v.label}</button>`).join("");
    toggleEl.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
            state.matrixView = btn.dataset.view;
            renderMatrix();
        });
    });
}

function renderCell(od, so, sd, indexMap) {
    // v2.3.1 fix: order and leg checks come before intra-place / not-best.
    // This makes lower-triangle and cross-leg cells — (out of span) rather
    // than 0 (not-best) or 0 (intra-place).
    const soIndex = indexMap[so];
    const sdIndex = indexMap[sd];
    const soLeg = od.stopLeg?.[so];
    const sdLeg = od.stopLeg?.[sd];
    const crossLeg = (soLeg !== undefined && sdLeg !== undefined && soLeg !== sdLeg);

    if (soIndex >= sdIndex || crossLeg) {
        return { cls: 'matrix-cell-zero', text: '—', title: 'Route cannot serve this pair (out of span).' };
    }
    if (so === sd) return { cls: 'matrix-cell-zero', text: '0' };

    const bestVal = od.flowByOD?.[so]?.[sd];
    if (bestVal !== undefined) {
        return { cls: 'matrix-cell-val', text: bestVal.toLocaleString() };
    }

    const soPlace = od.placeOfStop?.[so];
    const sdPlace = od.placeOfStop?.[sd];
    if (!soPlace || !sdPlace) return { cls: 'matrix-cell-zero', text: '—', title: 'Route cannot serve this pair (out of span).' };
    if (soPlace === sdPlace) return { cls: 'matrix-cell-zero', text: '0' };
    if (od.servedPlacePairs?.has(`${soPlace}||${sdPlace}`)) {
        return { cls: 'matrix-cell-zero', text: '0', title: 'Demand for these places routes through a different stop pair on this route.' };
    }
    return { cls: 'matrix-cell-zero', text: '—', title: 'Route cannot serve this place pair — end-stop barrier between origin and destination.' };
}

function renderMatrix() {
    const container = document.getElementById('matrixContainer');
    if (!container) return;

    const od = computeRouteOD(state.activeOperatorName, state.activeRouteName, state.matrixView);
    if (!od || od.orderedIds.length === 0) {
        container.innerHTML = '<div class="hint">No valid segments to display.</div>';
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

    let rowIds, colIds;
    if (filter === 'all') { rowIds = od.orderedIds; colIds = od.orderedIds; }
    else {
        const leg = (od.legs || [])[filter];
        if (!leg) { container.innerHTML = '<div class="hint">Selected leg has no stops.</div>'; return; }
        const dims = legMatrixDims(leg, od);
        rowIds = dims.rowIds; colIds = dims.colIds;
    }

    const stopMap = {};
    const indexMap = {};
    for (let i = 0; i < od.orderedIds.length; i++) indexMap[od.orderedIds[i]] = i;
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
            const cell = renderCell(od, oId, dId, indexMap);
            if (cell.cls === 'matrix-cell-val') totalShown += parseInt(cell.text.replace(/,/g, ''), 10) || 0;
            const titleAttr = cell.title ? ` title="${cell.title}"` : '';
            parts.push(`<td class="${cell.cls}"${titleAttr}>${cell.text}</td>`);
        }
        parts.push('</tr>');
    }
    parts.push('</tbody></table>');

    const viewLabel = state.matrixView === 'raw' ? 'Raw' : state.matrixView === 'share' ? 'Share (%)' : 'Allocated';
    const legSuffix = filter === 'all' ? '' : ` · leg: ${legLabel(od.legs[filter])}`;
    let note = '';
    if (od.category === 'proposed') {
        note = `<div style="margin-top: 6px; font-size: 12px; color: #856404; background: #fff3cd; padding: 6px 8px; border-radius: 4px;">Proposed routes do not participate in allocation (Policy A). See Raw view for demand potential.</div>`;
    }
    parts.push(`<div style="margin-top: 10px; font-size: 11px; color: #6c757d;">Legend: <span style="color:#adb5bd;">—</span> not modeled · <span style="color:#adb5bd;">0</span> evaluated, no demand · <span style="color:#0d6efd; font-weight:bold;">bold blue</span> = ${viewLabel}${legSuffix}</div>`);
    parts.push(`<div style="margin-top: 4px; font-size: 12px; color: #6c757d;">Total shown: <b>${totalShown.toLocaleString()}</b>${state.matrixView === 'share' ? ' (sum of percentages across cells)' : ''}</div>`);
    if (note) parts.push(note);

    container.innerHTML = parts.join("");
}

export function openMatrixModal() {
    if (!state.activeRouteName || !state.activeOperatorName) return alert("Select a route first.");
    document.getElementById('matrixModal').classList.add('show');
    renderMatrix();
}
window.openMatrixModal = openMatrixModal;