// scheduleEditor.js — how often each route runs, described three ways.
//
// Simple circulation ("every 8 minutes, 07:00–23:00"), band headways ("every 6 in the
// peaks, 15 in between") and a full timetable all describe the same thing, and all three
// become ONE departure list (serviceSchedule.js). The editor shows the consequences live —
// departures per day, average wait, worst gap — because those numbers, not the entry method,
// are what a planner judges.
//
// Waiting time is COMPUTED from the resulting departures (D9), so an irregular timetable
// that bunches buses reads as worse than a regular headway with the same number of
// departures. That is the whole reason not to store "half the headway".
//
// Nothing here assumes a vehicle's capacity or a passenger count. A route with a frequency
// and a vehicle is not yet a result: unmet demand arrives in 2.4.3.

import { state } from './state.js';
import { normalizeService, serviceStats, validateService, expectedWaitMinutes, MIN_HEADWAY_MIN, expandDepartures } from './serviceSchedule.js';
import { routeFleet } from './busKinematics.js';
import { routeShape, describeRouteShape, drawsReturnLeg, shapeIsInferred, ROUTE_SHAPES, ROUTE_SHAPE_LABELS, ROUTE_SHAPE_NOTES, normalizeRouteShape, stopListCloses } from './routeShape.js';
import { layoverFor, enteredLayover, setLayover, MAX_LAYOVER_MINUTES, DEFAULT_LAYOVER_MINUTES, describeLayover } from './layovers.js';
import { SLOT_MINUTES, timeToMinutes, minutesToTime, DEFAULT_FLAT_WINDOW } from './demandProfiles.js';
import { findVehicle, normalizeTargetLevel, resolveService } from './operatingModel.js';
import { segmentRows, applySegmentTime, routesSharingLink } from './routeProfile.js';
import { openEditor } from './editorShell.js';
import { escapeHtml } from './utils.js';
import { saveWorkspace } from './persistence.js';
import { openBusPreview } from './busPreview.js';

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function routeEntries() {
    const out = [];
    for (const opKey of Object.keys(state.operators || {})) {
        const routes = state.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            out.push({ opKey, routeKey, route: routes[routeKey], label: `${opKey} · ${routeKey}` });
        }
    }
    return out;
}

function parseTimes(text) {
    if (!text) return [];
    return String(text)
        .split(/[\s,;]+/)
        .map(t => t.trim())
        .filter(Boolean)
        .map(t => timeToMinutes(t))
        .filter(n => Number.isFinite(n));
}

function timesToText(list) {
    return (list || []).map(m => minutesToTime(m)).join(' ');
}

function blankService() {
    return normalizeService({
        mode: 'headway',
        headwayMin: 15,
        span: DEFAULT_FLAT_WINDOW,
        vehicleId: state.vehicleLibrary?.[0]?.id || null
    });
}

