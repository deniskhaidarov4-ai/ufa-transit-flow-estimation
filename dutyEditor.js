// dutyEditor.js — Duties & shifts: the department's shift rules, and the engine's own plan.
//
// 2.5.0's engine (duties.js) already answers the two questions nothing else in the model answers:
// which VEHICLE works which run of a route, and whether that work can be given to a DRIVER without
// breaking a limit. This module is the visible half — a modal opened from the route-insights panel —
// and it does exactly two things:
//
//   1. RULES. The minute limits and the relief points become workspace data (schema v17/v18), so the
//      verdict a planner reads is checkable against the numbers the department entered rather than
//      against a constant buried in a file. The block is prefilled with what is in force and always
//      badged UNCALIBRATED: until the department supplies its own figures, every number here is a
//      2.5.0 placeholder, and the screen says so instead of presenting 270/600/30/240 as an agreement.
//      Two rules are legal when nobody has typed them (max gap: no rule; relief stand: 10 minutes),
//      and both say so where they are printed, because a default that reads as a measurement is the
//      same failure as an uncalibrated figure that reads as an agreement.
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
//   * A driver change may only happen at a stop listed in `reliefStops`, and every stop of the route
//     can be nominated — the picker is a foldable checklist of them (R12). A handover placed between
//     two stops of a run SPLITS THE DRIVER'S DUTY, never the timetable: the bus keeps its own clock
//     and the driver's day grows by the relief stand the change needs.
//   * Typing in a minute field must not destroy the field (R13). The live numbers are re-rendered
//     into their own nodes — verdict, tables, totals — while the input the planner is typing in is
//     left exactly where it is, caret and selection intact. A full re-render (which replaces the
//     input) happens only when the view is mounted or saved.

// R11 is the reason the table has TWO driving-side figures, and they belong to different clocks. The
// "Between stands" column is the longest stretch of driving before the bus stood: any stand ends it,
// so it is really a per-run figure, and the max-driving limit bounds it. The break-after rule is the
// clock a short stand CANNOT reset, and it is what forces a break of `breakMin` — see the note text,
// which names the limit it used so the two are never confused on screen.
//
// CANCEL IS FREE. The modal edits a DRAFT (editorShell's copy-then-commit rule): nothing reaches
// `state.dutyRules` until Save, and Save writes the rules and the workspace together.

import { state } from './state.js';
import { openEditor, resolveEditorHost, editorHostHint } from './editorShell.js';
import { escapeHtml } from './utils.js';
import { saveWorkspace } from './persistence.js';
import { dutyReport, normalizeRules, DEFAULT_RELIEF_STAND_MIN } from './duties.js';
import { normalizeDutyRules, routeStopIdsIn } from './workspaceMigrations.js';
import { DEFAULT_PERIODS } from './periods.js';

// The editable limits. `floor` is the engine's own minimum for that field (duties.js:
// `asMinutes(value, fallback, min)` / `optionalMinutes(value, min)`), copied here ONLY so the editor
// can refuse a value before it is silently replaced by the default. The value that is applied always
// comes back from the engine's `normalizeRules()` and is echoed in `report.rules`, so the two can
// never tell different stories.
//
// `optional: true` means BLANK IS A LEGAL SETTING: maxGapMin unset means "no gap rule was typed" and
// reliefStandMin unset means the engine's 10-minute placeholder. Neither may be presented as a pass.
const RULE_FIELDS = [
    { key: 'maxBlockMin', label: 'Max block', floor: 1, what: 'the longest stint of work one driver takes at a stretch; the bus starts a new block past it (180 is the owner\'s figure)' },
    { key: 'maxDutyMin', label: 'Max duty', floor: 1, what: 'the SUM of blocks in one shift — a split shift is two blocks, and their total is what this bounds' },
    { key: 'breakMin', label: 'Break length', floor: 0, what: 'a stand must be at least this long to be a real break and reset the break-after clock; 0 = no break rule' },
    { key: 'breakAfterMin', label: 'Break after', floor: 0, what: 'driving allowed since the last real break — dormant while the block limit is the shorter clock; 0 = no break rule' },
    { key: 'maxGapMin', label: 'Max gap', floor: 0, optional: true, placeholder: 'no rule',
        what: 'the SPLIT: longest idle gap that may sit between the two blocks of one duty; blank = no split has been declared' },
    { key: 'reliefStandMin', label: 'Relief stand', floor: 0, optional: true, placeholder: `${DEFAULT_RELIEF_STAND_MIN} (default)`,
        what: `the stand a driver change needs; blank = the engine's ${DEFAULT_RELIEF_STAND_MIN}-min default (a placeholder, not a measurement)` }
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

// Every stop of the route, in travel order and once each — the checklist a driver change may be
// placed on. R12: a block may start or finish at ANY stop, not only at the terminal, so this is the
// route's whole stop list; `isEndStop` is kept only so the checklist can mark the ⁇ stops, which
// are where standing time already exists and a change therefore costs nothing.
function routeStopChoices(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    const seen = new Map();
    for (const ref of refs) {
        if (!ref || !ref.id || seen.has(ref.id)) continue;
        seen.set(ref.id, { id: ref.id, isEndStop: Boolean(ref.isEndStop) });
    }
    return [...seen.values()];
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
        reliefChoices: routeStopChoices(route),
        window: null,
        windowView: windowLabelFor(null)
    };
}

