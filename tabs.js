// tabs.js — 2.4.7: ONE surface, every tab, ONE stage.
//
// The shell. Four tabs (Map · Answers · Diagnostics · Report) over one stage, with the EXISTING
// views moved into them rather than rebuilt:
//
//   Map          the existing #map container and its controls. Leaflet creates the instance once
//                (leaflet.js at module load) and NOTHING here creates, clones or destroys it: the
//                tab panels overlap and inactive ones only lose `visibility`, so the map's box keeps
//                its measured size and tab switches never need a resize or a rebuild.
//   Answers      Stop / Route / Pivot. Route is the existing route-insights panel (ids unchanged,
//                still filled by render.js); Stop and Route's network table read the SAME
//                routeCapacityReport() the panel shows; Pivot is an ad-hoc cross-query over those rows.
//   Diagnostics  the existing diagnostics ladder, moved verbatim. diagnostics.js still owns it.
//   Report       the same collectors, printed with a provenance badge on every figure.
//
// ONE NUMBER, ONE FUNCTION. Nothing here re-implements allocation, capacity or level arithmetic:
// computeRouteOD() is the solver's own read-out, routeCapacityReport() is the panel's own builder,
// displayDeparture() is the panel's own row-rounding, assessLoad() is the department's own level
// scale, and getNetworkSummary() is the sidebar's own network total. This module only arranges,
// sums and labels them — summing printed rows is arrangement, not a second model.
//
// The model imports (allocation.js) are dynamic on purpose: this module must load on a page with no
// Leaflet and no grids (devtests.html imports it), and pulling the solver in at import time would
// pull the whole map chain in with it.

import { state } from './state.js';
import { escapeHtml } from './utils.js';
import { routeCapacityReport } from './routeCapacity.js';
import { displayDeparture } from './capacityLoads.js';
import { assessLoad } from './demandLevels.js';
import { DEFAULT_PERIODS } from './periods.js';
import { setBusyLabel } from './busy.js';
import { coverage } from './observations.js';
import { operatingCost } from './operatingCost.js';
import { validateObservations } from './loadValidation.js';
import { mountAnimationPanel } from './animationPanel.js';

export const TABS = ['map', 'answers', 'diagnostics', 'report'];
export const ANSWER_SUBVIEWS = ['stop', 'route', 'pivot'];

// The three provenance states the brief allows, plus one honest non-number for cost (no fare or
// cost-per-vehicle-km exists in the workspace yet, so there is nothing to badge as a figure).
export const PROVENANCE = {
    measured: { kind: 'measured', label: 'measured', title: 'Counted or observed: a number somebody recorded, not one the demand model produced.' },
    assumed: { kind: 'assumed', label: 'assumed', title: 'An operating assumption typed into the workspace (speed, wait, dwell, capacity, headway). Defensible, not measured.' },
    uncalibrated: { kind: 'uncalibrated', label: 'uncalibrated', title: 'The demand model is not calibrated (Phase 3/4). Every head count it produces is uncalibrated.' },
    unpriced: { kind: 'unpriced', label: 'not priced', title: 'No cost per vehicle-km and no fare have been typed for this session, so no cost can be shown without inventing one.' }
};

export function provenanceBadge(kind, title) {
    const p = PROVENANCE[kind] || PROVENANCE.uncalibrated;
    return `<span class="prov-badge prov-${p.kind}" title="${escapeHtml(title || p.title)}">${p.label}</span>`;
}

