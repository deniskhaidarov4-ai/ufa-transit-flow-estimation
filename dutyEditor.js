// dutyEditor.js — Duties & shifts: the department's shift rules, and the engine's own plan.
//
// 2.5.0's engine (duties.js) already answers the two questions nothing else in the model answers:
// which VEHICLE works which run of a route, and whether that work can be given to a DRIVER without
// breaking a limit. This module is the visible half — a modal opened from the route-insights panel —
// and it does exactly two things:
//
//   1. RULES. The department's SHIFT rule set (600 min, 12-hour opt-in, 270 continuous, 45 special
//      break, 540 daily, 180 rest, lunch 240/30-120, second lunch 480), the block limit and the relief
//      stand are workspace data (schema 20). Every one of them is a REAL input that saves through this
//      editor's one mutator and is found again after a reload; the value printed beside each input is
//      the figure the ENGINE resolved (duties.dutyRuleTable()), never a second copy, so the panel and
//      the plan cannot disagree. Ranges are enforced, not trusted: a 720-min shift is refused unless
//      the 12-hour opt-in is on, and the lunch window is 30-120 with min <= max. Every number is
//      badged UNCALIBRATED until the department supplies its own figures.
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
//   * `vehicles` counts DISTINCT PHYSICAL BUSES in the window, not the block count and not the fleet
//     minimum: one bus may work several block stints, and a one-way run is its own block (the bus
//     disappears at the far end). The fleet-minimum question belongs to busKinematics.routeFleet()
//     and is answered there, once. The totals card says this in words.
//   * A schedule that cannot be covered legally shows the REASON, never an empty table and never a
//     filled-in rota. A route with no service shows that too — this module does not substitute a
//     default timetable to have something to draw.
//   * A driver change is needed only when the next block is a DIFFERENT BUS: staying in the same seat
//     needs no relief stop. A change may only happen at a stop listed in `reliefStops`, and a handover
//     costs the relief stand; it never moves the timetable.
//   * Typing in a minute field must not destroy the field (R13). The live numbers are re-rendered
//     into their own nodes — verdict, tables, totals — while the input the planner is typing in is
//     left exactly where it is, caret and selection intact. A full re-render (which replaces the
//     input) happens only when the view is mounted or saved.
//
// The duties table carries THREE driving-side figures, and they are different clocks. "Driving" is
// the total wheels-turning inside the shift (maxDailyDrivingMin). "Continuous" is the longest stretch
// since the last real break (maxContinuousDrivingMin; a short stand does not reset it). "Shift" is the
// whole span on duty (maxShiftMin). A lunch is printed as a lunch, never as the special break.
//
// CANCEL IS FREE. The modal edits a DRAFT (editorShell's copy-then-commit rule): nothing reaches
// `state.dutyRules` until Save, and Save writes the rules and the workspace together.

import { state } from './state.js';
import { openEditor, resolveEditorHost, editorHostHint } from './editorShell.js';
import { escapeHtml } from './utils.js';
import { saveWorkspace } from './persistence.js';
import { dutyReport, dutyRuleTable, normalizeRules, DEFAULT_RELIEF_STAND_MIN, MAX_SHIFT_MIN, MAX_SHIFT_12H_MIN, LUNCH_RANGE } from './duties.js';
import { normalizeDutyRules, routeStopIdsIn } from './workspaceMigrations.js';
import { DEFAULT_PERIODS } from './periods.js';
import { endStopIds } from './stopDwell.js';

