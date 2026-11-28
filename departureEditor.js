// departureEditor.js — the departure-time table for Routes · Route service (2.4.7, R14).
//
// WHY THIS EXISTS. The timetable was entered as ONE text field of space-separated times
// (scheduleEditor.js). The owner's ruling R14 (2026-02-20): "the departure-time editor must become a
// real editor rather than a text field". A real editor means rows: one cell per departure, add,
// remove, duplicate, sort, arrow keys between cells, and ONE clearly labelled bulk path (paste a
// list) for a planner who already has the times on paper.
//
// WHAT IT DOES NOT DO, deliberately:
//   1. It does not validate. Validity is serviceSchedule.validateService's answer, the same call the
//      frequency editor and the model make. A second validator would be a second opinion about what
//      a valid service is, which is exactly how two screens start disagreeing.
//   2. It does not store anything new. Saving writes the same service object normalizeService()
//      returns into the same route.service wrapper — no schema field, no second list.
//   3. It does not invent a direction list. A route's stop list already contains the way back
//      (owner, 2026-02-19), so one travel direction is one route and one departure list. The legs
//      below are shown so a planner can see where runs start and end, not to hold a second list.
//
// ONE LIST, ONE START POINT. A run begins at the route's FIRST stop. R14 also asked for runs
// startable "from any end-stop or block start point"; the only place the model can record that
// without a new persisted field is the route's own stop order, so choosing another end stop here
// reverses the stop order on save (times unchanged). A block that starts mid-route is the duty
// engine's question (duties.js), not this list's.

import { state } from './state.js';
import { openEditor, resolveEditorHost, editorHostHint } from './editorShell.js';
import { escapeHtml } from './utils.js';
import { saveWorkspace } from './persistence.js';
import { resolveService } from './operatingModel.js';
import { normalizeService, validateService, expandDepartures, expectedWaitMinutes } from './serviceSchedule.js';
import { routeCycleMinutes } from './vehiclePositions.js';
import { timeToMinutes, minutesToTime, DEFAULT_FLAT_WINDOW } from './demandProfiles.js';
import { endStopIds } from './stopDwell.js';
import { openScheduleEditor } from './scheduleEditor.js';

// A guard on what the DOM is asked to build: the model allows 2000 departures per direction, and a
// table of 2000 inputs is not an editor. Above this the pane keeps the paste path and refuses to
// render rows, so the browser cannot be frozen by a workspace that arrived from somewhere else.
const MAX_RENDERED_ROWS = 400;

function routeEntries() {
    const out = [];
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            out.push({ opKey, routeKey, route: routes[routeKey], label: opKey + ' · ' + routeKey });
        }
    }
    return out;
}

function stopName(id) {
    return state.stopDatabase?.[id]?.name || id || '?';
}

// A time cell. Accepts 07:05 (the stored form), 0705 and 705 — the three ways the same departure is
// written on paper. A bare 7 stays unparseable on purpose: 07:00 and 00:07 are both plausible and a
// guess here would move a bus.
function clockToMinutes(text) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return NaN;
    if (t.indexOf(':') >= 0) return timeToMinutes(t);
    const digits = t.split('').filter(ch => ch >= '0' && ch <= '9').join('');
    if (digits.length !== t.length) return NaN;
    if (digits.length === 3) return timeToMinutes(digits.slice(0, 1) + ':' + digits.slice(1));
    if (digits.length === 4) return timeToMinutes(digits.slice(0, 2) + ':' + digits.slice(2));
    return NaN;
}

// The paste path and the cells share one tokenizer, so a pasted list and a typed row cannot differ.
// Exported for the page check: the parser is the part that can be wrong silently.
export function parseCells(texts) {
    const minutes = [];
    const bad = [];
    const list = Array.isArray(texts) ? texts : [];
    list.forEach((raw, index) => {
        const text = String(raw == null ? '' : raw).trim();
        if (!text) return;
        const value = clockToMinutes(text);
        if (!Number.isFinite(value)) { bad.push({ index, text }); return; }
        minutes.push(value);
    });
    return { minutes, bad };
}

function parsePasted(text) {
    const tokens = String(text == null ? '' : text).split(/[^0-9a-zA-Z:]+/).filter(Boolean);
    return parseCells(tokens);
}

