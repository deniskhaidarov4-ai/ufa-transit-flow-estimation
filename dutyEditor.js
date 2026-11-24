// dutyEditor.js — Duties & shifts: the department's shift rules, and the engine's own plan.
//
// 2.5.0's engine (duties.js) already answers the two questions nothing else in the model answers:
// which VEHICLE works which run of a route, and whether that work can be given to a DRIVER without
// breaking a limit. This module is the visible half — a modal opened from the route-insights panel —
// and it does exactly two things:
//
//   1. RULES. The four minute limits and the relief points become workspace data (schema v17), so the
//      verdict a planner reads is checkable against the numbers the department entered rather than
//      against a constant buried in a file. The block is prefilled with what is in force and always
//      badged UNCALIBRATED: until the department supplies its own figures, every number here is a
//      2.5.0 placeholder, and the screen says so instead of presenting 270/600/30/240 as an agreement.
//
//   2. THE PLAN. Runs → blocks → duties, the breaks, the driving and spread each duty costs, and the
//      engine's verdict with its reasons.
//
// NO SECOND CALCULATION. Every figure on this screen comes from `dutyReport()`: the dashboard does not
// re-implement the chaining, the break placement or the limit check, so the modal and any other reader
// of the engine cannot disagree. The rules box is the only editor here, and it edits the RULES, never
// the plan — a duty the planner would like to see is not a duty the timetable supports.
//
// WHAT THE MODEL REFUSES TO PRETEND:
//   * `vehicles` is the BLOCK COUNT, not the fleet minimum. A one-way run is its own block (the bus
//     disappears at the far end), so this figure is not the number of buses the cycle needs; that
//     question belongs to busKinematics.routeFleet() and is answered there, once. The totals card says
//     this in words, because a planner reading "vehicles: 12" beside a headway would otherwise assume
//     it was a fleet.
//   * A schedule that cannot be covered legally shows the REASON, never an empty table and never a
//     filled-in rota. A route with no service shows that too — this module does not substitute a
//     default timetable to have something to draw.
//   * A driver change may only happen at a stop listed in `reliefStops`, and a relief point can only
//     be a stop the route already marks as an end stop, so the picker offers exactly those.
//
// CANCEL IS FREE. The modal edits a DRAFT (editorShell's copy-then-commit rule): nothing reaches
// `state.dutyRules` until Save, and Save writes the rules and the workspace together.

import { state } from './state.js';
import { openEditor } from './editorShell.js';
import { escapeHtml } from './utils.js';
import { saveWorkspace } from './persistence.js';
import { dutyReport, normalizeRules } from './duties.js';
import { endStopIds } from './stopDwell.js';
import { normalizeDutyRules, routeStopIdsIn } from './workspaceMigrations.js';
import { DEFAULT_PERIODS } from './periods.js';

// The four editable limits. `floor` is the engine's own minimum for that field (duties.js:
// `asMinutes(value, fallback, min)`), copied here ONLY so the editor can refuse a value before it is
// silently replaced by the default. The value that is applied always comes back from the engine's
// `normalizeRules()` and is echoed in `report.rules`, so the two can never tell different stories.
const RULE_FIELDS = [
    { key: 'maxDrivingMin', label: 'Max driving', floor: 1, what: 'driving minutes in one duty (a driver, not a bus)' },
    { key: 'maxSpreadMin', label: 'Max spread', floor: 1, what: 'first departure to last arrival in one duty' },
    { key: 'breakMin', label: 'Break length', floor: 0, what: 'a break is taken in a stand at least this long; 0 = no break rule' },
    { key: 'breakAfterMin', label: 'Break after', floor: 0, what: 'driving allowed before a break is owed' }
];

