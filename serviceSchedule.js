// serviceSchedule.js — three ways to describe a route's service, one departure list.
//
// The department has detailed timetables for some routes and headway rules for the
// rest, so mixing is the normal case (AGENTS.md §8d D5). All three modes therefore
// expand into the SAME internal departure list, and every downstream number —
// waiting time, capacity, span, vehicles needed — is computed one way regardless of
// how the route was described. Divergence between the cheap path and the detailed
// path is the classic rot in tools like this; a single expansion is the defence.
//
// Modes:
//   'headway'    a single headway across the span — simple circulation
//   'timetable'  explicit departure minutes
// A headway service may also carry `headwayBands` (different headway in AM peak,
// interpeak, PM peak, night), which is how most real "simplistic" operations are
// actually described. Bands expand into the same departure list as everything else.
//
// Waiting time is COMPUTED from the resulting departures, not assumed (D9):
// for a passenger arriving at a random moment within the span,
//     E[wait] = Σ gap² / (2 × span)
// which equals headway/2 for perfectly regular service and is WORSE for bunched or
// irregular service. A headway-only model cannot see that, which is the point.
//
// Everything here is pure schedule arithmetic. Nothing in this module knows about
// demand, capacity levels or the map.

import { timeToMinutes, minutesToTime, snapMinutes, MINUTES_PER_DAY, DEFAULT_FLAT_WINDOW } from './demandProfiles.js';
import { endStopIds } from './stopDwell.js';

export const SERVICE_MODES = ['headway', 'timetable', 'fleet'];
export const DEFAULT_SERVICE_SPAN = [DEFAULT_FLAT_WINDOW[0], DEFAULT_FLAT_WINDOW[1]];
// A guard against a mistyped headway ("0.01 min") generating an absurd departure list.
export const MAX_DEPARTURES_PER_DIRECTION = 2000;
export const MIN_HEADWAY_MIN = 1;
// schema 23: two independent sets, each with the owner's ceiling of five. A stop can be both a
// starting and an ending boundary; the marks mean different garage movements.
export const MAX_START_BOUNDARIES = 5;
export const MAX_END_BOUNDARIES = 5;
// Kept as an alias for callers that only know the v22 cap name.
export const MAX_BLOCK_BOUNDARIES = MAX_START_BOUNDARIES;

const BOUNDARY_KEYS = Object.freeze({
    start: 'startBoundaries',
    end: 'endBoundaries'
});

export function boundaryKey(kind) {
    return BOUNDARY_KEYS[kind] || null;
}

// The ONE cap message, so the stop-list toggle, the importer and the harness cannot disagree about
// why a sixth mark was refused. Returns null when the stop may be added (already declared is a
// removal, not an addition). The first/last stops are ordinary candidates once the planner has
// explicitly marked them; a removal may always remove the last mark, and generation then reports
// that it has no boundary to start from rather than silently inventing one.
export function boundaryRefusal(route, stopId, kind = 'start') {
    const key = boundaryKey(kind);
    if (!key) return 'unknown boundary kind';
    const list = Array.isArray(route && route[key]) ? route[key] : [];
    if (list.includes(stopId)) return null;
    const cap = kind === 'start' ? MAX_START_BOUNDARIES : MAX_END_BOUNDARIES;
    if (list.length >= cap) {
        return `this route already has ${cap} ${kind === 'start' ? 'starting' : 'ending'} boundaries; remove one before adding another`;
    }
    return null;
}

// The set a generated run uses when the planner has declared more than one: the first starting
// boundary in route order and the last ending boundary in route order. These are the route's
// operational garage ends; the other marks are choices for a hand-written timetable.
export function primaryStartBoundary(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    const order = new Map();
    refs.forEach((ref, index) => { if (ref && ref.id && !order.has(ref.id)) order.set(ref.id, index); });
    const list = Array.isArray(route && route.startBoundaries) ? route.startBoundaries : [];
    let best = null;
    let bestIndex = Infinity;
    for (const id of list) {
        const index = order.get(id);
        if (index == null || index >= bestIndex) continue;
        best = id;
        bestIndex = index;
    }
    return best;
}