// Every end stop of the route, the first-stop one marked. A loop closes on its own terminus, so the
// same id can be both first and last; ids are deduped so it is offered once.
export function runStartPoints(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs.filter(r => r && r.id) : [];
    if (!refs.length) return [];
    const firstId = refs[0].id;
    // The SAME end-stop list the standing-time panel and the relief checklist read
    // (stopDwell.endStopIds), so "the route has two ends" cannot be true in one view and false in
    // the next — the owner's "Relief stops … (0 of 1 end stops chosen)" came from exactly that.
    const ends = endStopIds(route);
    const candidates = ends.length ? [firstId, ...ends] : [firstId, refs[refs.length - 1].id];
    const seen = new Set();
    const out = [];
    for (const id of candidates) {
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name: stopName(id), isRouteStart: id === firstId });
    }
    return out;
}

// Make `stopId` the stop every run starts from, using only the route's own stop order — no new field,
// no new link, no departure moved. Two shapes exist in the workspace and they need opposite surgery:
//
//  * an OPEN path (a1,a2,a3): the bus turns round, so the order is reversed — a3,a2,a1;
//  * a CLOSED loop whose first and last ref are the same stop (Ufa's real routes: 251…290…251): the
//    list is a cycle, so reversing changes nothing. It is re-rooted instead — the chosen stop becomes
//    the head and the closure is rewritten to be that same stop, keeping every stop exactly once and
//    every end-stop mark on the stop that had it. That is what makes the second direction driveable.
//
// Returns true when the order changed.
export function applyRunStart(route, stopId) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs.filter(r => r && r.id) : [];
    if (!stopId || !refs.length) return false;
    if (refs[0].id === stopId) return false;
    const closed = refs.length > 2 && refs[0].id === refs[refs.length - 1].id;
    if (closed) {
        const flagged = new Set(refs.filter(r => r.isEndStop).map(r => r.id));
        const body = refs.slice(0, -1);            // the cycle without its closing copy
        const at = body.findIndex(r => r.id === stopId);
        if (at <= 0) return false;
        const rotated = body.slice(at).concat(body.slice(0, at)).map(r => {
            const copy = { ...r };
            if (flagged.has(r.id)) copy.isEndStop = true;
            else delete copy.isEndStop;
            return copy;
        });
        delete rotated[0].isEndStop;               // the head is where the run starts, not a turnaround
        const closure = { ...refs.find(r => r.id === stopId) };
        closure.isEndStop = true;
        route.stopRefs = rotated.concat([closure]);
        return true;
    }
    const reversed = refs.slice().reverse();
    if (reversed[0].id !== stopId) return false;
    route.stopRefs = reversed;
    return true;
}

// The route's legs (one per direction it drives), for the pane's direction lines only.
//
// It repeats the rule allocation.getValidSegments() uses — a leg ends at a stop marked isEndStop and
// the next leg begins at that same stop — and that repetition is deliberate: importing allocation.js
// here would pull places.js → firebase.js → map.js → leaflet.js into a route-settings pane, so the
// editor would stop being mountable anywhere but the live app. Nothing below decides a NUMBER; the
// departures, the cycle and the capacity all come from their own modules.
export function legsOf(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs.filter(r => r && r.id) : [];
    const legs = [];
    let legStart = null;   // the stop the bus turns around at, and therefore leaves from next
    let current = null;
    for (const ref of refs) {
        if (!current) {
            current = { legIndex: legs.length, startId: legStart || ref.id, endId: ref.id, stops: 1 };
        } else {
            current.endId = ref.id;
            current.stops += 1;
        }
        if (ref.isEndStop) { legs.push(current); legStart = ref.id; current = null; }
    }
    if (current) legs.push(current);
    return legs;
}

function blankService() {
    return normalizeService({
        mode: 'timetable',
        span: DEFAULT_FLAT_WINDOW,
        vehicleId: state.vehicleLibrary?.[0]?.id || null
    });
}

function specFor(entry) {
    const resolved = resolveService(entry.route, state.activeDayTypeId);
    return { spec: normalizeService(resolved.spec || blankService()), source: resolved.source };
}

// The times a route is actually running, whatever mode wrote them. A derived mode (headway or fleet)
// shows what it expands to and stays read-only until the planner converts it, because editing the
// expansion of a headway would silently turn a frequency into a timetable.
function timesOf(spec, route) {
    if (spec.mode === 'timetable') {
        return { list: spec.departures.slice(), derived: false, cycleMinutes: null };
    }
    const cycleMinutes = spec.mode === 'fleet' ? routeCycleMinutes(route) : null;
    const expanded = expandDepartures(spec, { cycleMinutes });
    return { list: expanded.out.slice(), derived: true, cycleMinutes, needsCycle: Boolean(expanded.needsCycle) };
}