// The rules in force, as the editor presents them: the engine's defaults when nothing has been
// saved (`state.dutyRules === null`), otherwise the stored block. Relief points are split in two,
// because the checklist lists THIS route's stops only (every one of them — R12, not just the
// terminals): a point chosen on another route must not be erased by saving this one.
function draftFromStored(reliefChoices) {
    const applied = normalizeRules(state.dutyRules || {});
    const here = new Set(reliefChoices.map(choice => choice.id));
    return {
        values: {
            maxBlockMin: applied.maxBlockMin,
            maxDutyMin: applied.maxDutyMin,
            breakMin: applied.breakMin,
            breakAfterMin: applied.breakAfterMin,
            // null, not 0. Nothing typed is a different statement from a rule of zero, and the
            // engine's own normaliser keeps the difference.
            maxGapMin: applied.maxGapMin,
            reliefStandMin: applied.reliefStandMin
        },
        reliefStops: applied.reliefStops.filter(id => here.has(id)),
        otherReliefStops: applied.reliefStops.filter(id => !here.has(id)),
        blockStops: applied.blockStops.filter(id => here.has(id)),
        otherBlockStops: applied.blockStops.filter(id => !here.has(id))
    };
}

// One list of problems, shared by the banner (editorShell's validate) and by Save, so the button
// being enabled and the save succeeding can never disagree.
function ruleProblems(values) {
    const out = [];
    for (const field of RULE_FIELDS) {
        const raw = values[field.key];
        // A blank optional field is a setting, not a mistake: "no rule typed" is legal for max gap
        // and "use the default" is legal for the relief stand.
        if (field.optional && (raw === null || raw === undefined || raw === '')) continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < field.floor) {
            out.push(`${field.label} must be a number of minutes of at least ${field.floor}.`);
        }
    }
    return out;
}

// Rules that would make a limit unreachable. NOT blocking: the engine applies them and reports what
// they cost, and a department is allowed to set a spread limit tighter than its driving limit.
// `applied: false` is for a blank limit: the engine did NOT check it, and saying "the engine applies
// it" over an unset rule would turn an absence into a pass.
function ruleAdvisories(values) {
    const out = [];
    const gap = values.maxGapMin;
    if (gap === null || gap === undefined || gap === '') {
        out.push({
            text: 'No maximum-gap rule is typed, so a shift whose runs sit far apart is not refused for a long idle gap — an unset limit, not a passed one.',
            applied: false
        });
    }
    const block = Number(values.maxBlockMin);
    const duty = Number(values.maxDutyMin);
    const breakAfter = Number(values.breakAfterMin);
    if (Number.isFinite(block) && Number.isFinite(duty) && duty < block) {
        out.push({ text: 'Max duty is below max block, so a single stint could not fit in any shift — one of the two numbers is wrong.', applied: true });
    }
    if (Number.isFinite(duty) && Number.isFinite(block) && duty >= block * 3) {
        out.push({ text: 'Max duty allows three or more full blocks, but a duty may only ever hold two (the split rule) — the ceiling will not be reached.', applied: true });
    }
    // The two limits are independent clocks, so "break after is above max driving" is not a
    // contradiction and is not reported as one: a break-after clock accumulates across runs, and can
    // come due long after every individual stretch was legal. Zero really does mean "no break rule",
    // and saying so is the same honesty as the max-gap line above.
    if (Number.isFinite(breakAfter) && breakAfter <= 0) {
        out.push({
            text: 'Break after is 0, so no break is ever owed and the engine will not force one — an unset limit, not a passed one.',
            applied: false
        });
    }
    return out;
}

