// busKinematics.js — where a bus physically is, at a given minute of the day.
//
// This is the ONE thing in 2.4.1 that is not derived from demand: a departure time and a
// travel time give a position, nothing else. That is exactly why it ships first as SCHEDULE QA
// (AGENTS.md §8d D13) — if a planner enters "every 8 minutes from 07:00" and the dots do not
// sweep the route sensibly, the schedule entry is wrong and no amount of demand modelling will
// fix it.
//
// TRAVEL TIME PER LINK, not one global speed (owner, 2026-02-19). Each link between two stops
// gets its time from segmentTimes.segmentMinutes(): a typed value if the planner set one,
// otherwise length ÷ speed. A slow junction typed once therefore applies to every route over
// that link, and a route is as fast as its links, not as fast as a global constant.
//
// That also makes the schedule honest: depart from the terminus at 07:00 and the bus reaches
// each stop at departure + the sum of the links so far. No dwell time, no congestion beyond
// what the planner typed — both stated on screen rather than quietly assumed.
//
// Boardings, loads and unmet demand are NOT computed here and are not implied by this module.
// A moving dot says "a vehicle is here", never "this vehicle is carrying N people". Keeping
// the two apart is what stops the preview from being mistaken for a result.
//
// Pure: no state, no DOM, no map. Tier 1 tests it against a hand-built polyline.

import { getDistance } from './geo.js';

// Straight-line fallback when a segment has no OSRM geometry. Flagged in the summary so the
// preview can say "2 of 12 segments are straight lines, not roads".
//
// `getSegmentMinutes(fromId, toId, km)` is optional. When it is absent the links carry no
// times and the caller's speed is used instead, which is the pre-2.4 behaviour and keeps the
// function usable for a rough check.
export function buildRoutePath(stopIds, getStop, getSegmentPath, getSegmentMinutes) {
    const ids = Array.isArray(stopIds) ? stopIds.filter(id => getStop(id)) : [];
    if (ids.length < 2) {
        return { points: [], stopOffsets: [], links: [], totalKm: 0, totalMinutes: null, straightSegments: 0, segments: 0 };
    }

    const points = [];
    const stopOffsets = [];
    const links = [];
    let totalKm = 0;
    let totalMinutes = 0;
    let anyMinutes = false;
    let straightSegments = 0;
    let segments = 0;

    const first = getStop(ids[0]);
    points.push([first.lat, first.lon]);
    stopOffsets.push({ stopId: ids[0], km: 0, minutes: 0 });

    for (let i = 1; i < ids.length; i++) {
        const fromId = ids[i - 1];
        const toId = ids[i];
        const from = getStop(fromId);
        const to = getStop(toId);
        segments++;

        const startKm = totalKm;
        const path = getSegmentPath ? getSegmentPath(fromId, toId) : null;
        // Accept the stored shape: an array of [lat, lon]. A degenerate path is treated as
        // missing rather than trusted.
        const usable = Array.isArray(path) && path.length >= 2 &&
            Array.isArray(path[0]) && Number.isFinite(path[0][0]);
        if (!usable) straightSegments++;

        const leg = usable ? path : [[from.lat, from.lon], [to.lat, to.lon]];
        let prev = points[points.length - 1];
        // Skip a duplicated first vertex (the path usually starts at the previous stop).
        const startAt = (Math.abs(leg[0][0] - prev[0]) < 1e-9 && Math.abs(leg[0][1] - prev[1]) < 1e-9) ? 1 : 0;

        for (let j = startAt; j < leg.length; j++) {
            const p = leg[j];
            if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
            totalKm += getDistance(prev[0], prev[1], p[0], p[1]);
            points.push([p[0], p[1]]);
            prev = p;
        }

        // The stop must land exactly on the polyline end, even if the geometry overshot or
        // stopped short, so that "arrives at stop 5 at 07:12" is truthful.
        const last = points[points.length - 1];
        if (Math.abs(last[0] - to.lat) > 1e-9 || Math.abs(last[1] - to.lon) > 1e-9) {
            totalKm += getDistance(last[0], last[1], to.lat, to.lon);
            points.push([to.lat, to.lon]);
        }

        const linkKm = totalKm - startKm;
        let linkMinutes = null;
        let source = 'none';
        if (typeof getSegmentMinutes === 'function') {
            const resolved = getSegmentMinutes(fromId, toId, linkKm);
            const minutes = Number(resolved && resolved.minutes);
            if (Number.isFinite(minutes) && minutes > 0) {
                linkMinutes = minutes;
                source = (resolved && resolved.source) || 'derived';
                totalMinutes += minutes;
                anyMinutes = true;
            }
        }

        links.push({
            fromStopId: fromId,
            toStopId: toId,
            km: linkKm,
            minutes: linkMinutes,
            source,
            startKm,
            startMinute: anyMinutes ? totalMinutes - (linkMinutes || 0) : null
        });
        stopOffsets.push({ stopId: toId, km: totalKm, minutes: anyMinutes ? totalMinutes : null });
    }

    return {
        points,
        stopOffsets,
        links,
        totalKm,
        // null, not 0: "no per-link times were supplied" is different from "takes no time".
        totalMinutes: anyMinutes ? totalMinutes : null,
        straightSegments,
        segments
    };
}

