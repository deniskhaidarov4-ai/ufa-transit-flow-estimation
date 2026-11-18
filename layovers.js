// ── Turnaround time at each terminus ─────────────────────────────
// Owner, 2026-02-19: "layover times are needed... Let's keep default as 5 minutes for an
// end-stop. Afterwards we set the time that's spent not on the route total, we don't care HOW
// it's spent. Buses needed must count all of the turnaround time: time spent on both legs and
// on both end-stops A and B."
//
// So a bus's cycle is: leave A -> run to B -> stand at B -> run to A -> stand at A -> repeat. The
// department does not want to explain what happens during the standing time (driver walk-round,
// a break, waiting for a slot); only how long it is. That is why this stores MINUTES and nothing
// else, and why the fleet calculation needs no other input.
//
// DEFAULT IS 5 MINUTES PER END, and that is the department's figure, not an invented one. It is
// applied when a route has not been given its own — a derived default is never written into the
// workspace (A8), so changing the default later changes every route that never set one.
//
// The two ends are stored separately because the ends of a real route are rarely symmetric: a
// proper terminal with facilities at one end and a kerbside stand at the other. An entered 0 is
// meaningful and is kept: it says "this bus leaves again immediately", which is different from
// "nobody has said".

export const DEFAULT_LAYOVER_MINUTES = 5;
export const MIN_LAYOVER_MINUTES = 0;
// Six hours. A bus standing longer than that is not a turnaround, it is a different vehicle, and
// a typo of 2400 instead of 240 would silently destroy the fleet calculation.
export const MAX_LAYOVER_MINUTES = 360;

function clampMinutes(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= MIN_LAYOVER_MINUTES) return 0;
    return Math.min(MAX_LAYOVER_MINUTES, Math.round(n));
}

// Did the planner actually enter this end? null / undefined / '' mean no.
function enteredMinutes(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.min(MAX_LAYOVER_MINUTES, Math.max(MIN_LAYOVER_MINUTES, Math.round(n)));
}

// What is STORED for one route: null means "not entered", a number means "entered".
// Tolerates a bare number (same at both ends), a pair, an array, or the older {start,end} form.
export function enteredLayover(raw) {
    if (raw === null || raw === undefined) return { start: null, end: null };
    if (typeof raw === 'number' || typeof raw === 'string') {
        const both = enteredMinutes(raw);
        return { start: both, end: both };
    }
    if (Array.isArray(raw)) {
        return { start: enteredMinutes(raw[0]), end: enteredMinutes(raw[1]) };
    }
    if (typeof raw !== 'object') return { start: null, end: null };
    return {
        start: enteredMinutes(raw.start ?? raw.from ?? raw.atStart),
        end: enteredMinutes(raw.end ?? raw.to ?? raw.atEnd)
    };
}

// What the CALCULATION uses: entered where set, the department default where not.
export function layoverFor(layovers, routeId) {
    const raw = (layovers && routeId) ? layovers[routeId] : null;
    const entered = enteredLayover(raw);
    return {
        start: entered.start == null ? DEFAULT_LAYOVER_MINUTES : entered.start,
        end: entered.end == null ? DEFAULT_LAYOVER_MINUTES : entered.end
    };
}

// The whole map. A route with nothing entered is dropped, so a workspace cannot accumulate rows
// for routes that no longer exist or that were cleared back to "not entered". An entered zero is
// kept: it is a statement, and dropping it would silently restore the 5-minute default.
export function normalizeLayovers(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const key of Object.keys(raw)) {
        const id = String(key || '').trim();
        if (!id) continue;
        const entered = enteredLayover(raw[key]);
        const value = {};
        if (entered.start != null) value.start = entered.start;
        if (entered.end != null) value.end = entered.end;
        if (Object.keys(value).length) out[id] = value;
    }
    return out;
}

// Immutable setter for the editor's draft. Pass null for an end that should go back to the
// default; both null removes the route entirely.
export function setLayover(layovers, routeId, value, at = 'both') {
    const next = { ...(layovers || {}) };
    if (!routeId) return next;
    const current = enteredLayover(next[routeId]);
    const incoming = typeof value === 'object' && value !== null
        ? enteredLayover(value)
        : { start: enteredMinutes(value), end: enteredMinutes(value) };

    if (at === 'start') current.start = incoming.start;
    else if (at === 'end') current.end = incoming.end;
    else { current.start = incoming.start; current.end = incoming.end; }

    const merged = {};
    if (current.start != null) merged.start = current.start;
    if (current.end != null) merged.end = current.end;
    if (Object.keys(merged).length) next[routeId] = merged;
    else delete next[routeId];
    return next;
}

export function layoverTotal(layovers, routeId) {
    const lo = layoverFor(layovers, routeId);
    return lo.start + lo.end;
}

// How the figure should be described on screen. A default that nobody has overridden is NOT the
// same statement as a figure the department entered for this route, and the two must not read
// alike.
export function describeLayover(layovers, routeId) {
    const raw = (layovers && routeId) ? layovers[routeId] : null;
    const entered = enteredLayover(raw);
    const effective = layoverFor(layovers, routeId);
    const anyEntered = entered.start != null || entered.end != null;
    const total = effective.start + effective.end;

    let label;
    if (!anyEntered) {
        label = `default ${DEFAULT_LAYOVER_MINUTES} min at each end`;
    } else if (effective.start === effective.end) {
        label = `${effective.start} min at each end`;
    } else {
        const parts = [];
        parts.push(entered.end == null || entered.start != null ? `${effective.start} min at the first end` : null);
        if (entered.end != null) parts.push(`${effective.end} min at the far end`);
        label = parts.filter(Boolean).join(', ');
        if (!parts.length) label = `${effective.start} min at the first end, ${effective.end} min at the far end`;
    }
    return {
        minutes: total,
        start: effective.start,
        end: effective.end,
        entered,
        label,
        // 'default' where the department figure is being applied, 'entered' where the route has
        // its own. Provenance is reported, never stored (A2).
        provenance: anyEntered ? 'entered' : 'default',
        isDefault: !anyEntered
    };
}