export function primaryEndBoundary(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    const order = new Map();
    refs.forEach((ref, index) => { if (ref && ref.id) order.set(ref.id, index); });
    const list = Array.isArray(route && route.endBoundaries) ? route.endBoundaries : [];
    let best = null;
    let bestIndex = -Infinity;
    for (const id of list) {
        const index = order.get(id);
        if (index == null || index <= bestIndex) continue;
        best = id;
        bestIndex = index;
    }
    return best;
}

function clampSpan(from, to) {
    const f = Math.max(0, Math.min(MINUTES_PER_DAY, Number.isFinite(from) ? from : DEFAULT_SERVICE_SPAN[0]));
    const t = Math.max(0, Math.min(MINUTES_PER_DAY, Number.isFinite(to) ? to : DEFAULT_SERVICE_SPAN[1]));
    return [Math.floor(f), Math.ceil(t)];
}

// Snap a list of departure minutes: on the 15-minute grid would be too coarse for a
// real timetable, so departures keep exact minutes and are only clamped/sorted/deduped.
// The slot grid governs DEMAND blocks, not schedules (AGENTS.md §8d D7).
function normalizeDepartureList(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
        const n = typeof raw === 'number' ? raw : timeToMinutes(raw);
        if (!Number.isFinite(n)) continue;
        const minute = Math.round(Math.max(0, Math.min(MINUTES_PER_DAY, n)));
        if (seen.has(minute)) continue;
        seen.add(minute);
        out.push(minute);
    }
    out.sort((a, b) => a - b);
    return out.slice(0, MAX_DEPARTURES_PER_DIRECTION);
}

// schema 22: a run is a SLOT minute at the route's first stop, plus an optional start and end
// boundary. The three persisted arrays are normalised as ONE list of records BEFORE dedupe/sort, so
// a start can never drift onto another run's minute. A boundary is a stop id (or null = the route's
// own first/last stop); this function has no route, so it aligns and orders but does not decide
// whether an id is a declared boundary — workspaceMigrations.repairRouteBoundaries() does that with
// the route in hand, and the UI refuses before saving.
function normalizeDepartureRecords(svc) {
    const rawDepartures = Array.isArray(svc.departures) ? svc.departures : [];
    const rawStarts = Array.isArray(svc.departureStarts) ? svc.departureStarts : [];
    const rawEnds = Array.isArray(svc.departureEnds) ? svc.departureEnds : [];
    const records = [];
    for (let i = 0; i < rawDepartures.length; i++) {
        const raw = rawDepartures[i];
        const n = typeof raw === 'number' ? raw : timeToMinutes(raw);
        if (!Number.isFinite(n)) continue;
        const minute = Math.round(Math.max(0, Math.min(MINUTES_PER_DAY, n)));
        records.push({
            minute,
            start: boundaryId(rawStarts[i]),
            end: boundaryId(rawEnds[i])
        });
    }
    records.sort((a, b) => a.minute - b.minute);
    const seen = new Set();
    const out = [];
    for (const record of records) {
        if (seen.has(record.minute)) continue;
        seen.add(record.minute);
        out.push(record);
        if (out.length >= MAX_DEPARTURES_PER_DIRECTION) break;
    }
    const minutes = out.map(record => record.minute);
    const starts = out.map(record => record.start);
    const ends = out.map(record => record.end);
    const any = starts.some(Boolean) || ends.some(Boolean);
    return {
        minutes,
        starts: any ? starts : [],
        ends: any ? ends : []
    };
}

function boundaryId(raw) {
    if (raw == null) return null;
    if (typeof raw !== 'string') return null;
    const id = raw.trim();
    return id || null;
}

// THE ONE conversion pair between a slot (minutes at the route's first stop) and the clock at a stop.
// `offsetMinutes` comes from vehiclePositions.stopOffsetsOfRoute().offsets — never from a second
// arithmetic path, because a typed time and a displayed time must round-trip to the same slot.
export function departureSlotOf(timeAtStop, offsetMinutes) {
    const n = typeof timeAtStop === 'number' ? timeAtStop : timeToMinutes(timeAtStop);
    const offset = Number(offsetMinutes);
    if (!Number.isFinite(n) || !Number.isFinite(offset)) return null;
    return Math.round(Math.max(0, Math.min(MINUTES_PER_DAY, n - offset)));
}

