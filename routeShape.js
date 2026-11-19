// routeShape.js — what SHAPE a route's stop list has, read from the list itself.
//
// The problem it exists for (owner, 2026-02-19): a route only closes a leg at a stop flagged
// as an end stop. Routes without a second flag — route 74 has 109 stop references and ONE flag —
// become a single leg from first stop to last, so the allocation offers, as candidates for one
// place pair, stop pairs from opposite halves of the route: "ride to the far terminal and come
// back to the place you wanted". Those trips are physically available, which is why forbidding
// them outright is wrong, but nobody makes them.
//
// The owner's rule for telling the shapes apart: routes never repeat a STOP, but they do repeat a
// PLACE. So a place appearing in two separate runs is the signal, and what matters is what lies
// between the runs:
//
//   * a corridor already passed  -> the bus turned round; the far end is a real boundary
//   * new ground                  -> the bus looped; there is NO boundary, the loop is part of the line
//   * nothing repeats at all      -> a plain line, or a ring that never revisits a place
//
// The measurements below are what separate those, and they are reported rather than hidden: the
// thresholds are PROVISIONAL until they have been checked against the department's own routes.
// Nothing here changes any number by itself — the classification is a description.
import { getDistance } from './geo.js';

// Two stops closer than this are treated as the same kerb: the outbound and return platforms of
// one place sit across a street from each other, typically 20-50 m apart.
export const TWIN_RADIUS_KM = 0.06;

// Provisional cuts for the PLACE-level tests, which are the decisive ones. A retraced corridor
// comes back over most of the corridor (coverage near 1) and does so in reverse order. A one-way
// loop also revisits places, but only a minority of them, and not in reverse order.
// Measured, not assumed: on the department's own routes the coordinate test below proved useless
// (return stops are further than 60 m from their outbound twins), while these two separated
// out-and-back from loop cleanly.
export const SUFFIX_COVERAGE_CUT = 0.6;
export const REVERSE_ORDER_CUT = 0.6;

// A ring whose ends meet: the bus finishes where it started.
export const CLOSED_TOLERANCE_KM = 0.25;

/**
 * Runs of the same place along the route: consecutive stops belonging to one place collapse into
 * one run, so a three-platform interchange is one entry, not three.
 * [{ placeId, start, end, length }] where start/end are indices into `refs`.
 */
export function placeRuns(refs, placeOfStop) {
    const runs = [];
    for (let i = 0; i < (refs || []).length; i++) {
        const ref = refs[i];
        const placeId = ref && placeOfStop ? placeOfStop[ref.id] : null;
        if (!placeId) continue;
        const last = runs[runs.length - 1];
        if (last && last.placeId === placeId && last.end === i - 1) {
            last.end = i;
            last.length += 1;
        } else {
            runs.push({ placeId, start: i, end: i, length: 1 });
        }
    }
    return runs;
}

function coordsOf(refs, stopById) {
    const out = [];
    for (let i = 0; i < (refs || []).length; i++) {
        const stop = stopById ? stopById[refs[i] && refs[i].id] : null;
        const lat = stop ? parseFloat(stop.lat) : NaN;
        const lon = stop ? parseFloat(stop.lon) : NaN;
        out.push(Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null);
    }
    return out;
}

/**
 * Classify a route's stop list.
 *
 * Returns { shape, provisional, boundaryIndex, boundaryPlaceId, repeated, metrics }.
 *   shape          'linear' | 'circular' | 'out-and-back' | 'loop'
 *   boundaryIndex  index into `refs` where a derived leg boundary belongs, or null
 *
 * `out-and-back` is the ONLY shape that earns a boundary. A one-way loop keeps travelling past its
 * widest point, and the owner was explicit that a trip like C->B3 or C->A is real service there:
 * cutting the leg at the widest point would delete those trips, not tidy them up.
 */
