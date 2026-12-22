// busy.js — v2.3.6: extracted from app.js. Owns pending-count, label map,
// and the state.pendingFetches accessor. Import this before any module that
// mutates state.pendingFetches.
//
// The bottom-right corner paints one flag per active label, so concurrent
// recalculations (a network solve beside a tab build, for example) stay
// readable instead of being joined into one line.

import { state } from './state.js';

let _pendingFetches = (typeof state.pendingFetches === 'number') ? state.pendingFetches : 0;
const _busyLabels = new Map();

function refreshBusyIndicator() {
    const el = document.getElementById('busyIndicator');
    if (!el) return;
    const labels = [..._busyLabels.values()].filter(label => label);
    const flags = labels.length ? labels : (_pendingFetches > 0 ? ['Working…'] : []);
    el.classList.toggle('show', flags.length > 0);
    if (flags.length === 0) { el.replaceChildren(); return; }
    el.replaceChildren(...flags.map(label => {
        const node = document.createElement('div');
        node.className = 'busy-flag';
        node.textContent = '⟳ ' + label;
        return node;
    }));
}

export function setBusyLabel(key, label) {
    if (label === null || label === undefined) _busyLabels.delete(key);
    else _busyLabels.set(key, label);
    refreshBusyIndicator();
}

export function incrementPending() { _pendingFetches++; refreshBusyIndicator(); }
export function decrementPending() { if (_pendingFetches > 0) _pendingFetches--; refreshBusyIndicator(); }
export function getPendingCount() { return _pendingFetches; }

Object.defineProperty(state, 'pendingFetches', {
    get() { return _pendingFetches; },
    set(v) { _pendingFetches = v; refreshBusyIndicator(); },
    configurable: true
});

window.setBusyLabel = setBusyLabel;