export function timeAtStopOf(slot, offsetMinutes) {
    const minute = Number(slot);
    const offset = Number(offsetMinutes);
    if (!Number.isFinite(minute) || !Number.isFinite(offset)) return null;
    return minute + offset;
}

// Which runs serve a zero-based stop position. `starts` and `ends` are parallel to the run list and
// hold NUMERIC stop positions (resolve a boundary id to its position first); null/absent means the
// route's first/last stop. ONE helper, so capacity, loads, observations, the animation and duties
// cannot each invent their own comparison.
export function runsServingStop(starts, ends, stopIndex) {
    const index = Number(stopIndex);
    if (!Number.isFinite(index) || index < 0) return [];
    const startList = Array.isArray(starts) ? starts : [];
    const endList = Array.isArray(ends) ? ends : [];
    const count = Math.max(startList.length, endList.length);
    const out = [];
    for (let i = 0; i < count; i++) {
        const rawStart = startList[i];
        const rawEnd = endList[i];
        const start = rawStart == null || !Number.isFinite(Number(rawStart)) ? 0 : Number(rawStart);
        const end = rawEnd == null || !Number.isFinite(Number(rawEnd)) ? Infinity : Number(rawEnd);
        if (index >= start && index <= end) out.push(i);
    }
    return out;
}

export function normalizeService(raw) {
    const svc = (raw && typeof raw === 'object') ? raw : {};
    const mode = SERVICE_MODES.includes(svc.mode) ? svc.mode : 'headway';

    let span = Array.isArray(svc.span) && svc.span.length === 2
        ? clampSpan(Number(svc.span[0]), Number(svc.span[1]))
        : DEFAULT_SERVICE_SPAN.slice();
    if (!(span[1] > span[0])) span = DEFAULT_SERVICE_SPAN.slice();

    const headwayMin = Number.isFinite(Number(svc.headwayMin)) && Number(svc.headwayMin) >= MIN_HEADWAY_MIN
        ? Number(svc.headwayMin)
        : 15;

    // 'fleet' mode: no target headway, just how many buses the depot can give this route. The
    // headway is then whatever those buses can sustain, which is cycle time / buses — see
    // fleetHeadwayMinutes. Kept as the raw count so a travel-time edit re-derives the frequency
    // instead of leaving a stale one behind.
    const fleetSize = Number.isFinite(Number(svc.fleetSize)) && Number(svc.fleetSize) >= 1
        ? Math.floor(Number(svc.fleetSize))
        : null;

    // Band headways: each band is [from, to) with its own headway. Bands, when present,
    // define the service span, so a contradictory span cannot survive normalisation.
    const bands = [];
    if (Array.isArray(svc.headwayBands)) {
        for (const raw of svc.headwayBands) {
            if (!raw || typeof raw !== 'object') continue;
            const from = Math.round(Math.max(0, Math.min(MINUTES_PER_DAY, Number(raw.from))));
            const to = Math.round(Math.max(0, Math.min(MINUTES_PER_DAY, Number(raw.to))));
            const h = Number(raw.headwayMin);
            if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from)) continue;
            if (!Number.isFinite(h) || h < MIN_HEADWAY_MIN) continue;
            bands.push({ from, to, headwayMin: h });
        }
        bands.sort((a, b) => a.from - b.from);
        if (bands.length) span = [bands[0].from, bands[bands.length - 1].to];
    }

    const departures = normalizeDepartureList(svc.departures);
    const records = mode === 'timetable'
        ? normalizeDepartureRecords(svc)
        : { minutes: departures, starts: [], ends: [] };
    const rawReturn = normalizeDepartureList(svc.departuresReturn);

    return {
        mode,
        vehicleId: (typeof svc.vehicleId === 'string' && svc.vehicleId) ? svc.vehicleId : null,
        span,
        headwayMin,
        fleetSize,
        headwayBands: bands,
        departures: records.minutes,
        departureStarts: records.starts,
        departureEnds: records.ends,
        departuresReturn: rawReturn,
        // True when the return direction was not described separately and is assumed to
        // mirror the outbound list. The UI must show this rather than imply measurement.
        assumedReturn: rawReturn.length === 0
    };
}

