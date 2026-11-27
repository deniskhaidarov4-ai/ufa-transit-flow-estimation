// tabs.js — 2.4.7: ONE surface, every tab, ONE stage.
//
// The shell. Six tabs (Map · Routes · Stops · Stats · Calibration · Demand distribution) over one
// stage, with the EXISTING views moved into them rather than rebuilt:
//
//   Map                the existing #map container and its controls. Leaflet creates the instance
//                      once (leaflet.js at module load) and NOTHING here creates, clones or
//                      destroys it: the tab panels overlap and inactive ones only lose
//                      `visibility`, so the map's box keeps its measured size and a tab switch
//                      never needs a resize or a rebuild.
//   Routes             the network table (riders, boardings, peak load, load factor, unmet,
//                      vehicles, operator, minimum interval, cost) plus four views: Capacity &
//                      demand, Segment load, Route service (the schedule editor, inline) and Shifts
//                      (the duties editor, inline; Wave 5 replaces what is inside it).
//   Stops              EVERY stop in the workspace: name, type, coordinates to 4 decimals, the
//                      place it belongs to, its flows in the active period, and its whole-day bus
//                      passages and busiest hour (independent of the period selector).
//   Stats              Pivot / Report / Demand diagnostics, all from the same collectors, with an
//                      operator filter and a proposed-route filter that say what they exclude.
//   Calibration        Calibrate model / Ridership calibration / Observed loads — the existing
//                      modals' own bodies, ids unchanged, so their handlers keep working.
//   Demand distribution Trip timing / Days — the pulse and day-type editors, inline.
//
// THE SIDEBAR IS THE EDITING SURFACE. Manage stops, the active route's segment list (with the
// pencil that opens the manual segment editor) and every model editor stay there, so reordering a
// stop or drawing a segment NEVER requires switching tabs. The tabs are for reading.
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
import { resolveService } from './operatingModel.js';
import { buildTrack } from './vehiclePositions.js';
import { displayDeparture } from './capacityLoads.js';
import { assessLoad } from './demandLevels.js';
import { DEFAULT_PERIODS } from './periods.js';
import { setBusyLabel } from './busy.js';
import { coverage } from './observations.js';
import { operatingCost } from './operatingCost.js';
import { validateObservations } from './loadValidation.js';
import { mountAnimationPanel } from './animationPanel.js';
import { syncActiveEditors } from './tabEditors.js';

export const TABS = ['map', 'routes', 'stops', 'stats', 'calibration', 'demandDistribution'];

// Every tab that has views, in the order its sub-view buttons appear. A tab without an entry has no
// sub-view nav at all (Map, Stops). The first entry is the view its button opens on.
export const SUBVIEWS = {
    routes: ['capacity', 'segment', 'service', 'shifts'],
    stats: ['pivot', 'report', 'demand'],
    calibration: ['model', 'ridership', 'loads'],
    demandDistribution: ['timing', 'days']
};
export const SUBVIEW_DEFAULTS = Object.fromEntries(Object.keys(SUBVIEWS).map((tab) => [tab, SUBVIEWS[tab][0]]));

// The three provenance states the brief allows, plus one honest non-number for cost (no fare or
// cost-per-vehicle-km exists in the workspace yet, so there is nothing to badge as a figure).
export const PROVENANCE = {
    measured: { kind: 'measured', label: 'measured', title: 'Counted or observed: a number somebody recorded, not one the demand model produced.' },
    assumed: { kind: 'assumed', label: 'assumed', title: 'An operating assumption typed into the workspace (speed, wait, dwell, capacity, headway). Defensible, not measured.' },
    uncalibrated: { kind: 'uncalibrated', label: 'uncalibrated', title: 'The demand model is not calibrated (Phase 3/4). Every head count it produces is uncalibrated.' },
    unpriced: { kind: 'unpriced', label: 'not priced', title: 'No cost per vehicle-km and no fare have been typed in this workspace, so no cost can be shown without inventing one.' }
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
        // The bar is wider than a narrow window, so the active tab may be scrolled out of sight when
        // a sidebar control selects it. Bring it into view (inline only: the page must not jump).
        if (on && typeof btn.scrollIntoView === 'function') btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    doc.querySelectorAll('.tab-panel').forEach((panel) => {
        const on = panel.dataset && panel.dataset.tab === tab;
        panel.classList.toggle('is-active', on);
        panel.setAttribute('aria-hidden', on ? 'false' : 'true');
    });
    return tab;
}

/**
 * Show one view of one tab. Scoped by `data-subview-group` because three tabs now carry a sub-view
 * nav: an unscoped querySelectorAll('.subview-btn') would switch every tab's views at once and leave
 * one panel visible in each. The group is a data attribute rather than a container id so a page
 * check can assert it on the parsed index.html without knowing the markup around it.
 */