export function openScheduleEditor(preselect) {
    const routes = routeEntries();
    if (!routes.length) {
        alert('There are no routes yet. Draw a route first, then give it a service.');
        return null;
    }
    const initial = preselect
        ? (routes.find(r => r.opKey === preselect.opKey && r.routeKey === preselect.routeKey) || routes[0])
        : (routes.find(r => r.opKey === state.activeOperatorName && r.routeKey === state.activeRouteName) || routes[0]);

    const draft = { routes, selectedKey: `${initial.opKey}||${initial.routeKey}`, routeState: {} };
    for (const entry of routes) {
        const key = `${entry.opKey}||${entry.routeKey}`;
        const resolved = resolveService(entry.route, state.activeDayTypeId);
        draft.routeState[key] = {
            service: clone(resolved.spec || blankService()),
            targetLevel: normalizeTargetLevel(entry.route.targetLevel),
            layover: enteredLayover(state.layovers[key]),
            shape: routeShape(entry.route),
            returnText: timesToText(resolved.spec ? resolved.spec.departuresReturn : [])
        };
    }

    const ui = openEditor({
        id: 'scheduleEditorModal',
        title: '🕐 Route service',
        subtitle: 'Frequency and span for each route. All three entry methods produce the same timetable.',
        width: '940px',
        draft,
        render: renderSchedule,
        validate: (d) => {
            const problems = [];
            const current = d.routeState[d.selectedKey];
            if (!current) return problems;
            const result = validateService(current.service);
            for (const err of result.errors) problems.push(err);
            if (current.service.vehicleId && !findVehicle(state.vehicleLibrary, current.service.vehicleId)) {
                problems.push('The selected vehicle no longer exists. Add it in the vehicles editor.');
            }
            if (!state.vehicleLibrary || !state.vehicleLibrary.length) {
                problems.push('There are no vehicles yet. Add one in the vehicles editor before saving a service.');
            }
            return problems;
        },
        onSave: (d) => {
            for (const entry of d.routes) {
                const key = `${entry.opKey}||${entry.routeKey}`;
                const draftEntry = d.routeState[key];
                if (!draftEntry) continue;
                const route = entry.route;
                const existing = route.service && typeof route.service === 'object' && 'base' in route.service
                    ? route.service
                    : null;
                const spec = normalizeService(draftEntry.service);
                if (draftEntry.returnText && draftEntry.returnText.trim()) {
                    spec.departuresReturn = parseTimes(draftEntry.returnText);
                    spec.assumedReturn = spec.departuresReturn.length === 0;
                } else {
                    spec.departuresReturn = [];
                }
                route.service = existing
                    ? { ...existing, base: spec }
                    : { base: spec, byDayType: {} };
                if (draftEntry.targetLevel == null) delete route.targetLevel;
                else route.targetLevel = draftEntry.targetLevel;
                // Turnaround is part of the route's operating character, so it is saved with the
                // service. Only written when the planner actually set a figure; an unset layover
                // leaves no key behind rather than a zero that looks like a decision.
                // The shape decides whether a return leg is drawn and counted at all, so it is
                // saved with the service rather than inferred on every screen.
                const shape = normalizeRouteShape(draftEntry.shape);
                if (shape) route.shape = shape;
                else delete route.shape;
                if (draftEntry.layover) {
                    state.layovers = setLayover(state.layovers, key, draftEntry.layover.start, 'start');
                    state.layovers = setLayover(state.layovers, key, draftEntry.layover.end, 'end');
                }
            }
            saveWorkspace();
            return null;
        }
    });

    ui.body.addEventListener('click', (event) => {
        const target = event.target.closest('[data-act]');
        if (!target) return;
        const act = target.dataset.act;
        const current = draft.routeState[draft.selectedKey];

        if (act === 'select-route') {
            draft.selectedKey = target.dataset.key;
            ui.refresh();
        } else if (act === 'set-mode') {
            current.service.mode = target.dataset.mode;
            // Switching modes must not destroy what the planner already typed in the other
            // mode: the timetable text lives in its own field and is only normalised on save.
            ui.refresh();
        } else if (act === 'add-band') {
            const bands = current.service.headwayBands || [];
            const start = bands.length ? bands[bands.length - 1].to : DEFAULT_FLAT_WINDOW[0];
            bands.push({ from: start, to: Math.min(1440, start + 120), headwayMin: 10 });
            current.service.headwayBands = bands;
            ui.refresh();
        } else if (act === 'remove-band') {
            current.service.headwayBands.splice(Number(target.dataset.index), 1);
            ui.refresh();
        } else if (act === 'clear-bands') {
            current.service.headwayBands = [];
            ui.refresh();
        } else if (act === 'preview') {
            const entry = draft.routes.find(r => `${r.opKey}||${r.routeKey}` === draft.selectedKey);
            openBusPreview({ opKey: entry.opKey, routeKey: entry.routeKey, service: clone(current.service) });
        } else if (act === 'same-layover') {
            const value = current.layover.start == null ? DEFAULT_LAYOVER_MINUTES : current.layover.start;
            current.layover = { start: value, end: value };
            ui.refresh();
        } else if (act === 'clear-layover') {
            current.layover = { start: null, end: null };
            ui.refresh();
        } else if (act === 'reset-segment') {
            const entry = draft.routes.find(r => `${r.opKey}||${r.routeKey}` === draft.selectedKey);
            applySegmentTime(entry.route, target.dataset.from, target.dataset.to, null);
            ui.refresh();
        }
    });

    ui.body.addEventListener('change', (event) => {
        const field = event.target.dataset.field;
        if (!field) return;
        const current = draft.routeState[draft.selectedKey];
        const svc = current.service;

        if (field === 'vehicle') {
            svc.vehicleId = event.target.value || null;
        } else if (field === 'target-level') {
            current.targetLevel = normalizeTargetLevel(event.target.value);
        } else if (field === 'span-from' || field === 'span-to') {
            const minutes = timeToMinutes(event.target.value);
            if (!Number.isFinite(minutes)) return;
            svc.span = field === 'span-from' ? [minutes, svc.span[1]] : [svc.span[0], minutes];
        } else if (field === 'headway') {
            svc.headwayMin = Math.max(MIN_HEADWAY_MIN, Number(event.target.value) || MIN_HEADWAY_MIN);
        } else if (field === 'band') {
            const band = svc.headwayBands[Number(event.target.dataset.index)];
            if (!band) return;
            const prop = event.target.dataset.prop;
            if (prop === 'headwayMin') band.headwayMin = Math.max(MIN_HEADWAY_MIN, Number(event.target.value) || MIN_HEADWAY_MIN);
            else {
                const minutes = timeToMinutes(event.target.value);
                if (Number.isFinite(minutes)) band[prop] = minutes;
            }
        } else if (field === 'route-shape') {
            current.shape = normalizeRouteShape(event.target.value) || 'oneway';
        } else if (field === 'layover-start' || field === 'layover-end') {
            const at = field === 'layover-start' ? 'start' : 'end';
            const raw = String(event.target.value == null ? '' : event.target.value).trim();
            // Blank means "use the department default", which is NOT the same as an entered 0.
            const n = raw === ''
                ? null
                : Math.max(0, Math.min(MAX_LAYOVER_MINUTES, Math.round(Number(raw) || 0)));
            current.layover = { ...current.layover, [at]: n };
        } else if (field === 'timetable') {
            svc.departures = parseTimes(event.target.value);
        } else if (field === 'timetable-return') {
            current.returnText = event.target.value;
        } else if (field === 'segment-time') {
            // Written straight into state.segmentTimes, which is shared by every route over this
            // link — that is the cross-route propagation the owner asked for. It is not part of
            // this dialog's draft, because it is not per-route data.
            const entry = draft.routes.find(r => `${r.opKey}||${r.routeKey}` === draft.selectedKey);
            applySegmentTime(entry.route, event.target.dataset.from, event.target.dataset.to, event.target.value);
            ui.refresh();
        }
        ui.refresh();
    });

    return ui;
}