// ── Tab / sub-view state (pure DOM, so the page checks can drive it) ──────────────
// Both functions take a root so devtests.html can run them against a parsed copy of index.html
// without a live app and assert that switching tabs never adds a second map container.
export function applyTab(root, id) {
    const doc = root || (typeof document !== 'undefined' ? document : null);
    const tab = TABS.includes(id) ? id : 'map';
    if (!doc || typeof doc.querySelectorAll !== 'function') return tab;
    doc.querySelectorAll('.tab-btn').forEach((btn) => {
        const on = btn.dataset && btn.dataset.tab === tab;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    doc.querySelectorAll('.tab-panel').forEach((panel) => {
        const on = panel.dataset && panel.dataset.tab === tab;
        panel.classList.toggle('is-active', on);
        panel.setAttribute('aria-hidden', on ? 'false' : 'true');
    });
    return tab;
}

export function applyAnswerSubview(root, id) {
    const doc = root || (typeof document !== 'undefined' ? document : null);
    const view = ANSWER_SUBVIEWS.includes(id) ? id : 'stop';
    if (!doc || typeof doc.querySelectorAll !== 'function') return view;
    doc.querySelectorAll('.subview-btn').forEach((btn) => {
        const on = btn.dataset && btn.dataset.subview === view;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    doc.querySelectorAll('.subview-panel').forEach((panel) => {
        const on = panel.dataset && panel.dataset.subview === view;
        panel.classList.toggle('is-active', on);
        panel.setAttribute('aria-hidden', on ? 'false' : 'true');
    });
    return view;
}

// ── Small formatting helpers ─────────────────────────────────────────────────────
function clockLabel(minutes) {
    const total = ((Math.round(Number(minutes) || 0) % 1440) + 1440) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function fmtInt(value) {
    return Number.isFinite(Number(value)) && value !== null ? Math.round(Number(value)).toLocaleString() : '—';
}

function fmtDec(value, digits = 2) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(digits) : '—';
}

function stopName(id) {
    return state.stopDatabase?.[id]?.name || id || '?';
}

function activePeriodInfo() {
    const id = state.period || 'daily';
    if (id === 'daily') return { id: 'daily', label: 'Whole day', clock: 'all day' };
    const list = Array.isArray(state.periods) && state.periods.length ? state.periods : DEFAULT_PERIODS;
    const period = list.find((p) => p && p.id === id);
    if (!period) return { id: 'daily', label: 'Whole day', clock: 'all day' };
    return { id, label: period.label, clock: `${clockLabel(period.from)}–${clockLabel(period.to)}` };
}

function periodChoices() {
    const list = Array.isArray(state.periods) && state.periods.length ? state.periods : DEFAULT_PERIODS;
    return [{ id: 'daily', label: 'Whole day', emoji: '📅' }, ...list.map((p) => ({ id: p.id, label: p.label, emoji: p.emoji || '' }))];
}

function directionLabel(leg) {
    const stops = Array.isArray(leg?.stopIds) ? leg.stopIds : [];
    if (!stops.length) return `Leg ${Number(leg?.index ?? 0) + 1}`;
    const from = stopName(stops[0]);
    const to = stopName(stops[stops.length - 1]);
    return from === to ? `${from} (loop)` : `${from} → ${to}`;
}

// ── One collector, used by Answers AND Report ────────────────────────────────────
// Every row comes from routeCapacityReport(), the builder the route-insights panel itself uses.
// `records` is the panel's own per-departure, per-stop rows (displayDeparture's whole numbers), so
// the Stop view and the Pivot cannot disagree with the capacity table by so much as one passenger.
let _dataSource = null;
let _buildPromise = null;
let _buildKey = null;

function dataKey() {
    const routes = [];
    for (const op in state.operators || {}) {
        for (const rte in state.operators[op].routes || {}) {
            const route = state.operators[op].routes[rte];
            routes.push([
                op, rte, route.category || '',
                (route.stopRefs || []).map((r) => `${r.id}${r.isEndStop ? '*' : ''}`).join(','),
                JSON.stringify(route.service || null)
            ].join('|'));
        }
    }
    return [
        state.period || 'daily',
        state.activeDayTypeId || 'default',
        state.modelVersion || 0,
        state.segmentCacheVersion || 0,
        state.allocationSensitivity ?? 5,
        JSON.stringify(state.vehicleLibrary || null),
        JSON.stringify(state.patterns || null),
        JSON.stringify(state.dayTypes || null),
        routes.join(';')
    ].join('~');
}

export async function collectAnswerData({ force = false } = {}) {
    const key = dataKey();
    if (!force && _dataSource && _dataSource.key === key) return _dataSource.value;
    if (_buildPromise && _buildKey === key) return _buildPromise;
    _buildKey = key;
    const promise = (_buildPromise = buildAnswerData());
    try {
        const value = await promise;
        _dataSource = { key, value };
        return value;
    } finally {
        if (_buildPromise === promise) { _buildPromise = null; _buildKey = null; }
    }
}

async function buildAnswerData() {
    const period = activePeriodInfo();
    const empty = { ready: false, reason: '', period, routes: [], records: [], routeCount: 0, stopCount: 0, capacityReports: new Map(), routeObjects: new Map() };
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return { ...empty, reason: 'No browser page is running.' };
    }

    let computeRouteOD = null;
    try {
        ({ computeRouteOD } = await import('./allocation.js'));
    } catch (e) {
        return { ...empty, reason: `The allocation model could not be loaded: ${e?.message || e}` };
    }

    const routes = [];
    const records = [];
    // The report objects themselves, and the route objects, kept for this one window: the cost seam
    // and the observed-vs-predicted join both read them, so neither can be built against a different
    // window (or a second solve) than the figures printed beside it.
    const capacityReports = new Map();
    const routeObjects = new Map();
    let routeCount = 0;
    let stopCount = 0;

    for (const opKey in state.operators || {}) {
        const routesOfOperator = state.operators[opKey]?.routes || {};
        for (const routeKey in routesOfOperator) {
            routeCount++;
            const route = routesOfOperator[routeKey];
            let od = null;
            let report = null;
            try {
                od = computeRouteOD(opKey, routeKey);
            } catch (e) {
                od = null;
            }
            try {
                report = od ? routeCapacityReport(opKey, routeKey, od) : null;
            } catch (e) {
                report = null;
            }

            const available = Boolean(report && report.available && report.loads);
            if (available) {
                capacityReports.set(`${opKey}||${routeKey}`, report);
                routeObjects.set(`${opKey}||${routeKey}`, route);
            }
            const totals = available ? report.loads.totals || {} : {};
            const vehicle = report && report.vehicle
                ? { seated: report.vehicle.seated, capacity: report.vehicle.total }
                : null;
            const loadFactor = available && vehicle && Number.isFinite(totals.peakLoad)
                ? assessLoad(totals.peakLoad, vehicle).loadFactor
                : null;

            routes.push({
                opKey,
                routeKey,
                category: route.category || 'current',
                active: opKey === state.activeOperatorName && routeKey === state.activeRouteName,
                available,
                reason: available ? '' : (report && report.reason) || (od ? 'no capacity for this route in this window' : 'this route could not be solved'),
                windowLabel: available && report.window ? report.window.label : '',
                windowClock: available && report.window ? report.window.clock : '',
                riders: available ? totals.boardings : null,
                boardings: available ? totals.boarded : null,
                peakLoad: available ? totals.peakLoad : null,
                loadFactor,
                unmet: available ? totals.unmet : null,
                vehicles: available && report.fleet ? report.fleet.vehicles : null,
                busHours: available && report.fleet ? report.fleet.busHours : null,
                capacityPerRun: available ? report.capacityPerRun : null
            });

            if (!available) continue;

            const legLabels = new Map();
            for (const leg of od.legs || []) legLabels.set(leg.index, directionLabel(leg));

            for (const departure of report.loads.departures || []) {
                const shown = displayDeparture(departure, vehicle);
                for (const leg of shown.legs || []) {
                    const direction = legLabels.get(leg.legIndex) || `Leg ${Number(leg.legIndex) + 1}`;
                    for (const stop of leg.stops || []) {
                        if (stop.in === 0 && stop.out === 0 && stop.onboard === 0 && stop.unmet === 0) {
                            // A call where nothing happened is still a real row in the panel; it is
                            // not evidence of anything in a cross-query, so the pivot skips it while
                            // the Stop view still counts the stop as served.
                            stopCount++;
                            continue;
                        }
                        records.push({
                            opKey,
                            routeKey,
                            routeLabel: routeKey,
                            direction,
                            stopId: stop.stopId,
                            stopName: stopName(stop.stopId),
                            hour: stop.minute == null ? null : Math.floor((((Number(stop.minute) % 1440) + 1440) % 1440) / 60),
                            minute: stop.minute == null ? null : stop.minute,
                            in: stop.in,
                            out: stop.out,
                            onboard: stop.onboard,
                            unmet: stop.unmet
                        });
                        stopCount++;
                    }
                }
            }
        }
    }

    // What the cost seam reads: one report per route, for this window, built once. Replaced (not
    // mutated) so a stale entry can never outlive the solve that produced it.
    _answerReports = capacityReports;

    return {
        ready: routes.length > 0,
        reason: routes.length ? '' : 'This workspace has no routes yet.',
        period,
        routes,
        records,
        capacityReports,
        routeObjects,
        routeCount,
        stopCount
    };
}

// Per stop, summed over every route that calls there in the selected window. The busiest single
// departure is kept as "load passing": adding two buses' head counts would be a made-up third bus.
export function aggregateStops(records = []) {
    const byStop = new Map();
    for (const row of records) {
        const id = row.stopId;
        if (!id) continue;
        let entry = byStop.get(id);
        if (!entry) {
            entry = {
                stopId: id,
                name: row.stopName || stopName(id),
                routes: new Set(),
                boardings: 0,
                alightings: 0,
                loadPassing: 0,
                unmet: 0,
                calls: 0
            };
            byStop.set(id, entry);
        }
        entry.routes.add(row.routeKey);
        entry.boardings += Number(row.in) || 0;
        entry.alightings += Number(row.out) || 0;
        entry.loadPassing = Math.max(entry.loadPassing, Number(row.onboard) || 0);
        entry.unmet += Number(row.unmet) || 0;
        entry.calls += 1;
    }
    return [...byStop.values()].sort((a, b) => b.boardings - a.boardings || a.name.localeCompare(b.name));
}

// ── 2.4.4 · operating cost: the two numbers only the department can supply ──────
// The rate and the fare are TYPED by the planner and live in this page's memory: no schema field,
// no workspace write, no migration, no default. `_costInputs` holds the RAW values, because '' must
// stay distinguishable from 0 — a free service is a legal fare, a blank is not a fare at all.
//
// While either figure is blank the seam answers `{ unpriced: true, reason }` and every cost cell
// keeps its dash. There is deliberately no fallback rate: a guessed ₽/km would print a confident
// subsidy figure that nobody could trace back to a decision.
const _costInputs = { costPerVehicleKm: '', farePerPassenger: '' };

export const COST_ASSUMPTION_NOTE = 'session assumption — uncalibrated, not saved in the workspace';

function typedAmount(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'boolean') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}

export function getCostAssumptions() { return { ..._costInputs }; }

/** The typed figures, validated — or the reason there are none. Never a default. */
export function readCostAssumptions(raw = _costInputs) {
    const rate = typedAmount(raw && raw.costPerVehicleKm);
    const fare = typedAmount(raw && raw.farePerPassenger);
    if (rate === null || !(rate > 0)) {
        return { ok: false, reason: 'no cost per vehicle-km has been typed, so the cost column stays [not priced]: a guessed rate would print a made-up subsidy' };
    }
    if (fare === null || fare < 0) {
        return { ok: false, reason: 'no fare per passenger has been typed, so the cost column stays [not priced]: a guessed fare would print a made-up recovery rate (0 is a legal fare — a free service)' };
    }
    return { ok: true, inputs: { costPerVehicleKm: rate, farePerPassenger: fare } };
}

/**
 * The one pricing decision, on a capacity report the caller already has.
 * operatingCost()'s result, or `{ unpriced: true, reason }` — never a figure.
 */
export function priceRoute({ route, capacityReport, assumptions } = {}) {
    const read = readCostAssumptions(assumptions || _costInputs);
    if (!read.ok) return { unpriced: true, reason: read.reason };
    const result = operatingCost({ route, capacityReport, ...read.inputs });
    if (!result || result.ok !== true) {
        return { unpriced: true, reason: (result && result.reason) || 'the operating cost could not be computed for this route' };
    }
    return result;
}

// The capacity report the cost multiplies. The Answers tables have already built one per route for
// the active window, so the seam REUSES that report rather than solving a second time: the cost is
// then made of the very riders and departures the row beside it prints. Only when nothing has been
// built yet does the seam ask the solver, and only about the route it was asked about.
let _answerReports = new Map();

let _odEngine = null;
let _odEnginePromise = null;

// The solver itself is imported lazily, exactly like collectAnswerData's import: this module must
// stay loadable on a page with no grids (devtests.html imports it).
export function primeOperatingCost() {
    if (_odEngine) return Promise.resolve(true);
    if (_odEnginePromise) return _odEnginePromise;
    _odEnginePromise = import('./allocation.js')
        .then((mod) => { _odEngine = mod; return true; })
        .catch((e) => { console.error('The allocation model could not be loaded for operating cost:', e); return false; })
        .finally(() => { _odEnginePromise = null; });
    return _odEnginePromise;
}

function capacityReportFor(opKey, routeKey) {
    const cached = _answerReports.get(`${opKey}||${routeKey}`);
    if (cached) return { ok: true, report: cached };
    const computeRouteOD = _odEngine && _odEngine.computeRouteOD;
    if (typeof computeRouteOD !== 'function') {
        return { ok: false, reason: 'the allocation model has not finished loading, so this route has no capacity report to cost yet' };
    }
    let od = null;
    try {
        od = computeRouteOD(opKey, routeKey);
    } catch (e) {
        return { ok: false, reason: `this route could not be solved in the active window: ${e?.message || e}` };
    }
    if (!od || !Array.isArray(od.legs) || !od.legs.length) {
        return { ok: false, reason: 'this route has no allocated segments in the active window, so there is nothing to cost' };
    }
    const report = routeCapacityReport(opKey, routeKey, od);
    if (!report || report.available === false) {
        return { ok: false, reason: (report && report.reason) || 'this route has no capacity report in the active window' };
    }
    return { ok: true, report };
}

/**
 * The seam the shell agreed with 2.4.4: `window.getRouteOperatingCost(opKey, routeKey)`.
 *
 * Returns operatingCost()'s result for the route's CURRENT window (or `{ unpriced: true, reason }`).
 * `capacityReport` is optional and exists so a caller that already holds the report — the tests, or
 * a future panel — can hand it over instead of paying for a second solve.
 */
export function routeOperatingCost(opKey, routeKey, capacityReport) {
    const read = readCostAssumptions();
    if (!read.ok) return { unpriced: true, reason: read.reason };
    const route = state.operators?.[opKey]?.routes?.[routeKey] || null;
    if (!route) return { unpriced: true, reason: `route ${routeKey} is not in this workspace` };
    let report = capacityReport || null;
    if (!report) {
        const built = capacityReportFor(opKey, routeKey);
        if (!built.ok) return { unpriced: true, reason: built.reason };
        report = built.report;
    }
    return priceRoute({ route, capacityReport: report });
}

/** Put the seam on the page. Idempotent: initTabs calls it once, a test may call it again. */
export function installCostSeam() {
    if (typeof window === 'undefined') return;
    window.getRouteOperatingCost = (opKey, routeKey) => routeOperatingCost(opKey, routeKey);
    primeOperatingCost();
}

/** Type the two figures for this session. No persistence: nothing outside this page learns them. */
export function setCostAssumptions(next = {}) {
    if (next && 'costPerVehicleKm' in next) _costInputs.costPerVehicleKm = next.costPerVehicleKm;
    if (next && 'farePerPassenger' in next) _costInputs.farePerPassenger = next.farePerPassenger;
    syncCostInputs();
    repaintCost();
    return getCostAssumptions();
}

function renderCostAssumptionStatus() {
    const el = typeof document !== 'undefined' ? document.getElementById('costAssumptionStatus') : null;
    if (!el) return;
    const read = readCostAssumptions();
    el.innerHTML = read.ok
        ? `${provenanceBadge('assumed')} the cost column is priced from these two typed figures`
        : `${provenanceBadge('unpriced')} ${escapeHtml(read.reason)}`;
}

function syncCostInputs() {
    if (typeof document === 'undefined') return;
    for (const id of ['costPerVehicleKm', 'farePerPassenger']) {
        const input = document.getElementById(id);
        if (!input) continue;
        const value = _costInputs[id] == null ? '' : String(_costInputs[id]);
        if (input.value !== value) input.value = value;
    }
    renderCostAssumptionStatus();
}

function repaintCost() {
    if (typeof document === 'undefined') return;
    renderCostAssumptionStatus();
    const data = _dataSource && _dataSource.value;
    if (data) renderRouteTable(data);
    if (_activeTab === 'report') ensureReport(false);
}

// ── Answers · Route (network table) ─────────────────────────────────────────────
// Both the Answers table and the Report read the SAME seam, so they cannot disagree about what
// cost says for a route in a window: same report, same figures, one function.
export function routeCost(row) {
    const seam = typeof window !== 'undefined' ? window.getRouteOperatingCost : null;
    if (typeof seam !== 'function') {
        return { text: '—', recovery: '—', prov: 'unpriced', title: PROVENANCE.unpriced.title };
    }
    let result = null;
    try {
        result = seam(row.opKey, row.routeKey);
    } catch (e) {
        result = { unpriced: true, reason: e?.message || String(e) };
    }
    const raw = result ? result.cost : null;
    const cost = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (Number.isFinite(cost)) {
        const recovery = result.fareboxRecovery === null || result.fareboxRecovery === undefined ? NaN : Number(result.fareboxRecovery);
        const inputs = result.inputs || {};
        return {
            text: fmtInt(cost),
            recovery: Number.isFinite(recovery) ? `${Math.round(recovery * 100)}%` : '—',
            prov: 'assumed',
            title: `Priced with the session assumption ₽${fmtDec(inputs.costPerVehicleKm, 2)}/vehicle-km and ₽${fmtDec(inputs.farePerPassenger, 2)}/passenger. `
                + 'Vehicle-km is the route\'s own length × its departures/day; passengers are the riders the report says boarded.'
        };
    }
    return { text: '—', recovery: '—', prov: 'unpriced', title: (result && result.reason) || PROVENANCE.unpriced.title };
}

function costColumnBadge() {
    const read = readCostAssumptions();
    return read.ok
        ? provenanceBadge('assumed', 'Cost = vehicle-km × the ₽/vehicle-km typed this session. The distance is the route\'s own; the rate is an assumption, not a measurement.')
        : provenanceBadge('unpriced', read.reason);
}

function routeCostCell(row) {
    const cost = routeCost(row);
    return `<td class="num">${escapeHtml(cost.text)}${provenanceBadge(cost.prov, cost.title)}</td>
            <td class="num">${escapeHtml(cost.recovery)}</td>`;
}

export function routeTableHtml(data) {
    if (!data.ready) {
        return `<div class="hint small">${escapeHtml(data.reason || 'No routes to report.')}</div>`;
    }
    const rows = data.routes
        .slice()
        .sort((a, b) => (Number(b.riders) || -1) - (Number(a.riders) || -1) || a.routeKey.localeCompare(b.routeKey));

    const body = rows.map((row) => {
        if (!row.available) {
            return `<tr${row.active ? ' class="is-active-route"' : ''}>
                <td><span class="route-link">${escapeHtml(row.routeKey)}</span></td>
                <td colspan="8" class="view-note">${escapeHtml(row.reason)}${provenanceBadge('uncalibrated')}</td>
            </tr>`;
        }
        return `<tr${row.active ? ' class="is-active-route"' : ''}>
            <td><button class="route-link" data-op="${escapeHtml(row.opKey)}" data-rte="${escapeHtml(row.routeKey)}" title="Show this route in the panel below">${escapeHtml(row.routeKey)}</button>
                <span class="badge ${row.category}">${escapeHtml(row.category)}</span></td>
            <td class="num">${fmtInt(row.riders)}</td>
            <td class="num">${fmtInt(row.boardings)}</td>
            <td class="num">${fmtInt(row.peakLoad)}</td>
            <td class="num">${fmtDec(row.loadFactor)}</td>
            <td class="num">${row.unmet == null ? 'unknown' : fmtInt(row.unmet)}</td>
            <td class="num">${fmtInt(row.vehicles)}</td>
            ${routeCostCell(row)}
        </tr>`;
    }).join('');

    return `<div class="view-note"><b>${escapeHtml(data.period.label)}</b> (${escapeHtml(data.period.clock)}) ·
            ${rows.filter((r) => r.available).length} of ${rows.length} route${rows.length === 1 ? '' : 's'} with a capacity read-out.
            Riders = demand in the window; Boardings = people who got on; Peak load = busiest single departure;
            Load factor = peak ÷ seats; Unmet is a lower bound; Vehicles = minimum fleet for the day.
            Cost is vehicle-km × the ₽/vehicle-km typed above, and Recovery is fare revenue ÷ that cost.</div>
        <div class="answers-scroll"><table class="answers-table">
            <thead><tr>
                <th>Route</th>
                <th class="num">Riders ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Boardings ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Peak load ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Load factor ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Unmet ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Vehicles ${provenanceBadge('assumed')}</th>
                <th class="num">Cost ₽ ${costColumnBadge()}</th>
                <th class="num">Recovery</th>
            </tr></thead>
            <tbody>${body || '<tr><td colspan="9" class="view-note">No routes.</td></tr>'}</tbody>
        </table></div>`;
}

function renderRouteTable(data) {
    const host = document.getElementById('routeTableHost');
    if (!host) return;
    host.innerHTML = routeTableHtml(data);
    host.querySelectorAll('.route-link[data-op]').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (typeof window.selectRoute === 'function') window.selectRoute(btn.dataset.op, btn.dataset.rte);
        });
    });
}