// ── Rendering ────────────────────────────────────────────────────
// Everything below is presentation. The plan, the breaks, the violations and the verdict are the
// engine's; nothing here recomputes any of them.

function rulesTableHtml(values) {
    const rows = RULE_FIELDS.map(field => {
        const raw = values[field.key];
        const blank = raw === null || raw === undefined || raw === '';
        // An empty optional field is a STATEMENT ("no rule typed", "use the default"), so it keeps
        // its placeholder visible instead of being filled in with a number nobody entered.
        const shown = blank ? '' : numberValue(raw);
        const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : '';
        const optional = field.optional ? ' <span class="dim" style="font-size:11px;">(blank is a setting)</span>' : '';
        // Two columns, explanation underneath: in the Routes pane the editor is ~285 px wide, and a
        // third column of prose there either wraps to a ribbon or forces a sideways scroll.
        return `<tr>
        <td><label for="dutyRule-${field.key}">${escapeHtml(field.label)}</label>${optional}</td>
        <td><input id="dutyRule-${field.key}" data-field="${field.key}" type="number" min="${field.floor}" step="1"
                   value="${shown}"${placeholder} style="width:104px;"></td>
    </tr>
    <tr><td colspan="2" class="hint small" style="margin:0;background:none;border:none;padding:0 0 6px;">${escapeHtml(field.what)}</td></tr>`;
    }).join('');
    return `<table class="block-table">
        <thead><tr><th>Limit</th><th>Minutes</th></tr></thead>
        <tbody>${rows}</tbody>
    </table>`;
}

function reliefPickerHtml(draft, context) {
    const choices = context.reliefChoices.filter(choice => choice.isEndStop);
    if (!choices.length) {
        return `<div class="hint small" style="margin-top:4px;">
            This route lists <b>no stops</b>, so there is nowhere a driver change could be placed.
        </div>`;
    }
    const chosen = choices.filter(choice => draft.reliefStops.includes(choice.id)).length;
    const rows = choices.map(choice => {
        const checked = draft.reliefStops.includes(choice.id) ? ' checked' : '';
        const badge = choice.isEndStop ? ' <span class="dim" style="font-size:11px;">(end stop)</span>' : '';
        return `<tr>
            <td style="width:28px;"><input type="checkbox" data-field="reliefStop" data-stop-id="${escapeHtml(choice.id)}"
                 id="dutyRelief-${escapeHtml(choice.id)}"${checked}></td>
            <td><label for="dutyRelief-${escapeHtml(choice.id)}">${escapeHtml(stopName(choice.id))}</label>${badge}
                <span class="dim" style="font-size:11px;">${escapeHtml(choice.id)}</span></td>
        </tr>`;
    }).join('');
    const others = draft.otherReliefStops.length
        ? `<div class="hint small" style="margin-top:2px;">${plural(draft.otherReliefStops.length, 'relief point', 'relief points')}
             chosen on other routes are kept as they are: this checklist lists this route's stops.</div>`
        : '';
    // Folded until somebody opens it: the checklist can be long, and the limits above it are what a
    // planner comes here to change.
    return `<details class="duty-relief"${chosen ? ' open' : ''} style="margin-top:8px;">
        <summary style="cursor:pointer;font-weight:600;">Relief stops — where a driver can change
            (<span id="dutyReliefCount">${chosen} of ${choices.length} end stops chosen</span>)</summary>
        <div class="hint small" style="margin-top:4px;">
            Only a <b>designated end stop</b> can be a relief stop: a driver change needs a place a driver can
            be, and a block boundary in the middle of a run is not one. This selector and the block boundaries
            below are two different questions and are never interchangeable.
        </div>
        <table class="block-table">
            <thead><tr><th></th><th>Stop</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>
        <div class="hint small" style="margin-top:2px;">
            With none chosen the engine <b>refuses</b> to split a duty that breaks a limit, and says so, rather
            than handing the bus over at a stop nobody nominated.
        </div>
        ${others}
    </details>`;
}

