// stopDwell.js — how long a bus stands at each END STOP.
//
// Owner, 2026-02-19: *"Do we take into account time spent by buses on the end-stops? ... What about
// if we had shown specific end-stops of the route (if it has any, circular routes don't!) and could
// assign the time to them. A route can have a single end-stop as well. Does this logic blend with
// our end-stop markers?"*
//
// It does, and they were the right thing to ask about. `stopRef.isEndStop` already exists in the
// data: the planner marks end stops with 🛑, and `allocation.js` splits the route into LEGS at
// exactly those points. So an end stop is not "the end of the route" — it is a place where the
// vehicle stops being one service and starts being the next. That is precisely where time is spent.
//
// So dwell is attached to the marked END STOP OCCURRENCES, which gives all three cases for free:
//
//   no end stops (a circular route)  -> no dwell at all, and the editor shows no fields
//   one end stop                     -> one pause per lap
//   two or more end stops            -> one pause at each, per lap
//
// A route whose list closes (A…B…A) has B in the middle: B is the far terminus, the bus stands
// there, and comes home. That pause was previously entered as an anonymous "min back" and is now
// attached to the stop that actually causes it — which is also the stop the department marked.
//
// The default is the department's 5 minutes. It is applied when a stop has no figure of its own and
// is NEVER written into the workspace (A8), so changing the default later changes every stop that
// never set one. An entered 0 is kept: "this bus leaves again immediately" is a statement.

export const DEFAULT_DWELL_MINUTES = 5;
export const MIN_DWELL_MINUTES = 0;
// Six hours. A bus standing longer than that is not a turnaround, and a typo of 2400 instead of 240
// would silently destroy the fleet calculation.
export const MAX_DWELL_MINUTES = 360;

function clampDwell(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.min(MAX_DWELL_MINUTES, Math.max(MIN_DWELL_MINUTES, Math.round(n)));
}

// The stored map: stopId -> whole minutes. Junk and negative entries are dropped rather than
// carried forward for every later reader to defend against.
export function normalizeStopDwell(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const key of Object.keys(raw)) {
        const stopId = String(key || '').trim();
        if (!stopId) continue;
        const minutes = clampDwell(raw[key]);
        if (minutes == null) continue;
        out[stopId] = minutes;
    }
    return out;
}

// Every place the vehicle PAUSES during a run: a marked end stop that the vehicle reaches BETWEEN
// its first and last stop.
//
// Owner, 2026-02-19: *"For A-B-A we don't need two turnaround at A! We don't take into account time
// before start of the shift and after it. But the last turnaround of the shift will be taken into
// account once we get to shifts."*
//
// So the ends of the STOP LIST are the ends of the SHIFT, and standing there is not part of the
// cycle:
//
//   - before the first departure the bus is not yet working, so nothing is added;
//   - after the final arrival the shift is over, and that turnaround belongs to shift planning
//     (2.5.0), not to the fleet this timetable needs.
//
// What remains is exactly what happens *during* a run: arriving at an intermediate terminus and
// waiting to work onwards. For A...B...A that is one pause, at B — not two at A, which was the
// double count the owner caught.
export function endStopOccurrences(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    const lastIndex = refs.length - 1;
    const out = [];
    refs.forEach((ref, index) => {
        if (!ref || !ref.id || !ref.isEndStop) return;
        // The first stop is where the run begins and the last is where it ends: neither is a pause
        // inside the run.
        if (index === 0 || index === lastIndex) return;
        out.push({ stopId: ref.id, index });
    });
    return out;
}

// The end stops that actually add time, deduplicated in travel order.
export function pausingEndStopIds(route) {
    const seen = new Set();
    return endStopOccurrences(route).map(o => o.stopId).filter(id => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
}

export function stopsMarkedAsEnd(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    return refs.map((r, index) => ({ ref: r, index })).filter(x => x.ref && x.ref.isEndStop).map(x => x.ref.id);
}

// The effective figure for one stop: entered, or the department's default.
export function dwellForStop(route, stopId) {
    const stored = normalizeStopDwell(route && route.stopDwell);
    return Object.prototype.hasOwnProperty.call(stored, stopId) ? stored[stopId] : DEFAULT_DWELL_MINUTES;
}

export function isDwellEntered(route, stopId) {
    const stored = normalizeStopDwell(route && route.stopDwell);
    return Object.prototype.hasOwnProperty.call(stored, stopId);
}

// Immutable setter. `null` means "go back to the default" and removes the entry, so a cleared field
// and an entered 0 stay different things.
export function setStopDwell(route, stopId, minutes) {
    const next = { ...((route && route.stopDwell) || {}) };
    if (!stopId) return next;
    const value = minutes === null || minutes === undefined || minutes === '' ? null : clampDwell(minutes);
    if (value === null) delete next[stopId];
    else next[stopId] = value;
    return normalizeStopDwell(next);
}

// The whole picture for one route, in the order the vehicle meets the pauses.
export function routeDwell(route) {
    const occurrences = endStopOccurrences(route);
    const seen = new Map();
    const rows = occurrences.map((occurrence, order) => {
        // The same stop can be reached twice in a lap (A...B...A with A also marked): one figure,
        // but it pauses twice, so the total must count it twice.
        const visit = (seen.get(occurrence.stopId) || 0) + 1;
        seen.set(occurrence.stopId, visit);
        return {
            stopId: occurrence.stopId,
            index: occurrence.index,
            order,
            visit,
            minutes: dwellForStop(route, occurrence.stopId),
            entered: isDwellEntered(route, occurrence.stopId)
        };
    });
    const totalMinutes = rows.reduce((sum, row) => sum + row.minutes, 0);
    return {
        rows,
        totalMinutes,
        endStopCount: seen.size,
        pauseCount: rows.length,
        hasEndStops: occurrences.length > 0,
        anyEntered: rows.some(r => r.entered)
    };
}

// The one number the fleet needs.
export function dwellMinutes(route) {
    return routeDwell(route).totalMinutes;
}

export function describeDwell(route) {
    const dwell = routeDwell(route);
    if (!dwell.hasEndStops) {
        return {
            ...dwell,
            label: 'no end stops, so no standing time is added',
            provenance: 'none'
        };
    }
    const parts = dwell.rows.map(row => `${row.minutes} min`);
    const uniq = new Set(dwell.rows.map(r => r.minutes));
    const label = uniq.size === 1
        ? `${dwell.rows[0].minutes} min at ${dwell.pauseCount === 1 ? 'the end stop' : `each of ${dwell.pauseCount} end-stop visits`}`
        : `${dwell.totalMinutes} min across ${dwell.pauseCount} end-stop visits`;
    return {
        ...dwell,
        label,
        parts,
        provenance: dwell.anyEntered ? 'entered' : 'default',
        isDefault: !dwell.anyEntered
    };
}