// ── 2.4.4 · observed vs predicted: what the model says, beside what the street said ──
// One call to loadValidation.validateObservations(), over the SAME reports the route table above
// was built from, so a row is compared with the projection this window printed and not with a
// second one. Nothing here moves a model number: the readout is inert by construction, and the
// 2.4.4 gate stays NOT PASSED whatever the matrix says.
export function observedVsPredicted(data) {
    return validateObservations({
        observations: state.observations,
        routes: (data && data.routeObjects) || {},
        capacityReports: (data && data.capacityReports) || new Map()
        // departmentSaturatedRoutes is deliberately NOT supplied: the department has not given the
        // routes it knows are saturated, and inventing a list would be inventing the comparison.
    });
}

function pct(rate) {
    return Number.isFinite(rate) ? `${(rate * 100).toFixed(1)}%` : '—';
}

function gateBadge(gate) {
    const passed = Boolean(gate && gate.passed === true);
    const label = `${(gate && gate.id) || '2.4.4'} — ${String((gate && gate.status) || 'not passed').toUpperCase()}`;
    return `<span class="gate-badge gate-${passed ? 'passed' : 'not-passed'}" title="${escapeHtml((gate && gate.note) || '')}">${escapeHtml(label)}</span>`;
}

function gateCriteriaHtml(gate) {
    const criteria = Array.isArray(gate && gate.criteria) ? gate.criteria : [];
    if (!criteria.length) return '';
    return `<ul class="gate-criteria">${criteria.map((c) => {
        const state = c && c.state === 'met' ? 'met' : 'not-met';
        return `<li class="gate-criterion is-${state}">${state === 'met' ? '✓' : '✗'} ${escapeHtml(c && c.label)} — ${escapeHtml(c && c.detail)}</li>`;
    }).join('')}</ul>`;
}