// Position at a distance along the polyline. Linear interpolation between vertices, which is
// what the polyline itself represents; no smoothing is invented.
export function positionAtKm(path, km) {
    const points = (path && path.points) || [];
    if (points.length === 0) return null;
    if (points.length === 1 || !(km > 0)) {
        return { lat: points[0][0], lon: points[0][1], index: 0, beyondEnd: false };
    }
    let travelled = 0;
    for (let i = 1; i < points.length; i++) {
        const step = getDistance(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
        if (travelled + step >= km) {
            const t = step > 0 ? (km - travelled) / step : 0;
            return {
                lat: points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t,
                lon: points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t,
                index: i - 1,
                beyondEnd: false
            };
        }
        travelled += step;
    }
    const last = points[points.length - 1];
    return { lat: last[0], lon: last[1], index: points.length - 1, beyondEnd: true };
}

// Minutes of travel needed to cover the whole route at a constant speed. With per-link times
// this is only the DEFAULT used to fill in links the planner has not typed.
export function tripMinutes(totalKm, speedKmH) {
    const speed = Number(speedKmH);
    if (!(totalKm > 0) || !(speed > 0)) return null;
    return (totalKm / speed) * 60;
}

// How long the whole route takes: the sum of the links if they carry times, otherwise the
// length at the given speed.
export function routeMinutes(path, speedKmH) {
    if (path && Number.isFinite(path.totalMinutes) && path.totalMinutes > 0) return path.totalMinutes;
    return tripMinutes(path ? path.totalKm : 0, speedKmH);
}

// Which link a bus is on at a given elapsed time, and how far into it.
export function progressAtMinute(path, elapsed) {
    const links = (path && path.links) || [];
    if (!links.length || !Number.isFinite(elapsed) || elapsed < 0) return null;
    let run = 0;
    for (const link of links) {
        const minutes = Number(link.minutes);
        if (!(minutes > 0)) return null;   // a link with no time cannot be placed in time
        if (elapsed < run + minutes) {
            const fraction = minutes > 0 ? (elapsed - run) / minutes : 0;
            return { link, fraction, km: link.startKm + link.km * fraction };
        }
        run += minutes;
    }
    return { link: links[links.length - 1], fraction: 1, km: path.totalKm, arrived: true };
}

// One bus's state at a given minute. `km` is distance from the start of the route.
//
// A bus that has not left yet, or has already arrived, is absent (null) rather than clamped
// to an end: a dot at the terminus must mean "a bus is there", never "a bus finished hours ago".
export function busStateAt(departureMinute, path, speedKmH, minuteOfDay) {
    const elapsed = minuteOfDay - departureMinute;
    if (elapsed < 0) return null;

    const travel = routeMinutes(path, speedKmH);
    if (travel == null || !(travel > 0)) return null;
    if (elapsed > travel) return null;

    let km;
    let progress = 0;
    if (path && Number.isFinite(path.totalMinutes) && path.totalMinutes > 0) {
        // Time-based: per-link times decide position, so a slow link really does hold the bus.
        const at = progressAtMinute(path, elapsed);
        if (!at) return null;
        km = at.km;
        progress = path.totalKm > 0 ? Math.min(1, km / path.totalKm) : 0;
    } else {
        // Distance-based fallback for callers that supplied no per-link times.
        km = (elapsed / 60) * speedKmH;
        progress = path && path.totalKm > 0 ? Math.min(1, km / path.totalKm) : 0;
    }

    const pos = positionAtKm(path, km);
    if (!pos) return null;
    return {
        departureMinute,
        elapsed,
        km: Math.min(km, path.totalKm),
        progress,
        lat: pos.lat,
        lon: pos.lon,
        arrived: elapsed >= travel
    };
}

// Every vehicle on the route at this minute, in departure order.
export function busesOnRoute(departures, path, speedKmH, minuteOfDay) {
    const out = [];
    for (const d of Array.isArray(departures) ? departures : []) {
        const state = busStateAt(d, path, speedKmH, minuteOfDay);
        if (state) out.push(state);
    }
    out.sort((a, b) => a.departureMinute - b.departureMinute);
    return out;
}

// The minute each stop is passed, for one departure. Used by the schedule editor to show
// "stop 4 at 07:31" and, in 2.4.3, by unmet demand, which needs per-departure per-stop times.
export function stopArrivalMinutes(departureMinute, path, speedKmH) {
    const links = (path && path.links) || [];
    if (!links.length) return [];
    const speed = Number(speedKmH);
    const out = [{ stopId: path.stopOffsets[0] ? path.stopOffsets[0].stopId : null, km: 0, minute: departureMinute }];
    let runKm = 0;
    let runMinutes = 0;
    let anyMinutes = false;
    for (const link of links) {
        runKm += link.km;
        if (Number.isFinite(link.minutes) && link.minutes > 0) {
            runMinutes += link.minutes;
            anyMinutes = true;
            out.push({ stopId: link.toStopId, km: runKm, minute: departureMinute + runMinutes });
        } else if (speed > 0) {
            out.push({ stopId: link.toStopId, km: runKm, minute: departureMinute + (runKm / speed) * 60 });
        }
    }
    if (!anyMinutes && !(speed > 0)) return [];
    return out;
}

// A whole day of movement at a chosen resolution, for the animation. Deliberately limited to
// one route: the cost is departures × minutes, not the OD matrix (AGENTS.md §8d D7).
export function dayTrack(departures, path, speedKmH, { fromMinute = 0, toMinute = 1440, stepMinute = 1 } = {}) {
    const frames = [];
    const step = Math.max(1, Math.round(stepMinute));
    for (let m = fromMinute; m <= toMinute; m += step) {
        frames.push({ minute: m, buses: busesOnRoute(departures, path, speedKmH, m) });
    }
    return frames;
}

// Counts that make the preview honest about itself.
export function previewSummary(path, departures, speedKmH) {
    const list = Array.isArray(departures) ? departures : [];
    const manualLinks = ((path && path.links) || []).filter(l => l.source === 'manual').length;
    return {
        totalKm: path ? path.totalKm : 0,
        tripMinutes: routeMinutes(path, speedKmH),
        departures: list.length,
        straightSegments: path ? path.straightSegments : 0,
        segments: path ? path.segments : 0,
        // How many links carry a time the planner typed, so a preview never implies the whole
        // route was measured when it is one junction.
        manualLinks,
        concurrentAtPeak: peakConcurrency(list, path, speedKmH),
        speedKmH,
        assumptions: ['constant speed on links with no typed time', 'no dwell time', 'no congestion'],
        usesPerLinkTimes: Boolean(path && Number.isFinite(path.totalMinutes) && path.totalMinutes > 0)
    };
}

export function peakConcurrency(departures, path, speedKmH) {
    const travel = routeMinutes(path, speedKmH);
    const list = Array.isArray(departures) ? departures.slice().sort((a, b) => a - b) : [];
    if (travel == null || !list.length) return 0;
    let best = 0;
    for (const d of list) {
        const count = list.filter(other => other <= d && d < other + travel).length;
        best = Math.max(best, count);
    }
    return best;
}

// The minimum number of resources that can cover a set of intervals, and the moment it peaks.
// Each interval occupies one vehicle from its start until it finishes; a vehicle cannot begin a
// second interval before it is free. For intervals this is exact, not an approximation: the
// answer is the largest number in progress at the same moment.
function minFleet(intervals) {
    if (!intervals.length) return { vehicles: 0, peakMinute: null };
    let vehicles = 0;
    let peakMinute = null;
    for (const iv of intervals) {
        const inProgress = intervals.filter(other => other.start <= iv.start && iv.start < other.end).length;
        if (inProgress > vehicles) { vehicles = inProgress; peakMinute = iv.start; }
    }
    return { vehicles, peakMinute };
}

// The fleet for one route.
//
// ONE LAP PER RUN. A route's stop list already contains the way home where there is one (owner,
// 2026-02-19), so a "lap" is the whole journey and there is no second direction to add. What
// extends the cycle beyond the driving is the time the vehicle stands at the points the planner
// marked as END STOPS — each pause, each time it is reached.
//
// So cycle = lap + standing time, and `standingMinutes` is that total (stopDwell.routeDwell()).
//
// The cycle is NOT doubled. It was, briefly, while the code still believed a "return direction"
// existed separately from the stop list: `travel * 2 + both ends` doubled a lap that already
// included the way back and inflated the fleet by about half. The regression check is that a
// there-and-back route's cycle equals its lap plus its standing time, full stop.
export function routeFleet(departures, path, speedKmH, standingMinutes = 0) {
    const travel = routeMinutes(path, speedKmH);
    const standing = Math.max(0, Number(standingMinutes) || 0);
    const list = (Array.isArray(departures) ? departures : []).filter(m => Number.isFinite(m)).sort((a, b) => a - b);
    const cycleMinutes = travel == null ? null : travel + standing;

    if (travel == null || !(travel > 0) || !list.length) {
        return {
            vehicles: 0, runs: list.length, tripMinutes: travel, standingMinutes: standing,
            cycleMinutes, peakMinute: null, busMinutes: 0, busHours: 0, busKm: 0
        };
    }

    // A bus is busy from its departure until it is back where it started, standing time included.
    const { vehicles, peakMinute } = minFleet(list.map(d => ({ start: d, end: d + cycleMinutes })));

    return {
        vehicles,
        runs: list.length,
        tripMinutes: travel,
        standingMinutes: standing,
        cycleMinutes,
        peakMinute,
        busMinutes: travel * list.length,
        busHours: (travel * list.length) / 60,
        busKm: (path ? path.totalKm : 0) * list.length
    };
}