// EVERY setting THIS WORKSPACE saves (schema 20), in the engine's own reading order: the ten shift
// settings first, then the block boundary rule and the optional relief stand. Each one is an input
// that Save persists through normalizeDutyRules(); `floor` / `ceiling` / `allowed` are the engine's
// own bounds, copied here ONLY so the editor can refuse a value BEFORE it is silently replaced by the
// default. The applied value always comes back from `normalizeRules()` and is echoed in
// `report.rules`, so the two can never tell different stories.
//
// `kind: 'checkbox'` is the one setting that is not a number: the 12-hour opt-in.
// `optional: true` means BLANK IS A LEGAL SETTING: reliefStandMin unset means the engine's 10-minute
// placeholder, and it may not be presented as a measurement.
const RULE_FIELDS = [
    { key: 'maxShiftMin', label: 'Max shift', floor: MAX_SHIFT_MIN, ceiling: MAX_SHIFT_12H_MIN, step: MAX_SHIFT_12H_MIN - MAX_SHIFT_MIN,
        allowed: [MAX_SHIFT_MIN, MAX_SHIFT_12H_MIN],
        what: `the longest a duty (one driver shift) may run, first on-duty minute to last arrival; ${MAX_SHIFT_MIN} min, or ${MAX_SHIFT_12H_MIN} only with the 12-hour opt-in` },
    { key: 'allow12hUrban', label: '12-hour urban shift', kind: 'checkbox',
        what: `the opt-in for the ${MAX_SHIFT_12H_MIN}-min urban shift; off unless this workspace turns it on` },
    { key: 'maxContinuousDrivingMin', label: 'Max continuous driving', floor: 1,
        what: 'driving since the last real break; a stand shorter than the special break keeps the clock running' },
    { key: 'specialBreakMin', label: 'Special break', floor: 1,
        what: 'the real break that resets the continuous-driving clock' },
    { key: 'maxDailyDrivingMin', label: 'Max daily driving', floor: 1,
        what: 'total driving inside one shift, whatever the breaks' },
    { key: 'maxRestBetweenPartsMin', label: 'Max rest between parts', floor: 0,
        what: 'the longest rest that may sit between two parts of one shift; longer is two duties' },
    { key: 'lunchThresholdMin', label: 'Lunch threshold', floor: 0,
        what: 'a shift longer than this needs a lunch' },
    { key: 'lunchMinMin', label: 'Lunch minimum', floor: LUNCH_RANGE.min, ceiling: LUNCH_RANGE.max,
        what: `the shortest lunch the scheduler may choose; a lunch is ${LUNCH_RANGE.min}-${LUNCH_RANGE.max} min` },
    { key: 'lunchMaxMin', label: 'Lunch maximum', floor: LUNCH_RANGE.min, ceiling: LUNCH_RANGE.max,
        what: `the longest lunch the scheduler may choose; a lunch is ${LUNCH_RANGE.min}-${LUNCH_RANGE.max} min` },
    { key: 'secondLunchAfterMin', label: 'Second lunch after', floor: 0,
        what: 'a shift longer than this needs a second lunch, from a different stand' },
    { key: 'maxBlockMin', label: 'Max block', floor: 1, what: 'the longest stint of work a bus is planned as; a driver who stays with the bus carries on into the next block (180 is the owner\'s figure)' },
    { key: 'reliefStandMin', label: 'Relief stand', floor: 0, optional: true, placeholder: `${DEFAULT_RELIEF_STAND_MIN} (default)`,
        what: `the stand a driver change needs when the next block is a different bus; blank = the engine's ${DEFAULT_RELIEF_STAND_MIN}-min default (a placeholder, not a measurement)` }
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
    // WHICH stops are end stops is NOT this file's question: stopDwell.endStopIds() answers it for
    // the standing-time panel and for the departure table's start points, and the owner's report
    // (2026-02-20) is exactly what a second answer costs — "Relief stops … (0 of 1 end stops
    // chosen)" on a route that has two. The bug was the dedupe below: it kept the FIRST occurrence
    // of a stop and that occurrence's flag, and on a closed loop (A…W…A) the head carries no flag
    // while the closing call does, so the marked end stop vanished and only the other one survived.
    const ends = new Set(endStopIds(route));
    const seen = new Map();
    for (const ref of refs) {
        if (!ref || !ref.id || seen.has(ref.id)) continue;
        seen.set(ref.id, { id: ref.id, isEndStop: ends.has(ref.id) });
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
        // The ten shift settings plus the block limit and the relief stand. The retired keys (maxDutyMin,
        // breakMin, breakAfterMin, maxGapMin) are NOT here: schema 20 does not store them, no input
        // prints them and nothing applies them.
        values: {
            maxShiftMin: applied.maxShiftMin,
            allow12hUrban: applied.allow12hUrban,
            maxContinuousDrivingMin: applied.maxContinuousDrivingMin,
            specialBreakMin: applied.specialBreakMin,
            maxDailyDrivingMin: applied.maxDailyDrivingMin,
            maxRestBetweenPartsMin: applied.maxRestBetweenPartsMin,
            lunchThresholdMin: applied.lunchThresholdMin,
            lunchMinMin: applied.lunchMinMin,
            lunchMaxMin: applied.lunchMaxMin,
            secondLunchAfterMin: applied.secondLunchAfterMin,
            maxBlockMin: applied.maxBlockMin,
            // null, not 0. Nothing typed is a different statement from a rule of zero, and the
            // engine's own normaliser keeps the difference.
            reliefStandMin: applied.reliefStandMin
        },
        reliefStops: applied.reliefStops.filter(id => here.has(id)),
        otherReliefStops: applied.reliefStops.filter(id => !here.has(id)),
        blockStops: applied.blockStops.filter(id => here.has(id)),
        otherBlockStops: applied.blockStops.filter(id => !here.has(id))
    };
}