// The 6×6 table (levels 1-5 plus the separate `5+` column), read as observed ↓ / predicted →.
function confusionHtml(confusion) {
    const observed = Array.isArray(confusion && confusion.observedLabels) ? confusion.observedLabels : [];
    const predicted = Array.isArray(confusion && confusion.predictedLabels) ? confusion.predictedLabels : [];
    const counts = (confusion && confusion.counts) || [];
    let grand = 0;
    const head = `<tr><th>Observed ↓ / predicted →</th>${predicted.map((l) => `<th class="num">${escapeHtml(String(l))}</th>`).join('')}<th class="num">Total</th></tr>`;
    const body = observed.map((label, i) => {
        const row = counts[i] || [];
        return `<tr><td>${escapeHtml(String(label))}</td>${predicted.map((_, j) => {
            const n = Number(row[j]) || 0;
            grand += n;
            return `<td class="num${n ? ' confused' : ''}">${n || ''}</td>`;
        }).join('')}<td class="num">${fmtInt((confusion && confusion.observedTotals && confusion.observedTotals[i]) || 0)}</td></tr>`;
    }).join('');
    const foot = `<tr><td>Total</td>${predicted.map((_, j) => `<td class="num">${fmtInt((confusion && confusion.predictedTotals && confusion.predictedTotals[j]) || 0)}</td>`).join('')}<td class="num">${fmtInt(grand)}</td></tr>`;
    return `<div class="answers-scroll"><table class="confusion-table"><thead>${head}</thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table></div>`;
}

function scoredListHtml(title, rows, line) {
    if (!Array.isArray(rows) || !rows.length) return '';
    const shown = rows.slice(0, 20);
    const more = rows.length > shown.length ? `<div class="view-note">…and ${rows.length - shown.length} more.</div>` : '';
    return `<div class="view-note"><b>${escapeHtml(title)}</b> ${rows.length} row${rows.length === 1 ? '' : 's'}${rows.length > shown.length ? `, first ${shown.length} shown` : ''}</div>
        <ul class="obs-row-list">${shown.map((r) => `<li>${escapeHtml(line(r))}</li>`).join('')}</ul>${more}`;
}

/** The readout, as HTML. Says "not passed" in words whether or not any row exists. */
export function validationReadoutHtml(result) {
    const gate = result && result.gate ? result.gate : null;
    const head = `<div class="obs-validation-head">
            <h3>Observed vs predicted ${provenanceBadge('uncalibrated')}</h3>
            ${gateBadge(gate)}
        </div>
        <div class="view-note">${escapeHtml((gate && gate.note) || 'The 2.4.4 gate is not passed.')}</div>`;
    const criteria = gateCriteriaHtml(gate);

    if (!result || !result.ready) {
        return `<section class="obs-validation" id="obsValidation">
            ${head}
            <div class="view-note"><b>No observations have been entered</b>, so there is nothing to compare the model with. ${escapeHtml((result && result.reason) || '')}</div>
            <div class="view-note">Nothing synthetic is substituted: with no rows there is no matrix, because a matrix of zeros would read as
                perfect agreement with nothing. The gate is not passed and cannot be until the department's own counts exist.</div>
            ${criteria}
        </section>`;
    }

    const coverageInfo = result.coverage || {};
    const agreement = result.agreement || {};
    const split = result.split || {};
    const passUp = result.passUp || {};
    const saturatedRoutes = result.saturatedRoutes || {};

    return `<section class="obs-validation" id="obsValidation">
        ${head}
        <div class="view-note"><b>${fmtInt(coverageInfo.count)} observed row${coverageInfo.count === 1 ? '' : 's'}</b>
            over ${fmtInt((coverageInfo.routes || []).length)} route${(coverageInfo.routes || []).length === 1 ? '' : 's'}
            · ${fmtInt(coverageInfo.departures)} departure${coverageInfo.departures === 1 ? '' : 's'}
            · ${fmtInt(coverageInfo.scorable)} scored
            · ${fmtInt(coverageInfo.unscorable)} could not be joined to the model.</div>
        ${agreement.scored ? '' : '<div class="view-note"><b>Nothing could be joined</b>, so the table below is empty on purpose: an empty matrix measures nothing, and the reasons are listed further down rather than folded into a zero.</div>'}
        ${confusionHtml(result.confusion)}
        <div class="obs-rates">
            <span>exact <b>${pct(agreement.exactRate)}</b> (${fmtInt(agreement.exact)} of ${fmtInt(agreement.scored)})</span>
            <span>within ±1 <b>${pct(agreement.withinOneRate)}</b> (${fmtInt(agreement.withinOne)} of ${fmtInt(agreement.scored)})</span>
            <span>below capacity, exact required <b>${pct(split.unsaturated && split.unsaturated.exactRate)}</b> (${fmtInt(split.unsaturated && split.unsaturated.scored)} rows)</span>
            <span>at/above capacity, weak evidence <b>${pct(split.saturated && split.saturated.exactRate)}</b> (${fmtInt(split.saturated && split.saturated.scored)} rows)</span>
        </div>
        <div class="view-note"><b>5+</b> observed ${fmtInt(passUp.observed)}, matched ${fmtInt(passUp.matched)}, missed ${fmtInt(passUp.missed)}.
            A model level of 5 with nobody left behind is not a match; the model refused passengers where the department recorded nobody
            left behind on ${fmtInt(passUp.modelOnly)} row${passUp.modelOnly === 1 ? '' : 's'}.</div>
        ${scoredListHtml('5+ misses (the model did not reproduce the pass-up)', passUp.misses, (m) =>
            `${m.routeKey} leg ${Number(m.legIndex) + 1} · ${m.stopId} · ${clockLabel(m.departureMin)} — model level ${m.modelLevel == null ? '—' : m.modelLevel}, unmet ${fmtInt(m.modelUnmet)}, onboard ${fmtInt(m.modelOnboard)}`)}
        ${scoredListHtml('Rows that could not be scored (reported, never dropped)', result.unscorable, (r) =>
            `${r.routeKey} leg ${Number(r.legIndex) + 1} · ${r.stopId} · ${clockLabel(r.departureMin)} — ${r.reason}`)}
        ${scoredListHtml('Observations outside the vehicle\'s own scale', result.offScale, (r) =>
            `${r.routeKey} leg ${Number(r.legIndex) + 1} · ${r.stopId} · ${clockLabel(r.departureMin)} — observed ${r.observed}, this vehicle carries ${(r.vehicleLabels || []).join('/')}`)}
        <div class="view-note">${escapeHtml(saturatedRoutes.status === 'measured'
            ? 'Saturation compared against the department\'s supplied list.'
            : (saturatedRoutes.note || 'the department has not supplied the routes it knows are saturated'))}.</div>
        ${criteria}
        <div class="view-note">${escapeHtml(result.note || '')} Every figure above is uncalibrated: nothing in the demand model has been fitted to these rows.</div>
    </section>`;
}