// The headway a given fleet can sustain: the cycle is one lap out and back plus the standing time
// at the ends, and every extra bus cuts the gap. Deliberately NOT a target — the department says
// how many buses it has, and the tool works out what that means rather than the reverse.
export function fleetHeadwayMinutes(fleetSize, cycleMinutes) {
    const buses = Number(fleetSize);
    const cycle = Number(cycleMinutes);
    if (!(buses >= 1) || !(cycle > 0)) return null;
    return cycle / buses;
}

function departuresFromFleet(service, cycleMinutes) {
    const headway = fleetHeadwayMinutes(service.fleetSize, cycleMinutes);
    if (headway == null) return [];
    const { span } = service;
    const out = [];
    // k * headway rather than repeated addition, so a fractional headway cannot drift
    // (17.5 minutes repeated 40 times is not the same as 40 x 17.5).
    for (let k = 0; out.length < MAX_DEPARTURES_PER_DIRECTION; k++) {
        const minute = span[0] + k * headway;
        // The epsilon matters: 960 min ÷ (64/3) is exactly 45 departures, but in floating point the
        // 45th lands at 1379.9999999999998 and would squeeze in a 46th departure at the closing
        // minute. A span boundary is not a departure.
        if (minute >= span[1] - 1e-9) break;
        out.push(Math.round(minute));
    }
    return normalizeDepartureList(out);
}

// The generated modes expand DEPARTURE SLOTS from span[0]. The upper span is the last ARRIVAL,
// and buildRuns() drops a slot whose journey would arrive after it; this function deliberately does
// not know the running time, so a band's `to` stays a departure bound until that trim.
function departuresFromHeadway(service) {
    const { headwayMin, span, headwayBands } = service;
    const out = [];
    if (headwayBands.length) {
        // A band is an explicit exception. Between two bands the route still runs at its ALL-DAY
        // headway, so a hole in the band list is a frequency choice, not a gap in service. Without
        // this, 07:00-09:00 every 8 and 17:00-19:00 every 8 left 09:00-17:00 with no bus at all,
        // although those hours are inside the route's own service span. The gap is filled until the
        // next band starts; the band itself still wins inside its own [from, to) window.
        let cursor = headwayBands[0].from;
        for (const band of headwayBands) {
            if (band.from > cursor) {
                for (let m = cursor; m < band.from && out.length < MAX_DEPARTURES_PER_DIRECTION; m += headwayMin) {
                    out.push(Math.round(m));
                }
            }
            for (let m = band.from; m < band.to && out.length < MAX_DEPARTURES_PER_DIRECTION; m += band.headwayMin) {
                out.push(Math.round(m));
            }
            cursor = Math.max(cursor, band.to);
        }
    } else {
        for (let m = span[0]; m < span[1] && out.length < MAX_DEPARTURES_PER_DIRECTION; m += headwayMin) {
            out.push(Math.round(m));
        }
    }
    return normalizeDepartureList(out);
}

// The single expansion every downstream number is computed from.
export function expandDepartures(service, context = {}) {
    const svc = normalizeService(service);
    const out = svc.mode === 'timetable'
        ? svc.departures
        : (svc.mode === 'fleet' ? departuresFromFleet(svc, context.cycleMinutes) : departuresFromHeadway(svc));
    // ONE list of departures from the FIRST stop. A route's stop list already contains the way back
    // where there is one, so there is no second direction to expand (owner, 2026-02-19: "buses must
    // simply follow the stops of the route, there's no such thing as mirroring that you need to
    // draw"). A loop worked both ways is two routes.
    //
    // `ret` is still returned, but it is the SAME list and `assumedReturn` says so, so a caller that
    // plots a "return direction" can see it was never separate data. Drawing it as a second set of
    // vehicles was the mistake: it put invented buses on the map.
    //
    // schema 22: `starts`/`ends` are parallel to `out`; null means the route's first/last stop, and
    // an empty list means every run is full-route (which is what headway/fleet always store). A
    // caller that needs numeric positions resolves the ids against its own route.
    const timetable = svc.mode === 'timetable';
    return {
        out,
        starts: timetable && Array.isArray(svc.departureStarts) ? svc.departureStarts : [],
        ends: timetable && Array.isArray(svc.departureEnds) ? svc.departureEnds : [],
        ret: out,
        assumedReturn: true,
        needsCycle: svc.mode === 'fleet' && !(Number(context.cycleMinutes) > 0)
    };
}