function collectProblems(draft) {
    const problems = [];
    for (const entry of draft.routes) {
        const current = draft.routeState[entry.opKey + '||' + entry.routeKey];
        if (!current || !current.edited) continue;
        const parsed = parseCells(current.times);
        if (parsed.bad.length) {
            problems.push(entry.label + ': ' + parsed.bad.length + ' cell(s) are not a time (' +
                parsed.bad.slice(0, 3).map(b => 'row ' + (b.index + 1) + ' "' + b.text + '"').join(', ') + ')');
        }
        const spec = normalizeService({ ...current.spec, mode: 'timetable', departures: parsed.minutes });
        const result = validateService(spec, { cycleMinutes: current.cycleMinutes });
        for (const error of result.errors) problems.push(entry.label + ': ' + error);
    }
    return problems;
}

function summary(times, spec) {
    const parsed = parseCells(times);
    const minutes = parsed.minutes.slice().sort((a, b) => a - b);
    if (!minutes.length) return 'no departures yet';
    let worst = 0;
    for (let i = 1; i < minutes.length; i++) worst = Math.max(worst, minutes[i] - minutes[i - 1]);
    const wait = expectedWaitMinutes(minutes, spec.span);
    return minutes.length + ' departures · first ' + minutesToTime(minutes[0]) +
        ' · last ' + minutesToTime(minutes[minutes.length - 1]) +
        ' · worst gap ' + Math.round(worst) + ' min' +
        (Number.isFinite(wait) ? ' · average wait ' + wait.toFixed(1) + ' min' : '');
}

function renderRows(current) {
    const times = current.times || [];
    if (times.length > MAX_RENDERED_ROWS) {
        return '<div class="hint small">' + times.length + ' departures — too many to edit as rows. Use the paste path below, or edit the frequency above.</div>';
    }
    if (!times.length) {
        return '<div class="hint small" style="padding:8px 0;">No departures. Add a row, or paste a list of times.</div>';
    }
    return times.map((text, index) => {
        return '<tr>' +
            '<td class="hint small" style="width:38px;text-align:right;">' + (index + 1) + '</td>' +
            '<td><input class="dep-time" data-index="' + index + '" data-field="time" value="' + escapeHtml(text) + '"' +
                (current.derived ? ' disabled' : '') +
                ' inputmode="numeric" autocomplete="off" spellcheck="false" aria-label="Departure ' + (index + 1) + '"' +
                ' style="width:88px;text-align:center;font-variant-numeric:tabular-nums;"></td>' +
            '<td style="white-space:nowrap;">' +
                '<button type="button" data-act="insert" data-index="' + index + '" title="Insert a departure below this one">+</button> ' +
                '<button type="button" data-act="duplicate" data-index="' + index + '" title="Duplicate this departure">⧉</button> ' +
                '<button type="button" data-act="remove" data-index="' + index + '" title="Remove this departure">✕</button>' +
            '</td>' +
        '</tr>';
    }).join('');
}

// THE SELECTOR AND THE ACTIVE ROUTE ARE ONE THING (owner, 2026-02-20).
//
// This pane used to hold a private route choice: picking one here changed the table and nothing else,
// and selecting another route anywhere else left the table on the old one. Both halves are the same
// bug — two selections where the app has one. So reading is "the active route wins" (below), and
// writing goes through window.selectRoute — the setter the sidebar, the map popup and the sub-view bar
// already use — so the map and every other view follow this selector instead of ignoring it.
function activeRouteKey(draft) {
    const opKey = state.activeOperatorName;
    const routeKey = state.activeRouteName;
    if (!opKey || !routeKey) return '';
    const key = opKey + '||' + routeKey;
    return draft.routes.some(r => r.opKey === opKey && r.routeKey === routeKey) ? key : '';
}

function selectActiveRoute(key) {
    const parts = String(key || '').split('||');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
    try {
        if (typeof window !== 'undefined' && typeof window.selectRoute === 'function') {
            window.selectRoute(parts[0], parts[1]);
            return true;
        }
    } catch (e) {
        console.error('Selecting the departure route failed:', e);
    }
    return false;
}