function renderObservedVsPredicted(data) {
    const host = document.getElementById('obsValidationHost');
    if (!host) return;
    let result = null;
    try {
        result = observedVsPredicted(data);
    } catch (e) {
        host.innerHTML = `<div class="hint small">The observed-vs-predicted readout could not be built: ${escapeHtml(e?.message || e)}</div>`;
        return;
    }
    host.innerHTML = validationReadoutHtml(result);
}

// ── Answers · Stop ──────────────────────────────────────────────────────────────
export function stopTableHtml(data) {
    if (!data.ready) {
        return `<div class="hint small">${escapeHtml(data.reason || 'No stops to report.')}</div>`;
    }
    const stops = aggregateStops(data.records);
    const limit = 300;
    const shown = stops.slice(0, limit);
    const body = shown.map((stop) => {
        const routeNames = [...stop.routes].join(', ');
        return `<tr>
            <td>${escapeHtml(stop.name)}</td>
            <td class="num" title="${escapeHtml(routeNames)}">${stop.routes.size}</td>
            <td class="num">${fmtInt(stop.boardings)}</td>
            <td class="num">${fmtInt(stop.alightings)}</td>
            <td class="num">${fmtInt(stop.loadPassing)}</td>
            <td class="num">${fmtInt(stop.unmet)}</td>
        </tr>`;
    }).join('');

    return `<div class="view-note"><b>${escapeHtml(data.period.label)}</b> (${escapeHtml(data.period.clock)}) ·
            ${stops.length.toLocaleString()} stop${stops.length === 1 ? '' : 's'} called at${stops.length > limit ? `, busiest ${limit} shown` : ''}.
            Routes = how many routes call here. Boardings and alightings are summed over those routes; load passing is the busiest departure.</div>
        <div class="answers-scroll"><table class="answers-table">
            <thead><tr>
                <th>Stop</th>
                <th class="num">Routes</th>
                <th class="num">Boardings ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Alightings ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Load passing ${provenanceBadge('uncalibrated')}</th>
                <th class="num">Unmet ${provenanceBadge('uncalibrated')}</th>
            </tr></thead>
            <tbody>${body || '<tr><td colspan="6" class="view-note">No stop is served in this window.</td></tr>'}</tbody>
        </table></div>`;
}

function renderStopAnswers(data) {
    const host = document.getElementById('stopAnswersHost');
    if (host) host.innerHTML = stopTableHtml(data);
}

// ── Answers · Pivot ─────────────────────────────────────────────────────────────
const PIVOT_DIMS = {
    route: { label: 'Route', value: (r) => r.routeLabel },
    direction: { label: 'Direction', value: (r) => r.direction },
    stop: { label: 'Stop', value: (r) => r.stopName },
    hour: { label: 'Hour', value: (r) => (r.hour == null ? '(no clock)' : `${String(r.hour).padStart(2, '0')}:00`) },
    period: { label: 'Period', value: (r) => r.periodLabel }
};

const PIVOT_MEASURES = {
    boardings: { label: 'Boardings (got on)', value: (r) => r.in, agg: 'sum' },
    alightings: { label: 'Alightings (got off)', value: (r) => r.out, agg: 'sum' },
    loadpassing: { label: 'Load passing (busiest departure)', value: (r) => r.onboard, agg: 'max' },
    unmet: { label: 'Unmet demand (lower bound)', value: (r) => r.unmet, agg: 'sum' },
    riders: { label: 'Riders (loads every reporting period)', value: (r) => r.riders, agg: 'sum', periodSource: true }
};

const PIVOT_DIMS_FOR_RIDERS = ['route', 'period'];
const PIVOT_DIMS_FOR_ROWS = ['route', 'direction', 'stop', 'hour'];

const _pivot = { rows: 'route', cols: 'hour', measure: 'boardings' };
let _pivotSeq = 0;

function pivotOptionsHtml(select, keys) {
    return keys.map((key) => `<option value="${key}"${key === select ? ' selected' : ''}>${escapeHtml(PIVOT_DIMS[key].label)}</option>`).join('');
}

function syncPivotDims() {
    const measure = PIVOT_MEASURES[_pivot.measure] || PIVOT_MEASURES.boardings;
    const dims = measure.periodSource ? PIVOT_DIMS_FOR_RIDERS : PIVOT_DIMS_FOR_ROWS;
    if (!dims.includes(_pivot.rows)) _pivot.rows = 'route';
    if (!dims.includes(_pivot.cols)) _pivot.cols = measure.periodSource ? 'period' : 'hour';
    const rowsSel = document.getElementById('pivotRows');
    const colsSel = document.getElementById('pivotCols');
    const measureSel = document.getElementById('pivotMeasure');
    if (rowsSel) rowsSel.innerHTML = pivotOptionsHtml(_pivot.rows, dims);
    if (colsSel) colsSel.innerHTML = pivotOptionsHtml(_pivot.cols, dims.filter((d) => d !== _pivot.rows));
    if (measureSel && !measureSel.options.length) {
        measureSel.innerHTML = Object.keys(PIVOT_MEASURES)
            .map((key) => `<option value="${key}"${key === _pivot.measure ? ' selected' : ''}>${escapeHtml(PIVOT_MEASURES[key].label)}</option>`)
            .join('');
    }
}

// Aggregate flat rows into a row × column grid. `sum` adds the records; `max` keeps the largest
// single record (a bus, not the sum of buses). This is the only arithmetic in the Pivot, and it
// operates on rows the panel already printed.
export function aggregatePivot(records = [], rowsDim = 'route', colsDim = 'hour', measureId = 'boardings') {
    const rowDef = PIVOT_DIMS[rowsDim] || PIVOT_DIMS.route;
    const colDef = PIVOT_DIMS[colsDim] || PIVOT_DIMS.hour;
    const measure = PIVOT_MEASURES[measureId] || PIVOT_MEASURES.boardings;
    const rowOrder = new Map();
    const colOrder = new Map();
    const cells = new Map();
    const rowTotals = new Map();
    const colTotals = new Map();
    let grand = measure.agg === 'max' ? 0 : 0;

    const put = (map, key, value) => {
        if (measure.agg === 'max') map.set(key, Math.max(map.get(key) || 0, value));
        else map.set(key, (map.get(key) || 0) + value);
    };

    for (const record of records) {
        const raw = measure.value(record);
        if (!Number.isFinite(raw)) continue;
        const rowKey = String(rowDef.value(record) ?? '');
        const colKey = String(colDef.value(record) ?? '');
        if (!rowKey || !colKey) continue;
        if (!rowOrder.has(rowKey)) rowOrder.set(rowKey, rowOrder.size);
        if (!colOrder.has(colKey)) colOrder.set(colKey, colOrder.size);
        if (!cells.has(rowKey)) cells.set(rowKey, new Map());
        put(cells.get(rowKey), colKey, raw);
        put(rowTotals, rowKey, raw);
        put(colTotals, colKey, raw);
        if (measure.agg === 'max') grand = Math.max(grand, raw);
        else grand += raw;
    }

    const rowChrono = rowsDim === 'hour' || rowsDim === 'period';
    const colChrono = colsDim === 'hour' || colsDim === 'period';
    const rows = [...rowOrder.keys()].sort((a, b) => (rowChrono
        ? rowOrder.get(a) - rowOrder.get(b)
        : (rowTotals.get(b) - rowTotals.get(a)) || a.localeCompare(b)));
    const cols = [...colOrder.keys()].sort((a, b) => (colChrono
        ? colOrder.get(a) - colOrder.get(b)
        : (colTotals.get(b) - colTotals.get(a)) || a.localeCompare(b)));

    return { rows, cols, cells, rowTotals, colTotals, grand, measure, rowDef, colDef };
}