// E[wait] = Σ gap² / (2 × span) over gaps that tile the span. For perfectly regular
// service this is exactly headway/2; irregular service scores worse, correctly.
export function expectedWaitMinutes(departures, span) {
    const list = Array.isArray(departures) ? departures.slice().sort((a, b) => a - b) : [];
    if (!list.length) return null;
    const from = Number.isFinite(span && span[0]) ? span[0] : list[0];
    const to = Number.isFinite(span && span[1]) ? span[1] : list[list.length - 1];
    const spanLength = to - from;
    if (!(spanLength > 0)) return null;
    let sumSquares = 0;
    let prev = from;
    for (const d of list) {
        const cur = Math.max(from, Math.min(to, d));
        const gap = cur - prev;
        sumSquares += gap * gap;
        prev = Math.max(prev, cur);
    }
    const tail = to - prev;
    sumSquares += tail * tail;
    return sumSquares / (2 * spanLength);
}

// ── Waiting as a route-choice weight ─────────────────────────────
//
// The route logit weights a route by exp(-beta * T). Waiting is part of T for the passenger, but
// it is a DISTRIBUTION, not a number: the same route is a 1-minute wait for one rider and an
// 18-minute wait for the next. Averaging the wait and then exponentiating biases against
// infrequent routes (exp is convex: E[share(w)] >= share(E[w])), which at the app's default
// sensitivity costs a 20-minute route about six points of share against a 10-minute one.
//
// So what the logit needs is the WEIGHT ITSELF, E[exp(-beta * wait)]. It depends only on the
// route's departures and the window being looked at — never on where the rider is going — so it
// is ONE number per route per window, and no per-pair work appears anywhere.
//
// Waiting is allowed to cross the window boundary: the last arrivals of a period wait for the
// first bus of the next one (or of the next day). Pretending otherwise would make the last
// departure of a period free.
export function waitWeight(departures, { startMin = 0, lengthMin = MINUTES_PER_DAY, beta = 0.15 } = {}) {
    const span = Number(lengthMin);
    const b = Number(beta);
    if (!(span > 0) || !(b > 0)) return 0;
    const list = (Array.isArray(departures) ? departures : [])
        .map(Number)
        .filter(d => Number.isFinite(d) && d >= 0)
        .sort((x, y) => x - y);
    if (!list.length) return 0;

    const start = Number(startMin) || 0;
    const end = start + span;
    // Departures inside the window, plus a copy of every departure a day later, so an arrival after
    // the last bus still finds one. A route that does not run at all after this window therefore
    // scores a vanishing weight rather than an infinite one — the logit prices it out by itself.
    const extended = [];
    for (const d of list) if (d >= start) extended.push(d);
    for (const d of list) extended.push(d + MINUTES_PER_DAY);
    extended.sort((x, y) => x - y);

    let total = 0;
    let prev = start;
    for (const d of extended) {
        if (d <= start) continue;
        const hi = Math.min(d, end);
        if (hi > prev) {
            // Arrivals t in [prev, hi] all wait for THIS departure: integral of exp(-b*(d-t)) dt.
            total += (Math.exp(-b * (d - hi)) - Math.exp(-b * (d - prev))) / b;
            prev = hi;
        }
        if (prev >= end) break;
    }
    const weight = total / span;
    return weight > 0 ? Math.min(1, weight) : 0;
}

/**
 * The minutes of wait that reproduce the exact weight inside an exp(-beta * T) logit.
 *
 * exp(-beta * (T + p)) = exp(-beta * T) * weight, so `p = -ln(weight) / beta`. It is always at
 * least the mean wait (Jensen), which is the price of charging one number and the reason the
 * number must not be the mean itself.
 *
 * Returns Infinity when the route has no departure that can be reached at all — the caller then
 * drops it from that window's choice set, since a zero-frequency option is not a choice.
 */