function renderDepartures(draft, ui) {
    const key = draft.selectedKey;
    const current = draft.routeState[key];
    const entry = draft.routes.find(r => r.opKey + '||' + r.routeKey === key);
    if (!current || !entry) return '<div class="hint small">Select a route.</div>';
    const legs = legsOf(entry.route);
    const starts = runStartPoints(entry.route);
    const isDerived = current.derived;

    const routeOptions = draft.routes.map(r => {
        const k = r.opKey + '||' + r.routeKey;
        return '<option value="' + escapeHtml(k) + '"' + (k === key ? ' selected' : '') + '>' + escapeHtml(r.label) + '</option>';
    }).join('');

    const legRows = legs.length ? legs.map(leg => {
        return '<div class="hint small">Direction ' + (leg.legIndex + 1) + ': ' +
            escapeHtml(stopName(leg.startId)) + ' → ' + escapeHtml(stopName(leg.endId)) +
            ' <span style="opacity:.7;">(' + leg.stops + ' stops)</span></div>';
    }).join('') : '<div class="hint small">This route has no drivable links yet.</div>';

    // One candidate means there is nothing to choose: a closed loop whose only end stop is its own
    // terminus offers exactly one start point, and a chip that LOOKS clickable but does nothing is the
    // bug the owner reported (2026-02-20: "the Start point button is inactive"). Render it disabled and
    // say why, instead of offering a control that cannot act.
    const singleStart = starts.length < 2;
    // The start point IN FORCE — the planner's pick, else the route's first stop — computed once and
    // used by both the heading and the chips, so "Departures from …" cannot keep naming the route's
    // first stop after the run has been moved to the other end (owner, 2026-02-20: both ends must be
    // usable, and a heading that contradicts the selected chip is the same two-answers bug).
    const activeStart = starts.find(point => point.id === (draft.startStopId || starts[0]?.id)) || starts[0] || null;
    const startChips = starts.map(point => {
        const active = Boolean(activeStart && activeStart.id === point.id);
        const title = singleStart
            ? 'This route has one start point, so every run already starts here'
            : (point.isRouteStart ? 'Runs already start here' : 'Reverses the route stop order on save so runs start here');
        return '<button type="button" data-act="start-point" data-stop="' + escapeHtml(point.id) + '"' +
            (singleStart ? ' disabled aria-disabled="true"' : '') +
            ' class="' + (active ? 'confirm-btn' : 'cancel-btn') + '" style="margin:2px;padding:4px 8px;"' +
            ' title="' + title + '">' +
            escapeHtml(point.name) + (point.isRouteStart ? ' (first stop)' : '') + '</button>';
    }).join('');
    const startNote = singleStart
        ? '<div class="hint small">This route has a single end stop, at ' + escapeHtml(starts[0] ? starts[0].name : '?') +
          ', so there is no other start point to choose. Mark a second stop as an end stop on the route and it becomes selectable here.</div>'
        : '<div class="hint small">A run begins at the route\'s first stop. Choosing another end stop reverses this route\'s stop order when you save, so every run begins there instead — the departure times are not touched. Hand-drawn segment geometry is stored per direction, so a reversed route falls back to its automatic segments until you redraw them.</div>';

    const derivedBanner = isDerived ? (
        '<div class="hint small" style="border-left:3px solid #6c757d;padding:6px 8px;margin:6px 0;">' +
            'These times are DERIVED from the ' + escapeHtml(current.spec.mode) + ' service above' +
            (current.spec.mode === 'fleet' ? ' (' + (current.spec.fleetSize || 0) + ' buses on a ' +
                (current.cycleMinutes ? Math.round(current.cycleMinutes) + '-minute cycle' : 'cycle that cannot be derived') + ')' : '') +
            '. They are read-only: editing the expansion of a frequency would silently turn it into a timetable.' +
            ' <button type="button" data-act="make-timetable" style="margin-top:4px;">Edit these ' + current.times.length + ' times as a timetable</button>' +
        '</div>') : '';

    return `
        <div class="field-row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <label class="field-label" for="departureRouteSelect">Route</label>
            <select id="departureRouteSelect" style="min-width:240px;">${routeOptions}</select>
            <span class="hint small">${escapeHtml(current.spec.mode)} · ${escapeHtml(summary(current.times, current.spec))}</span>
        </div>
        <div class="hint small" style="margin:4px 0 2px;">Departures from <b>${escapeHtml(activeStart ? activeStart.name : '?')}</b></div>
        ${legRows}
        ${derivedBanner}
        <table class="dep-table" style="margin-top:6px;">
            <thead><tr><th style="width:38px;">#</th><th>Departure</th><th style="width:110px;">Row</th></tr></thead>
            <tbody>${renderRows(current)}</tbody>
        </table>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
            <button type="button" data-act="add" ${isDerived ? 'disabled' : ''}>+ Add departure</button>
            <button type="button" data-act="sort" ${isDerived ? 'disabled' : ''}>Sort</button>
            <button type="button" data-act="toggle-paste" ${isDerived ? 'disabled' : ''}>Paste times…</button>
            <button type="button" data-act="clear" ${isDerived ? 'disabled' : ''}>Clear</button>
        </div>
        <div id="departurePasteWrap" style="display:none;margin-top:6px;">
            <div class="hint small">One time per cell, or a list: 07:05, 07:20 07:35 or 0705 0720. Colons are optional in a 3- or 4-digit time.</div>
            <textarea id="departurePaste" rows="3" style="width:100%;font-family:monospace;" placeholder="07:05 07:20 07:35 07:50"></textarea>
            <button type="button" data-act="import">Add these times</button>
        </div>
        <div id="departureStatus" class="hint small" style="margin-top:4px;"></div>
        <div class="field-label" style="margin-top:10px;">Start point</div>
        <div>${startChips}</div>
        ${startNote}`;
}

