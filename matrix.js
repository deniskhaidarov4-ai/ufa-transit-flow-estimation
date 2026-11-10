// matrix.js — v2.3.1.3: Fixed matrix dimension ordering and span validation.
// Cell states:
//   —: out of span (backward, diagonal, or cross-leg barrier)
//   0: in-span but no demand (intra-place, zero weight, or zero raw)
//   N: in-span allocation
//
// Bug fix: previously checked sequence using global orderedIds, which broke
// loops and out-and-back routes where a stop appears on multiple legs.
// Now derives validity strictly from the current leg's stop sequence.

import { state } from './state.js';
import { computeRouteOD } from './allocation.js';
import { legLabel } from './utils.js';

const UNIVERSAL_ZERO_TOOLTIP = 'No boardings — same place, split across other stops, or no demand at this pair.';
const OUT_OF_SPAN_TOOLTIP = 'Route cannot serve this pair (out of span).';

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
    
    // Preserve the actual sequence of stops within this specific leg.
    const rowIds = [];
    const colIds = [];
    const seenR = new Set();
    const seenC = new Set();
    for (const sid of leg.stops) {
        if (origins.has(sid) && !seenR.has(sid)) { rowIds.push(sid); seenR.add(sid); }
        if (dests.has(sid) && !seenC.has(sid)) { colIds.push(sid); seenC.add(sid); }
    }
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

function renderCell(od, so, sd, currentLeg) {
    if (so === sd) return { cls: 'matrix-cell-zero', text: '0' };

    // 1. If we have an allocation or raw value, it was a valid pair
    const bestVal = od.flowByOD?.[so]?.[sd];
    if (bestVal !== undefined) {
        if (bestVal > 0) return { cls: 'matrix-cell-val', text: bestVal.toLocaleString() };
        return { cls: 'matrix-cell-zero', text: '0', title: UNIVERSAL_ZERO_TOOLTIP };
    }

    // 2. Determine if this pair is physically out of span based on leg order
    let isOutOfSpan = false;
    if (currentLeg) {
        // Specific leg view: strict order check within this leg
        const soIdx = currentLeg.stops.indexOf(so);
        const sdIdx = currentLeg.stops.indexOf(sd);
        if (soIdx === -1 || sdIdx === -1 || soIdx >= sdIdx) isOutOfSpan = true;
    } else {
        // "All" view: check if ANY leg allows this sequence
        let anyLegValid = false;
        for (const leg of od.legs) {
            const soIdx = leg.stops.indexOf(so);
            const sdIdx = leg.stops.indexOf(sd);
            if (soIdx !== -1 && sdIdx !== -1 && soIdx < sdIdx) {
                anyLegValid = true;
                break;
            }
        }
        if (!anyLegValid) isOutOfSpan = true;
    }

    if (isOutOfSpan) return { cls: 'matrix-cell-zero', text: '—', title: OUT_OF_SPAN_TOOLTIP };

    // 3. In span, but no demand (intra-place or zero raw)
    return { cls: 'matrix-cell-zero', text: '0', title: UNIVERSAL_ZERO_TOOLTIP };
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

    let rowIds, colIds, currentLeg = null;
    if (filter === 'all') { 
        rowIds = od.orderedIds; 
        colIds = od.orderedIds; 
    } else {
        currentLeg = (od.legs || [])[filter];
        if (!currentLeg) { container.innerHTML = '<div class="hint">Selected leg has no stops.</div>'; return; }
        const dims = legMatrixDims(currentLeg, od);
        rowIds = dims.rowIds; 
        colIds = dims.colIds;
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
            const cell = renderCell(od, oId, dId, currentLeg);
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
    
    parts.push(`<div style="margin-top: 10px; font-size: 11px; color: #6c757d;">Legend: <span style="color:#adb5bd;">—</span> out of span · <span style="color:#adb5bd;">0</span> in span, no demand · <span style="color:#0d6efd; font-weight:bold;">bold blue</span> = ${viewLabel}${legSuffix}</div>`);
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