// One list of problems, shared by the banner (editorShell's validate) and by Save, so the button
// being enabled and the save succeeding can never disagree. A value the engine would only CLAMP or
// repair is refused here instead, with the reason, so nothing the planner typed is quietly replaced:
// a refused Save persists nothing at all.
function ruleProblems(values) {
    const out = [];
    for (const field of RULE_FIELDS) {
        const raw = values[field.key];
        if (field.kind === 'checkbox') {
            if (typeof raw !== 'boolean') out.push(`${field.label} is a switch: it is either on or off.`);
            continue;
        }
        // A blank optional field is a setting, not a mistake: "use the engine's default" is legal for
        // the relief stand.
        if (field.optional && (raw === null || raw === undefined || raw === '')) continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < field.floor) {
            out.push(`${field.label} must be a number of minutes of at least ${field.floor}.`);
            continue;
        }
        if (field.allowed && !field.allowed.includes(n)) {
            out.push(`${field.label} must be ${field.allowed.join(' or ')} minutes: the department runs a ${MAX_SHIFT_MIN / 60}-hour shift, and a 12-hour one only as the opted-in urban case. ${MAX_SHIFT_12H_MIN} takes effect only with the 12-hour opt-in on.`);
            continue;
        }
        if (field.ceiling !== undefined && n > field.ceiling) {
            out.push(`${field.label} must be between ${field.floor} and ${field.ceiling} minutes; ${n} would not be saved.`);
        }
    }
    // The one CROSS-FIELD rule: the 720-min ceiling exists only with the opt-in. The engine clamps it
    // (normalizeRules), so a payload can never carry 720 with the opt-in off; here it is REFUSED with
    // the reason rather than silently reduced, because the planner is the one who can turn it on.
    const shift = Number(values.maxShiftMin);
    if (shift === MAX_SHIFT_12H_MIN && values.allow12hUrban !== true) {
        out.push(`${MAX_SHIFT_12H_MIN}-min shifts need the 12-hour urban opt-in: tick it, or set max shift back to ${MAX_SHIFT_MIN}.`);
    }
    // The second: the lunch is a RANGE, so its two ends must also be the right way round.
    const lunchMin = Number(values.lunchMinMin);
    const lunchMax = Number(values.lunchMaxMin);
    if (Number.isFinite(lunchMin) && Number.isFinite(lunchMax) && lunchMin > lunchMax) {
        out.push(`Lunch minimum (${lunchMin} min) must not be longer than lunch maximum (${lunchMax} min).`);
    }
    return out;
}

// What the planner must know about the numbers in force. Every one of them is now saved with the
// workspace, so there is no "this build cannot store it" statement left. NOT blocking: the engine
// applies what it has and reports what it costs. `applied: false` marks a statement about an ABSENCE
// (a blank relief stand), because saying "the engine applies it" over a number nobody entered would
// turn an absence into a pass.
function ruleAdvisories(values) {
    const out = [];
    const limits = normalizeRules(values);
    const block = Number(values.maxBlockMin);
    if (Number.isFinite(block) && block >= limits.maxShiftMin) {
        out.push({ text: 'Max block is at or above the shift limit, so the block boundary can never be the clock that ends a shift.', applied: true });
    }
    const stand = values.reliefStandMin;
    if (stand === null || stand === undefined || stand === '') {
        out.push({
            text: `No relief stand is typed, so a driver change uses the engine's ${DEFAULT_RELIEF_STAND_MIN}-min default — a placeholder, not a measurement.`,
            applied: false
        });
    }
    out.push(limits.allow12hUrban
        ? { text: `12-hour urban shifts ARE opted in: a shift may run up to ${MAX_SHIFT_12H_MIN} min, and that is saved with this workspace.`, applied: true }
        : { text: `12-hour urban shifts are not opted in: no shift longer than ${MAX_SHIFT_MIN} min can be produced here, and a ${MAX_SHIFT_12H_MIN}-min ask is refused rather than reduced.`, applied: true });
    return out;
}