export function openDepartureEditor(preselect = null, options = {}) {
    let host = options.host || null;
    let onCancel = options.onCancel || null;
    let onSaved = options.onSaved || null;
    if (preselect && typeof preselect === 'object' && !preselect.opKey) {
        ({ host = null, onCancel = null, onSaved = null } = preselect);
        preselect = preselect.preselect || null;
    }
    const routes = routeEntries();
    if (!routes.length) {
        if (!editorHostHint(host, 'There are no routes yet. Draw a route on the map first, then give it a departure list.')) {
            alert('There are no routes yet. Draw a route first.');
        }
        return null;
    }
    const initial = preselect
        ? (routes.find(r => r.opKey === preselect.opKey && r.routeKey === preselect.routeKey) || routes[0])
        : (routes.find(r => r.opKey === state.activeOperatorName && r.routeKey === state.activeRouteName) || routes[0]);

    const draft = { routes, selectedKey: initial.opKey + '||' + initial.routeKey, routeState: {}, startStopId: null };
    for (const entry of routes) {
        const resolved = specFor(entry);
        const times = timesOf(resolved.spec, entry.route);
        draft.routeState[entry.opKey + '||' + entry.routeKey] = {
            spec: resolved.spec,
            source: resolved.source,
            times: times.list.map(m => minutesToTime(m)),
            derived: times.derived,
            needsCycle: Boolean(times.needsCycle),
            cycleMinutes: times.cycleMinutes,
            edited: false
        };
    }
    draft.startStopId = (runStartPoints(initial.route)[0] || {}).id || null;

    const ui = openEditor({
        id: 'departureEditorModal',
        title: '🕑 Departures',
        subtitle: 'One cell per departure. The model checks the timetable; this table only types it.',
        width: '820px',
        host,
        onCancel,
        onSaved,
        draft,
        render: renderDepartures,
        validate: (d) => collectProblems(d),
        onSave: (d) => {
            let written = 0;
            for (const entry of d.routes) {
                const key = entry.opKey + '||' + entry.routeKey;
                const current = d.routeState[key];
                if (!current || !current.edited) continue;
                const parsed = parseCells(current.times);
                const minutes = parsed.minutes.slice().sort((a, b) => a - b);
                const spec = normalizeService({ ...current.spec, mode: 'timetable', departures: minutes });
                delete spec.assumedReturn;
                const existing = entry.route.service && typeof entry.route.service === 'object' && 'base' in entry.route.service
                    ? entry.route.service
                    : null;
                entry.route.service = existing ? { ...existing, base: spec } : { base: spec, byDayType: {} };
                written += 1;
            }
            // The start point is the route's own stop order, not a new field: see applyRunStart.
            const selected = d.routes.find(r => r.opKey + '||' + r.routeKey === d.selectedKey);
            if (selected && d.startStopId) {
                const flipped = applyRunStart(selected.route, d.startStopId);
                if (flipped) written += 1;
            }
            if (!written) return null;
            saveWorkspace();
            if (typeof window !== 'undefined' && typeof window.refreshTabViews === 'function') {
                try { window.refreshTabViews(); } catch (e) { /* the shell debounces and owns this */ }
            }
            return null;
        }
    });

    function current() {
        return draft.routeState[draft.selectedKey];
    }

    function focusCell(index) {
        const cell = ui.body.querySelector('[data-field="time"][data-index="' + index + '"]');
        if (cell) { try { cell.focus({ preventScroll: false }); } catch (e) { cell.focus(); } }
    }

    function redraw(focusIndex = null) {
        ui.refresh();
        if (focusIndex != null) focusCell(focusIndex);
        refreshStatus();
    }

    function refreshStatus() {
        const line = ui.body.querySelector('#departureStatus');
        const cur = current();
        if (!line || !cur) return;
        const parsed = parseCells(cur.times);
        const parts = [summary(cur.times, cur.spec)];
        if (parsed.bad.length) parts.push('⚠️ ' + parsed.bad.length + ' cell(s) are not a time');
        if (cur.needsCycle) parts.push('⚠️ a fleet service needs a cycle before its times exist');
        line.textContent = parts.join(' · ');
    }

    ui.body.addEventListener('change', (event) => {
        const target = event.target;
        if (!target) return;
        if (target.id === 'departureRouteSelect') {
            draft.selectedKey = target.value;
            const selected = draft.routes.find(r => r.opKey + '||' + r.routeKey === draft.selectedKey);
            draft.startStopId = (runStartPoints(selected.route)[0] || {}).id || null;
            // Write the choice into the app's ONE active route, not into a private copy of it.
            selectActiveRoute(target.value);
            redraw();
            return;
        }
        if (target.dataset && target.dataset.field === 'time') {
            const index = Number(target.dataset.index);
            const cur = current();
            if (!cur || !Number.isFinite(index)) return;
            cur.times[index] = target.value;
            cur.edited = true;
            // Normalise the cell in place — no re-render, so the caret stays where it is.
            const minutes = clockToMinutes(target.value);
            if (Number.isFinite(minutes)) target.value = minutesToTime(minutes);
            refreshStatus();
        }
    });

    ui.body.addEventListener('input', (event) => {
        const target = event.target;
        if (!target || !target.dataset || target.dataset.field !== 'time') return;
        const cur = current();
        const index = Number(target.dataset.index);
        if (!cur || !Number.isFinite(index)) return;
        cur.times[index] = target.value;
        cur.edited = true;
        refreshStatus();
    });

    ui.body.addEventListener('keydown', (event) => {
        const target = event.target;
        if (!target || !target.dataset || target.dataset.field !== 'time') return;
        const index = Number(target.dataset.index);
        const cur = current();
        if (!cur) return;
        if (event.key === 'Enter') {
            event.preventDefault();
            cur.times.splice(index + 1, 0, cur.times[index] || '');
            cur.edited = true;
            redraw(index + 1);
            return;
        }
        if (event.key === 'ArrowDown') { event.preventDefault(); focusCell(Math.min(cur.times.length - 1, index + 1)); return; }
        if (event.key === 'ArrowUp') { event.preventDefault(); focusCell(Math.max(0, index - 1)); return; }
    });

    ui.body.addEventListener('click', (event) => {
        const target = event.target.closest('[data-act]');
        if (!target) return;
        const act = target.dataset.act;
        const index = Number(target.dataset.index);
        const cur = current();
        if (!cur) return;

        if (act === 'select-route') return;

        if (act === 'make-timetable') {
            const times = timesOf(cur.spec, (draft.routes.find(r => r.opKey + '||' + r.routeKey === draft.selectedKey) || {}).route);
            cur.spec = normalizeService({ ...cur.spec, mode: 'timetable', departures: times.list });
            cur.times = times.list.map(m => minutesToTime(m));
            cur.derived = false;
            cur.edited = true;
            cur.needsCycle = false;
            redraw();
            return;
        }
        if (act === 'add') {
            const last = cur.times.length ? clockToMinutes(cur.times[cur.times.length - 1]) : NaN;
            const base = Number.isFinite(last) ? last : Number(cur.spec.span?.[0]) || DEFAULT_FLAT_WINDOW[0];
            cur.times.push(minutesToTime(Math.min(24 * 60, base + 10)));
            cur.edited = true;
            redraw(cur.times.length - 1);
            return;
        }
        if (act === 'insert' && Number.isFinite(index)) {
            cur.times.splice(index + 1, 0, cur.times[index] || '');
            cur.edited = true;
            redraw(index + 1);
            return;
        }
        if (act === 'duplicate' && Number.isFinite(index)) {
            cur.times.splice(index + 1, 0, cur.times[index] || '');
            cur.edited = true;
            redraw(index + 1);
            return;
        }
        if (act === 'remove' && Number.isFinite(index)) {
            cur.times.splice(index, 1);
            cur.edited = true;
            redraw(Math.min(index, cur.times.length - 1));
            return;
        }
        if (act === 'sort') {
            const parsed = parseCells(cur.times);
            const kept = parsed.minutes.slice().sort((a, b) => a - b);
            for (const b of parsed.bad) kept.push(cur.times[b.index]);
            cur.times = kept.map(m => (typeof m === 'number' ? minutesToTime(m) : m));
            cur.edited = true;
            redraw();
            return;
        }
        if (act === 'clear') {
            cur.times = [];
            cur.edited = true;
            redraw();
            return;
        }
        if (act === 'toggle-paste') {
            const wrap = ui.body.querySelector('#departurePasteWrap');
            if (wrap) wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
            return;
        }
        if (act === 'import') {
            const area = ui.body.querySelector('#departurePaste');
            const parsed = parsePasted(area ? area.value : '');
            cur.times = parsed.minutes.map(m => minutesToTime(m));
            if (parsed.bad.length) cur.times.push(...parsed.bad.map(b => b.text));
            cur.edited = true;
            redraw(cur.times.length ? 0 : null);
            return;
        }
        if (act === 'start-point') {
            draft.startStopId = target.dataset.stop;
            redraw();
            return;
        }
    });

    // THE APP'S ACTIVE ROUTE MOVED — show that route (owner, 2026-02-20: the selector in this table IS
    // the active route, so it cannot keep describing a route the app has left). Called by tabEditors.js
    // when it notices the active route changed while this view is mounted, not on every render: the
    // route this table was OPENED on is still an explicit argument (preselect), and the per-route
    // drafts are untouched, so unsaved times survive the switch.
    ui.followActiveRoute = () => {
        const key = activeRouteKey(draft);
        if (!key || key === draft.selectedKey) return false;
        draft.selectedKey = key;
        const picked = draft.routes.find(r => r.opKey + '||' + r.routeKey === key);
        draft.startStopId = picked ? ((runStartPoints(picked.route)[0] || {}).id || null) : null;
        redraw();
        return true;
    };

    refreshStatus();
    return ui;
}