export function applySubview(root, group, id) {
    const doc = root || (typeof document !== 'undefined' ? document : null);
    const list = SUBVIEWS[group] || [];
    const view = list.includes(id) ? id : (SUBVIEW_DEFAULTS[group] || '');
    if (!doc || typeof doc.querySelectorAll !== 'function') return view;
    const nav = doc.querySelector(`[data-subview-group="${group}"]`);
    // The nav carries the attribute and the panels are its SIBLINGS inside the tab panel. Scoping to
    // the nav alone would switch the buttons and leave every panel where it was, so widen to the tab,
    // and only touch the panels that belong to THIS group (a tab may carry more than one group).
    const scope = (nav && nav.closest && nav.closest('.tab-panel')) || doc;
    scope.querySelectorAll('.subview-btn').forEach((btn) => {
        const on = btn.dataset && btn.dataset.subview === view;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    scope.querySelectorAll('.subview-panel').forEach((panel) => {
        if (!list.includes(panel.dataset && panel.dataset.subview)) return;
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

            // The smallest gap between two consecutive departures the WINDOW was actually solved
            // with. That is a reading of the service the solver saw, not a second service model: a
            // fixed-frequency route returns its own headway, a timetable returns its tightest pair.
            // null when the window has fewer than two departures (one bus has no interval).
            const minIntervalMin = minGapMinutes(od && od.departureMinutes);

            routes.push({
                opKey,
                routeKey,
                // The operator key is the operator's name in this workspace (state.operators is keyed
                // by it), so the table prints it rather than inventing a second label.
                operator: opKey,
                category: route.category || 'current',
                minIntervalMin,
                departuresInWindow: Array.isArray(od && od.departureMinutes) ? od.departureMinutes.length : null,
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
        stops: await buildStopRows(records),
        capacityReports,
        routeObjects,
        routeCount,
        stopCount
    };
}

// The smallest gap between consecutive departures, in minutes, or null when there are fewer than
// two. Used by the Routes table's "min interval" column; it reads the departure list the window was
// solved with, so it cannot disagree with the headway the capacity report prints.
function minGapMinutes(list) {
    const minutes = [...new Set((Array.isArray(list) ? list : []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
    let best = null;
    for (let i = 1; i < minutes.length; i++) {
        const gap = minutes[i] - minutes[i - 1];
        if (gap > 0 && (best === null || gap < best)) best = gap;
    }
    return best;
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

// ── Stops tab · passing buses per day, and the hour they are busiest ───────────
// Owner, 2026-02-20: *"In addition to the number of routes through a stop we also need to see how
// many passing buses are in a day and in the busiest hour."* The window's flows cannot answer
// either question — they describe one period — so this section reads the WHOLE DAY from each
// route's own timetable. Nothing here looks at state.period.
//
// ONE CLOCK, ONE DEPARTURE LIST. A passage is one run AT the stop: vehiclePositions.buildTrack()
// is the engine the map's dots, the capacity panel's stop clock and the departure editor all time
// a run with. Its `runs` are the route's own departure list for the day — expandDepartures() was
// already called inside it with the route's own cycle — and its `schedule.arrive` is
// routeRunClock()'s array, so a run reaches stop i at run.departureMinute + arrive[i] with the
// typed link times and the end-stop dwell rule (stopDwell.dwellPauses) that everything else uses.
// Nothing is re-timed here, so a passage cannot disagree with the dot on the map.
//
// A stop visited twice in one run (A…B…A) counts twice: the vehicle really does pass it twice.
// A run that reaches a stop after midnight lands in the early-morning hour it actually passes at.
//
// NOTHING HERE IS A GUESS. A route whose service is not described, that has fewer than two mapped
// stops, or whose service expands to no departures contributes no passage and is recorded as
// UNTIMED. If even one route calling at a stop is untimed, that stop's day total is UNKNOWN and
// the two columns print '—' with the reason: a partial day is not the day. A stop no route calls
// at also prints '—', matching the Routes column's convention. A computed zero is refused for
// the same reason: the only way a timed run misses its own stop list is a stop with no
// coordinates, and that prints '—' too (buildStopRows says why).
const PASSAGE_HOURS = 24;
const DAY_MINUTES = 24 * 60;

function passageHour(minute) {
    return Math.floor((((Number(minute) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES) / 60);
}

/**
 * Every stop's whole-day vehicle passages, from each route's own departure list and run clock.
 * Exported so a check can assert the count and the argmax against the same function the table is
 * built from. Returns `{ byStop: Map<stopId, passage>, routes: [...] }`, where a passage is
 * `{ perDay, busiest: {hour, count}|null, buckets: number[24], calls, timedRoutes, untimedRoutes,
 * reason }`. `perDay` is null whenever the day cannot be totalled, never 0.
 */
export function stopPassages(operators = state.operators || {}, dayTypeId = state.activeDayTypeId) {
    const byStop = new Map();
    const routeRows = [];
    const entryFor = (id) => {
        let entry = byStop.get(id);
        if (!entry) {
            entry = {
                stopId: id, calls: new Set(), timed: new Set(), untimed: new Set(),
                passages: 0, buckets: new Array(PASSAGE_HOURS).fill(0)
            };
            byStop.set(id, entry);
        }
        return entry;
    };

    for (const opKey in operators || {}) {
        const routeMap = (operators[opKey] && operators[opKey].routes) || {};
        for (const routeKey in routeMap) {
            const route = routeMap[routeKey];
            const key = `${opKey}||${routeKey}`;
            const refs = (Array.isArray(route && route.stopRefs) ? route.stopRefs : [])
                .filter((ref) => ref && ref.id);
            // A route CALLS at every stop in its list, whatever its timetable says. Recording that
            // first is what lets an untimed route turn a 0 into a '—' instead of a silent zero.
            for (const ref of refs) entryFor(ref.id).calls.add(key);

            let timed = false;
            let departures = 0;
            let reason = '';
            try {
                const { spec } = resolveService(route, dayTypeId);
                const track = spec ? buildTrack(route, spec) : null;
                const runs = Array.isArray(track && track.runs) ? track.runs : [];
                const stops = Array.isArray(track && track.stops) ? track.stops : [];
                const arrive = track && track.schedule ? track.schedule.arrive : null;
                if (!spec) {
                    reason = 'no service is described for it on the active day type';
                } else if (!track || track.serviceSource === 'none' || !Array.isArray(arrive) || stops.length < 2) {
                    reason = 'it has fewer than two mapped stops, so it has no timed run';
                } else if (!runs.length) {
                    reason = 'its service expands to no departures';
                } else {
                    timed = true;
                    departures = runs.length;
                    for (const run of runs) {
                        const departure = Number(run.departureMinute);
                        if (!Number.isFinite(departure)) continue;
                        for (let i = 0; i < stops.length; i++) {
                            const offset = Number(arrive[i]);
                            if (!Number.isFinite(offset)) continue;
                            const entry = entryFor(stops[i].id);
                            entry.passages += 1;
                            entry.buckets[passageHour(departure + offset)] += 1;
                        }
                    }
                }
            } catch (e) {
                reason = `its timetable could not be read: ${e && e.message ? e.message : e}`;
            }

            for (const ref of refs) entryFor(ref.id)[timed ? 'timed' : 'untimed'].add(key);
            routeRows.push({ key, opKey, routeKey, timed, departures, reason });
        }
    }

    // ONE RULE for both columns: the busiest hour is the argmax of the SAME buckets the total is
    // summed from, earliest hour on a tie. A separate calculation could disagree with the count.
    const out = new Map();
    for (const [stopId, entry] of byStop) {
        const calls = entry.calls.size;
        const timedRoutes = entry.timed.size;
        const untimedRoutes = entry.untimed.size;
        let perDay = null;
        let busiest = null;
        let reason = '';
        if (!calls) {
            reason = 'no route calls at this stop, so no bus passes it';
        } else if (untimedRoutes) {
            reason = `${untimedRoutes} of ${calls} route${calls === 1 ? '' : 's'} calling here `
                + `${untimedRoutes === 1 ? 'has' : 'have'} no timed service, so the day's total is `
                + 'unknown — a partial count would understate it';
        } else if (entry.passages > 0) {
            perDay = entry.passages;
            let best = 0;
            for (let hour = 1; hour < entry.buckets.length; hour++) {
                if (entry.buckets[hour] > entry.buckets[best]) best = hour;
            }
            busiest = { hour: best, count: entry.buckets[best] };
        } else {
            reason = 'its timed runs do not reach this stop, so no clock can be read for it';
        }
        out.set(stopId, {
            perDay,
            busiest,
            buckets: entry.buckets.slice(),
            calls,
            timedRoutes,
            untimedRoutes,
            reason
        });
    }
    return { byStop: out, routes: routeRows };
}

// The row-level passage for one stop: the map's answer, or WHY there is none. Kept beside
// stopPassages() so the table prints the same reason a check reads.
function passageForStop(id, passages, error, lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return {
            perDay: null, busiest: null, buckets: [], calls: 0, timedRoutes: 0, untimedRoutes: 0,
            reason: 'this stop has no coordinates, so no run clock can time a bus at it'
        };
    }
    if (error) {
        return {
            perDay: null, busiest: null, buckets: [], calls: 0, timedRoutes: 0, untimedRoutes: 0,
            reason: `the whole-day timetable could not be read: ${error}`
        };
    }
    return passages.get(id) || {
        perDay: null, busiest: null, buckets: [], calls: 0, timedRoutes: 0, untimedRoutes: 0,
        reason: 'no route calls at this stop, so no bus passes it'
    };
}

// ── Stops tab · every stop, joined to its place and its flows ───────────────────
// The Stops tab lists EVERY stop in the workspace, not only the ones a route calls at in this
// window: a planner looking for "the stop by the market" must find it even when no service runs
// there in the morning peak. The flows come from aggregateStops() — the same rows the Routes table
// was built from — so a stop's boardings and the route's boardings cannot disagree.
//
// The PLACE column is the model's own place cluster (places.js, the same object the Places layer and
// the coverage modal use), because that is the only "place" this tool knows: a place is a member
// cluster of stops, not a city district, and the column says so in its tooltip. A stop belongs to at
// most one cluster by construction.
//
// The TYPE is stop.stopType, the field the stop editor already toggles between 'bus' and 'tram'.
// It is NOT measured: hydration.js fills 'bus' for every stop that has never been given a kind, so
// the column is badged 'assumed' rather than 'measured'. Turning that default into a measurement is
// somebody else's slice; printing it as one would be a lie about where the number came from.
export async function buildStopRows(records = []) {
    const flows = new Map(aggregateStops(records).map((row) => [row.stopId, row]));
    // The whole-day columns are computed once per build, beside the window's flows: sorting must
    // never recompute them, and the period selector must never move them. A failure here leaves
    // every stop's two cells at '—' with the reason, never at zero.
    let passageMap = new Map();
    let passageError = '';
    try {
        passageMap = stopPassages().byStop;
    } catch (e) {
        passageError = e && e.message ? e.message : String(e);
    }
    const placeByStop = new Map();
    let placeError = '';
    try {
        // Dynamic, like the solver: places.js reaches the map chain through its modal, and this
        // module must stay loadable on a page with no Leaflet (devtests.html imports it).
        const places = await import('./places.js');
        for (const place of places.computePlaces() || []) {
            const name = places.getPlaceName(place);
            for (const id of place.memberStopIds || []) placeByStop.set(id, { id: place.id, name });
        }
    } catch (e) {
        placeError = e?.message || String(e);
    }
    const rows = [];
    for (const id of Object.keys(state.stopDatabase || {})) {
        const stop = state.stopDatabase[id];
        if (!stop) continue;
        // A waypoint is a shape point on a polyline, not a stop a passenger can wait at; the map
        // hides it and the route editor marks it 🔄. Listing it here would invent a place to board.
        if (stop.isWaypoint) continue;
        const place = placeByStop.get(id) || null;
        const lat = Number(stop.lat);
        const lon = Number(stop.lon);
        rows.push({
            stopId: id,
            name: stop.name || id,
            stopType: stop.stopType || 'bus',
            lat,
            lon,
            placeName: place ? place.name : '',
            placeId: place ? place.id : '',
            placeError,
            flow: flows.get(id) || null,
            passage: passageForStop(id, passageMap, passageError, lat, lon)
        });
    }
    rows.sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.stopId.localeCompare(b.stopId));
    return rows;
}

// ── 2.4.4 · operating cost: the two numbers only the department can supply ──────
// The rate and the fare are TYPED by the planner. `_costInputs` holds the RAW values, because '' must
// stay distinguishable from 0 — a free service is a legal fare, a blank is not a fare at all.
//
// While either figure is blank the seam answers `{ unpriced: true, reason }` and every cost cell
// keeps its dash. There is deliberately no default rate: a guessed ₽/km would print a confident
// subsidy figure that nobody could trace back to a decision.
//
// v18: a route's own figures, SAVED in the workspace, take precedence over this fallback.
// `state.routePricing` is keyed `opKey||routeKey`, so the cost column has one resolution order
// instead of two competing sources. Read the order in assumptionsForRoute() below.
//
// v19 (owner, 2026-02-20): the fallback itself is now SAVED too — `state.costAssumptions`, written
// by persistCostAssumptions() on every keystroke and re-read on hydrate. A fallback that vanishes on
// reload is the same defect as a price that does, which is exactly what v18 existed to fix one level
// down. Null still means "nobody typed it": a pair of nulls is stored as NOTHING (no key in the
// payload), a half-typed pair is stored with the other half null and still prices nothing.
const _costInputs = { costPerVehicleKm: '', farePerPassenger: '' };

export const COST_ASSUMPTION_NOTE = 'workspace fallback — uncalibrated, saved with this workspace';

function typedAmount(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'boolean') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}

export function getCostAssumptions() { return { ..._costInputs }; }

// ── v18 · per-route pricing, persisted ──────────────────────────────────────────
// One mutator, one reader, one key function. The Routes tab's two inputs per row are the only
// writers; every reader (the cost column, the report, a console check) goes through the same pair.
export function routePricingKey(opKey, routeKey) { return `${opKey}||${routeKey}`; }

/** The RAW persisted entry for a route — possibly partial — or null when the route has none. */
export function getRoutePricingRaw(opKey, routeKey) {
    const map = state.routePricing;
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    const entry = map[routePricingKey(opKey, routeKey)];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    return entry;
}

/**
 * The persisted figures for a route, when they are USABLE: a rate > 0 and a fare >= 0. A route with
 * no entry, or with half an entry, is unpriced — never priced at 0, and never priced from a mix of a
 * stored rate and a fallback fare, which would print a recovery figure nobody could trace.
 */
export function getRoutePricing(opKey, routeKey) {
    const raw = getRoutePricingRaw(opKey, routeKey);
    if (!raw) return null;
    const rate = typedAmount(raw.costPerVehicleKm);
    const fare = typedAmount(raw.farePerPassenger);
    if (rate === null || !(rate > 0)) return null;
    if (fare === null || fare < 0) return null;
    return { costPerVehicleKm: rate, farePerPassenger: fare };
}

/**
 * Save one route's pricing. `next` may carry either half; a half left out is left alone, and an
 * empty or illegal value CLEARS that half (so a cleared form is unpriced again, not priced at 0).
 * Returns the stored entry, or null when nothing is left. Saves the workspace: a price that does not
 * survive a reload would be the same throwaway assumption this field exists to replace.
 */
export function setRoutePricing(opKey, routeKey, next = {}) {
    const key = routePricingKey(opKey, routeKey);
    if (!state.routePricing || typeof state.routePricing !== 'object' || Array.isArray(state.routePricing)) {
        state.routePricing = {};
    }
    const entry = { ...(getRoutePricingRaw(opKey, routeKey) || {}) };
    const put = (field, valid) => {
        if (!(field in next)) return;
        const value = typedAmount(next[field]);
        if (value !== null && valid(value)) entry[field] = value;
        else delete entry[field];
    };
    put('costPerVehicleKm', (v) => v > 0);
    put('farePerPassenger', (v) => v >= 0);
    if (Object.keys(entry).length) state.routePricing[key] = entry;
    else delete state.routePricing[key];
    if (!Object.keys(state.routePricing).length) state.routePricing = {};
    try { if (typeof window !== 'undefined' && typeof window.saveState === 'function') window.saveState(); }
    catch (e) { console.error('Routing the price to the workspace failed:', e); }
    return getRoutePricingRaw(opKey, routeKey);
}

/**
 * Which pair prices this route: the route's own SAVED figures, else the workspace fallback, else the
 * reason nothing can be shown. One order, so the table, the report and a console call agree.
 * `source` names WHICH pair was used ('route' or 'fallback'), never whether it was saved: since v19
 * both are persisted, so a caller can no longer infer persistence from it.
 */
export function assumptionsForRoute(opKey, routeKey) {
    const persisted = getRoutePricing(opKey, routeKey);
    if (persisted) return { ok: true, inputs: persisted, source: 'route' };
    const fallback = readCostAssumptions();
    return fallback.ok ? { ...fallback, source: 'fallback' } : { ...fallback, source: null };
}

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
    // v18: the route's own saved figures first, then the workspace fallback. One resolution order,
    // used by the cost column and the report, so the two cannot price the same route differently.
    const priced = assumptionsForRoute(opKey, routeKey);
    if (!priced.ok) return { unpriced: true, reason: priced.reason };
    const route = state.operators?.[opKey]?.routes?.[routeKey] || null;
    if (!route) return { unpriced: true, reason: `route ${routeKey} is not in this workspace` };
    let report = capacityReport || null;
    if (!report) {
        const built = capacityReportFor(opKey, routeKey);
        if (!built.ok) return { unpriced: true, reason: built.reason };
        report = built.report;
    }
    const result = priceRoute({ route, capacityReport: report, assumptions: priced.inputs });
    return result && result.ok === true ? { ...result, pricingSource: priced.source } : result;
}

/** Put the seam on the page. Idempotent: initTabs calls it once, a test may call it again. */
export function installCostSeam() {
    if (typeof window === 'undefined') return;
    window.getRouteOperatingCost = (opKey, routeKey) => routeOperatingCost(opKey, routeKey);
    primeOperatingCost();
}

/**
 * Type the two figures. v19: the values are WRITTEN THROUGH to `state.costAssumptions` and saved,
 * because a fallback that vanishes on reload is the same defect as a price that does. `next` carries
 * RAW values (the inputs' strings), so '' still means cleared and 0 still means free — the raw form is
 * what keeps "blank" and "zero" distinguishable all the way to the reader.
 */
export function setCostAssumptions(next = {}) {
    if (next && 'costPerVehicleKm' in next) _costInputs.costPerVehicleKm = next.costPerVehicleKm;
    if (next && 'farePerPassenger' in next) _costInputs.farePerPassenger = next.farePerPassenger;
    persistCostAssumptions();
    syncCostInputs();
    repaintCost();
    return getCostAssumptions();
}

/**
 * The one writer of `state.costAssumptions`. NULL, never 0, for a figure that is blank or illegal: a
 * pair of nulls is the honest "nothing typed" state and the payload writer drops it entirely. Debounced
 * because it runs on every keystroke, and a workspace write per character is a write nobody asked for.
 */
let _costSaveTimer = null;
function persistCostAssumptions() {
    const rate = typedAmount(_costInputs.costPerVehicleKm);
    const fare = typedAmount(_costInputs.farePerPassenger);
    state.costAssumptions = {
        costPerVehicleKm: rate !== null && rate > 0 ? rate : null,
        farePerPassenger: fare !== null && fare >= 0 ? fare : null
    };
    if (_costSaveTimer) clearTimeout(_costSaveTimer);
    _costSaveTimer = setTimeout(() => {
        _costSaveTimer = null;
        try { if (typeof window !== 'undefined' && typeof window.saveState === 'function') window.saveState(); }
        catch (e) { console.error('Routing the cost fallback to the workspace failed:', e); }
    }, 600);
}

/**
 * Re-read the persisted pair into the two inputs. Called on hydrate and on every Routes repaint. A
 * focused input is left alone: it holds keystrokes the write-through has already recorded, and
 * overwriting a field under the cursor is the one thing a form must never do.
 */
export function refreshCostAssumptions() {
    if (typeof document === 'undefined') return;
    const stored = (state.costAssumptions && typeof state.costAssumptions === 'object') ? state.costAssumptions : {};
    for (const id of ['costPerVehicleKm', 'farePerPassenger']) {
        const input = document.getElementById(id);
        if (input && document.activeElement === input) continue;
        const value = stored[id];
        _costInputs[id] = (value === null || value === undefined) ? '' : String(value);
    }
    syncCostInputs();
}

function renderCostAssumptionStatus() {
    const el = typeof document !== 'undefined' ? document.getElementById('costAssumptionStatus') : null;
    if (!el) return;
    const read = readCostAssumptions();
    const pricedRoutes = state.routePricing && typeof state.routePricing === 'object'
        ? Object.keys(state.routePricing).length : 0;
    if (read.ok) {
        el.innerHTML = `${provenanceBadge('assumed')} ${pricedRoutes
            ? `a route with its own saved figures is priced from those; every other route falls back to these two workspace figures`
            : 'no route has saved figures yet, so every cost cell is priced from these two workspace figures'}`;
        return;
    }
        // No fallback typed: say why the remaining cells stay unpriced, and — when some routes
        // DO carry their own figures — say so here, or the badge would claim the whole column is
        // unpriced while a saved route is priced right below it.
        if (pricedRoutes) {
            el.innerHTML = `${provenanceBadge('assumed')} ${escapeHtml(read.reason)} — but ${pricedRoutes} route(s) are priced from their own saved figures; every other cost cell stays [not priced].`;
            return;
        }
        el.innerHTML = `${provenanceBadge('unpriced')} ${escapeHtml(read.reason)}`;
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
        const persisted = result.pricingSource === 'route';
        return {
            text: fmtInt(cost),
            recovery: Number.isFinite(recovery) ? `${Math.round(recovery * 100)}%` : '—',
            prov: 'assumed',
            source: persisted ? 'route' : 'fallback',
            title: (persisted
                ? `Priced with THIS ROUTE'S SAVED figures: ₽${fmtDec(inputs.costPerVehicleKm, 2)}/vehicle-km and ₽${fmtDec(inputs.farePerPassenger, 2)}/passenger. `
                : `Priced with the WORKSPACE fallback (saved in this workspace): ₽${fmtDec(inputs.costPerVehicleKm, 2)}/vehicle-km and ₽${fmtDec(inputs.farePerPassenger, 2)}/passenger. `)
                + 'Vehicle-km is the route\'s own length × its departures/day; passengers are the riders the report says boarded.'
        };
    }
    return { text: '—', recovery: '—', prov: 'unpriced', title: (result && result.reason) || PROVENANCE.unpriced.title };
}

function costColumnBadge() {
    const saved = state.routePricing && typeof state.routePricing === 'object'
        ? Object.keys(state.routePricing).length : 0;
    const read = readCostAssumptions();
    if (read.ok) {
        return provenanceBadge('assumed', `Cost = vehicle-km × a ₽/vehicle-km rate. A route with its own saved figures (${saved}) is priced from those; every other route uses the workspace fallback. The distance is the route's own; the rate is an assumption, not a measurement.`);
    }
    return provenanceBadge('unpriced', saved
        ? `${saved} route(s) carry saved figures; the rest have no rate, so their cost stays [not priced] rather than printing a made-up subsidy.`
        : read.reason);
}

// The one EDITING cell in a read-only table: the route's own rate and fare, saved with the route.
// `change` (not `input`) commits, because repainting the table on every keystroke would destroy the
// field the planner is typing in.
function routePriceCell(row) {
    const raw = getRoutePricingRaw(row.opKey, row.routeKey) || {};
    const value = (field) => (raw[field] === null || raw[field] === undefined ? '' : String(raw[field]));
    const attrs = `data-op="${escapeHtml(row.opKey)}" data-rte="${escapeHtml(row.routeKey)}"`;
    return `<td class="price-cell">
        <input class="price-input" type="number" min="0" step="1" ${attrs} data-field="costPerVehicleKm"
            value="${escapeHtml(value('costPerVehicleKm'))}" placeholder="₽/veh-km"
            title="₽ per vehicle-km for this route. Saved in the workspace; blank = not priced.">
        <input class="price-input" type="number" min="0" step="1" ${attrs} data-field="farePerPassenger"
            value="${escapeHtml(value('farePerPassenger'))}" placeholder="₽ fare"
            title="Average fare per passenger for this route. 0 is a legal fare (a free route); blank = not priced.">
    </td>`;
}

function routeCostCell(row) {
    const cost = routeCost(row);
    const badge = provenanceBadge(cost.prov, cost.title);
    return `<td class="num">${escapeHtml(cost.text)}${badge}${cost.source === 'route' ? '<span class="saved-mark" title="Priced from this route\'s own saved figures">💾</span>' : ''}</td>
            <td class="num">${escapeHtml(cost.recovery)}</td>`;
}

// ── The capacity table's sort and its proposed-route filter ─────────────────────
// Both are VIEW state on purpose: they change the order of the rows and which rows are shown,
// never a number. Nothing here reads or writes state.*, so no saved payload can disagree with
// what the model computes. The default order (riders, descending) is the one this table shipped
// with, so a planner who never touches a header sees exactly what they saw before.
const ROUTE_SORT = { key: 'riders', dir: -1 };
let _routeHideProposed = true;

export const ROUTE_SORT_KEYS = ['route', 'operator', 'minInterval', 'riders', 'boardings',
    'peakLoad', 'loadFactor', 'unmet', 'vehicles', 'cost', 'recovery'];

const ROUTE_SORT_LABELS = {
    route: 'Route', operator: 'Operator', minInterval: 'Min interval', riders: 'Riders',
    boardings: 'Boardings', peakLoad: 'Peak load', loadFactor: 'Load factor', unmet: 'Unmet',
    vehicles: 'Vehicles', cost: 'Cost', recovery: 'Recovery'
};

function _sortNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

const ROUTE_SORT_EXTRACT = {
    route: (row) => String(row.routeKey || '').toLowerCase(),
    operator: (row) => String(row.operator || '').toLowerCase(),
    minInterval: (row) => _sortNumber(row.minIntervalMin),
    riders: (row) => _sortNumber(row.riders),
    boardings: (row) => _sortNumber(row.boardings),
    peakLoad: (row) => _sortNumber(row.peakLoad),
    loadFactor: (row) => _sortNumber(row.loadFactor),
    unmet: (row) => _sortNumber(row.unmet),
    vehicles: (row) => _sortNumber(row.vehicles),
    cost: (row) => {
        const text = routeCost(row).text;
        return text === '—' ? null : _sortNumber(String(text).replace(/[^0-9.-]/g, ''));
    },
    recovery: (row) => {
        const text = routeCost(row).recovery;
        return text === '—' ? null : _sortNumber(String(text).replace('%', ''));
    }
};

/** Read or set the capacity table's sort. No argument returns a copy; `(key)` flips direction when
 *  the key is already active and sorts descending on a new one, which is what a header click does. */
export function routeTableSort(key, dir) {
    if (key === undefined) return { key: ROUTE_SORT.key, dir: ROUTE_SORT.dir };
    if (!ROUTE_SORT_KEYS.includes(key)) return { key: ROUTE_SORT.key, dir: ROUTE_SORT.dir };
    if (dir === 1 || dir === -1) {
        ROUTE_SORT.key = key;
        ROUTE_SORT.dir = dir;
    } else if (key === ROUTE_SORT.key) {
        ROUTE_SORT.dir = -ROUTE_SORT.dir;
    } else {
        ROUTE_SORT.key = key;
        ROUTE_SORT.dir = -1;
    }
    return { key: ROUTE_SORT.key, dir: ROUTE_SORT.dir };
}

/** Hide proposed routes in the table. True by default: a proposed route is a sketch, and a network
 *  total that silently includes sketches is the number the owner asked not to see by accident. */
export function setRouteHideProposed(flag) {
    _routeHideProposed = flag !== false;
    return _routeHideProposed;
}

export function routeHideProposed() {
    return _routeHideProposed;
}

/** The rows the table shows, in the order it shows them. Exported so a check can assert the order
 *  and the filter against the same function the DOM is built from, not against a second copy. */
export function sortedRouteRows(routes) {
    const visible = (routes || []).filter((row) => !(_routeHideProposed && row.category === 'proposed'));
    const extract = ROUTE_SORT_EXTRACT[ROUTE_SORT.key] || ROUTE_SORT_EXTRACT.riders;
    const dir = ROUTE_SORT.dir;
    return visible.slice().sort((a, b) => {
        const av = extract(a);
        const bv = extract(b);
        // A value the route does not have sorts last whichever way the column is pointing: an
        // unreadable cell must never be presented as the smallest or the largest.
        const aNull = av === null || av === undefined;
        const bNull = bv === null || bv === undefined;
        if (aNull || bNull) {
            if (aNull && bNull) return String(a.routeKey).localeCompare(String(b.routeKey));
            return aNull ? 1 : -1;
        }
        let cmp;
        if (typeof av === 'string' || typeof bv === 'string') {
            cmp = String(av).localeCompare(String(bv));
        } else {
            cmp = av - bv;
        }
        if (cmp === 0) cmp = String(a.routeKey).localeCompare(String(b.routeKey));
        return cmp * dir;
    });
}

function routeSortHeader(key, label) {
    const active = ROUTE_SORT.key === key;
    const mark = active ? (ROUTE_SORT.dir === -1 ? ' ▼' : ' ▲') : '';
    const next = active && ROUTE_SORT.dir === -1 ? 'ascending' : 'descending';
    const name = ROUTE_SORT_LABELS[key] || label;
    return '<button class="sort-btn' + (active ? ' is-sorted' : '') + '" data-sort="' + key
        + '" title="Sort by ' + name + ' (' + next + ')" aria-label="Sort by ' + name
        + '" aria-sort="' + (active ? (ROUTE_SORT.dir === -1 ? 'descending' : 'ascending') : 'none')
        + '">' + label + mark + '</button>';
}

export function routeTableHtml(data) {
    if (!data.ready) {
        return `<div class="hint small">${escapeHtml(data.reason || 'No routes to report.')}</div>`;
    }
    const proposedTotal = data.routes.filter((row) => row.category === 'proposed').length;
    const excluded = _routeHideProposed ? proposedTotal : 0;
    const rows = sortedRouteRows(data.routes);

    const body = rows.map((row) => {
        const interval = row.minIntervalMin == null
            ? `<td class="num">—</td>`
            : `<td class="num" title="Smallest gap between two consecutive departures in this window">${fmtInt(row.minIntervalMin)} min</td>`;
        if (!row.available) {
            return `<tr${row.active ? ' class="is-active-route"' : ''}>
                <td><span class="route-link">${escapeHtml(row.routeKey)}</span></td>
                <td>${escapeHtml(row.operator || '')}</td>
                ${interval}
                <td colspan="6" class="view-note">${escapeHtml(row.reason)}${provenanceBadge('uncalibrated')}</td>
                ${routePriceCell(row)}
                <td class="num">—</td><td class="num">—</td>
            </tr>`;
        }
        return `<tr${row.active ? ' class="is-active-route"' : ''}>
            <td><button class="route-link" data-op="${escapeHtml(row.opKey)}" data-rte="${escapeHtml(row.routeKey)}" title="Show this route in the panel below">${escapeHtml(row.routeKey)}</button>
                <span class="badge ${row.category}">${escapeHtml(row.category)}</span></td>
            <td>${escapeHtml(row.operator || '')}</td>
            ${interval}
            <td class="num">${fmtInt(row.riders)}</td>
            <td class="num">${fmtInt(row.boardings)}</td>
            <td class="num">${fmtInt(row.peakLoad)}</td>
            <td class="num">${fmtDec(row.loadFactor)}</td>
            <td class="num">${row.unmet == null ? 'unknown' : fmtInt(row.unmet)}</td>
            <td class="num">${fmtInt(row.vehicles)}</td>
            ${routePriceCell(row)}
            ${routeCostCell(row)}
        </tr>`;
    }).join('');

    return `<div class="view-note"><b>${escapeHtml(data.period.label)}</b> (${escapeHtml(data.period.clock)}) ·
            ${rows.filter((r) => r.available).length} of ${rows.length} route${rows.length === 1 ? '' : 's'} with a capacity read-out.
            ${excluded ? `${excluded} proposed route${excluded === 1 ? '' : 's'} hidden by the filter beside the table.`
                : (proposedTotal ? `${proposedTotal} proposed route${proposedTotal === 1 ? '' : 's'} INCLUDED.` : '')}
            <label class="view-note small" style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="routeHideProposed"${_routeHideProposed ? ' checked' : ''}> hide proposed routes</label>
            Riders = demand in the window; Boardings = people who got on; Peak load = busiest single departure;
            Load factor = peak ÷ seats; Unmet is a lower bound; Vehicles = minimum fleet for the day.
            Operator is the workspace's own operator key; Min interval is the smallest gap between two departures
            in this window. <b>Price</b> holds this route's own ₽/vehicle-km and fare, saved with the workspace —
            a route with neither stays <b>[not priced]</b> and is never given a 0. Cost is vehicle-km × the rate,
            Recovery is fare revenue ÷ that cost.</div>
        <div class="answers-scroll"><table class="answers-table">
            <thead><tr>
                <th>${routeSortHeader('route', 'Route')}</th>
                <th>${routeSortHeader('operator', 'Operator')}</th>
                <th class="num">${routeSortHeader('minInterval', 'Min interval')}${provenanceBadge('assumed', 'Computed from the departures the window was solved with: the smallest gap between two consecutive departures. Not a published service frequency.')}</th>
                <th class="num">${routeSortHeader('riders', 'Riders')}${provenanceBadge('uncalibrated')}</th>
                <th class="num">${routeSortHeader('boardings', 'Boardings')}${provenanceBadge('uncalibrated')}</th>
                <th class="num">${routeSortHeader('peakLoad', 'Peak load')}${provenanceBadge('uncalibrated')}</th>
                <th class="num">${routeSortHeader('loadFactor', 'Load factor')}${provenanceBadge('uncalibrated')}</th>
                <th class="num">${routeSortHeader('unmet', 'Unmet')}${provenanceBadge('uncalibrated')}</th>
                <th class="num">${routeSortHeader('vehicles', 'Vehicles')}${provenanceBadge('assumed')}</th>
                <th>Price <span class="prov-badge prov-assumed" title="Saved with the workspace. A route with no saved figures inherits the fallback typed above (also saved, since schema 19); with neither it stays not priced.">saved</span></th>
                <th class="num">${routeSortHeader('cost', 'Cost ₽')}${costColumnBadge()}</th>
                <th class="num">${routeSortHeader('recovery', 'Recovery')}</th>
            </tr></thead>
            <tbody>${body || '<tr><td colspan="12" class="view-note">No routes.</td></tr>'}</tbody>
        </table></div>`;
}

function renderRouteTable(data) {
    const host = document.getElementById('routeTableHost');
    if (!host) return;
    host.innerHTML = routeTableHtml(data);
    // A header click sorts through the same state the table renders from, then repaints once: no
    // second ordering exists anywhere, and aria-sort moves with the direction.
    host.querySelectorAll('.sort-btn[data-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
            routeTableSort(btn.dataset.sort);
            renderRouteTable(data);
        });
    });
    const hideToggle = host.querySelector('#routeHideProposed');
    if (hideToggle) {
        hideToggle.addEventListener('change', () => {
            setRouteHideProposed(hideToggle.checked);
            renderRouteTable(data);
        });
    }
    host.querySelectorAll('.route-link[data-op]').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (typeof window.selectRoute === 'function') window.selectRoute(btn.dataset.op, btn.dataset.rte);
        });
    });
    wirePriceInputs(host);
}

