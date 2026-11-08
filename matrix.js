// matrix.js — Patch 2.2: extracted from app.js, plus per-leg toggle.
// Multi-leg routes default to leg 0 on first open; single-leg routes
// hide the toggle and show the full matrix.

import { state } from './state.js';
import { computeRouteOD, legLabel } from './math.js';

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

function renderToggle(toggleEl, od, activeFilter) {
    if (!toggleEl) return;
    if (!od.legs || od.legs.length <= 1) {
        toggleEl.innerHTML = "";
        return;
    }
    const parts = [`<button data-leg="all" class="${activeFilter === 'all' ? 'active' : ''}">All</button>`];
    for (const leg of od.legs) {
        parts.push(`<button data-leg="${leg.index}" class="${activeFilter === leg.index ? 'active' : ''}">${legLabel(leg)}</button>`);
    }
    toggleEl.innerHTML = parts.join("");
    toggleEl.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
            const v = btn.dataset.leg;
            state.matrixLegFilter = v === 'all' ? 'all' : parseInt(v);
            const od2 = computeRouteOD(state.activeOperatorName, state.activeRouteName);
            const filter = resolveFilter(od2.legs);
            renderToggle(toggleEl, od2, filter);
            renderTable(document.getElementById('matrixContainer'), od2, filter);
        });
    });
}

function renderTable(container, od, filter) {
    if (!container) return;

    let rowIds, colIds;
    if (filter === 'all') {
        rowIds = od.orderedIds;
        colIds = od.orderedIds;
    } else {
        const leg = (od.legs || [])[filter];
        if (!leg) {
            container.innerHTML = '<div class="hint">Selected leg has no stops.</div>';
            return;
        }
        const dims = legMatrixDims(leg, od);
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
            const isSelfLoop = (oId === dId);
            const cell = od.flowByOD[oId]?.[dId];
            if (cell === undefined) {
                parts.push(`<td class="matrix-cell-zero">—</td>`);
            } else if (cell === 0) {
                parts.push(`<td class="matrix-cell-zero">0</td>`);
            } else {
                totalShown += cell;
                if (isSelfLoop) {
                    parts.push(`<td class="matrix-cell-val" title="full loop">${cell.toLocaleString()}</td>`);
                } else {
                    parts.push(`<td class="matrix-cell-val">${cell.toLocaleString()}</td>`);
                }
            }
        }
        parts.push('</tr>');
    }
    parts.push('</tbody></table>');

    const legSuffix = filter === 'all' ? '' : ` · leg: ${legLabel(od.legs[filter])}`;
    parts.push(`<div style="margin-top: 10px; font-size: 11px; color: #6c757d;">
        Legend: <span style="color:#adb5bd;">—</span> not modeled · <span style="color:#adb5bd;">0</span> evaluated, no demand · <span style="color:#0d6efd; font-weight:bold;">bold blue</span> = demand${legSuffix}
    </div>`);
    parts.push(`<div style="margin-top: 4px; font-size: 12px; color: #6c757d;">Total O-D trips shown: <b>${totalShown.toLocaleString()}</b></div>`);

    container.innerHTML = parts.join("");
}

export function openMatrixModal() {
    if (!state.activeRouteName || !state.activeOperatorName) {
        return alert("Select a route first.");
    }
    const container = document.getElementById('matrixContainer');
    const toggleEl = document.getElementById('matrixLegToggle');
    const od = computeRouteOD(state.activeOperatorName, state.activeRouteName);
    if (!od || od.segments.length === 0 || od.orderedIds.length === 0) {
        if (toggleEl) toggleEl.innerHTML = "";
        if (container) container.innerHTML = '<div class="hint">No valid segments to display.</div>';
        document.getElementById('matrixModal').classList.add('show');
        return;
    }
    const filter = resolveFilter(od.legs);
    state.matrixLegFilter = filter;
    renderToggle(toggleEl, od, filter);
    renderTable(container, od, filter);
    document.getElementById('matrixModal').classList.add('show');
}
window.openMatrixModal = openMatrixModal;