export function waitPenaltyMinutes(departures, options = {}) {
    const b = Number(options.beta);
    if (!(b > 0)) return 0;
    const weight = waitWeight(departures, options);
    if (!(weight > 0)) return Infinity;
    return -Math.log(weight) / b;
}

function gapStats(departures, span) {
    const list = Array.isArray(departures) ? departures.slice().sort((a, b) => a - b) : [];
    if (!list.length) return { maxGap: null, meanHeadway: null };
    let maxGap = 0;
    let prev = Number.isFinite(span && span[0]) ? span[0] : list[0];
    for (const d of list) { maxGap = Math.max(maxGap, d - prev); prev = d; }
    const spanLength = (Number.isFinite(span && span[1]) ? span[1] : list[list.length - 1]) -
        (Number.isFinite(span && span[0]) ? span[0] : list[0]);
    return {
        maxGap,
        meanHeadway: list.length > 1 || spanLength > 0
            ? (spanLength > 0 ? spanLength / list.length : null)
            : null
    };
}

export function serviceStats(service, context = {}) {
    const svc = normalizeService(service);
    const { out, ret, assumedReturn } = expandDepartures(svc, context);
    const outGaps = gapStats(out, svc.span);
    const retGaps = gapStats(ret, svc.span);
    const spanMinutes = Math.max(0, svc.span[1] - svc.span[0]);
    return {
        mode: svc.mode,
        span: svc.span,
        spanHours: spanMinutes / 60,
        vehicleId: svc.vehicleId,
        departures: out.length,
        returnDepartures: ret.length,
        assumedReturn,
        departuresPerHour: spanMinutes > 0 ? out.length / (spanMinutes / 60) : null,
        meanHeadway: outGaps.meanHeadway,
        maxGap: outGaps.maxGap,
        returnMaxGap: retGaps.maxGap,
        expectedWaitOut: expectedWaitMinutes(out, svc.span),
        expectedWaitReturn: expectedWaitMinutes(ret, svc.span)
    };
}