function renderSchedule(draft) {
    const entry = draft.routes.find(r => `${r.opKey}||${r.routeKey}` === draft.selectedKey);
    const current = draft.routeState[draft.selectedKey];
    const svc = current.service;
    const stats = serviceStats(svc);
    const vehicles = state.vehicleLibrary || [];

    // Travel time per link, from routeProfile so the editor and the preview cannot disagree.
    const { profile, rows: segmentRowsData } = segmentRows(entry.route);
    // Buses needed for this frequency, counted over BOTH directions: the return runs need their
    // own vehicles at the same time. Layover is 0 here because the department has not given a
    // recovery time; the preview lets it be set.
    const expanded = expandDepartures(svc);
    const shapeInfo = describeRouteShape({ ...entry.route, shape: current.shape });
    const hasReturnLeg = drawsReturnLeg({ shape: current.shape });
    const fleet = routeFleet(expanded.out, hasReturnLeg ? expanded.ret : [], profile.path, profile.speedKmH,
        layoverFor({ [draft.selectedKey]: current.layover }, draft.selectedKey));
    const layoverNote = describeLayover({ [draft.selectedKey]: current.layover }, draft.selectedKey);
    const travelMinutes = profile.path.totalMinutes;
    const linkCount = profile.links.length;
    const sharing = profile.links.map(l => routesSharingLink(l.fromStopId, l.toStopId, draft.selectedKey));
    const sharedLinks = sharing.filter(list => list.length).length;

    const routeList = draft.routes.map(r => {
        const key = `${r.opKey}||${r.routeKey}`;
        const described = draft.routeState[key] && draft.routeState[key].service ? ' •' : '';
        return `<button class="pattern-row ${key === draft.selectedKey ? 'active' : ''}" data-act="select-route" data-key="${escapeHtml(key)}">
            <span class="pattern-name">${escapeHtml(r.routeKey)}${described}</span>
            <span class="pattern-badge dim">${escapeHtml(r.opKey)}</span>
        </button>`;
    }).join('');

    const vehicleOptions = vehicles.length
        ? vehicles.map(v => `<option value="${escapeHtml(v.id)}" ${v.id === svc.vehicleId ? 'selected' : ''}>${escapeHtml(v.name)} — ${v.seated}+${v.capacity - v.seated} seats</option>`).join('')
        : `<option value="">— no vehicles yet —</option>`;

    const bandRows = (svc.headwayBands || []).map((b, i) => `
        <tr>
            <td><input type="time" step="900" value="${minutesToTime(b.from)}" data-field="band" data-index="${i}" data-prop="from"></td>
            <td><input type="time" step="900" value="${minutesToTime(b.to)}" data-field="band" data-index="${i}" data-prop="to"></td>
            <td><input type="number" min="${MIN_HEADWAY_MIN}" step="1" value="${b.headwayMin}" data-field="band" data-index="${i}" data-prop="headwayMin"> min</td>
            <td><button class="mini-btn danger" data-act="remove-band" data-index="${i}">✕</button></td>
        </tr>`).join('');

    const wait = stats.expectedWaitOut;
    const departurePreview = (svc.mode === 'timetable' ? svc.departures : [])
        .slice(0, 12).map(m => minutesToTime(m)).join(', ');

    const segmentTableRows = segmentRowsData.map(row => `
        <tr class="${row.isManual ? 'row-manual' : ''}">
            <td>${escapeHtml(row.fromName)} → ${escapeHtml(row.toName)}${row.straight ? ' <span class="dim">(straight)</span>' : ''}</td>
            <td>${row.km.toFixed(2)} km</td>
            <td class="dim">${row.derivedMinutes} min</td>
            <td>
                <input type="number" min="1" max="240" step="1" style="width:76px;"
                       value="${row.manualMinutes == null ? '' : row.manualMinutes}"
                       placeholder="${row.derivedMinutes}"
                       data-field="segment-time" data-from="${escapeHtml(row.fromStopId)}" data-to="${escapeHtml(row.toStopId)}"
                       title="Leave empty to derive from length ÷ speed">
            </td>
            <td>${row.isManual ? '<button class="mini-btn danger" data-act="reset-segment" data-from="' + escapeHtml(row.fromStopId) + '" data-to="' + escapeHtml(row.toStopId) + '" title="Back to length ÷ speed">↔</button>' : ''}</td>
            <td class="hint small">${sharing[row.index].length ? 'also on ' + escapeHtml(sharing[row.index].join(', ')) : ''}</td>
        </tr>`).join('');

    return `
    <div class="editor-cols">
        <aside class="editor-col-left">
            <div class="editor-col-title">Routes</div>
            <div class="pattern-list">${routeList}</div>
        </aside>

        <section class="editor-col-right">
            <div class="editor-col-title">${escapeHtml(entry.routeKey)} — <span class="dim">${escapeHtml(entry.opKey)}</span></div>

            <div class="editor-btn-row">
                <label class="field-label">Route shape</label>
                <select data-field="route-shape" style="flex:1;">
                    ${ROUTE_SHAPES.map(value => `<option value="${value}" ${current.shape === value ? 'selected' : ''}>${escapeHtml(ROUTE_SHAPE_LABELS[value])}</option>`).join('')}
                </select>
            </div>
            <div class="hint small">
                ${escapeHtml(ROUTE_SHAPE_NOTES[current.shape])}
                ${shapeIsInferred({ ...entry.route, shape: undefined }) && current.shape === routeShape(entry.route)
                    ? '<span class="dim">(worked out from the stops: this route ends where it starts.)</span>' : ''}
                ${shapeInfo.problem ? `<b class="bad">${escapeHtml(shapeInfo.problem)}</b>` : ''}
            </div>

            <div class="tab-strip">
                <button class="dir-tab ${svc.mode === 'headway' ? 'active' : ''}" data-act="set-mode" data-mode="headway">🔄 Simple circulation / headway</button>
                <button class="dir-tab ${svc.mode === 'timetable' ? 'active' : ''}" data-act="set-mode" data-mode="timetable">📋 Full timetable</button>
            </div>

            <div class="editor-btn-row" style="margin-top:8px;">
                <label class="field-label">Vehicle</label>
                <select data-field="vehicle" style="flex:2;">${vehicleOptions}</select>
                <label class="field-label">Target level</label>
                <select data-field="target-level" style="flex:1;">
                    <option value="" ${current.targetLevel == null ? 'selected' : ''}>— not set —</option>
                    ${[1, 2, 3, 4, 5].map(l => `<option value="${l}" ${current.targetLevel === l ? 'selected' : ''}>level ${l}</option>`).join('')}
                </select>
            </div>

            <div class="editor-btn-row">
                <label class="field-label">Service from</label>
                <input type="time" step="900" value="${minutesToTime(svc.span[0])}" data-field="span-from">
                <label class="field-label">to</label>
                <input type="time" step="900" value="${minutesToTime(svc.span[1])}" data-field="span-to">
            </div>

            <div class="editor-btn-row">
                <label class="field-label">Turnaround at each end</label>
                <input type="number" min="0" max="${MAX_LAYOVER_MINUTES}" step="1" style="width:70px;"
                       value="${current.layover.start == null ? '' : current.layover.start}" placeholder="${DEFAULT_LAYOVER_MINUTES}" data-field="layover-start"
                       title="Recovery time at the first stop before the bus returns"> min out,
                <input type="number" min="0" max="${MAX_LAYOVER_MINUTES}" step="1" style="width:70px;"
                       value="${current.layover.end == null ? '' : current.layover.end}" placeholder="${DEFAULT_LAYOVER_MINUTES}" data-field="layover-end"
                       title="Recovery time at the far terminus"> min back
                <button class="mini-btn" data-act="same-layover" title="Use the outbound figure at both ends">= both</button>
                <button class="mini-btn" data-act="clear-layover" title="Back to the ${DEFAULT_LAYOVER_MINUTES} minute default">reset</button>
            </div>
            <div class="hint small">
                Time a bus stands at a terminus before working the other way — how it is spent does not matter.
                It lengthens the cycle, so it raises the fleet a frequency needs. Blank means the department
                default of ${DEFAULT_LAYOVER_MINUTES} min per end; this route is using
                <b>${layoverNote.label}</b>${layoverNote.isDefault ? ' <span class="dim">(default, not entered for this route)</span>' : ''}. 
            </div>

            ${svc.mode === 'headway' ? `
                <div class="editor-btn-row">
                    <label class="field-label">Every</label>
                    <input type="number" min="${MIN_HEADWAY_MIN}" step="1" value="${svc.headwayMin}" data-field="headway" style="width:80px;">
                    <span>minutes, all day</span>
                </div>
                <div class="editor-col-title" style="margin-top:10px;">Different frequency by time band</div>
                ${(svc.headwayBands || []).length ? `
                <table class="block-table">
                    <thead><tr><th>From</th><th>To</th><th>Every</th><th></th></tr></thead>
                    <tbody>${bandRows}</tbody>
                </table>` : '<div class="hint small">No bands: the single headway above applies across the whole span.</div>'}
                <div class="editor-btn-row">
                    <button class="mini-btn" data-act="add-band">＋ Add band</button>
                    ${(svc.headwayBands || []).length ? '<button class="mini-btn danger" data-act="clear-bands">Clear bands</button>' : ''}
                </div>
            ` : `
                <div class="editor-col-title" style="margin-top:10px;">Departure times from the first stop (outgoing)</div>
                <textarea data-field="timetable" rows="3" style="width:100%;font-family:monospace;"
                          placeholder="07:00 07:15 07:30 07:45">${escapeHtml(timesToText(svc.departures))}</textarea>
                ${hasReturnLeg ? `
                    <div class="editor-col-title" style="margin-top:10px;">Departure times from the far terminus (coming back) — leave blank to use the same times</div>
                    <textarea data-field="timetable-return" rows="3" style="width:100%;font-family:monospace;"
                              placeholder="leave blank to use the same times back">${escapeHtml(current.returnText || '')}</textarea>
                ` : `
                    <div class="hint small" style="margin-top:10px;">
                        This route has no return leg, so there are no return times to enter. Change the route shape
                        above if the vehicle really does come back along the same road.
                    </div>
                `}
                ${departurePreview ? `<div class="hint small">First departures: ${escapeHtml(departurePreview)} …</div>` : ''}
            `}

            <div class="editor-col-title" style="margin-top:12px;">Time per segment</div>
            <div class="hint small">
                Every link starts at length ÷ speed. Type a time where the road is slow or fast; leave it blank to keep the default.
                A time typed here belongs to the link, so <b>every other route over the same two stops uses it too</b>.
                ${travelMinutes == null ? '' : `This route takes <b>${travelMinutes.toFixed(0)} min</b> end to end from the links below.`}
                ${profile.manual.manual ? `<b>${profile.manual.manual} of ${linkCount}</b> links have times you set.` : ''}
                ${sharedLinks ? `<span class="dim">${sharedLinks} link(s) are also used by other routes.</span>` : ''}
            </div>
            <table class="block-table">
                <thead><tr><th>Segment</th><th>Length</th><th>From speed</th><th>Your time (min)</th><th></th><th>Shared with</th></tr></thead>
                <tbody>${segmentTableRows || '<tr><td colspan="6" class="hint">This route has no segments yet.</td></tr>'}</tbody>
            </table>

            <div class="stat-strip">
                <div class="stat"><span>Departures</span><strong>${stats.departures}</strong></div>
                <div class="stat"><span>One-way trip</span><strong>${travelMinutes == null ? '—' : travelMinutes.toFixed(0) + ' min'}</strong></div>
                <div class="stat"><span>Average wait</span><strong>${wait == null ? '—' : wait.toFixed(1) + ' min'}</strong></div>
                <div class="stat"><span>Worst gap</span><strong>${stats.maxGap == null ? '—' : stats.maxGap + ' min'}</strong></div>
                <div class="stat"><span>Span</span><strong>${stats.spanHours.toFixed(1)} h</strong></div>
                <div class="stat" title="Minimum fleet for both directions, including turnaround"><span>Buses needed</span><strong>${fleet.vehicles || '—'}</strong></div>
                <div class="stat"><span>Full cycle</span><strong>${fleet.cycleMinutes == null ? '—' : fleet.cycleMinutes.toFixed(0) + ' min'}</strong></div>
            </div>
            <div class="hint small">
                Buses needed counts the runs this route actually has — ${hasReturnLeg ? 'out <b>and</b> back' : '<b>one direction only</b>, because this route has no return leg'} — ${fleet.runs} runs of ${fleet.tripMinutes == null ? '—' : fleet.tripMinutes.toFixed(0) + ' min'} each need
                ${fleet.vehicles} vehicles, because a bus that has gone out must come back. A full cycle is
                ${fleet.cycleMinutes == null ? '—' : fleet.cycleMinutes.toFixed(0) + ' min'} (out, turn around, back, turn around).
                That is the minimum — a real fleet also needs spares and maintenance, which this does not count.
                ${hasReturnLeg ? '' : 'How the vehicles get back to the first stop at all (a different route, or running empty) is not modelled, so this counts only the vehicles actually running the service.'}
            </div>
            <div class="hint small">
                Average wait is computed from the departures themselves: for perfectly regular service it is half the
                headway, and it gets worse when buses bunch. ${stats.assumedReturn ? 'Incoming times are assumed to mirror outgoing.' : ''}
            </div>

            <div class="editor-btn-row" style="margin-top:10px;">
                <button class="mini-btn" data-act="preview">🚌 Preview vehicle movement</button>
            </div>
            <div class="hint small">
                The preview shows where vehicles physically are, from this schedule. It does not estimate passengers:
                boardings and unmet demand are derived from demand, not from the timetable.
            </div>
        </section>
    </div>`;
}