// ── Rendering ────────────────────────────────────────────────────
// Everything below is presentation. The plan, the breaks, the violations and the verdict are the
// engine's; nothing here recomputes any of them.

// How a setting is shown in a sentence: minutes for a number, on/off for the opt-in.
function shownValue(value) {
    if (typeof value === 'boolean') return value ? 'on' : 'off';
    return `${value} min`;
}

// The engine's verdict for one setting, from duties.dutyRuleTable() so this table cannot drift from
// the code that judges the plan. The relief stand is not a limit in DUTY_RULE_SETTINGS (it is a
// duration a driver change costs), so it gets the sentence the engine's own reader would give.
function verdictFor(field, table) {
    const row = table.rows.find(entry => entry.key === field.key);
    if (row) return row.verdict;
    return field.optional
        ? `blank = the engine's ${DEFAULT_RELIEF_STAND_MIN}-min default; a typed figure is applied to every driver change.`
        : field.what;
}

// ONE line, in the panel, saying which numbers are the engine's defaults and which ones a planner has
// changed in this workspace. It is a READ-OUT (paintLive rewrites its node), so it follows a keystroke
// without touching any input.
function ruleSourceLine(values) {
    const table = dutyRuleTable(values);
    const changed = table.rows.filter(row => row.value !== row.default);
    const defaulted = table.rows.filter(row => row.value === row.default);
    const named = row => `${row.label.toLowerCase()} ${shownValue(row.value)}`;
    const kept = defaulted.length
        ? `Engine defaults still in force (uncalibrated): ${defaulted.map(named).join(', ')}.`
        : 'Nothing here is still an engine default.';
    const moved = changed.length
        ? `Changed by a planner in this workspace: ${changed.map(named).join(', ')}.`
        : 'No planner has changed one in this workspace yet.';
    return `${kept} ${moved}`;
}