export function validateService(service, context = {}) {
    const errors = [];
    const svc = normalizeService(service);
    if (!SERVICE_MODES.includes((service && service.mode) || 'headway')) {
        errors.push(`unknown mode "${service && service.mode}"`);
    }
    if (!(svc.span[1] > svc.span[0])) errors.push('service span is empty');
    if (svc.mode === 'headway') {
        if (svc.headwayBands.length) {
            for (const [i, band] of svc.headwayBands.entries()) {
                if (band.headwayMin < MIN_HEADWAY_MIN) errors.push(`headway band ${i + 1} is faster than ${MIN_HEADWAY_MIN} min`);
            }
        } else if (!(svc.headwayMin >= MIN_HEADWAY_MIN)) {
            errors.push(`headway must be at least ${MIN_HEADWAY_MIN} min`);
        }
    }
    if (svc.mode === 'timetable' && svc.departures.length === 0) {
        errors.push('timetable mode has no departures');
    }
    // schema 22: a start/end is checked ONLY when the caller supplied the route. Without a route
    // there is nothing to check against, and guessing a boundary list would be worse than silence.
    const route = context.route;
    if (svc.mode === 'timetable' && route && typeof route === 'object'
        && (svc.departureStarts.length || svc.departureEnds.length)) {
        const refs = Array.isArray(route.stopRefs) ? route.stopRefs.filter(ref => ref && ref.id) : [];
        const ids = refs.map(ref => ref.id);
        const position = new Map();
        ids.forEach((id, index) => { if (!position.has(id)) position.set(id, index); });
        const startSet = new Set((Array.isArray(route.startBoundaries) ? route.startBoundaries : [])
            .map(id => String(id || '')).filter(id => position.has(id)));
        const endSet = new Set((Array.isArray(route.endBoundaries) ? route.endBoundaries : [])
            .map(id => String(id || '')).filter(id => position.has(id)));
        // A run may start or finish at any designated END STOP without a boundary mark. End stops
        // are where the route turns; boundaries are where a bus enters or leaves service.
        const ends = new Set(endStopIds(route).filter(id => position.has(id)));
        const allowedStart = (id) => id === ids[0] || ends.has(id) || startSet.has(id);
        const allowedEnd = (id) => id === ids[ids.length - 1] || ends.has(id) || endSet.has(id);
        for (let i = 0; i < svc.departures.length; i++) {
            const minute = minutesToTime(svc.departures[i]);
            const start = svc.departureStarts[i] || null;
            const end = svc.departureEnds[i] || null;
            if (start != null && !allowedStart(start)) {
                errors.push(`the run at ${minute} starts at ${start}, which is not an end stop, the route's first stop or a declared starting boundary`);
            }
            if (end != null && !allowedEnd(end)) {
                errors.push(`the run at ${minute} ends at ${end}, which is not an end stop, the route's last stop or a declared ending boundary`);
            }
            if (start != null && end != null && position.has(start) && position.has(end)) {
                const from = position.get(start);
                // The END may be a loop terminus that occurs twice: the run reaches the LAST copy.
                const to = ids.lastIndexOf(end);
                if (to < from) {
                    errors.push(`the run at ${minute} ends upstream of where it starts (${end} comes before ${start} on the route)`);
                } else if (to === from) {
                    errors.push(`the run at ${minute} starts and ends at ${start}, so it has no journey`);
                }
            }
        }
    }
    if (svc.mode === 'fleet') {
        // Fleet-derived service is a promise that the depots can be trusted: the headway is not a
        // target, it is the consequence of the cycle time and the buses given. Say so when either
        // is missing rather than inventing a frequency.
        const cycle = Number(context.cycleMinutes);
        if (!svc.fleetSize) {
            errors.push('fleet mode needs the number of buses assigned to the route');
        } else if (!(cycle > 0)) {
            errors.push('fleet mode needs the route\u2019s cycle time (travel out, turn around, travel back)');
        } else {
            const headway = fleetHeadwayMinutes(svc.fleetSize, cycle);
            if (headway < MIN_HEADWAY_MIN) {
                errors.push(`${svc.fleetSize} buses on a ${Math.round(cycle)}-minute cycle means a headway of ${headway.toFixed(1)} min, faster than the ${MIN_HEADWAY_MIN}-minute floor`);
            }
            if (svc.span[1] > svc.span[0] && headway > 0 && (svc.span[1] - svc.span[0]) / headway > MAX_DEPARTURES_PER_DIRECTION) {
                errors.push(`${svc.fleetSize} buses would run more than ${MAX_DEPARTURES_PER_DIRECTION} departures in this span`);
            }
        }
    }
    if (svc.departuresReturn.length && svc.departuresReturn.length !== svc.departures.length) {
        // Not an error, but worth reporting: asymmetric service is how many networks
        // actually run, so accept it and let the reader see the numbers.
    }
    if (!svc.vehicleId) errors.push('no vehicle assigned');
    return { ok: errors.length === 0, errors, stats: serviceStats(svc, context) };
}

// Round-trip helper for the editors: take whatever the UI produced, normalise, and
// give back exactly what will be persisted.
export function roundTripService(service, context = {}) {
    const svc = normalizeService(service);
    return { ...svc, stats: serviceStats(svc, context) };
}

// Convenience for the editors and tests: a simple circulation service.
export function headwayService(headwayMin, span = DEFAULT_SERVICE_SPAN, vehicleId = null) {
    return normalizeService({ mode: 'headway', headwayMin, span, vehicleId });
}

// Convenience for the editors and tests: as many buses as the depot has, headway derived.
export function fleetService(fleetSize, span = DEFAULT_SERVICE_SPAN, vehicleId = null) {
    return normalizeService({ mode: 'fleet', fleetSize, span, vehicleId });
}

// Departures snapped to whole minutes within a span, for tests and previews.
export function spanMinutes(service) {
    const svc = normalizeService(service);
    return { from: svc.span[0], to: svc.span[1], length: svc.span[1] - svc.span[0] };
}

export { snapMinutes };