// The pane's mount: the service RULES (frequency, span, fleet, dwell) and the departure TABLE, in one
// view, each still its own Save. Two editors because they answer different questions, and neither
// re-implements the other: the rules keep scheduleEditor's validation and the table writes the same
// service object.
export function openServiceView(options = {}) {
    const host = resolveEditorHost(options.host);
    if (!host) return null;
    host.innerHTML = '';
    const rulesHost = document.createElement('div');
    const tableHost = document.createElement('div');
    rulesHost.className = 'service-rules-host';
    tableHost.className = 'service-departures-host';
    host.appendChild(rulesHost);
    host.appendChild(tableHost);
    const remount = () => openServiceView(options);
    const rules = openScheduleEditor(options.preselect || null, { host: rulesHost, onCancel: remount, onSaved: remount });
    const table = openDepartureEditor(options.preselect || null, { host: tableHost, onCancel: remount, onSaved: remount });
    return {
        overlay: host,
        // One view means one answer: both halves must move to the active route together, or the rules
        // panel and the table below it would describe different routes.
        refresh() {
            try { rules?.refresh?.(); } catch (e) { console.error('The service rules did not repaint:', e); }
            try { table?.refresh?.(); } catch (e) { console.error('The departure table did not repaint:', e); }
        },
        followActiveRoute() {
            let moved = false;
            try { moved = Boolean(rules?.followActiveRoute?.()) || moved; } catch (e) { console.error(e); }
            try { moved = Boolean(table?.followActiveRoute?.()) || moved; } catch (e) { console.error(e); }
            return moved;
        },
        close() {
            try { rules?.close?.(); } catch (e) { /* already gone */ }
            try { table?.close?.(); } catch (e) { /* already gone */ }
        }
    };
}