export function classifyRoute(refs, { placeOfStop, stopById } = {}) {
    const list = Array.isArray(refs) ? refs : [];
    const runs = placeRuns(list, placeOfStop || {});
    const coords = coordsOf(list, stopById || {});

    const lastIndexOf = new Map();
    for (const run of runs) lastIndexOf.set(run.placeId, (lastIndexOf.get(run.placeId) || 0) + 1);
    const repeated = runs
        .filter(run => lastIndexOf.get(run.placeId) > 1)
        .map(run => run.placeId);

    // The furthest point is measured FROM THE START, not along the path: path length always grows,
    // so "furthest along the route" would name the last stop of every route and the turnaround
    // would never be found. Distance from the origin peaks at the top of the loop or the end of
    // the corridor, which is the point worth testing.
    const first = coords.find(Boolean) || null;
    const fromStart = coords.map(c => (c && first ? getDistance(first.lat, first.lon, c.lat, c.lon) : null));
    let boundaryIndex = null;
    let furthest = -1;
    for (let i = 0; i < fromStart.length; i++) {
        if (fromStart[i] != null && fromStart[i] > furthest) { furthest = fromStart[i]; boundaryIndex = i; }
    }

    // Retracing: a stop after the furthest point that sits beside a stop at or before it. This is
    // what "the bus comes back the same way" looks like in coordinates, and it does not care
    // whether the return direction uses different stop records — which is exactly the network's
    // shape (no repeated stops, repeated places).
    let afterCount = 0;
    let twins = 0;
    if (boundaryIndex != null && boundaryIndex >= 0) {
        for (let i = boundaryIndex + 1; i < coords.length; i++) {
            const here = coords[i];
            if (!here) continue;
            afterCount++;
            let twin = false;
            for (let j = 0; j <= boundaryIndex && !twin; j++) {
                const there = coords[j];
                if (!there) continue;
                if (getDistance(here.lat, here.lon, there.lat, there.lon) <= TWIN_RADIUS_KM) twin = true;
            }
            if (twin) twins++;
        }
    }
    const usableStops = coords.filter(Boolean).length;
    const retracedStopShare = usableStops > 0 ? twins / usableStops : 0;

    // How much of what comes after the furthest point is a place the route already served.
    const seenBefore = new Set();
    for (let i = 0; i <= (boundaryIndex == null ? -1 : boundaryIndex); i++) {
        const placeId = placeOfStop ? placeOfStop[list[i] && list[i].id] : null;
        if (placeId) seenBefore.add(placeId);
    }
    const suffixPlaces = new Set();
    const suffixReused = new Set();
    for (let i = (boundaryIndex == null ? 0 : boundaryIndex + 1); i < list.length; i++) {
        const placeId = placeOfStop ? placeOfStop[list[i] && list[i].id] : null;
        if (!placeId) continue;
        suffixPlaces.add(placeId);
        if (seenBefore.has(placeId)) suffixReused.add(placeId);
    }
    const suffixReuseRatio = suffixPlaces.size > 0 ? suffixReused.size / suffixPlaces.size : 0;

    // Of the places the route serves BEFORE its widest point, how many does it come back through?
    // A corridor served both ways covers nearly all of them; a loop that closes back onto one place
    // covers only that place and whatever lies between. This is the test that survived contact with
    // the real network, and it is the one the owner proposed: retrace by PLACES.
    const prefixFirst = new Map();
    for (let i = 0; i <= (boundaryIndex == null ? -1 : boundaryIndex); i++) {
        const placeId = placeOfStop ? placeOfStop[list[i] && list[i].id] : null;
        if (placeId && !prefixFirst.has(placeId)) prefixFirst.set(placeId, prefixFirst.size);
    }
    const suffixSequence = [];
    for (let i = (boundaryIndex == null ? 0 : boundaryIndex + 1); i < list.length; i++) {
        const placeId = placeOfStop ? placeOfStop[list[i] && list[i].id] : null;
        if (!placeId) continue;
        if (suffixSequence[suffixSequence.length - 1] !== placeId) suffixSequence.push(placeId);
    }
    let coveredBySuffix = 0;
    for (const placeId of prefixFirst.keys()) if (suffixPlaces.has(placeId)) coveredBySuffix++;
    const suffixCoverage = prefixFirst.size > 0 ? coveredBySuffix / prefixFirst.size : 0;

    // And is it walked backwards? Consecutive places that both occur before the widest point should
    // step back through their original order, because the bus is going home the way it came.
    let comparable = 0;
    let steppingBack = 0;
    for (let k = 1; k < suffixSequence.length; k++) {
        const before = prefixFirst.get(suffixSequence[k - 1]);
        const now = prefixFirst.get(suffixSequence[k]);
        if (before == null || now == null) continue;
        comparable++;
        if (now < before) steppingBack++;
    }
    const reverseOrderScore = comparable > 0 ? steppingBack / comparable : 0;

    // Does the route finish where it started? A ring with no repeated place is still a ring, and
    // the owner was clear that it simply has no boundary.
    const last = [...coords].reverse().find(Boolean) || null;
    const closed = !!(first && last && getDistance(first.lat, first.lon, last.lat, last.lon) <= CLOSED_TOLERANCE_KM);

    let shape;
    if (repeated.length === 0) shape = closed ? 'circular' : 'linear';
    else if (suffixCoverage >= SUFFIX_COVERAGE_CUT && reverseOrderScore >= REVERSE_ORDER_CUT) shape = 'out-and-back';
    else shape = 'loop';

    const boundary = shape === 'out-and-back' ? boundaryIndex : null;
    return {
        shape,
        // Read the numbers before trusting the label: the cut is ours, not the department's.
        provisional: true,
        boundaryIndex: boundary,
        boundaryPlaceId: boundary == null ? null : (placeOfStop ? placeOfStop[list[boundary] && list[boundary].id] : null) || null,
        repeated,
        metrics: {
            stopCount: list.length,
            usableStops,
            placeCount: new Set(runs.map(r => r.placeId)).size,
            runCount: runs.length,
            repeatedPlaceCount: repeated.length,
            furthestStopShare: usableStops > 1 && boundaryIndex != null ? boundaryIndex / (usableStops - 1) : null,
            retracedStopShare,
            suffixReuseRatio,
            suffixCoverage,
            reverseOrderScore,
            closed
        }
    };
}

// Indices of the leg boundaries the model should use: the planner's explicit end stops when there
// are two or more (explicit always wins), otherwise a derived boundary when the shape has one.
export function legBoundaries(refs, { placeOfStop, stopById } = {}) {
    const list = Array.isArray(refs) ? refs : [];
    const explicit = [];
    for (let i = 0; i < list.length; i++) if (list[i] && list[i].isEndStop) explicit.push(i);
    if (explicit.length >= 2) return { indices: explicit, source: 'explicit', shape: null };
    const classified = classifyRoute(list, { placeOfStop, stopById });
    if (classified.boundaryIndex != null) {
        return { indices: [...new Set([...explicit, classified.boundaryIndex])].sort((a, b) => a - b), source: 'derived', shape: classified };
    }
    return { indices: explicit, source: explicit.length ? 'explicit' : 'none', shape: classified };
}
