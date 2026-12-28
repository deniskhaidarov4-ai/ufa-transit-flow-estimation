// scenarioZero.js — the Baseline rate band: the active plan measured across the trip-rate band.
//
// The demand rate is the one input that scales the whole matrix, so a single scenario is a point
// estimate wearing a model's clothes. This surface re-solves the SAME plan at low / central / high
// rates and prints carried, rejected and reassigned demand plus convergence, so the owner can see
// whether a conclusion survives the band or only exists at one rate.
//
// It is read-only: the rate is restored in a finally block and no scenario, payload or cache is
// written. A capped reassignment run is shown as capped, never rounded up to 'converged'.

import { state } from './state.js';
import { t } from './i18n.js';
import { computeAllAllocations, computeAllAllocationsAsync } from './allocation.js';
import { computePlaces } from './places.js';
import { computeDemandZones } from './demandzones.js';
import { getDemandPlaceOD, buildDemandPlaceODAsync, getDemandRate, isDemandModelEnabled, setDemandRate } from './demandwiring.js';
import { escapeHtml } from './utils.js';

const DEFAULT_RATES = { low: 1.5, central: 2.0, high: 2.5 };
const CASES = [
    { key: 'low', label: 'Low' },
    { key: 'central', label: 'Central' },
    { key: 'high', label: 'High' }
];

function $(id) { return document.getElementById(id); }

function fmt(n, digits = 0) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    return v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function rateFor(key) {
    const raw = $(`diagRate${key[0].toUpperCase()}${key.slice(1)}`)?.value;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_RATES[key];
}

function restoreRate(previous) {
    // `setDemandRate` refuses null, so restore the effective number first and then put the saved
    // field back exactly as it was (null = 'no rate chosen here', which still reads as 2.0).
    setDemandRate(previous.effective);
    state.demandRate = previous.persisted;
}

function bandRow(item, rate, demand, alloc) {
    const s = alloc.summary || {};
    return {
        key: item.key,
        label: item.label,
        rate,
        produced: Number(demand.stats?.controlOneWayTrips) || null,
        demand: Number(s.totalRawAll) || 0,
        carried: Number(s.totalServed) || 0,
        rejected: Number(s.rejected) || 0,
        reassigned: Number(s.reassigned) || 0,
        unattributed: Number(s.unattributed) || 0,
        iterations: Number(s.reassignmentIterations) || 0,
        converged: s.reassignmentConverged !== false
    };
}

/**
 * Re-solve the active plan at three rates. Synchronous by design: the allocation chain has no
 * cancellation, and pretending this is cancellable would leave the rate changed under a cancelled
 * computation. Returns rows; throws when the demand model is unavailable.
 */
export function measureScenarioZeroBand(rates = null) {
    if (!isDemandModelEnabled()) throw new Error(t('ui.zero.disabled'));
    const band = rates || Object.fromEntries(CASES.map(c => [c.key, rateFor(c.key)]));
    const previous = { persisted: state.demandRate, effective: getDemandRate() };
    const rows = [];
    try {
        for (const item of CASES) {
            const rate = Number(band[item.key]);
            if (!Number.isFinite(rate) || rate <= 0) throw new Error(t('ui.zero.badRate', { label: t('ui.zero.' + item.key) }));
            setDemandRate(rate);
            const demand = getDemandPlaceOD({ places: computePlaces(), force: true });
            if (!demand || !demand.ready) throw new Error(demand?.reason || t('ui.zero.notReady'));
            const alloc = computeAllAllocations(demand.matrix);
            rows.push(bandRow(item, rate, demand, alloc));
        }
    } finally {
        restoreRate(previous);
    }
    return { rows, previousRate: previous.effective };
}

// Async band for the UI: builds each rate without changing the workspace rate, so the browser can
// repaint and handle input between slices and no other callback sees a temporary rate.
export async function measureScenarioZeroBandAsync(rates = null) {
    if (!isDemandModelEnabled()) throw new Error(t('ui.zero.disabled'));
    const band = rates || Object.fromEntries(CASES.map(c => [c.key, rateFor(c.key)]));
    const previousRate = getDemandRate();
    const rows = [];
    for (const item of CASES) {
        const rate = Number(band[item.key]);
        if (!Number.isFinite(rate) || rate <= 0) throw new Error(t('ui.zero.badRate', { label: t('ui.zero.' + item.key) }));
        const places = computePlaces();
        const zones = computeDemandZones();
        if (!zones.ready) throw new Error(zones.reason || t('ui.zero.notReady'));
        const demand = await buildDemandPlaceODAsync({ places, zones, rate });
        if (!demand || !demand.ready) throw new Error(demand?.reason || t('ui.zero.notReady'));
        const alloc = await computeAllAllocationsAsync(demand.matrix);
        rows.push(bandRow(item, rate, demand, alloc));
    }
    return { rows, previousRate };
}