// The SECOND selector, and the owner asked for it explicitly: a block may begin or finish anywhere on
// the route, while a driver change may not. Listing them apart is the only way the two questions stay
// distinct on screen.
function blockPickerHtml(draft, context) {
    const choices = context.reliefChoices;
    if (!choices.length) {
        return `<div class="hint small" style="margin-top:4px;">This route lists <b>no stops</b>, so no block boundary can be placed.</div>`;
    }
    const chosen = choices.filter(choice => draft.blockStops.includes(choice.id)).length;
    const rows = choices.map(choice => {
        const checked = draft.blockStops.includes(choice.id) ? ' checked' : '';
        const badge = choice.isEndStop ? ' <span class="dim" style="font-size:11px;">(end stop)</span>' : '';
        return `<tr>
            <td style="width:28px;"><input type="checkbox" data-field="blockStop" data-stop-id="${escapeHtml(choice.id)}"
                 id="dutyBlock-${escapeHtml(choice.id)}"${checked}></td>
            <td><label for="dutyBlock-${escapeHtml(choice.id)}">${escapeHtml(stopName(choice.id))}</label>${badge}
                <span class="dim" style="font-size:11px;">${escapeHtml(choice.id)}</span></td>
        </tr>`;
    }).join('');
    const others = draft.otherBlockStops.length
        ? `<div class="hint small" style="margin-top:2px;">${plural(draft.otherBlockStops.length, 'boundary', 'boundaries')} chosen on other routes are kept.</div>`
        : '';
    return `<details class="duty-relief"${chosen ? ' open' : ''} style="margin-top:8px;">
        <summary style="cursor:pointer;font-weight:600;">Block boundaries — where a stint may start or finish
            (<span id="dutyBlockCount">${chosen} of ${choices.length} stops chosen</span>)</summary>
        <div class="hint small" style="margin-top:4px;">
            <b>Any stop of the route</b> may be a block boundary. With none chosen, every stop is allowed (the
            pre-v19 behaviour), so the block limit can always be met somewhere on the route.
        </div>
        <table class="block-table">
            <thead><tr><th></th><th>Stop</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>
        ${others}
    </details>`;
}
function dutiesTableHtml(report) {
    const limits = report.rules;
    const rows = report.duties.map(duty => {
        const overBlock = (duty.longestContinuousMin || 0) > limits.maxBlockMin;
        const overDuty = duty.dutyMinutes > limits.maxDutyMin;
        const bits = [];
        for (const b of duty.breaks) {
            const went = Math.round(b.extendedByMin || 0);
            bits.push(`${Math.round(b.minutes)} min at ${clockLabel(b.atMinute)} (${stopName(b.afterStopId)})`
                + (b.forced ? ` — <b>forced</b>, +${went} min` : ''));
        }
        if (duty.breakOwed) bits.push('break owed — the break-after clock passed without a real break');
        if (duty.gapMin) bits.push(`${Math.round(duty.gapMin)} min idle gap`);
        if (duty.handover) {
            bits.push(`relief at ${stopName(duty.handover.stopId)}: stand ${Math.round(duty.handover.minutes)} min`
                + (duty.handover.defaulted ? ' <span class="dim">(default)</span>' : ''));
        }
        if (!bits.length) bits.push('— none');
        return `<tr${duty.breakOwed || overBlock || overDuty ? ' class="row-warn"' : ''}>
            <td><b>${escapeHtml(duty.id)}</b></td>
            <td>${escapeHtml(duty.block || '—')}</td>
            <td>${escapeHtml(duty.runIds.join(', '))}</td>
            <td title="From when the driver is on duty (a relief stand can start it before the first departure)">${clockLabel(duty.startMinute)}</td>
            <td>${clockLabel(duty.endMinute)}</td>
            <td>${Math.round(duty.drivingMin)} min</td>
            <td${overBlock ? ' style="color:#dc3545;font-weight:700;" title="Over the max-block limit: the longest single stint"' : ''}>${Math.round(duty.longestContinuousMin || 0)} min</td>
            <td${overDuty ? ' style="color:#dc3545;font-weight:700;" title="Over the duty limit: the sum of the blocks"' : ''}>${Math.round(duty.dutyMinutes)} min</td>
            <td>${bits.join(' · ')}</td>
        </tr>`;
    }).join('');
    return `<div style="overflow-x:auto;"><table class="block-table">
        <thead><tr>
            <th title="A duty is a DRIVER: the share of one block one person can work">Duty</th>
            <th title="A block is one VEHICLE's work; a duty is a driver's share of it">Block</th>
            <th>Runs</th>
            <th title="From when the driver is on duty">From</th>
            <th title="Arrival at the last stop">To</th>
            <th title="Wheels turning in total — NOT what the driving limit bounds">Driving</th>
            <th title="The longest single stint. This is what the max-block limit bounds">Longest block</th>
            <th title="The sum of the blocks in this duty, against the duty limit">Duty (sum)</th>
            <th title="Breaks, forced stands, idle gaps and driver changes">Breaks &amp; relief</th>
        </tr></thead>
        <tbody>${rows}</tbody>
    </table></div>`;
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

// A route with no relief point breaks a limit before every run, so one route can produce ninety
// reasons. The first few are what a planner acts on; the rest stay one click away, counted, never
// dropped. Nothing is filtered out of the plan — the table still names every forced stand.
function foldableListHtml(items, limit = 8) {
    const head = items.slice(0, limit).join('');
    const rest = items.slice(limit);
    const tail = rest.length ? `<li class="dim">… and ${rest.length} more, below.</li>` : '';
    const fold = rest.length
        ? `<details style="margin-top:4px;"><summary style="cursor:pointer;">Show the other ${rest.length}</summary>
             <ul style="margin:4px 0 0 16px;padding:0;">${rest.join('')}</ul></details>`
        : '';
    return `<ul style="margin:4px 0 0 16px;padding:0;">${head}${tail}</ul>${fold}`;
}

function verdictHtml(report) {
    const notes = Array.isArray(report.verdict && report.verdict.notes) ? report.verdict.notes : [];
    const noteList = notes.length
        ? `<div style="margin-top:6px;"><b>What the engine had to do to keep the plan legal</b> (it cannot ask, so it
             says what it did, even when the answer above is "inside these rules"):
             ${foldableListHtml(notes.map(n => `<li>${escapeHtml(n)}</li>`))}</div>`
        : '';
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
                ${noteList}
            </div>`;
    }
    const reasons = report.violations.map(v => `<li>${escapeHtml(v.reason)}</li>`);
    return `<div class="hint small" style="color:#842029;background:#f8d7da;border:1px solid #f5c2c7;border-radius:5px;padding:6px 8px;">
            ⚠️ <b>The engine cannot cover this route legally with these rules.</b> The plan below is the work that has to
            be done, with the reasons it breaks a limit — the minutes are named so the size of the breach is visible:
            ${foldableListHtml(reasons)}
            ${noteList}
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

// The engine's report for the draft as it stands, kept separate from the HTML so a keystroke can
// recompute the numbers and repaint only the nodes that show them (R13).
function computeReport(draft, context, extras) {
    extras.report = null;
    extras.error = null;
    try {
        const rules = {
            ...draft.values,
            reliefStops: [...draft.reliefStops, ...draft.otherReliefStops],
            blockStops: [...draft.blockStops, ...draft.otherBlockStops]
        };
        extras.report = dutyReport(context.route, context.route.service, rules, {
            window: context.window,
            dayTypeId: state.activeDayTypeId,
            // Verdict text is read by a person: name the stop the way the workspace names it.
            stopLabel: (id) => stopName(id)
        });
    } catch (e) {
        extras.error = (e && e.message) || String(e);
    }
}

function advisoriesHtml(values) {
    return ruleAdvisories(values).map(a =>
        `<div class="hint small">${a.applied ? '⚠️' : 'ℹ️'} ${escapeHtml(a.text)} <span class="dim">${a.applied
            ? 'Not blocking — the engine applies it and reports what it costs.'
            : 'Not checked at all — type a number to switch the rule on.'}</span></div>`).join('');
}

function planSectionHtml(context, extras) {
    if (extras.error) {
        return `<div class="hint small" style="color:#842029;background:#f8d7da;border:1px solid #f5c2c7;border-radius:5px;padding:6px 8px;">
                ⛔ <b>The engine could not build a plan for this route.</b> ${escapeHtml(extras.error)}
            </div>`;
    }
    const report = extras.report;
    if (!report) return '';
    if (!report.runs.length) return verdictHtml(report);
    return `${verdictHtml(report)}
        <div class="metric-label" style="margin-top:8px;">Duties (drivers)</div>
        ${dutiesTableHtml(report)}
        <div class="metric-label" style="margin-top:8px;">Runs (${plural(report.runs.length, 'departure', 'departures')})</div>
        <div style="overflow-x:auto;">${runsTableHtml(report)}</div>`;
}

function totalsSectionHtml(report) {
    if (!report) return '';
    const relief = report.reliefStand || { minutes: DEFAULT_RELIEF_STAND_MIN, defaulted: true };
    return `${totalsHtml(report)}
        <div class="hint small" style="margin-top:4px;">
            <b>Provenance.</b> ${escapeHtml(report.provenance.runs.detail)} ·
            turnaround ${escapeHtml(report.provenance.turnaround.detail)} ·
            relief stand ${escapeHtml(relief.minutes + ' min, ' + (relief.defaulted ? 'the default — nobody typed one' : 'typed in this workspace'))} ·
            ${escapeHtml(report.provenance.rules.detail)}.
        </div>`;
}

// Repaint the live numbers in place, leaving the inputs alone. Every node this touches is OUTSIDE
// the controls: no <input> is ever replaced here, so a keystroke cannot lose its caret (R13).
function paintLive(body, draft, context, extras) {
    computeReport(draft, context, extras);
    const advisory = body.querySelector('#dutyAdvisoryHost');
    if (advisory) advisory.innerHTML = advisoriesHtml(draft.values);
    const plan = body.querySelector('#dutyPlanHost');
    if (plan) plan.innerHTML = planSectionHtml(context, extras);
    const totals = body.querySelector('#dutyTotalsHost');
    if (totals) totals.innerHTML = totalsSectionHtml(extras.report);
    // The folded summary's count is a read-out too: ticking a box must not leave "0 of 90 chosen"
    // staring back at the planner. It is a <span>, so the checkboxes themselves are not rebuilt.
    const count = body.querySelector('#dutyReliefCount');
    if (count) {
        const endStops = context.reliefChoices.filter(choice => choice.isEndStop);
        const chosen = endStops.filter(choice => draft.reliefStops.includes(choice.id)).length;
        count.textContent = `${chosen} of ${endStops.length} end stops chosen`;
    }
    const blockCount = body.querySelector('#dutyBlockCount');
    if (blockCount) {
        const chosen = context.reliefChoices.filter(choice => draft.blockStops.includes(choice.id)).length;
        blockCount.textContent = `${chosen} of ${context.reliefChoices.length} stops chosen`;
    }
}

function renderDuties(draft, context, extras) {
    computeReport(draft, context, extras);

    const uncalibrated = `<span class="pattern-badge warn" title="2.5.0 placeholders: the department has not supplied its own shift limits yet, so no figure on this screen is an agreement.">uncalibrated</span>`;
    const source = state.dutyRules
        ? 'Saved in this workspace. These are the limits the engine applies — they are still <b>uncalibrated</b>: typed by a planner, not agreed with the department.'
        : 'Nothing has been saved into this workspace yet, so these are the <b>engine\'s 2.5.0 defaults</b>, shown as placeholders — the department has not supplied its own shift figures.';

    const rulesBlock = `<div class="capacity-block" style="margin-bottom:8px;">
        <div class="capacity-head">
            <span class="capacity-title">Shift rules</span>
            ${uncalibrated}
        </div>
        <div class="hint small" style="margin:2px 0 4px;">${source}</div>
        ${rulesTableHtml(draft.values)}
        <div class="metric-label" style="margin-top:8px;">Relief stops (end stops only)</div>
        ${reliefPickerHtml(draft, context)}
        <div class="metric-label" style="margin-top:8px;">Block boundaries (any stop)</div>
        ${blockPickerHtml(draft, context)}
        <div id="dutyAdvisoryHost">${advisoriesHtml(draft.values)}</div>
    </div>`;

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

    return `${rulesBlock}
    <div class="capacity-block">
        ${head}
        <div id="dutyPlanHost">${planSectionHtml(context, extras)}</div>
        <div class="metric-label" style="margin-top:10px;">Totals</div>
        <div id="dutyTotalsHost">${totalsSectionHtml(extras.report)}</div>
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
    const hosted = resolveEditorHost(options.host);
    const context = routeContext();
    if (!context) {
        // A hosted editor states the condition in its view; an alert belongs to the modal path.
        if (!editorHostHint(options.host, 'Select a route first: shift rules and the plan they produce are per route.')) {
            alert('Open a route first: duties are planned per route.');
        }
        return null;
    }
    context.window = normalizeWindowArg(options.window);
    context.windowView = windowLabelFor(context.window);

    const stored = draftFromStored(context.reliefChoices);
    const draft = {
        values: { ...stored.values },
        reliefStops: stored.reliefStops.slice(),
        otherReliefStops: stored.otherReliefStops.slice(),
        blockStops: stored.blockStops.slice(),
        otherBlockStops: stored.otherBlockStops.slice()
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
            reliefStops: [...draft.reliefStops, ...draft.otherReliefStops],
            blockStops: [...draft.blockStops, ...draft.otherBlockStops]
        }, routeStopIdsIn(state.operators));
        saveWorkspace();
        return null;
    }

    const ui = openEditor({
        id: 'dutyEditorModal',
        title: '🧑‍✈️ Duties & shifts',
        subtitle: 'The shift limits the engine applies, and the plan they produce. Uncalibrated: these are 2.5.0 placeholders until the department supplies its own figures.',
        width: '980px',
        host: hosted,
        onCancel: options.onCancel || null,
        onSaved: options.onSaved || null,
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
        if (field === 'reliefStop' || field === 'blockStop') {
            const id = event.target.dataset.stopId;
            if (!id) return;
            const list = field === 'reliefStop' ? draft.reliefStops : draft.blockStops;
            const at = list.indexOf(id);
            if (event.target.checked && at < 0) list.push(id);
            else if (!event.target.checked && at >= 0) list.splice(at, 1);
        } else if (Object.prototype.hasOwnProperty.call(draft.values, field)) {
            const raw = event.target.value;
            // Blank stays blank: for max gap and the relief stand, "nothing typed" is a setting the
            // engine understands (no rule / the 10-min default), not a zero nobody meant.
            draft.values[field] = raw === '' ? null : Number(raw);
        } else {
            return;
        }
        // R13: repaint the read-outs only. The input being typed in is never replaced, so the caret,
        // the selection and a half-typed number survive every keystroke. The full render happens
        // when the view is mounted and after a save.
        paintLive(ui.body, draft, context, extras);
        ui.refresh({ soft: true });
    };
    ui.body.addEventListener('input', editField);
    ui.body.addEventListener('change', editField);

    return {
        ...ui,
        draft,
        context,
        problems,
        commit,
        // Recompute the report and repaint the read-outs without touching the inputs — the same
        // path a keystroke takes, exposed so a check can assert the caret survives it (R13).
        paint: () => paintLive(ui.body, draft, context, extras),
        get report() { return extras.report; }
    };
}

// Console access, for a one-line check on a real workspace:
//   window.openDutyEditor()
if (typeof window !== 'undefined') {
    window.openDutyEditor = openDutyEditor;
}
