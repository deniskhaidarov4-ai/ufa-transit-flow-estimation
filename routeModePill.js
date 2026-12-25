// routeModePill.js — put the selected route's mode pill beside a route selector.
//
// Native <select> options cannot carry markup. Every option therefore carries the
// route's mode (or a `data-mode` attribute), and this helper paints the shared
// mode pill next to the selector and keeps it in step with the chosen option.

import { state } from './state.js';
import { normalizeMode, modePillHtml } from './transitModes.js';

// A route option value is the workspace's `operator||routeKey` key.
export function routeModeForRef(value) {
    const parts = String(value || '').split('||');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return '';
    const route = state.operators?.[parts[0]]?.routes?.[parts[1]];
    return route ? normalizeMode(route.mode) : '';
}

export function routeModeOfOption(option) {
    if (!option) return '';
    const attr = typeof option.getAttribute === 'function' ? option.getAttribute('data-mode') : null;
    if (attr) return normalizeMode(attr);
    return routeModeForRef(option.value);
}

export function syncRouteSelectModePill(select, pill) {
    if (!select || !pill) return '';
    const option = select.options && select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;
    const mode = routeModeOfOption(option);
    if (!mode) {
        pill.innerHTML = '';
        pill.hidden = true;
        return '';
    }
    pill.innerHTML = modePillHtml(mode);
    pill.hidden = false;
    return mode;
}

export function bindRouteSelectModePill(select, pill) {
    if (!select || !pill) return;
    if (select.dataset.routeModePillBound !== '1') {
        select.dataset.routeModePillBound = '1';
        select.addEventListener('change', () => syncRouteSelectModePill(select, pill));
    }
    syncRouteSelectModePill(select, pill);
}