// Every saved setting is a REAL INPUT (schema 20): a number box for the minutes, a checkbox for the
// 12-hour opt-in. The engine's verdict sits UNDER each control in its own <span>, so paintLive can
// rewrite it on a keystroke without replacing the input the planner is typing in (R13).
function rulesTableHtml(values) {
    const table = dutyRuleTable(values);
    const rows = RULE_FIELDS.map(field => {
        const raw = values[field.key];
        const blank = raw === null || raw === undefined || raw === '';
        // An empty optional field is a STATEMENT ("use the default"), so it keeps its placeholder
        // visible instead of being filled in with a number nobody entered.
        const shown = blank ? '' : numberValue(raw);
        const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : '';
        const optional = field.optional ? ' <span class="dim" style="font-size:11px;">(blank is a setting)</span>' : '';
        const own = table.rows.find(entry => entry.key === field.key);
        const defaultLine = own
            ? `<div class="hint small" style="margin:0;background:none;border:none;padding:0;">default ${escapeHtml(shownValue(own.default))}</div>`
            : '';
        const control = field.kind === 'checkbox'
            ? `<input id="dutyRule-${field.key}" data-field="${field.key}" type="checkbox"${raw === true ? ' checked' : ''} style="width:auto;"></td>`
            : `<input id="dutyRule-${field.key}" data-field="${field.key}" type="number" min="${field.floor}"${field.ceiling !== undefined ? ` max="${field.ceiling}"` : ''} step="${field.step || 1}"
                   value="${shown}"${placeholder} style="width:104px;"></td>`;
        // Two columns, explanation underneath: in the Routes pane the editor is ~285 px wide, and a
        // third column of prose there either wraps to a ribbon or forces a sideways scroll.
        return `<tr>
        <td><label for="dutyRule-${field.key}">${escapeHtml(field.label)}</label>${optional}${defaultLine}</td>
        <td>${control}
    </tr>
    <tr><td colspan="2" class="hint small" style="margin:0;background:none;border:none;padding:0 0 6px;">${escapeHtml(field.what)}
        <div><span id="dutyVerdict-${field.key}">${escapeHtml(verdictFor(field, table))}</span></div></td></tr>`;
    }).join('');
    return `<table class="block-table">
        <thead><tr><th>Limit</th><th>Value</th></tr></thead>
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
    const cell = (over, text, title) => `<td${over ? ` style="color:#dc3545;font-weight:700;" title="${escapeHtml(title)}"` : ''}>${text}</td>`;
    const rows = report.duties.map(duty => {
        const overDaily = (duty.drivingMin || 0) > limits.maxDailyDrivingMin;
        const overContinuous = (duty.longestContinuousMin || 0) > limits.maxContinuousDrivingMin;
        const overShift = (duty.spanMin || 0) > limits.maxShiftMin;
        const bits = [];
        for (const lunch of duty.lunches || []) {
            bits.push(`lunch ${Math.round(lunch.minutes)} min at ${clockLabel(lunch.atMinute)} (${stopName(lunch.afterStopId)})`
                + (lunch.stoodMin > lunch.minutes ? ` of a ${Math.round(lunch.stoodMin)}-min stand` : ''));
        }
        if (duty.lunchOwed) {
            bits.push(`lunch owed${duty.lunchRequired > 1 ? ' ×' + duty.lunchRequired : ''} — no stand of ${limits.lunchMinMin}-${limits.lunchMaxMin} min the timetable can give`);
        }
        for (const b of (duty.breaks || []).filter(entry => entry.kind === 'special')) {
            bits.push(`special break ${Math.round(b.minutes)} min at ${clockLabel(b.atMinute)} (${stopName(b.afterStopId)})`);
        }
        if (duty.breakOwed && !duty.lunchOwed) {
            bits.push(`special break owed — the continuous-driving clock passed ${limits.maxContinuousDrivingMin} min`);
        }
        for (const rest of duty.rests || []) {
            if (rest.minutes > 0) bits.push(`rest ${Math.round(rest.minutes)} min at ${clockLabel(rest.atMinute)}`);
        }
        if (duty.handover) {
            bits.push(`relief at ${stopName(duty.handover.stopId)}: stand ${Math.round(duty.handover.minutes)} min`
                + (duty.handover.defaulted ? ' <span class="dim">(default)</span>' : ''));
        }
        if (!bits.length) bits.push('— none');
        return `<tr${duty.breakOwed || overDaily || overContinuous || overShift ? ' class="row-warn"' : ''}>
            <td><b>${escapeHtml(duty.id)}</b></td>
            <td>${escapeHtml((duty.blockIds || []).join(', ') || '—')}</td>
            <td>${escapeHtml(duty.runIds.join(', '))}</td>
            <td title="From when the driver is on duty (a relief stand can start it before the first departure)">${clockLabel(duty.startMinute)}</td>
            <td>${clockLabel(duty.endMinute)}</td>
            ${cell(overDaily, Math.round(duty.drivingMin) + ' min', 'Over the max daily driving limit (' + limits.maxDailyDrivingMin + ' min inside one shift)')}
            ${cell(overContinuous, Math.round(duty.longestContinuousMin || 0) + ' min', 'Over the max continuous driving limit (' + limits.maxContinuousDrivingMin + ' min since a real break)')}
            ${cell(overShift, Math.round(duty.spanMin || 0) + ' min', 'Over the max shift limit (' + limits.maxShiftMin + ' min)')}
            <td>${bits.join(' · ')}</td>
        </tr>`;
    }).join('');
    return `<div style="overflow-x:auto;"><table class="block-table">
        <thead><tr>
            <th title="A duty is a DRIVER shift">Duty</th>
            <th title="A block is one VEHICLE stint; one shift may carry several">Block(s)</th>
            <th>Runs</th>
            <th title="From when the driver is on duty">From</th>
            <th title="Arrival at the last stop">To</th>
            <th title="Wheels turning in total, against the daily driving limit — breaks do not reduce it">Driving</th>
            <th title="The longest stretch since a real (45-min) break, against the continuous-driving limit">Continuous</th>
            <th title="The whole span on duty, against the max shift limit">Shift</th>
            <th title="Lunches (chosen from real stands), special breaks, rests and driver changes">Lunch &amp; breaks</th>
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
                <div class="metric-label">Buses (distinct)</div>
                <div class="metric-value">${report.vehicles}</div>
                <div class="hint small">distinct physical buses in the window; one may work several block stints</div>
            </div>
            <div class="metric-card">
                <div class="metric-label">Duties (drivers)</div>
                <div class="metric-value">${report.drivers}</div>
                <div class="hint small">one duty = one driver shift, however many blocks it threads</div>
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
            <b>Vehicles here counts distinct physical buses, not the block count and not the fleet minimum.</b>
            A run that ends somewhere other than where it started cannot hand its bus to anything else, so every
            one-way run is its own block, and one bus may work several blocks in a day. This figure is how many
            separate buses this timetable threads through the window — a different question from how many buses the
            cycle needs. That second figure belongs to bus kinematics (peak of cycle ÷ headway) and is reported
            there, not here, so there is only ever one fleet count.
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
            : 'Stated so the absence is visible — the engine does not apply it as a limit.'}</span></div>`).join('');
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
    // The rule verdicts and the defaults/changed line are read-outs too: ticking the 12-hour opt-in or
    // typing a new lunch must change what the engine SAYS without rebuilding the control it is said
    // beside (R13). Each verdict is its own <span>; the line is its own <div>.
    const ruleTable = dutyRuleTable(draft.values);
    for (const field of RULE_FIELDS) {
        const node = body.querySelector(`#dutyVerdict-${field.key}`);
        if (node) node.textContent = verdictFor(field, ruleTable);
    }
    const ruleSource = body.querySelector('#dutyRuleSourceHost');
    if (ruleSource) ruleSource.textContent = ruleSourceLine(draft.values);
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
        ? 'Saved in this workspace: <b>every number below</b> — the shift rule set, the block limit and the relief stand — plus the two stop lists. The verdict beside each one is the engine\'s own, for the value you see; <b>uncalibrated</b>, as no figure here is an agreement with the department.'
        : 'Nothing has been saved into this workspace yet: every number below is the <b>engine\'s 2.5.0 defaults</b>, and a figure is saved with the workspace the first time a planner changes one. All of it is a placeholder until the department supplies its figures.';

    const rulesBlock = `<div class="capacity-block" style="margin-bottom:8px;">
        <div class="capacity-head">
            <span class="capacity-title">Shift rules</span>
            ${uncalibrated}
        </div>
        <div class="hint small" style="margin:2px 0 4px;">${source}</div>
        <div id="dutyRuleSourceHost" class="hint small" style="margin:0 0 4px;">${escapeHtml(ruleSourceLine(draft.values))}</div>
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

    // Save = commit the draft into `state.dutyRules`, then save the workspace. A draft with a problem
    // (a 720-min shift without the opt-in, a lunch outside 30-120 or with min > max, an empty
    // required field) persists NOTHING: the first problem is returned for the banner, and the same
    // list is what editorShell's validate uses, so an enabled button and a successful save cannot
    // disagree. The rules are then normalised through the schema's own normaliser (which delegates to
    // the engine), so a persisted rule is always a rule the engine would apply; relief points chosen
    // on OTHER routes are carried through untouched.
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
        subtitle: 'The shift rule set the engine applies, saved with this workspace, and the plan it produces. Uncalibrated: 2.5.0 placeholders until the department supplies its own figures.',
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
        } else if (field === 'allow12hUrban') {
            // The one SWITCH: a boolean, because that is what the engine reads (`=== true` is the
            // opt-in). Storing the string "on" would read as off and silently forbid the 720-min shift.
            draft.values[field] = event.target.checked === true;
        } else if (Object.prototype.hasOwnProperty.call(draft.values, field)) {
            const raw = event.target.value;
            // Blank stays blank: for the relief stand, "nothing typed" is a setting the engine
            // understands (the 10-min default), not a zero nobody meant. Blanking a REQUIRED rule is
            // refused by ruleProblems rather than read as 0.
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