export function pivotTableHtml(pivot, { limit = 300 } = {}) {
    if (!pivot || !pivot.rows.length) {
        return '<div class="view-note">Nothing to cross-tabulate in this window.</div>';
    }
    const shownRows = pivot.rows.slice(0, limit);
    const head = `<tr><th>${escapeHtml(pivot.rowDef.label)} \\ ${escapeHtml(pivot.colDef.label)}</th>`
        + pivot.cols.map((c) => `<th class="num">${escapeHtml(c)}</th>`).join('')
        + `<th class="num">Total</th></tr>`;
    const body = shownRows.map((row) => {
        const cells = pivot.cells.get(row) || new Map();
        return `<tr><td>${escapeHtml(row)}</td>`
            + pivot.cols.map((col) => {
                const v = cells.get(col);
                return `<td class="num">${v === undefined ? '' : fmtInt(v)}</td>`;
            }).join('')
            + `<td class="num">${fmtInt(pivot.rowTotals.get(row))}</td></tr>`;
    }).join('');
    const foot = `<tr><td>Total</td>`
        + pivot.cols.map((col) => `<td class="num">${fmtInt(pivot.colTotals.get(col))}</td>`).join('')
        + `<td class="num">${fmtInt(pivot.grand)}</td></tr>`;
    const more = pivot.rows.length > shownRows.length
        ? `<div class="view-note">Showing the ${shownRows.length} busiest of ${pivot.rows.length} ${pivot.rowDef.label.toLowerCase()} rows.</div>`
        : '';
    return `${more}<div class="pivot-scroll"><table class="pivot-table"><thead>${head}</thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table></div>
        <div class="view-note">${escapeHtml(pivot.measure.label)} · ${pivot.measure.agg === 'max' ? 'largest single departure at a stop' : 'records added together'}.
        Every cell is a sum of rows the route capacity table already printed.</div>`;
}

let _periodRiders = { key: null, value: null };

async function loadPeriodRiders(force = false) {
    if (typeof window.getPeriodAllocations !== 'function') {
        return { ready: false, reason: 'The period report is not available on this page.' };
    }
    const key = dataKey();
    if (!force && _periodRiders.key === key && _periodRiders.value) return _periodRiders.value;
    setBusyLabel('pivot', 'Solving every reporting period');
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
        const result = window.getPeriodAllocations({ force });
        if (!result || !result.ready) {
            return { ready: false, reason: (result && result.reason) || 'No period split is available for this workspace.' };
        }
        const records = [];
        for (const period of result.periods || []) {
            for (const routeId in period.routes || {}) {
                records.push({
                    routeLabel: routeId.split('||')[1] || routeId,
                    periodLabel: period.label,
                    riders: period.routes[routeId].boardings
                });
            }
        }
        const value = {
            ready: records.length > 0,
            reason: records.length ? '' : 'No route has riders in any reporting period.',
            records,
            note: `${(result.periods || []).length} windows solved in ${Math.round(result.periodMs || 0)} ms` +
                (result.costRatio ? ` (${result.costRatio.toFixed(1)}× the whole-day solve)` : '') +
                `. Each window is solved and rounded on its own, so the column total can differ from the whole day` +
                ` (${fmtInt(result.dailyFloat)}) by a head or two.`
        };
        _periodRiders = { key, value };
        return value;
    } catch (e) {
        return { ready: false, reason: e?.message || String(e) };
    } finally {
        setBusyLabel('pivot', null);
    }
}

async function buildPivot(force = false) {
    const seq = ++_pivotSeq;
    const measure = PIVOT_MEASURES[_pivot.measure] || PIVOT_MEASURES.boardings;
    const status = document.getElementById('pivotStatus');
    const host = document.getElementById('pivotHost');
    if (!host || !status) return;
    status.textContent = measure.periodSource ? 'Solving every reporting period…' : 'Aggregating the selected window…';

    let records = [];
    let note = '';
    if (measure.periodSource) {
        const loaded = await loadPeriodRiders(force);
        if (seq !== _pivotSeq) return;
        if (!loaded.ready) {
            status.textContent = loaded.reason;
            host.innerHTML = '';
            return;
        }
        records = loaded.records;
        note = loaded.note || '';
    } else {
        let data = null;
        try {
            data = await collectAnswerData({ force });
        } catch (e) {
            if (seq !== _pivotSeq) return;
            status.textContent = `Could not read the route rows: ${e?.message || e}`;
            host.innerHTML = '';
            return;
        }
        if (seq !== _pivotSeq) return;
        if (!data.ready) {
            status.textContent = data.reason || 'No rows to cross-tabulate.';
            host.innerHTML = '';
            return;
        }
        records = data.records;
        note = `${data.period.label} (${data.period.clock}) · ${records.length.toLocaleString()} stop-call rows from ${data.routes.filter((r) => r.available).length} routes.`;
    }

    if (seq !== _pivotSeq) return;
    const pivot = aggregatePivot(records, _pivot.rows, _pivot.cols, _pivot.measure);
    status.textContent = note;
    host.innerHTML = pivotTableHtml(pivot);
}

// ── Report ──────────────────────────────────────────────────────────────────────
// Same collectors, printed. Nothing in this section computes a transport number: it formats the
// rows the Answers tabs show and the constants the workspace carries, each with its provenance.
function figure(label, value, prov, note) {
    return { label, value: value == null || value === '' ? '—' : String(value), prov, note: note || '' };
}

// The gate, printed as a sentence rather than a rate: the Report must not leave a reader thinking
// the model has been checked off. The readout in Answers carries the matrix; this carries the verdict.
function validationValue(validation) {
    const gate = validation && validation.gate;
    return `${(gate && gate.id) || '2.4.4'} — ${String((gate && gate.status) || 'not passed').toUpperCase()}`;
}

function validationNote(validation, observedCount) {
    if (!validation || !validation.ready) {
        return 'No observed loads have been entered, so nothing was compared and no matrix exists. '
            + 'Nothing synthetic is substituted: the gate stays unpassed until the department\'s own counts exist.';
    }
    const agreement = validation.agreement || {};
    return `${fmtInt(agreement.scored)} observed row${agreement.scored === 1 ? '' : 's'} joined to the model projection `
        + `(${pct(agreement.exactRate)} exact, ${pct(agreement.withinOneRate)} within ±1). Agreement is evidence to act on, `
        + 'not a pass: no tolerance was agreed in advance and the model is not fitted to these rows.';
}

function networkSummary() {
    try {
        return typeof window._getNetworkSummary === 'function' ? window._getNetworkSummary() : null;
    } catch (e) {
        return null;
    }
}