function clockLabel(minutes) {
    const n = Number(minutes);
    if (!Number.isFinite(n)) return '—';
    const total = ((Math.round(n) % 1440) + 1440) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function stopName(stopId) {
    if (!stopId) return '?';
    return (state.stopDatabase && state.stopDatabase[stopId] && state.stopDatabase[stopId].name) || stopId;
}

function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

function numberValue(value) {
    return Number.isFinite(value) ? String(value) : '';
}

// The window the route-insights panel is showing. The allocation records it on the solve
// (`od.capacityWindow`), so the plan and the capacity table are about the same slice of the day
// instead of the panel quietly answering a different question than the modal.
function periodLabel() {
    const id = state.period || 'daily';
    if (id === 'daily') return null;
    const list = Array.isArray(state.periods) && state.periods.length ? state.periods : DEFAULT_PERIODS;
    const period = list.find(p => p && p.id === id);
    return period ? period.label : null;
}

function windowLabelFor(window) {
    if (!window) return { label: 'the whole service', clock: 'every departure this route runs' };
    const start = Number(window.startMin);
    const length = Number(window.lengthMin);
    const end = start + (Number.isFinite(length) ? length : 0);
    return {
        label: periodLabel() || 'Whole day',
        clock: `${clockLabel(start)}–${clockLabel(end)}`
    };
}

// The window the modal plans for. The route-insights panel PASSES it (its own capacity report already
// names the slice the solver used), so the plan and the capacity table cannot be about different
// slices of the day. Called with nothing — the console entry point — the plan covers the route's whole
// service, which is what duties.buildRuns() does when it is given no window at all. What is NOT done
// here is deriving a window: allocation.js records the one the solve used, and a second derivation in
// this file is exactly how two screens come to disagree.
function normalizeWindowArg(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const startMin = Number(raw.startMin);
    const lengthMin = Number(raw.lengthMin);
    if (!Number.isFinite(startMin) || !Number.isFinite(lengthMin) || !(lengthMin > 0)) return null;
    return { startMin, lengthMin };
}

function routeContext() {
    const opKey = state.activeOperatorName;
    const routeKey = state.activeRouteName;
    const route = (opKey && routeKey && state.operators && state.operators[opKey]
        && state.operators[opKey].routes && state.operators[opKey].routes[routeKey]) || null;
    if (!route) return null;
    return {
        opKey,
        routeKey,
        route,
        // The only stops a driver change may be placed at — duties.js refuses every other one.
        reliefChoices: endStopIds(route),
        window: null,
        windowView: windowLabelFor(null)
    };
}

// The rules in force, as the editor presents them: the engine's defaults when nothing has been
// saved (`state.dutyRules === null`), otherwise the stored block. Relief points are split in two,
// because the picker only ever offers THIS route's end stops: a point chosen on another route must
// not be erased by saving this one.
function draftFromStored(reliefChoices) {
    const applied = normalizeRules(state.dutyRules || {});
    const here = new Set(reliefChoices);
    return {
        values: {
            maxDrivingMin: applied.maxDrivingMin,
            maxSpreadMin: applied.maxSpreadMin,
            breakMin: applied.breakMin,
            breakAfterMin: applied.breakAfterMin
        },
        reliefStops: applied.reliefStops.filter(id => here.has(id)),
        otherReliefStops: applied.reliefStops.filter(id => !here.has(id))
    };
}

// One list of problems, shared by the banner (editorShell's validate) and by Save, so the button
// being enabled and the save succeeding can never disagree.
function ruleProblems(values) {
    const out = [];
    for (const field of RULE_FIELDS) {
        const n = Number(values[field.key]);
        if (!Number.isFinite(n) || n < field.floor) {
            out.push(`${field.label} must be a number of minutes of at least ${field.floor}.`);
        }
    }
    return out;
}

// Rules that would make a limit unreachable. NOT blocking: the engine applies them and reports what
// they cost, and a department is allowed to set a spread limit tighter than its driving limit.
function ruleAdvisories(values) {
    const out = [];
    const driving = Number(values.maxDrivingMin);
    const spread = Number(values.maxSpreadMin);
    const breakAfter = Number(values.breakAfterMin);
    if (Number.isFinite(driving) && Number.isFinite(spread) && spread < driving) {
        out.push('Max spread is below max driving, so the driving limit can never be reached inside one duty.');
    }
    if (Number.isFinite(driving) && Number.isFinite(breakAfter) && breakAfter >= driving) {
        out.push('Break after is not below max driving, so a break will never be owed before the driving limit.');
    }
    return out;
}

// ── Rendering ────────────────────────────────────────────────────
// Everything below is presentation. The plan, the breaks, the violations and the verdict are the
// engine's; nothing here recomputes any of them.

function rulesTableHtml(values) {
    const rows = RULE_FIELDS.map(field => `<tr>
        <td><label for="dutyRule-${field.key}">${escapeHtml(field.label)}</label></td>
        <td><input id="dutyRule-${field.key}" data-field="${field.key}" type="number" min="${field.floor}" step="1"
                   value="${numberValue(values[field.key])}" style="width:92px;"></td>
        <td class="hint small" style="margin:0;background:none;border:none;padding:0;">${escapeHtml(field.what)}</td>
    </tr>`).join('');
    return `<table class="block-table">
        <thead><tr><th>Limit</th><th>Minutes</th><th>What it decides</th></tr></thead>
        <tbody>${rows}</tbody>
    </table>`;
}

function reliefPickerHtml(draft, context) {
    if (!context.reliefChoices.length) {
        return `<div class="hint small" style="margin-top:4px;">
            This route marks <b>no end stops</b>, so it has nowhere a driver change is allowed. The engine will refuse
            to split any duty on it — mark the stop where a bus turns round with 🛑 in the route's stop list first.
        </div>`;
    }
    const rows = context.reliefChoices.map(id => {
        const checked = draft.reliefStops.includes(id) ? ' checked' : '';
        return `<tr>
            <td style="width:28px;"><input type="checkbox" data-field="reliefStop" data-stop-id="${escapeHtml(id)}"
                 id="dutyRelief-${escapeHtml(id)}"${checked}></td>
            <td><label for="dutyRelief-${escapeHtml(id)}">${escapeHtml(stopName(id))}</label>
                <span class="dim" style="font-size:11px;">${escapeHtml(id)}</span></td>
        </tr>`;
    }).join('');
    const others = draft.otherReliefStops.length
        ? `<div class="hint small" style="margin-top:2px;">${plural(draft.otherReliefStops.length, 'relief point', 'relief points')}
             chosen on other routes are kept as they are: this picker only shows this route's end stops.</div>`
        : '';
    return `<table class="block-table">
        <thead><tr><th></th><th>Relief point (this route's end stops)</th></tr></thead>
        <tbody>${rows}</tbody>
    </table>
    <div class="hint small" style="margin-top:2px;">
        A duty boundary — a driver change — may only be placed at a relief point. With none chosen the engine
        <b>refuses</b> to split a duty that breaks a limit, and says so, rather than handing the bus over at a stop
        nobody nominated.
    </div>${others}`;
}

function dutiesTableHtml(report) {
    const limits = report.rules;
    const rows = report.duties.map(duty => {
        const overDriving = duty.drivingMin > limits.maxDrivingMin;
        const overSpread = duty.spreadMin > limits.maxSpreadMin;
        const breakText = duty.breaks.length
            ? duty.breaks.map(b => `${Math.round(b.minutes)} min at ${clockLabel(b.atMinute)} (${stopName(b.afterStopId)})`).join(' · ')
            : (duty.breakOwed ? 'owed — no stand long enough' : '— none owed');
        return `<tr${duty.breakOwed ? ' class="row-warn"' : ''}>
            <td><b>${escapeHtml(duty.id)}</b></td>
            <td>${escapeHtml(duty.block || '—')}</td>
            <td>${escapeHtml(duty.runIds.join(', '))}</td>
            <td>${clockLabel(duty.startMinute)}</td>
            <td>${clockLabel(duty.endMinute)}</td>
            <td${overDriving ? ' style="color:#dc3545;font-weight:700;" title="Over the driving limit"' : ''}>${Math.round(duty.drivingMin)} min</td>
            <td${overSpread ? ' style="color:#dc3545;font-weight:700;" title="Over the spread limit"' : ''}>${Math.round(duty.spreadMin)} min</td>
            <td>${escapeHtml(breakText)}</td>
        </tr>`;
    }).join('');
    return `<table class="block-table">
        <thead><tr>
            <th title="A duty is a DRIVER: the share of one block one person can work">Duty</th>
            <th title="A block is one VEHICLE's work; a duty is a driver's share of it">Block</th>
            <th>Runs</th>
            <th title="Departure from the first stop">From</th>
            <th title="Arrival at the last stop">To</th>
            <th title="Wheels turning, against the driving limit">Driving</th>
            <th title="First departure to last arrival, against the spread limit">Spread</th>
            <th title="Breaks taken in the stands between runs — waiting time the timetable already contains">Break</th>
        </tr></thead>
        <tbody>${rows}</tbody>
    </table>`;
}

function runsTableHtml(report) {
    // Which block and which duty owns each run, read off the engine's own two lists rather than
    // inferred here.
    const owner = new Map();
    for (const block of report.blocks) {
        for (const run of block.runs) owner.set(run.id, { block: block.id, duty: null });
    }
    for (const duty of report.duties) {
        for (const id of duty.runIds) {
            const entry = owner.get(id);
            if (entry) entry.duty = duty.id;
        }
    }
    const rows = report.runs.map(run => {
        const own = owner.get(run.id) || { block: '—', duty: '—' };
        return `<tr>
            <td><b>${escapeHtml(run.id)}</b></td>
            <td>${escapeHtml(stopName(run.startStopId))} → ${escapeHtml(stopName(run.endStopId))}</td>
            <td>${clockLabel(run.startMinute)}</td>
            <td>${clockLabel(run.endMinute)}</td>
            <td>${Math.round(run.driveMinutes)} min</td>
            <td>${escapeHtml(own.block || '—')}</td>
            <td>${escapeHtml(own.duty || '—')}</td>
        </tr>`;
    }).join('');
    return `<table class="block-table">
        <thead><tr>
            <th>Run</th><th>Stop to stop</th><th title="Departure from the first stop">Departs</th>
            <th title="Arrival at the last stop, including the stands it pays for inside the run">Arrives</th>
            <th>Driving</th><th>Block</th><th>Duty</th>
        </tr></thead>
        <tbody>${rows}</tbody>
    </table>`;
}

function verdictHtml(report) {
    if (!report.runs.length) {
        const reason = (report.violations[0] && report.violations[0].reason)
            || report.verdict.reasons[0]
            || 'the engine produced no runs for this route';
        return `<div class="hint small" style="color:#842029;background:#f8d7da;border:1px solid #f5c2c7;border-radius:5px;padding:6px 8px;">
                ⛔ <b>No plan can be built for this route.</b> ${escapeHtml(reason)}
            </div>
            <div class="hint small" style="margin-top:4px;">
                This is a refusal, not an empty timetable: nothing here invents a departure, a turnaround or a
                driver to have something to show. A route with no service is a route with no service.
            </div>`;
    }
    if (report.ok) {
        return `<div class="hint small" style="color:#0f5132;background:#d1e7dd;border:1px solid #badbcc;border-radius:5px;padding:6px 8px;">
                ✅ <b>The engine covers this route inside these rules.</b> ${plural(report.runs.length, 'run', 'runs')} worked by
                ${plural(report.blocks.length, 'block', 'blocks')} and ${plural(report.duties.length, 'duty', 'duties')}, with no violation.
            </div>`;
    }
    const reasons = report.violations.map(v => `<li>${escapeHtml(v.reason)}</li>`).join('');
    return `<div class="hint small" style="color:#842029;background:#f8d7da;border:1px solid #f5c2c7;border-radius:5px;padding:6px 8px;">
            ⚠️ <b>The engine cannot cover this route legally with these rules.</b> The plan below is the work that has to
            be done, with the reasons it breaks a limit:
            <ul style="margin:4px 0 0 16px;padding:0;">${reasons}</ul>
        </div>`;
}

function totalsHtml(report) {
    return `<div class="metrics-grid">
            <div class="metric-card">
                <div class="metric-label">Blocks (buses)</div>
                <div class="metric-value">${report.vehicles}</div>
                <div class="hint small">one block = one vehicle's work in the window</div>
            </div>
            <div class="metric-card">
                <div class="metric-label">Duties (drivers)</div>
                <div class="metric-value">${report.drivers}</div>
                <div class="hint small">one duty = one driver's share of a block</div>
            </div>
            <div class="metric-card">
                <div class="metric-label">Paid hours</div>
                <div class="metric-value">${report.paidHours.toFixed(1)}</div>
                <div class="hint small">${escapeHtml(report.provenance.paid.detail)}</div>
            </div>
            <div class="metric-card">
                <div class="metric-label">Driven hours</div>
                <div class="metric-value">${report.drivenHours.toFixed(1)}</div>
                <div class="hint small">wheels turning, from the route's own travel time</div>
            </div>
        </div>
        <div class="hint small" style="margin-top:2px;">
            <b>Vehicles here is the block count, not the fleet minimum.</b> A run that ends somewhere other than where it
            started cannot hand its bus to anything else, so every one-way run is its own block — this figure is how many
            separate buses this timetable threads through the window, which is a different question from how many buses
            the cycle needs. That second figure belongs to bus kinematics (peak of cycle ÷ headway) and is reported there,
            not here, so there is only ever one fleet count.
        </div>`;
}

function renderDuties(draft, context, extras) {
    extras.report = null;
    extras.error = null;
    try {
        const rules = {
            ...draft.values,
            reliefStops: [...draft.reliefStops, ...draft.otherReliefStops]
        };
        extras.report = dutyReport(context.route, context.route.service, rules, {
            window: context.window,
            dayTypeId: state.activeDayTypeId
        });
    } catch (e) {
        extras.error = (e && e.message) || String(e);
    }

    const uncalibrated = `<span class="pattern-badge warn" title="2.5.0 placeholders: the department has not supplied its own shift limits yet, so no figure on this screen is an agreement.">uncalibrated</span>`;
    const source = state.dutyRules
        ? 'Saved in this workspace. These are the limits the engine applies — they are still <b>uncalibrated</b>: typed by a planner, not agreed with the department.'
        : 'Nothing has been saved into this workspace yet, so these are the <b>engine\'s 2.5.0 defaults</b>, shown as placeholders — the department has not supplied its own shift figures.';
    const advisories = ruleAdvisories(draft.values).map(a =>
        `<div class="hint small">⚠️ ${escapeHtml(a)} <span class="dim">Not blocking — the engine applies it and reports what it costs.</span></div>`).join('');

    const rulesBlock = `<div class="capacity-block" style="margin-bottom:8px;">
        <div class="capacity-head">
            <span class="capacity-title">Shift rules</span>
            ${uncalibrated}
        </div>
        <div class="hint small" style="margin:2px 0 4px;">${source}</div>
        ${rulesTableHtml(draft.values)}
        <div class="metric-label" style="margin-top:8px;">Relief points</div>
        ${reliefPickerHtml(draft, context)}
        ${advisories}
    </div>`;

    if (extras.error) {
        return `${rulesBlock}
        <div class="hint small" style="color:#842029;background:#f8d7da;border:1px solid #f5c2c7;border-radius:5px;padding:6px 8px;">
            ⛔ <b>The engine could not build a plan for this route.</b> ${escapeHtml(extras.error)}
        </div>`;
    }

    const report = extras.report;
    const dayType = state.activeDayTypeId
        ? `<span class="pattern-badge dim" title="The service is resolved for this day type first">${escapeHtml(state.activeDayTypeId)}</span>`
        : '';
    const head = `<div class="capacity-head">
            <span class="capacity-title">Runs → blocks → duties</span>
            <span class="pattern-badge dim" title="Every figure below comes from duties.js's own report">engine</span>
            ${dayType}
        </div>
        <div class="hint small" style="margin:2px 0 6px;">
            Route <b>${escapeHtml(context.routeKey)}</b> · window <b>${escapeHtml(context.windowView.label)}</b>
            ${escapeHtml(context.windowView.clock)}${context.window ? '' : ' (no period is selected)'}
        </div>`;

    const plan = report.runs.length
        ? `${verdictHtml(report)}
           <div class="metric-label" style="margin-top:8px;">Duties (drivers)</div>
           ${dutiesTableHtml(report)}
           <div class="metric-label" style="margin-top:8px;">Runs (${plural(report.runs.length, 'departure', 'departures')})</div>
           ${runsTableHtml(report)}`
        : verdictHtml(report);

    return `${rulesBlock}
    <div class="capacity-block">
        ${head}
        ${plan}
        <div class="metric-label" style="margin-top:10px;">Totals</div>
        ${totalsHtml(report)}
        <div class="hint small" style="margin-top:4px;">
            <b>Provenance.</b> ${escapeHtml(report.provenance.runs.detail)} ·
            turnaround ${escapeHtml(report.provenance.turnaround.detail)} ·
            ${escapeHtml(report.provenance.rules.detail)}.
        </div>
    </div>`;
}

/**
 * Open the Duties & shifts modal for the route the route-insights panel is showing.
 *
 *     openDutyEditor()
 *     openDutyEditor({ window: { startMin: 420, lengthMin: 180 } })   // the panel's own window
 *
 * Returns the editor handle (`{ close, refresh, body, overlay, draft, context, problems, commit,
 * report }`) or null when no route is active. `commit` is the same code the Save button runs, so a
 * check can exercise the write without simulating typing; `report` is the engine's report for the
 * draft as it stands.
 */
export function openDutyEditor(options = {}) {
    const context = routeContext();
    if (!context) {
        alert('Open a route first: duties are planned per route.');
        return null;
    }
    context.window = normalizeWindowArg(options.window);
    context.windowView = windowLabelFor(context.window);

    const stored = draftFromStored(context.reliefChoices);
    const draft = {
        values: { ...stored.values },
        reliefStops: stored.reliefStops.slice(),
        otherReliefStops: stored.otherReliefStops.slice()
    };
    const extras = { report: null, error: null };

    function problems() {
        return ruleProblems(draft.values);
    }

    // Save = commit the draft into `state.dutyRules`, then save the workspace. Normalised through the
    // schema's own normaliser (which delegates to the engine), so a persisted rule is always a rule
    // the engine would apply; relief points chosen on OTHER routes are carried through untouched.
    function commit() {
        const list = problems();
        if (list.length) return list[0];
        state.dutyRules = normalizeDutyRules({
            ...draft.values,
            reliefStops: [...draft.reliefStops, ...draft.otherReliefStops]
        }, routeStopIdsIn(state.operators));
        saveWorkspace();
        return null;
    }

    const ui = openEditor({
        id: 'dutyEditorModal',
        title: '🧑‍✈️ Duties & shifts',
        subtitle: 'The shift limits the engine applies, and the plan they produce. Uncalibrated: these are 2.5.0 placeholders until the department supplies its own figures.',
        width: '980px',
        draft,
        render: () => renderDuties(draft, context, extras),
        validate: () => problems(),
        onSave: () => commit(),
        saveLabel: 'Save shift rules'
    });

    // One delegated handler per event, because refresh() replaces the body's innerHTML and
    // per-element listeners would vanish with it (the editorShell contract).
    const editField = (event) => {
        const field = event.target.dataset ? event.target.dataset.field : null;
        if (!field) return;
        if (field === 'reliefStop') {
            const id = event.target.dataset.stopId;
            if (!id) return;
            const at = draft.reliefStops.indexOf(id);
            if (event.target.checked && at < 0) draft.reliefStops.push(id);
            else if (!event.target.checked && at >= 0) draft.reliefStops.splice(at, 1);
        } else if (Object.prototype.hasOwnProperty.call(draft.values, field)) {
            const raw = event.target.value;
            draft.values[field] = raw === '' ? null : Number(raw);
        } else {
            return;
        }
        ui.refresh();
    };
    ui.body.addEventListener('input', editField);
    ui.body.addEventListener('change', editField);

    return {
        ...ui,
        draft,
        context,
        problems,
        commit,
        get report() { return extras.report; }
    };
}

/**
 * The one mount point: the route-insights panel's affordance for this modal.
 *
 * Cheap on purpose (no engine call): the panel re-renders on every model recalculation, and the plan
 * is built when the planner asks for it, not on every repaint. What it does say is whether the rules
 * in force are the engine's placeholders or figures somebody saved — the one fact that changes what a
 * planner should expect to find inside.
 */
export function dutyMountHtml() {
    const context = routeContext();
    if (!context) return '';
    const rulesLine = state.dutyRules
        ? 'shift rules saved in this workspace'
        : 'shift rules: 2.5.0 defaults';
    const badge = state.dutyRules
        ? '<span class="pattern-badge warn" title="The limits are saved in the workspace, but they are not the department\'s agreed figures yet.">uncalibrated</span>'
        : '<span class="pattern-badge warn" title="The engine\'s 2.5.0 defaults — no shift limits have been saved in this workspace yet.">defaults · uncalibrated</span>';
    return `<div id="capacityDutiesHost" class="hint small" style="margin-top:6px;border-top:1px solid #dee2e6;padding-top:6px;">
        <button class="mini-btn" data-act="open-duties" title="Whichever bus works which run, whether a driver can work it legally, and the shift limits that decide it">🧑‍✈️ Duties &amp; shifts</button>
        <span style="margin-left:6px;">${escapeHtml(rulesLine)}</span>
        ${badge}
        <div class="hint small" style="margin-top:2px;">Blocks are buses, duties are drivers. The vehicle count here is a block count, not the fleet minimum.</div>
    </div>`;
}

// Console access, for a one-line check on a real workspace:
//   window.openDutyEditor()
if (typeof window !== 'undefined') {
    window.openDutyEditor = openDutyEditor;
}