// `change`, not `input`: a save repaints the whole table, and repainting on a keystroke would take
// the caret out from under the planner. One mutator (setRoutePricing), then one repaint.
function wirePriceInputs(host) {
    host.querySelectorAll('input.price-input').forEach((input) => {
        input.addEventListener('change', () => {
            const field = input.dataset.field;
            if (field !== 'costPerVehicleKm' && field !== 'farePerPassenger') return;
            setRoutePricing(input.dataset.op, input.dataset.rte, { [field]: input.value });
            repaintCost();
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

// ── Stops tab · every stop in the workspace ─────────────────────────────────────
// data.stops is built once by buildStopRows(): every non-waypoint stop, whether or not a route calls
// at it in this window. A stop with no calls prints '—' rather than 0 — "no service ran" and "nobody
// boarded" are different statements and only the first one is known here.
function stopCoordinate(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(4) : '—';
}

// ── The stops table's sort ──────────────────────────────────────────────
// VIEW state only, on purpose: it changes the order of the rows, never a number. It is separate
// from the capacity table's sort (ROUTE_SORT above) because the two tables answer different
// questions and a planner who sorts one must not reorder the other behind their back.
// The default is name ascending — the order this table has always shown — so a planner who
// never touches a header sees exactly what they saw before.
const STOP_SORT = { key: 'name', dir: 1 };

export const STOP_SORT_KEYS = ['name', 'type', 'coordinates', 'place', 'routes', 'perDay',
    'busiest', 'boardings', 'alightings', 'loadPassing', 'unmet'];

const STOP_SORT_LABELS = {
    name: 'Stop', type: 'Type', coordinates: 'Coordinates', place: 'Place', routes: 'Routes',
    perDay: 'Buses/day', busiest: 'Busiest hour', boardings: 'Boardings', alightings: 'Alightings',
    loadPassing: 'Load passing', unmet: 'Unmet'
};

const STOP_SORT_EXTRACT = {
    name: (row) => String(row.name || row.stopId || ''),
    type: (row) => String(row.stopType || ''),
    // Latitude: "north to south" is the only meaningful coordinate order for a stop list, and a
    // composite of lat/lon would sort by the decimal nobody reads.
    coordinates: (row) => (Number.isFinite(Number(row.lat)) ? Number(row.lat) : null),
    place: (row) => (row.placeName ? String(row.placeName) : null),
    routes: (row) => (row.flow && row.flow.routes ? row.flow.routes.size : null),
    perDay: (row) => (row.passage && row.passage.perDay != null ? _sortNumber(row.passage.perDay) : null),
    busiest: (row) => (row.passage && row.passage.busiest ? _sortNumber(row.passage.busiest.hour) : null),
    boardings: (row) => (row.flow ? _sortNumber(row.flow.boardings) : null),
    alightings: (row) => (row.flow ? _sortNumber(row.flow.alightings) : null),
    loadPassing: (row) => (row.flow ? _sortNumber(row.flow.loadPassing) : null),
    unmet: (row) => (row.flow ? _sortNumber(row.flow.unmet) : null)
};

/**
 * Read or set the stops table's sort. With no argument it returns a copy; `(key)` flips direction
 * when the key is already active and sorts descending on a new one, which is what a header click
 * does. The two tables' sorts are separate state on purpose.
 */
export function stopTableSort(key, dir) {
    if (key === undefined) return { key: STOP_SORT.key, dir: STOP_SORT.dir };
    if (!STOP_SORT_KEYS.includes(key)) return { key: STOP_SORT.key, dir: STOP_SORT.dir };
    if (dir === 1 || dir === -1) {
        STOP_SORT.key = key;
        STOP_SORT.dir = dir;
    } else if (key === STOP_SORT.key) {
        STOP_SORT.dir = -STOP_SORT.dir;
    } else {
        STOP_SORT.key = key;
        STOP_SORT.dir = -1;
    }
    return { key: STOP_SORT.key, dir: STOP_SORT.dir };
}

/**
 * The rows the table shows, in the order it shows them. Exported so a check can assert the order
 * against the same function the DOM is built from, not against a second copy.
 */
export function sortedStopRows(stops) {
    const extract = STOP_SORT_EXTRACT[STOP_SORT.key] || STOP_SORT_EXTRACT.name;
    const dir = STOP_SORT.dir;
    return (Array.isArray(stops) ? stops : []).slice().sort((a, b) => {
        const av = extract(a);
        const bv = extract(b);
        // A value the stop does not have sorts last whichever way the column points: an unreadable
        // cell must never be presented as the smallest or the largest.
        const aNull = av === null || av === undefined;
        const bNull = bv === null || bv === undefined;
        if (aNull || bNull) {
            if (aNull && bNull) return String(a.stopId).localeCompare(String(b.stopId));
            return aNull ? 1 : -1;
        }
        let cmp;
        if (typeof av === 'string' || typeof bv === 'string') {
            cmp = String(av).localeCompare(String(bv));
        } else {
            cmp = av - bv;
        }
        // The stopId breaks ties, so rows that share a figure still have ONE deterministic order
        // instead of whatever order the engine's sort happened to leave them in. Like the capacity
        // table's, that tie order turns over with the arrow.
        if (cmp === 0) cmp = String(a.stopId).localeCompare(String(b.stopId));
        return cmp * dir;
    });
}

// aria-sort belongs on the column header itself here (a `th` with aria-sort is the ARIA columnheader
// pattern); the capacity table puts it on its button, and the pins assert each table's own element.
function stopSortAria(key) {
    if (STOP_SORT.key !== key) return 'none';
    return STOP_SORT.dir === -1 ? 'descending' : 'ascending';
}

function stopSortHeader(key, label) {
    const active = STOP_SORT.key === key;
    const mark = active ? (STOP_SORT.dir === -1 ? ' ▼' : ' ▲') : '';
    const next = active && STOP_SORT.dir === -1 ? 'ascending' : 'descending';
    const name = STOP_SORT_LABELS[key] || label;
    return '<button class="sort-btn' + (active ? ' is-sorted' : '') + '" data-sort="' + key
        + '" title="Sort by ' + name + ' (' + next + ')" aria-label="Sort by ' + name
        + '">' + label + mark + '</button>';
}

export function stopTableHtml(data) {
    if (!data.ready) {
        return `<div class="hint small">${escapeHtml(data.reason || 'No stops to report.')}</div>`;
    }
    const rows = sortedStopRows(Array.isArray(data.stops) ? data.stops : []);
    const flowCell = (row, key) => (row.flow ? fmtInt(row.flow[key]) : '—');
    const clockRange = (hour) => `${clockLabel(hour * 60)}–${String(hour + 1).padStart(2, '0')}:00`;
    const body = rows.map((row) => {
        const flow = row.flow;
        const routeNames = flow ? [...flow.routes].join(', ') : '';
        const placeTitle = row.placeError
            ? `Places could not be computed: ${row.placeError}`
            : (row.placeName ? `Place cluster ${row.placeId} — a group of stops the model treats as one destination` : 'This stop is not a member of any place cluster');
        // The whole-day columns are not the window's flow: they are the timetable's own count, and
        // they print '—' with a reason when the day cannot be totalled — never a 0 for 'unknown'.
        const passage = row.passage || null;
        const dayKnown = Boolean(passage && passage.perDay != null);
        const busiest = passage && passage.busiest;
        const dayText = dayKnown ? fmtInt(passage.perDay) : '—';
        const busiestText = busiest ? `${clockLabel(busiest.hour * 60)} (${fmtInt(busiest.count)})` : '—';
        const dayTitle = (passage && passage.reason)
            ? passage.reason
            : (dayKnown
                ? `Vehicle passages at this stop across the whole day, from ${fmtInt(passage.timedRoutes)} timed route${passage.timedRoutes === 1 ? '' : 's'} — each route's own departure list, timed by the run clock the map uses. Not the selected period.`
                : 'The whole-day total is unknown.');
        const busiestTitle = busiest
            ? `${fmtInt(busiest.count)} of this stop's ${fmtInt(passage.perDay)} whole-day passages fall in ${clockRange(busiest.hour)}: the busiest of the 24 hourly buckets the day total is summed from, earliest hour on a tie.`
            : dayTitle;
        return `<tr>
            <td>${escapeHtml(row.name)}${provenanceBadge('assumed', 'The stop name as it stands in the workspace. Rename it in the sidebar (Manage stops) or on the map popup — the same mutation writes both.')}</td>
            <td>${escapeHtml(row.stopType)}${provenanceBadge('assumed', 'stop.stopType, the field the stop editor toggles. It is NOT measured: hydration fills \'bus\' for any stop that was never given a kind.')}</td>
            <td class="num mono">${stopCoordinate(row.lat)}, ${stopCoordinate(row.lon)}</td>
            <td${row.placeName ? '' : ' class="view-note"'} title="${escapeHtml(placeTitle)}">${row.placeName ? escapeHtml(row.placeName) : '—'}</td>
            <td class="num" title="${escapeHtml(routeNames || 'No route calls here in this window')}">${flow ? flow.routes.size : '—'}</td>
            <td class="num" title="${escapeHtml(dayTitle)}">${dayText}</td>
            <td class="num" title="${escapeHtml(busiestTitle)}">${busiestText}</td>
            <td class="num">${flowCell(row, 'boardings')}</td>
            <td class="num">${flowCell(row, 'alightings')}</td>
            <td class="num">${flowCell(row, 'loadPassing')}</td>
            <td class="num">${flowCell(row, 'unmet')}</td>
            <td class="num"><button class="mini-btn stop-rename-btn" data-stop-id="${escapeHtml(row.stopId)}"
                title="Rename this stop — the same renameStop() the sidebar's Manage stops and the map popup call, so there is nothing to synchronise">✏️</button></td>
        </tr>`;
    }).join('');

    const served = rows.filter((r) => r.flow).length;
    const dayRows = rows.filter((r) => r.passage && r.passage.perDay != null).length;
    // The whole-day columns follow the ACTIVE DAY TYPE (weekday and Saturday can have different
    // timetables), so the note names it: a count that silently changed with a selector elsewhere
    // on the page would be worse than no count.
    const dayType = (() => {
        const id = state.activeDayTypeId || 'default';
        const list = Array.isArray(state.dayTypes) ? state.dayTypes : [];
        const found = list.find((d) => d && d.id === id);
        return (found && found.name) ? String(found.name) : id;
    })();
    const dayUnknown = rows.length - dayRows;
    return `<div class="view-note"><b>${escapeHtml(data.period.label)}</b> (${escapeHtml(data.period.clock)}) ·
            ${rows.length.toLocaleString()} stop${rows.length === 1 ? '' : 's'} in this workspace, ${served.toLocaleString()} called at in this window.
            <b>Routes</b>, <b>Boardings</b>, <b>Alightings</b>, <b>Load passing</b> and <b>Unmet</b> are the SELECTED
            WINDOW's figures: Routes = how many routes call here, the rest summed over those routes (load passing is the
            busiest single departure), and — means no route called here.
            <b>Buses/day</b> and <b>Busiest hour</b> are the WHOLE DAY on the active calendar, <b>${escapeHtml(dayType)}</b>,
            and do not move with the period selector: they count every vehicle passage at the stop from each route's
            own departure list, timed by the same run clock the map and the capacity panel use, and print the clock
            hour holding the most of them with its count in brackets. Both are schedule assumptions — they are only
            as good as the service described in Route service, not observations. ${dayUnknown
                ? `${dayUnknown.toLocaleString()} stop${dayUnknown === 1 ? '' : 's'} print — because the day cannot be totalled: no route calls there, or at least one route calling there has no timed service (a partial day is not the day).`
                : (rows.length ? 'Every stop here has a timed service on every route that calls at it.' : '')}
            <b>Renaming</b> is an edit: use the pencil in the sidebar's Manage stops (or the map popup) — both call the
            same renameStop(), so there is nothing to synchronise. <b>Coordinates</b> are the stop's stored WGS84 point,
            four decimals (~11 m). <b>Place</b> is the model's own place cluster, not a city district; a stop with no
            cluster shows —.</div>
        <table class="answers-table stops-table">
            <thead><tr>
                <th aria-sort="${stopSortAria('name')}">${stopSortHeader('name', 'Stop')}</th>
                <th aria-sort="${stopSortAria('type')}">${stopSortHeader('type', 'Type')}</th>
                <th class="num" aria-sort="${stopSortAria('coordinates')}">${stopSortHeader('coordinates', 'Coordinates')}</th>
                <th aria-sort="${stopSortAria('place')}">${stopSortHeader('place', 'Place')}</th>
                <th class="num" aria-sort="${stopSortAria('routes')}">${stopSortHeader('routes', 'Routes')}</th>
                <th class="num" aria-sort="${stopSortAria('perDay')}">${stopSortHeader('perDay', 'Buses/day')}${provenanceBadge('assumed', 'Vehicle passages at this stop across the whole day: each route\'s own departure list and the run clock, not the selected period.')}</th>
                <th class="num" aria-sort="${stopSortAria('busiest')}">${stopSortHeader('busiest', 'Busiest hour')}${provenanceBadge('assumed', 'The clock hour with the most of this stop\'s whole-day passages, with the count in brackets. The argmax of the same 24 hourly buckets the day total is summed from.')}</th>
                <th class="num" aria-sort="${stopSortAria('boardings')}">${stopSortHeader('boardings', 'Boardings')}${provenanceBadge('uncalibrated')}</th>
                <th class="num" aria-sort="${stopSortAria('alightings')}">${stopSortHeader('alightings', 'Alightings')}${provenanceBadge('uncalibrated')}</th>
                <th class="num" aria-sort="${stopSortAria('loadPassing')}">${stopSortHeader('loadPassing', 'Load passing')}${provenanceBadge('uncalibrated')}</th>
                <th class="num" aria-sort="${stopSortAria('unmet')}">${stopSortHeader('unmet', 'Unmet')}${provenanceBadge('uncalibrated')}</th>
                <th class="num" title="Renaming is an edit: it writes through renameStop(), the mutation the sidebar and the map popup already use">Rename</th>
            </tr></thead>
            <tbody>${body || '<tr><td colspan="12" class="view-note">This workspace has no stops.</td></tr>'}</tbody>
        </table>`;
}

function renderStopAnswers(data) {
    const host = document.getElementById('stopTableHost');
    if (!host) return;
    host.innerHTML = stopTableHtml(data);
    // A header click sorts through the same state the table renders from, then repaints once. The
    // stops table's order is its own: the capacity table's sort is not touched.
    host.querySelectorAll('.sort-btn[data-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
            stopTableSort(btn.dataset.sort);
            renderStopAnswers(data);
        });
    });
    // One handler per render: the table is rebuilt on every refresh, so a delegated listener on the
    // host would need removing first; rebinding the fresh buttons is simpler and cannot double-fire.
    host.querySelectorAll('.stop-rename-btn').forEach((btn) => {
        btn.addEventListener('click', () => window.renameStop?.(btn.dataset.stopId));
    });
}

// ── Stats · filters ─────────────────────────────────────────────────────────────
// Two filters, applied to the SAME rows the Routes tab shows: an operator, and "hide proposed".
// The proposed filter is ON by default because a proposed route is a sketch, and a network total that
// silently includes sketches reads as a statement about the city. The control says exactly what it
// excludes (category === 'proposed') instead of saying "draft routes", and the status line prints how
// many routes each filter removed — a filter that hides rows must be able to say which ones.
export function defaultStatsFilters() { return { operator: '', hideProposed: true }; }

let _statsFilters = defaultStatsFilters();

export function getStatsFilters() { return { ..._statsFilters }; }

export function setStatsFilters(next = {}) {
    if (next && 'operator' in next) _statsFilters.operator = String(next.operator || '');
    if (next && 'hideProposed' in next) _statsFilters.hideProposed = Boolean(next.hideProposed);
    return getStatsFilters();
}

export function filterStatsRoutes(routes = [], filters = _statsFilters) {
    const operator = (filters && filters.operator) || '';
    const hideProposed = Boolean(filters && filters.hideProposed);
    return (Array.isArray(routes) ? routes : []).filter((row) => {
        if (operator && row.operator !== operator) return false;
        if (hideProposed && row.category === 'proposed') return false;
        return true;
    });
}

/** The stop-call rows that belong to the routes the filters kept. Filtering routes OR rows alone
 *  would let the pivot and the report disagree with the table about which network they describe. */
export function filterStatsRecords(records = [], keptRoutes = []) {
    const allowed = new Set((keptRoutes || []).map((row) => `${row.opKey}||${row.routeKey}`));
    return (Array.isArray(records) ? records : []).filter((row) => allowed.has(`${row.opKey}||${row.routeKey}`));
}

export function statsFilterCounts(data, filters = _statsFilters) {
    const routes = (data && data.routes) || [];
    const kept = filterStatsRoutes(routes, filters);
    const operator = (filters && filters.operator) || '';
    return {
        total: routes.length,
        kept: kept.length,
        byOperator: operator ? routes.filter((r) => r.operator !== operator).length : 0,
        proposed: routes.filter((r) => r.category === 'proposed').length,
        operators: [...new Set(routes.map((r) => r.operator).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)))
    };
}

export function statsFilterNote(data, filters = _statsFilters) {
    const counts = statsFilterCounts(data, filters);
    const parts = [];
    parts.push(filters && filters.operator ? `operator ${filters.operator} only (${counts.byOperator} route(s) from other operators excluded)` : 'all operators');
    parts.push(filters && filters.hideProposed
        ? `proposed routes hidden (category === 'proposed': ${counts.proposed} of ${counts.total} route(s) excluded)`
        : `proposed routes INCLUDED (${counts.proposed} route(s) with category === 'proposed')`);
    return `${counts.kept} of ${counts.total} route(s) in view — ${parts.join(' · ')}.`;
}

function renderStatsFilters(data) {
    const select = document.getElementById('statsFilterOperator');
    const status = document.getElementById('statsFilterStatus');
    const counts = statsFilterCounts(data);
    if (select) {
        const current = _statsFilters.operator;
        select.innerHTML = `<option value="">All operators</option>` + counts.operators
            .map((op) => `<option value="${escapeHtml(op)}"${op === current ? ' selected' : ''}>${escapeHtml(op)}</option>`)
            .join('');
        if (select.value !== current) select.value = current;
    }
    const hide = document.getElementById('statsHideProposed');
    if (hide) hide.checked = Boolean(_statsFilters.hideProposed);
    if (status) status.innerHTML = escapeHtml(statsFilterNote(data));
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
                // The Stats filters are about WHICH ROUTES are in view, so they apply to the riders
                // measure too — otherwise hiding a proposed route there would still add its riders
                // to the network's period column.
                const [opKey, routeKey] = String(routeId).split('||');
                const route = state.operators?.[opKey]?.routes?.[routeKey] || null;
                const category = (route && route.category) || 'current';
                if (_statsFilters.operator && _statsFilters.operator !== opKey) continue;
                if (_statsFilters.hideProposed && category === 'proposed') continue;
                records.push({
                    opKey,
                    routeKey: routeKey || routeId,
                    routeLabel: routeKey || routeId,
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
        // One filter, applied to routes and to their rows, so the pivot cannot describe a network
        // different from the one the Routes tab and the report show.
        const keptRoutes = filterStatsRoutes(data.routes);
        records = filterStatsRecords(data.records, keptRoutes);
        note = `${data.period.label} (${data.period.clock}) · ${records.length.toLocaleString()} stop-call rows from ${keptRoutes.filter((r) => r.available).length} routes. ${statsFilterNote(data)}`;
        renderStatsFilters(data);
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
            <span>${provenanceBadge('unpriced')} no cost assumptions typed in this workspace</span>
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
        // The Stats filters are part of "the same numbers": a report printed with the visible
        // network's rows and the whole network's totals would be two networks in one page.
        const keptRoutes = filterStatsRoutes(data.routes);
        const keptRecords = filterStatsRecords(data.records, keptRoutes);
        const stops = data.ready ? aggregateStops(keptRecords).slice(0, 12) : [];
        const figures = reportFigures(data);
        if (keptRoutes.length !== data.routes.length) {
            figures.network.push(figure('Routes in view', keptRoutes.length.toLocaleString(), 'measured', statsFilterNote(data)));
        }
        const now = new Date();
        host.innerHTML = reportHtml({
            meta: {
                generatedAt: now.toLocaleString(),
                workspace: state.activeWorkspaceId ? String(state.activeWorkspaceId).slice(0, 12) : 'local',
                period: `${data.period.label} (${data.period.clock})`
            },
            network: figures.network,
            assumptions: figures.assumptions,
            routeRows: keptRoutes,
            stopRows: stops
        });
        renderStatsFilters(data);
        if (metaEl) {
            metaEl.innerHTML = `${escapeHtml(data.period.label)} (${escapeHtml(data.period.clock)}) · `
                + `${data.routeCount} route${data.routeCount === 1 ? '' : 's'}, ${data.stopCount.toLocaleString()} stop calls · `
                + `${escapeHtml(statsFilterNote(data))} · `
                + 'prints the same numbers the Routes tab and the route panel show.';
        }
    } catch (e) {
        console.error('Report failed:', e);
        if (seq === _reportSeq) host.innerHTML = `<div class="hint small">The report could not be built: ${escapeHtml(e?.message || e)}</div>`;
    } finally {
        if (seq === _reportSeq) setBusyLabel('report', null);
    }
}

// ── Wiring ──────────────────────────────────────────────────────────────────────
// One shell, six tabs. State kept here is deliberately tiny: which tab/view is showing, the Stats
// filters, and a sequence number that stops an out-of-date solve from painting over a newer one.
let _activeTab = 'map';
const _subviews = { ...SUBVIEW_DEFAULTS };
let _animationPanel = null;
let _answerSeq = 0;
let _refreshTimer = null;
let _diagnosticsOpened = false;

function currentSubview(tab = _activeTab) {
    return SUBVIEWS[tab] ? _subviews[tab] : '';
}

// Which tabs read the collectors. Calibration only needs them for "Observed loads": opening the
// model calibration inputs must not pay for a whole-network solve nobody asked for.
function tabNeedsData(tab, subview) {
    if (tab === 'routes' || tab === 'stops' || tab === 'stats') return true;
    return tab === 'calibration' && subview === 'loads';
}

function renderActiveData(data, force) {
    const view = currentSubview();
    if (_activeTab === 'routes') { renderRouteTable(data); return; }
    if (_activeTab === 'stops') { renderStopAnswers(data); return; }
    if (_activeTab === 'stats') {
        if (view === 'pivot') { renderStatsFilters(data); buildPivot(force); }
        else if (view === 'report') buildReport({ force });
        else if (view === 'demand') { renderStatsFilters(data); renderObservedVsPredicted(data); }
        return;
    }
    if (_activeTab === 'calibration' && view === 'loads') renderObservedVsPredicted(data);
}

function ensureTabData(force = false) {
    if (typeof document === 'undefined') return;
    if (!tabNeedsData(_activeTab, currentSubview())) return;
    const seq = ++_answerSeq;
    setBusyLabel('tabs', 'Computing figures');
    collectAnswerData({ force })
        .then((data) => {
            if (seq !== _answerSeq) return;
            renderActiveData(data, force);
            renderAnswersPeriodButtons();
            renderAnswersPeriodNote();
        })
        .catch((e) => {
            console.error('The tab view failed to build:', e);
            if (seq !== _answerSeq) return;
            const host = document.getElementById('routeTableHost') || document.getElementById('stopTableHost');
            if (host) host.innerHTML = `<div class="hint small">These figures could not be computed: ${escapeHtml(e?.message || e)}</div>`;
        })
        .finally(() => {
            if (seq === _answerSeq) setBusyLabel('tabs', null);
        });
}

function openDiagnosticsOnce() {
    // The ladder is computed by diagnostics.js, which owns it. It fills its own ids wherever the
    // markup sits, and recompute stays available in the view for later refreshes.
    if (_diagnosticsOpened) return;
    _diagnosticsOpened = true;
    try { window.openDiagnosticsModal?.(); } catch (e) { console.error('Diagnostics could not open:', e); }
}

// ── v19 · the route each Routes sub-view is looking at ──────────────────────────
// The owner's report (2026-02-20): switching between Capacity / Segment / Service / Shifts forced a
// fresh route pick every time. The fix is per-sub-view MEMORY, not a second active route: the shell
// keeps ONE `state.activeRouteName` (the map's selection), and each sub-view may hold its own choice
// in `state.activeRouteBySubview`. A sub-view with no choice FOLLOWS the map, so nothing about the old
// behaviour is lost for a planner who never picks one — and there is still exactly one active route,
// which is what keeps the capacity panel, the editors and the map from disagreeing.
const ROUTE_SUBVIEWS = ['capacity', 'segment', 'service', 'shifts'];

function rememberSubviewRoute(subview, value) {
    if (!ROUTE_SUBVIEWS.includes(subview)) return;
    const current = (state.activeRouteBySubview && typeof state.activeRouteBySubview === 'object'
        && !Array.isArray(state.activeRouteBySubview)) ? { ...state.activeRouteBySubview } : {};
    if (value) current[subview] = value;
    else delete current[subview];
    state.activeRouteBySubview = current;
}

/** The remembered `op||route` for a sub-view, or '' when that view follows the map. */
function subviewRouteChoice(subview) {
    const map = state.activeRouteBySubview;
    const value = (map && typeof map === 'object' && !Array.isArray(map)) ? map[subview] : null;
    if (typeof value !== 'string') return '';
    const parts = value.split('||');
    return (parts.length === 2 && state.operators?.[parts[0]]?.routes?.[parts[1]]) ? value : '';
}

/** Put a sub-view's remembered route in force, if it is not already the active one. */
function applySubviewRoute(subview) {
    const choice = subviewRouteChoice(subview);
    if (!choice) return;
    const [op, rte] = choice.split('||');
    if (state.activeOperatorName === op && state.activeRouteName === rte) return;
    try {
        if (typeof window !== 'undefined' && typeof window.selectRoute === 'function') window.selectRoute(op, rte);
        else { state.activeOperatorName = op; state.activeRouteName = rte; }
    } catch (e) { console.error('Restoring the sub-view route failed:', e); }
}

/** Repaint the selector for whichever sub-view is showing. Safe on any tab and any page. */
let _routeBarSig = '';

export function renderSubviewRouteBar() {
    const select = document.getElementById('routesSubviewRoute');
    if (!select) return;
    const subview = _activeTab === 'routes' ? currentSubview() : _subviews.routes;
    const options = [];
    const operators = (state.operators && typeof state.operators === 'object') ? state.operators : {};
    for (const opKey of Object.keys(operators)) {
        const routes = operators[opKey] && operators[opKey].routes;
        if (!routes || typeof routes !== 'object') continue;
        const names = Object.keys(routes).sort((a, b) => a.localeCompare(b));
        if (!names.length) continue;
        options.push(`<optgroup label="${escapeHtml(opKey)}">`);
        for (const routeKey of names) {
            options.push(`<option value="${escapeHtml(`${opKey}||${routeKey}`)}">${escapeHtml(routeKey)}</option>`);
        }
        options.push('</optgroup>');
    }
    const remembered = subviewRouteChoice(subview);
    const active = (state.activeOperatorName && state.activeRouteName)
        ? `${state.activeOperatorName}||${state.activeRouteName}` : '';
    const wanted = remembered || active;
    // This runs from scheduleRefresh, i.e. on every model edit. Rebuilding the <select> while the
    // planner has its list open would close it under their cursor, so the DOM is only touched when
    // the answer actually changed.
    const sig = [subview, wanted, options.join('')].join('\u0000');
    if (sig === _routeBarSig) return subview;
    _routeBarSig = sig;
    const note = document.getElementById('routesSubviewRouteNote');
    if (!options.length) {
        select.innerHTML = '<option value="">no routes in this workspace</option>';
        select.disabled = true;
        if (note) note.textContent = 'Add a route to choose one.';
        return subview;
    }
    select.disabled = false;
    select.innerHTML = options.join('');
    if (wanted) select.value = wanted;
    if (note) {
        note.textContent = remembered
            ? 'this view remembers its own route, and the map follows it while you are here'
            : 'following the map’s active route — choosing one pins it to this view';
    }
    return subview;
}

function onSubviewRoutePicked(value) {
    const subview = _activeTab === 'routes' ? currentSubview() : _subviews.routes;
    rememberSubviewRoute(subview, value);
    const [op, rte] = String(value || '').split('||');
    if (op && rte) {
        try {
            if (typeof window !== 'undefined' && typeof window.selectRoute === 'function') window.selectRoute(op, rte);
            else { state.activeOperatorName = op; state.activeRouteName = rte; }
        } catch (e) { console.error('Selecting the sub-view route failed:', e); }
    }
    renderSubviewRouteBar();
    syncActiveEditors('routes', subview);
    ensureTabData(false);
}
// ui.js calls this at the end of updateUI(): a model edit that repaints the map must also repaint
// the view the planner is looking at. Debounced, and only for the active tab, so a drag on the map
// does not pay for a report nobody opened.
function scheduleRefresh() {
    if (_refreshTimer) clearTimeout(_refreshTimer);
    _refreshTimer = setTimeout(() => {
        _refreshTimer = null;
        // v19: the selector and the two saved figures are repainted with the view, so a workspace
        // switch or a route rename cannot leave a stale choice or a stale rate on screen.
        renderSubviewRouteBar();
        refreshCostAssumptions();
        if (_activeTab === 'map') _animationPanel?.refresh?.();
        else ensureTabData(true);
    }, 150);
}

function activateTab(id, subview = null) {
    _activeTab = applyTab(document, id);
    if (SUBVIEWS[_activeTab]) {
        const wanted = subview && SUBVIEWS[_activeTab].includes(subview) ? subview : _subviews[_activeTab];
        _subviews[_activeTab] = applySubview(document, _activeTab, wanted);
        // v19: a Routes sub-view that remembers its own route puts it back in force on entry.
        if (_activeTab === 'routes') applySubviewRoute(_subviews[_activeTab]);
    }
    if (_activeTab === 'map') {
        // Pure safety: the map kept its size the whole time (visibility, not display), but Leaflet
        // should be told about a container it has never drawn into if a browser skipped layout.
        try { window.ufaMap?.invalidateSize({ pan: false }); } catch (e) { /* no map on this page */ }
        _animationPanel?.refresh?.();
    }
    if (_activeTab === 'calibration') {
        // The two former calibration modals did per-open work (reload the sliders, start ridership
        // previews from the committed b0). app.js still owns that; this is the hook it listens on.
        try { window.onCalibrationView?.(currentSubview()); } catch (e) { console.error('Calibration view hook failed:', e); }
    }
    if (_activeTab === 'stats' && currentSubview() === 'demand') openDiagnosticsOnce();
    ensureTabData(false);
    syncActiveEditors(_activeTab, currentSubview());
    return _activeTab;
}

function switchSubview(group, id) {
    if (!SUBVIEWS[group]) return;
    _subviews[group] = applySubview(document, group, id);
    if (_activeTab !== group) { activateTab(group); return; }
    // v19: switching sub-tabs restores that sub-view's own route instead of resetting the pick.
    if (group === 'routes') applySubviewRoute(_subviews[group]);
    if (group === 'calibration') {
        try { window.onCalibrationView?.(_subviews[group]); } catch (e) { console.error('Calibration view hook failed:', e); }
    }
    if (group === 'stats' && _subviews[group] === 'demand') openDiagnosticsOnce();
    ensureTabData(false);
    syncActiveEditors(group, _subviews[group]);
}

function refreshStatsView() {
    const data = _dataSource && _dataSource.value;
    if (data) renderStatsFilters(data);
    if (_activeTab === 'stats') ensureTabData(false);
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
            ensureTabData(true);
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
    // The sidebar's buttons that open a tab (and, for six of them, a particular view of it).
    document.querySelectorAll('[data-tab-target]').forEach((btn) => {
        btn.addEventListener('click', () => activateTab(btn.dataset.tabTarget, btn.dataset.subviewTarget || null));
    });
    // Sub-views are scoped by group: three tabs carry their own nav, and an unscoped handler would
    // switch a visible panel in one tab while the planner clicks a button in another.
    document.querySelectorAll('[data-subview-group]').forEach((group) => {
        const name = group.dataset.subviewGroup;
        group.querySelectorAll('.subview-btn').forEach((btn) => {
            btn.addEventListener('click', () => switchSubview(name, btn.dataset.subview));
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

    // Stats filters. Both controls write the one filter object and repaint from the cached rows;
    // neither changes a model number, which is why nothing here calls saveState().
    document.getElementById('statsFilterOperator')?.addEventListener('change', (e) => {
        setStatsFilters({ operator: e.target.value });
        refreshStatsView();
    });
    document.getElementById('statsHideProposed')?.addEventListener('change', (e) => {
        setStatsFilters({ hideProposed: e.target.checked });
        refreshStatsView();
    });

    syncPivotDims();
    renderAnswersPeriodButtons();
    renderAnswersPeriodNote();
    const cached = _dataSource && _dataSource.value;
    if (cached) renderStatsFilters(cached);

    // 2.4.4 + v18 + v19: the cost seam, the per-route price (edited in the Routes table) and the
    // FALLBACK pair. Both are workspace data now: `state.routePricing` wins per route, the fallback
    // covers every route without its own figures, and a route with neither stays [not priced]. The
    // inputs write through on every keystroke (debounced save) and are re-read from state on hydrate,
    // so a figure somebody typed survives a reload — which is exactly what "not saved" used to say it
    // would not.
    installCostSeam();
    refreshCostAssumptions();
    for (const id of ['costPerVehicleKm', 'farePerPassenger']) {
        const input = document.getElementById(id);
        input?.addEventListener('input', () => {
            setCostAssumptions({ [id]: input.value });
        });
    }

    // v19: one selector, one remembered choice per Routes sub-view. A page without the control (the
    // harness, the departures page) simply has no listener; nothing else depends on it.
    document.getElementById('routesSubviewRoute')?.addEventListener('change', (e) => {
        onSubviewRoutePicked(e.target.value);
    });

    // 2.4.6: the day animation. It draws on ONE canvas overlay appended to the map container that
    // already exists; it never creates a second Leaflet instance. A page without the host (the
    // harness) mounts nothing, and a mount failure must not take the shell down with it.
    const animHost = document.getElementById('animationPanelHost');
    if (animHost && window.ufaMap) {
        try { _animationPanel = mountAnimationPanel(animHost, { map: window.ufaMap }); }
        catch (e) { console.warn('[2.4.6] animation panel did not mount:', e); }
    }

    // Paint the shell in its default state. The data tabs stay lazy until opened, so loading the
    // map never pays for a solve nobody asked for.
    applyTab(document, _activeTab);
    for (const tab of Object.keys(SUBVIEWS)) applySubview(document, tab, _subviews[tab]);
    renderSubviewRouteBar();

    // The seam ui.js calls. Kept on window so ui.js needs no import from this module.
    window.refreshTabViews = scheduleRefresh;

    // Console affordances for a one-line check on a real workspace:
    //   getAnswerData().then(d => d.routes[0])
    //   getRoutePricing('Operator 1', '39')      — null means unpriced, never 0
    window.getAnswerData = () => collectAnswerData({ force: true });
    window.activateTab = activateTab;
    window.buildReport = buildReport;
    window.getStatsFilters = getStatsFilters;
    window.setStatsFilters = setStatsFilters;
    window.getRoutePricing = getRoutePricing;
    window.setRoutePricing = setRoutePricing;
    window.routePricingKey = routePricingKey;
    // 2.4.4: the same read-out, on demand, for the console.
    window.getObservedVsPredicted = () => collectAnswerData({ force: false }).then((d) => observedVsPredicted(d));
}