function reportFigures(data) {
    const summary = networkSummary();
    const validation = observedVsPredicted(data);
    const routeCount = Object.keys(state.operators || {}).reduce((sum, op) => sum + Object.keys(state.operators[op].routes || {}).length, 0);
    const stopCount = state.stopDatabase ? Object.keys(state.stopDatabase).length : 0;
    const observed = coverage(state.observations);
    let observedDaily = 0;
    for (const op in state.operators || {}) {
        for (const rte in state.operators[op].routes || {}) {
            const route = state.operators[op].routes[rte];
            if ((route.category || 'current') !== 'current') continue;
            const annual = parseFloat(route.annualRidership) || 0;
            if (annual > 0) observedDaily += annual / 365;
        }
    }

    return {
        network: [
            figure('Riders served', summary ? fmtInt(summary.totalServed) : '—', 'uncalibrated', 'Demand the network can serve in the selected window, before capacity.'),
            figure('Demand in the matrix', summary ? fmtInt(summary.totalRawAll) : '—', 'uncalibrated', 'Every O-D pair in the demand matrix for this window.'),
            figure('Unserved demand', summary ? fmtInt(summary.totalUnserved) : '—', 'uncalibrated', 'Pairs no route serves in this window.'),
            figure('Routes', routeCount.toLocaleString(), 'measured', 'Counted from the workspace.'),
            figure('Stops', stopCount.toLocaleString(), 'measured', 'Counted from the workspace.'),
            figure('Observed load rows', observed.count.toLocaleString(), 'measured', 'Counts the department recorded on the street (2.4.4a). The observed-vs-predicted readout joins them to the model projection; nothing in the model is fitted to them.'),
            figure('Observed vs predicted (2.4.4)', validationValue(validation), 'uncalibrated', validationNote(validation, observed.count)),
            figure('Observed ridership / day', observedDaily > 0 ? fmtInt(observedDaily) : '—', observedDaily > 0 ? 'measured' : 'uncalibrated',
                observedDaily > 0 ? 'Annual ridership ÷ 365, as entered in Ridership Calibration.' : 'No annual ridership entered, so the model is anchored to nothing observed.')
        ],
        assumptions: [
            figure('Average speed', `${fmtDec(state.modelConstants?.speedKmH, 1)} km/h`, 'assumed', 'Travel-time assumption in Model Calibration.'),
            figure('Wait time', `${fmtDec(state.modelConstants?.waitTimeMin, 1)} min`, 'assumed', 'Wait penalty assumption in Model Calibration.'),
            figure('Walk radius', `${fmtDec(typeof window.getMaxAccessWalkKm === 'function' ? window.getMaxAccessWalkKm() : state.modelConstants?.walkAccessKm, 2)} km`, 'assumed', 'How far a resident will walk to a stop.'),
            figure('Observed trip length', Number(state.modelConstants?.observedTripKm) > 0 ? `${fmtDec(state.modelConstants.observedTripKm, 2)} km` : 'not measured',
                Number(state.modelConstants?.observedTripKm) > 0 ? 'measured' : 'assumed',
                'The one external anchor. While it is blank the distance decay peak is a placeholder.'),
            figure('Deterrence form', state.deterrence?.form === 'power' ? 'falls steadily' : 'peaks, then falls', 'assumed', 'The decay form travels with the workspace (schema 15).')
        ]
    };
}

export function reportHtml(model = {}) {
    const meta = model.meta || {};
    const network = Array.isArray(model.network) ? model.network : [];
    const assumptions = Array.isArray(model.assumptions) ? model.assumptions : [];
    const routeRows = Array.isArray(model.routeRows) ? model.routeRows : [];
    const stopRows = Array.isArray(model.stopRows) ? model.stopRows : [];

    const figureHtml = (f) => `<div class="report-figure">
        <div class="report-figure-label">${escapeHtml(f.label)}${provenanceBadge(f.prov, f.title || f.note)}</div>
        <div class="report-figure-value">${escapeHtml(f.value)}</div>
        ${f.note ? `<div class="report-figure-note">${escapeHtml(f.note)}</div>` : ''}
    </div>`;

    const cell = (value, prov, title) => `<td class="num">${value == null ? '—' : escapeHtml(String(value))}${provenanceBadge(prov, title)}</td>`;

    const routeTable = routeRows.length ? `<div class="report-section">
        <h3>Routes in the selected window${meta.period ? ` — ${escapeHtml(meta.period)}` : ''}</h3>
        <div class="answers-scroll"><table class="answers-table report-table">
            <thead><tr><th>Route</th><th class="num">Riders</th><th class="num">Boardings</th>
                <th class="num">Peak load</th><th class="num">Load factor</th><th class="num">Unmet</th>
                <th class="num">Vehicles</th><th class="num">Cost ₽ ${costColumnBadge()}</th><th class="num">Recovery</th></tr></thead>
            <tbody>${routeRows.map((row) => {
                if (!row.available) {
                    return `<tr><td>${escapeHtml(row.routeKey)}</td><td colspan="8" class="view-note">${escapeHtml(row.reason)}</td></tr>`;
                }
                const cost = routeCost(row);
                return `<tr><td>${escapeHtml(row.routeKey)}</td>
                    ${cell(fmtInt(row.riders), 'uncalibrated', 'Demand in the window, before capacity.')}
                    ${cell(fmtInt(row.boardings), 'uncalibrated', 'People who actually got on a bus.')}
                    ${cell(fmtInt(row.peakLoad), 'uncalibrated', 'Busiest single departure.')}
                    ${cell(fmtDec(row.loadFactor), 'uncalibrated', 'Peak load ÷ seats.')}
                    ${cell(row.unmet == null ? 'unknown' : fmtInt(row.unmet), 'uncalibrated', 'Lower bound: passengers are not reassigned until 2.4.5.')}
                    ${cell(fmtInt(row.vehicles), 'assumed', 'Minimum fleet from the timetable, cycle and headway.')}
                    ${cell(cost.text, cost.prov, cost.title)}
                    <td class="num">${escapeHtml(cost.recovery)}</td>
                </tr>`;
            }).join('')}</tbody>
        </table></div>
    </div>` : '';

    const stopTable = stopRows.length ? `<div class="report-section">
        <h3>Busiest stops${meta.period ? ` — ${escapeHtml(meta.period)}` : ''}</h3>
        <div class="answers-scroll"><table class="answers-table report-table">
            <thead><tr><th>Stop</th><th class="num">Routes</th><th class="num">Boardings</th>
                <th class="num">Alightings</th><th class="num">Load passing</th><th class="num">Unmet</th></tr></thead>
            <tbody>${stopRows.map((stop) => `<tr>
                <td>${escapeHtml(stop.name)}</td>
                <td class="num">${stop.routes.size}${provenanceBadge('measured', 'Routes counted in the workspace that call here.')}</td>
                ${cell(fmtInt(stop.boardings), 'uncalibrated')}
                ${cell(fmtInt(stop.alightings), 'uncalibrated')}
                ${cell(fmtInt(stop.loadPassing), 'uncalibrated')}
                ${cell(fmtInt(stop.unmet), 'uncalibrated')}
            </tr>`).join('')}</tbody>
        </table></div>
    </div>` : '';

    return `<div class="prov-legend">
            <span>${provenanceBadge('measured')} counted or observed</span>
            <span>${provenanceBadge('assumed')} an operating assumption</span>
            <span>${provenanceBadge('uncalibrated')} the demand model, not yet calibrated</span>
            <span>${provenanceBadge('unpriced')} no cost assumptions typed this session</span>
        </div>
        <div class="report-section"><h3>Network</h3><div class="report-grid">${network.map(figureHtml).join('')}</div></div>
        ${routeTable}
        ${stopTable}
        <div class="report-section"><h3>Assumptions</h3><div class="report-grid">${assumptions.map(figureHtml).join('')}</div></div>
        <div class="report-foot">
            ${meta.generatedAt ? `Generated ${escapeHtml(meta.generatedAt)} · ` : ''}${meta.workspace ? `Workspace ${escapeHtml(meta.workspace)} · ` : ''}${meta.period ? `Period ${escapeHtml(meta.period)}` : ''}
            <br>Every figure above is the same function's output as the Answers tabs and the route panel: routeCapacityReport(),
            displayDeparture(), assessLoad() and getNetworkSummary(). No number is recalculated for this page, and the cost
            column is the same window.getRouteOperatingCost() seam the Answers table reads.
            Passengers left behind are a LOWER BOUND until reassignment (2.4.5).
        </div>`;
}

let _reportSeq = 0;

export async function buildReport({ force = false } = {}) {
    const seq = ++_reportSeq;
    const host = document.getElementById('reportHost');
    const metaEl = document.getElementById('reportMeta');
    if (!host) return;
    setBusyLabel('report', 'Building report');
    try {
        const data = await collectAnswerData({ force });
        if (seq !== _reportSeq) return;
        const stops = data.ready ? aggregateStops(data.records).slice(0, 12) : [];
        const figures = reportFigures(data);
        const now = new Date();
        host.innerHTML = reportHtml({
            meta: {
                generatedAt: now.toLocaleString(),
                workspace: state.activeWorkspaceId ? String(state.activeWorkspaceId).slice(0, 12) : 'local',
                period: `${data.period.label} (${data.period.clock})`
            },
            network: figures.network,
            assumptions: figures.assumptions,
            routeRows: data.routes,
            stopRows: stops
        });
        if (metaEl) {
            metaEl.innerHTML = `${escapeHtml(data.period.label)} (${escapeHtml(data.period.clock)}) · `
                + `${data.routeCount} route${data.routeCount === 1 ? '' : 's'}, ${data.stopCount.toLocaleString()} stop calls · `
                + 'prints the same numbers the Answers tabs and the route panel show.';
        }
    } catch (e) {
        console.error('Report failed:', e);
        if (seq === _reportSeq) host.innerHTML = `<div class="hint small">The report could not be built: ${escapeHtml(e?.message || e)}</div>`;
    } finally {
        if (seq === _reportSeq) setBusyLabel('report', null);
    }
}