let _lastZeroResult = null;

function renderRows(result) {
    const body = $('scenarioZeroBody');
    if (!body) return;
    _lastZeroResult = result;
    const rows = result.rows.map(row => {
        const convergence = row.converged
            ? t('ui.zeroConverged')
            : `<span class="scenario-zero-warn">${t('ui.zero.cappedAtValue', { n: fmt(row.iterations) })}</span>`;
        return `<tr>
            <th scope="row">${t('ui.zero.' + row.key)}</th>
            <td class="sz-num">${fmt(row.rate, 1)}</td>
            <td class="sz-num">${fmt(row.demand)}</td>
            <td class="sz-num">${fmt(row.carried)}</td>
            <td class="sz-num">${fmt(row.rejected)}</td>
            <td class="sz-num">${fmt(row.reassigned)}</td>
            <td class="sz-num">${convergence}</td>
        </tr>`;
    }).join('');
    const anyCapped = result.rows.some(row => !row.converged);
    const unattributed = result.rows.reduce((sum, row) => sum + row.unattributed, 0);
    body.innerHTML = `
        <table class="scenario-zero-table">
            <thead><tr><th>${t('ui.zeroCase')}</th><th>${t('ui.zeroRate')}</th><th>${t('ui.zeroDemand')}</th><th>${t('ui.zeroCarried')}</th><th>${t('ui.zeroRejected')}</th><th>${t('ui.zeroMoved')}</th><th>${t('ui.zeroReassignment')}</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>
        <div class="scenario-zero-note">
            ${t('ui.zeroRowNote')} ${fmt(result.previousRate, 1)} ${t('ui.zeroAfterMeasurement')}
            ${anyCapped ? `<br><b class="scenario-zero-warn">${t('ui.zeroCappedWarn')}</b> ${t('ui.zeroCappedWarnB')}` : ''}
            ${unattributed > 0 ? `<br><b class="scenario-zero-warn">${t('ui.zero.unattributed', { n: fmt(unattributed) })}</b> ${t('ui.zeroUnattributedB')}` : ''}
        </div>`;
}

export function openScenarioZero() {
    const modal = $('scenarioZeroModal');
    if (!modal) return;
    const body = $('scenarioZeroBody');
    modal.classList.add('show');
    if (body) body.innerHTML = `<div class="scenario-zero-loading">${t('ui.zeroLoading')}</div>`;
    // Paint the loading line before the yielding solves start. A bare rAF callback runs before the
    // next paint, so on a large network the modal would look frozen.
    requestAnimationFrame(() => setTimeout(async () => {
        try {
            renderRows(await measureScenarioZeroBandAsync());
        } catch (e) {
            const message = e && e.message ? e.message : String(e);
            if (body) body.innerHTML = `<div class="scenario-zero-loading scenario-zero-warn">${escapeHtml(t('ui.zeroMeasureFailed'))} ${escapeHtml(message)}</div>`;
            console.error('[baseline] rate-band measurement failed', e);
        }
    }, 0));
}

function close() {
    $('scenarioZeroModal')?.classList.remove('show');
}

function init() {
    $('closeScenarioZeroBtn')?.addEventListener('click', close);
    $('scenarioZeroDiagnosticsBtn')?.addEventListener('click', () => {
        close();
        window.activateTab?.('stats', 'demand');
    });
    $('scenarioZeroModal')?.addEventListener('click', (e) => {
        if (e.target === $('scenarioZeroModal')) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') close();
    });
    window.addEventListener('languageChanged', () => {
        if (_lastZeroResult && $('scenarioZeroModal')?.classList.contains('show')) renderRows(_lastZeroResult);
    });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

window.openScenarioZero = openScenarioZero;
window.measureScenarioZeroBand = measureScenarioZeroBand;
window.measureScenarioZeroBandAsync = measureScenarioZeroBandAsync;
