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

import { timeToMinutes, snapMinutes, MINUTES_PER_DAY, DEFAULT_FLAT_WINDOW } from './demandProfiles.js';

export const SERVICE_MODES = ['headway', 'timetable'];
export const DEFAULT_SERVICE_SPAN = [DEFAULT_FLAT_WINDOW[0], DEFAULT_FLAT_WINDOW[1]];
// A guard against a mistyped headway ("0.01 min") generating an absurd departure list.
export const MAX_DEPARTURES_PER_DIRECTION = 2000;
export const MIN_HEADWAY_MIN = 1;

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
    const rawReturn = normalizeDepartureList(svc.departuresReturn);

    return {
        mode,
        vehicleId: (typeof svc.vehicleId === 'string' && svc.vehicleId) ? svc.vehicleId : null,
        span,
        headwayMin,
        headwayBands: bands,
        departures,
        departuresReturn: rawReturn,
        // True when the return direction was not described separately and is assumed to
        // mirror the outbound list. The UI must show this rather than imply measurement.
        assumedReturn: rawReturn.length === 0
    };
}

function departuresFromHeadway(service) {
    const { headwayMin, span, headwayBands } = service;
    const out = [];
    if (headwayBands.length) {
        for (const band of headwayBands) {
            for (let m = band.from; m < band.to && out.length < MAX_DEPARTURES_PER_DIRECTION; m += band.headwayMin) {
                out.push(Math.round(m));
            }
        }
    } else {
        for (let m = span[0]; m < span[1] && out.length < MAX_DEPARTURES_PER_DIRECTION; m += headwayMin) {
            out.push(Math.round(m));
        }
    }
    return normalizeDepartureList(out);
}

// The single expansion every downstream number is computed from.
export function expandDepartures(service) {
    const svc = normalizeService(service);
    const out = svc.mode === 'timetable' ? svc.departures : departuresFromHeadway(svc);
    // ONE list of departures from the FIRST stop. A route's stop list already contains the way back
    // where there is one, so there is no second direction to expand (owner, 2026-02-19: "buses must
    // simply follow the stops of the route, there's no such thing as mirroring that you need to
    // draw"). A loop worked both ways is two routes.
    //
    // `ret` is still returned, but it is the SAME list and `assumedReturn` says so, so a caller that
    // plots a "return direction" can see it was never separate data. Drawing it as a second set of
    // vehicles was the mistake: it put invented buses on the map.
    return { out, ret: out, assumedReturn: true };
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

export function serviceStats(service) {
    const svc = normalizeService(service);
    const { out, ret, assumedReturn } = expandDepartures(svc);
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

export function validateService(service) {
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
    if (svc.departuresReturn.length && svc.departuresReturn.length !== svc.departures.length) {
        // Not an error, but worth reporting: asymmetric service is how many networks
        // actually run, so accept it and let the reader see the numbers.
    }
    if (!svc.vehicleId) errors.push('no vehicle assigned');
    return { ok: errors.length === 0, errors, stats: serviceStats(svc) };
}

// Round-trip helper for the editors: take whatever the UI produced, normalise, and
// give back exactly what will be persisted.
export function roundTripService(service) {
    const svc = normalizeService(service);
    return { ...svc, stats: serviceStats(svc) };
}

// Convenience for the editors and tests: a simple circulation service.
export function headwayService(headwayMin, span = DEFAULT_SERVICE_SPAN, vehicleId = null) {
    return normalizeService({ mode: 'headway', headwayMin, span, vehicleId });
}

// Departures snapped to whole minutes within a span, for tests and previews.
export function spanMinutes(service) {
    const svc = normalizeService(service);
    return { from: svc.span[0], to: svc.span[1], length: svc.span[1] - svc.span[0] };
}

export { snapMinutes };