// ── Wiring ──────────────────────────────────────────────────────────────────────
let _activeTab = 'map';
let _animationPanel = null;
let _activeSubview = 'stop';
let _diagnosticsOpened = false;
let _answerSeq = 0;
let _refreshTimer = null;

function ensureAnswers(force = false) {
    if (_activeTab !== 'answers' || typeof document === 'undefined') return;
    const seq = ++_answerSeq;
    setBusyLabel('answers', 'Computing answer figures');
    collectAnswerData({ force })
        .then((data) => {
            if (seq !== _answerSeq) return;
            renderStopAnswers(data);
            renderRouteTable(data);
            renderObservedVsPredicted(data);
            renderAnswersPeriodButtons();
            renderAnswersPeriodNote();
            if (_activeSubview === 'pivot') buildPivot(force);
        })
        .catch((e) => {
            console.error('Answers view failed:', e);
            if (seq !== _answerSeq) return;
            const host = document.getElementById('stopAnswersHost');
            if (host) host.innerHTML = `<div class="hint small">The answers could not be computed: ${escapeHtml(e?.message || e)}</div>`;
        })
        .finally(() => {
            if (seq === _answerSeq) setBusyLabel('answers', null);
        });
}

function ensureReport(force = false) {
    if (_activeTab === 'report') buildReport({ force });
}

// ui.js calls this at the end of updateUI(): a model edit that repaints the map must also repaint
// the view the planner is looking at. Debounced, and only for the active tab, so a drag on the map
// does not pay for a report nobody opened.
function scheduleRefresh() {
    if (_refreshTimer) clearTimeout(_refreshTimer);
    _refreshTimer = setTimeout(() => {
        _refreshTimer = null;
        if (_activeTab === 'answers') ensureAnswers(true);
        else if (_activeTab === 'report') ensureReport(true);
        // The animation's route set and period window follow the same edits; refresh only while it
        // is on screen, so a hidden panel does not rebuild tracks nobody is looking at.
        else if (_activeTab === 'map') _animationPanel?.refresh?.();
    }, 150);
}

function activateTab(id) {
    _activeTab = applyTab(document, id);
    if (_activeTab === 'map') {
        // Pure safety: the map kept its size the whole time (visibility, not display), but Leaflet
        // should be told about a container it has never drawn into if a browser skipped layout.
        try { window.ufaMap?.invalidateSize({ pan: false }); } catch (e) { /* no map on this page */ }
        _animationPanel?.refresh?.();
    } else if (_activeTab === 'answers') {
        ensureAnswers(false);
    } else if (_activeTab === 'report') {
        ensureReport(false);
    } else if (_activeTab === 'diagnostics') {
        // The ladder is computed by diagnostics.js, which owns it. Open it once (the sidebar's own
        // button also opens it, so skip if it is already showing); Recompute stays available in the
        // tab for later refreshes.
        if (!_diagnosticsOpened) {
            _diagnosticsOpened = true;
            const modal = document.getElementById('diagnosticsModal');
            if (!modal || !modal.classList.contains('show')) {
                try { window.openDiagnosticsModal?.(); } catch (e) { console.error('Diagnostics could not open:', e); }
            }
        }
    }
}

function renderAnswersPeriodButtons() {
    const host = document.getElementById('answersPeriodButtons');
    if (!host) return;
    const active = state.period || 'daily';
    host.innerHTML = periodChoices().map((period) => {
        const on = period.id === active;
        return `<button class="mini-btn${on ? ' active' : ''}" data-period="${escapeHtml(period.id)}" title="${escapeHtml(period.label)}">${escapeHtml(period.emoji || '')} ${escapeHtml(period.label)}</button>`;
    }).join(' ');
    host.querySelectorAll('[data-period]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (btn.dataset.period === (state.period || 'daily')) return;
            if (typeof window.choosePeriod === 'function') {
                await window.choosePeriod(btn.dataset.period);
            }
            renderAnswersPeriodButtons();
            ensureAnswers(true);
            if (_activeTab === 'report') ensureReport(true);
        });
    });
}

function renderAnswersPeriodNote() {
    const el = document.getElementById('answersPeriodNote');
    if (!el) return;
    const info = activePeriodInfo();
    el.innerHTML = `${escapeHtml(info.label)} · ${escapeHtml(info.clock)} — a period is its own solve, not a filter.`;
}

export function initTabs() {
    if (typeof document === 'undefined') return;

    document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    });
    document.querySelectorAll('[data-tab-target]').forEach((btn) => {
        btn.addEventListener('click', () => activateTab(btn.dataset.tabTarget));
    });
    document.querySelectorAll('.subview-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            _activeSubview = applyAnswerSubview(document, btn.dataset.subview);
            if (_activeSubview === 'pivot') buildPivot(false);
            else ensureAnswers(false);
        });
    });

    document.getElementById('reportPrintBtn')?.addEventListener('click', () => {
        if (typeof window.print === 'function') window.print();
    });

    const measureSel = document.getElementById('pivotMeasure');
    if (measureSel) {
        measureSel.innerHTML = Object.keys(PIVOT_MEASURES)
            .map((key) => `<option value="${key}"${key === _pivot.measure ? ' selected' : ''}>${escapeHtml(PIVOT_MEASURES[key].label)}</option>`)
            .join('');
        measureSel.addEventListener('change', () => {
            _pivot.measure = PIVOT_MEASURES[measureSel.value] ? measureSel.value : 'boardings';
            syncPivotDims();
            buildPivot(false);
        });
    }
    ['pivotRows', 'pivotCols'].forEach((id) => {
        document.getElementById(id)?.addEventListener('change', (e) => {
            if (id === 'pivotRows') _pivot.rows = e.target.value;
            else _pivot.cols = e.target.value;
            buildPivot(false);
        });
    });
    document.getElementById('pivotBuildBtn')?.addEventListener('click', () => buildPivot(true));

    syncPivotDims();
    renderAnswersPeriodButtons();
    renderAnswersPeriodNote();

    // 2.4.4: the cost seam and the two session figures it multiplies. Nothing here is persisted:
    // the inputs are read from this page's memory, so a reload is a blank assumption again.
    installCostSeam();
    syncCostInputs();
    for (const id of ['costPerVehicleKm', 'farePerPassenger']) {
        const input = document.getElementById(id);
        input?.addEventListener('input', () => {
            _costInputs[id] = input.value;
            repaintCost();
        });
    }

    // 2.4.6: the day animation. It draws on ONE canvas overlay appended to the map container that
    // already exists; it never creates a second Leaflet instance. A page without the host (the
    // harness) mounts nothing, and a mount failure must not take the shell down with it.
    const animHost = document.getElementById('animationPanelHost');
    if (animHost && window.ufaMap) {
        try { _animationPanel = mountAnimationPanel(animHost, { map: window.ufaMap }); }
        catch (e) { console.warn('[2.4.6] animation panel did not mount:', e); }
    }

    // Paint the shell in its default state. Answers/Report stay lazy until their tab is opened, so
    // loading the map never pays for a solve nobody asked for.
    applyTab(document, _activeTab);
    applyAnswerSubview(document, _activeSubview);

    // The seam ui.js calls. Kept on window so ui.js needs no import from this module.
    window.refreshTabViews = scheduleRefresh;

    // Console affordance for a one-line check on a real workspace:
    //   getAnswerData().then(d => d.routes[0])
    window.getAnswerData = () => collectAnswerData({ force: true });
    window.activateTab = activateTab;
    window.buildReport = buildReport;
    // 2.4.4: the same read-out, on demand, for the console.
    window.getObservedVsPredicted = () => collectAnswerData({ force: false }).then((d) => observedVsPredicted(d));
}
