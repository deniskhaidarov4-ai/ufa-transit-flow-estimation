// trackCurves.js — pure curve math for custom track lines.
//
// Input: a line (corners with a radius each) and the mode's curve rule. Output: a sampled
// polyline in [lat, lon], its length, per-corner arc speeds and the speed cap for the line.
//
// A corner between two straights is rounded by a circular arc of radius R. The tangent length
// from the corner point (PI) to where the arc starts is T = R * tan(theta / 2), where theta is
// the deflection angle. The arc length is L = R * theta. A transition curve (spiral) is added
// at both ends when the mode has transitionSeconds > 0: its length is designSpeed * seconds,
// it takes a share of the deflection and moves the tangent point slightly outward. The stored
// geometry stays corners + radii; this file only derives the shape.
//
// The builder never shrinks a radius itself. If the tangents of two neighbouring corners overlap,
// or a radius is below the mode's minimum, it returns an error and no polyline. Ferry has no
// rules: its corners are connected by straight lines and sharp corners are allowed.
import { normalizeMode } from './transitModes.js';

const METERS_PER_DEG_LAT = 111320;
const EPS = 1e-6;
const CHORD_M = 1.5;

function makeProjection(corners) {
    const lat0 = corners.reduce((sum, c) => sum + c.lat, 0) / corners.length;
    const mPerDegLon = METERS_PER_DEG_LAT * Math.max(0.01, Math.cos(lat0 * Math.PI / 180));
    return {
        toM: (lat, lon) => ({ x: (lon - corners[0].lon) * mPerDegLon, y: (lat - lat0) * METERS_PER_DEG_LAT }),
        toLatLon: (p) => [lat0 + p.y / METERS_PER_DEG_LAT, corners[0].lon + p.x / mPerDegLon]
    };
}

function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
function mul(a, k) { return { x: a.x * k, y: a.y * k }; }
function len(a) { return Math.hypot(a.x, a.y); }
function unit(a) { const l = len(a); return l > EPS ? { x: a.x / l, y: a.y / l } : { x: 1, y: 0 }; }
function cross(a, b) { return a.x * b.y - a.y * b.x; }
function dot(a, b) { return a.x * b.x + a.y * b.y; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function speedCapForRadius(rule, radiusM) {
    const rows = (rule && Array.isArray(rule.speedByRadius)) ? rule.speedByRadius : [];
    if (!rows.length) return null;
    const sorted = rows.slice().sort((a, b) => a.radiusM - b.radiusM);
    for (const row of sorted) if (row.radiusM >= radiusM - EPS) return row.speedKmH;
    return sorted[sorted.length - 1].speedKmH;
}

function segmentIntersect(a, b, c, d) {
    const r = sub(b, a);
    const s = sub(d, c);
    const denom = cross(r, s);
    if (Math.abs(denom) < 1e-9) return false;
    const t = cross(sub(c, a), s) / denom;
    const u = cross(sub(c, a), r) / denom;
    return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
}

function hasSelfCross(pointsM) {
    if (pointsM.length < 5) return false;
    // Coarse subset keeps the pair test cheap on long lines while still finding a clear crossing.
    const step = Math.max(1, Math.ceil(pointsM.length / 220));
    const pts = [];
    for (let i = 0; i < pointsM.length; i += step) pts.push(pointsM[i]);
    if (pts[pts.length - 1] !== pointsM[pointsM.length - 1]) pts.push(pointsM[pointsM.length - 1]);
    for (let i = 0; i < pts.length - 1; i++) {
        for (let j = i + 2; j < pts.length - 1; j++) {
            if (segmentIntersect(pts[i], pts[i + 1], pts[j], pts[j + 1])) return true;
        }
    }
    return false;
}

function pushCircleArc(out, start, heading, turn, radius, angle, chordGap) {
    if (!(angle > EPS)) return start;
    const left = { x: -Math.sin(heading) * turn, y: Math.cos(heading) * turn };
    const center = add(start, mul(left, radius));
    const maxStep = 2 * Math.asin(Math.min(1, chordGap / (2 * radius)));
    const n = Math.max(1, Math.ceil(angle / Math.max(1e-5, maxStep)));
    const delta = angle / n;
    let p = start;
    for (let i = 0; i < n; i++) {
        const rel = sub(p, center);
        const cos = Math.cos(delta * turn);
        const sin = Math.sin(delta * turn);
        p = add(center, { x: rel.x * cos - rel.y * sin, y: rel.x * sin + rel.y * cos });
        out.push(p);
    }
    return p;
}

function pushSpiral(out, start, heading, turn, radius, length, fromZero) {
    if (!(length > EPS)) return { point: start, heading };
    // Curvature changes linearly from 0 to 1/R (fromZero) or from 1/R to 0.
    const n = Math.max(4, Math.ceil(length / CHORD_M));
    const dl = length / n;
    let p = start;
    let h = heading;
    for (let i = 0; i < n; i++) {
        const k0 = fromZero ? (i / n) / radius : (1 - i / n) / radius;
        const k1 = fromZero ? ((i + 1) / n) / radius : (1 - (i + 1) / n) / radius;
        const hMid = h + turn * ((k0 + k1) * 0.5) * dl * 0.5;
        p = { x: p.x + Math.cos(hMid) * dl, y: p.y + Math.sin(hMid) * dl };
        h += turn * ((k0 + k1) * 0.5) * dl;
        out.push(p);
    }
    return { point: p, heading: h };
}

/**
 * buildTrackGeometry(line, curveRule, routeSpeedKmH)
 *
 * `line` is { corners: [{ lat, lon, radiusM }] }, `curveRule` is the mode's rule or null for
 * ferry/no rules. Returns { ok, errors, polyline, lengthM, curveCapKmH, arcs }.
 * Errors have { code, message, cornerIndex? }. No polyline is returned when there is an error.
 */
export function buildTrackGeometry(line, curveRule, routeSpeedKmH = 20) {
    const corners = (line && Array.isArray(line.corners)) ? line.corners : [];
    const errors = [];
    if (corners.length < 2) {
        return { ok: false, errors: [{ code: 'too-few-corners', message: 'A line needs at least two corners.' }],
            polyline: [], lengthM: 0, curveCapKmH: null, arcs: [] };
    }
    for (let i = 0; i < corners.length; i++) {
        const c = corners[i];
        if (!c || !Number.isFinite(Number(c.lat)) || !Number.isFinite(Number(c.lon))) {
            errors.push({ code: 'bad-corner', cornerIndex: i, message: `Corner ${i + 1} has no valid position.` });
        }
    }
    if (errors.length) return { ok: false, errors, polyline: [], lengthM: 0, curveCapKmH: null, arcs: [] };

    const proj = makeProjection(corners);
    const P = corners.map(c => proj.toM(Number(c.lat), Number(c.lon)));
    const rule = curveRule || null;
    const minRadiusM = rule && Number(rule.minRadiusM) > 0 ? Number(rule.minRadiusM) : 0;
    const transitionSeconds = rule && Number(rule.transitionSeconds) > 0 ? Number(rule.transitionSeconds) : 0;
    const speedMs = (Number(routeSpeedKmH) > 0 ? Number(routeSpeedKmH) : 20) / 3.6;

    // Ferry and any mode without rules: straight polyline, no radius requirements, no cap.
    if (!rule) {
        const outLatLon = P.map(p => proj.toLatLon(p));
        const pts = outLatLon.map(([lat, lon]) => { const m = proj.toM(lat, lon); return m; });
        let lengthM = 0;
        for (let i = 1; i < pts.length; i++) lengthM += len(sub(pts[i], pts[i - 1]));
        const selfCross = hasSelfCross(pts);
        if (selfCross) errors.push({ code: 'self-cross', message: 'The line crosses itself.' });
        if (errors.length) return { ok: false, errors, polyline: [], lengthM: 0, curveCapKmH: null, arcs: [] };
        return { ok: true, errors: [], polyline: outLatLon, lengthM, curveCapKmH: null, arcs: [] };
    }

    const cornerGeom = new Array(corners.length);
    const arcs = [];
    for (let i = 0; i < corners.length; i++) {
        const isEnd = i === 0 || i === corners.length - 1;
        if (isEnd) { cornerGeom[i] = { T: 0, skipped: true }; continue; }
        const u = unit(sub(P[i], P[i - 1]));
        const v = unit(sub(P[i + 1], P[i]));
        const theta = Math.acos(clamp(dot(u, v), -1, 1));
        if (theta < 1e-4) { cornerGeom[i] = { T: 0, skipped: true, theta: 0 }; continue; }
        const turn = cross(u, v) >= 0 ? 1 : -1;
        const Rraw = corners[i].radiusM;
        if (Rraw === null || Rraw === undefined || Rraw === '') {
            errors.push({ code: 'radius-missing', cornerIndex: i,
                message: `Corner ${i + 1} needs a radius.` });
            continue;
        }
        const R = Number(Rraw);
        if (!Number.isFinite(R) || !(R > 0)) {
            errors.push({ code: 'radius-missing', cornerIndex: i,
                message: `Corner ${i + 1} needs a radius above zero.` });
            continue;
        }
        if (minRadiusM > 0 && R < minRadiusM - 1e-9) {
            errors.push({ code: 'radius-too-small', cornerIndex: i,
                message: `Corner ${i + 1} has radius ${R} m, below the minimum ${minRadiusM} m.` });
        }
        let Ls = transitionSeconds > 0 ? speedMs * transitionSeconds : 0;
        let beta = 0;
        let pShift = 0;
        let qShift = 0;
        // Two spirals take 2*beta of the deflection. Keep the circular part positive.
        if (Ls > 0) {
            beta = Ls / (2 * R);
            if (2 * beta >= theta * 0.9) {
                // 2*beta = 0.8*theta, so a circular part (0.2*theta) stays.
                Ls = R * theta * 0.4;
                beta = Ls / (2 * R);
            }
            pShift = (Ls * Ls) / (24 * R);
            qShift = Ls / 2 - (Ls * Ls * Ls) / (240 * R * R);
        }
        const T = (R + pShift) * Math.tan(theta / 2) + qShift;
        const deltaC = Math.max(0, theta - 2 * beta);
        const arcLen = R * deltaC;
        const speedKmH = speedCapForRadius(rule, R);
        const arc = {
            cornerIndex: i,
            radiusM: R,
            tangentM: T,
            spiralM: Ls,
            arcLengthM: arcLen,
            speedKmH
        };
        cornerGeom[i] = {
            u, v, theta, turn, R, T, Ls, beta, deltaC,
            TS: sub(P[i], mul(u, T)),
            ST: add(P[i], mul(v, T)),
            skipped: false,
            arc
        };
        arcs.push(arc);
    }

    // Tangent fit between neighbouring corners. The span between the corner points must be at
    // least the outgoing tangent of the first plus the incoming tangent of the second.
    for (let i = 0; i < corners.length - 1; i++) {
        const span = len(sub(P[i + 1], P[i]));
        const t1 = cornerGeom[i] && !cornerGeom[i].skipped ? cornerGeom[i].T : 0;
        const t2 = cornerGeom[i + 1] && !cornerGeom[i + 1].skipped ? cornerGeom[i + 1].T : 0;
        if (t1 + t2 > span + 1e-6) {
            errors.push({ code: 'arc-overlap', cornerIndex: i + 1,
                message: `Corners ${i + 1} and ${i + 2} need ${(t1 + t2).toFixed(1)} m of tangent but are ${span.toFixed(1)} m apart.` });
        }
    }

    if (errors.length) return { ok: false, errors, polyline: [], lengthM: 0, curveCapKmH: null, arcs };

    // Build the sampled polyline in local meters.
    const ptsM = [P[0]];
    const pushPoint = (p) => {
        const last = ptsM[ptsM.length - 1];
        if (!last || len(sub(p, last)) > 1e-4) ptsM.push(p);
    };
    for (let i = 1; i < corners.length; i++) {
        const geom = cornerGeom[i];
        if (i < corners.length - 1 && geom && !geom.skipped) {
            pushPoint(geom.TS);
            const headingIn = Math.atan2(geom.u.y, geom.u.x);
            let state = { point: geom.TS, heading: headingIn };
            if (geom.Ls > 0) state = pushSpiral(ptsM, state.point, state.heading, geom.turn, geom.R, geom.Ls, true);
            const arcStart = state.point;
            const arcHeading = state.heading;
            pushCircleArc(ptsM, arcStart, arcHeading, geom.turn, geom.R, geom.deltaC, CHORD_M);
            let afterArc = ptsM[ptsM.length - 1];
            if (geom.Ls > 0) {
                const outRes = pushSpiral(ptsM, afterArc, arcHeading + geom.turn * geom.deltaC, geom.turn, geom.R, geom.Ls, false);
                afterArc = outRes.point;
            }
            // Close the tiny series-approximation gap to the stored tangent point.
            pushPoint(geom.ST);
        } else {
            pushPoint(P[i]);
        }
    }

    // Remove duplicate neighbours in case a straight is zero length.
    const cleaned = [];
    for (const p of ptsM) {
        const last = cleaned[cleaned.length - 1];
        if (!last || len(sub(p, last)) > 1e-4) cleaned.push(p);
    }
    const polyline = cleaned.map(p => proj.toLatLon(p));
    let lengthM = 0;
    for (let i = 1; i < cleaned.length; i++) lengthM += len(sub(cleaned[i], cleaned[i - 1]));

    if (hasSelfCross(cleaned)) {
        errors.push({ code: 'self-cross', message: 'The line crosses itself.' });
        return { ok: false, errors, polyline: [], lengthM: 0, curveCapKmH: null, arcs };
    }

    const caps = arcs.map(a => a.speedKmH).filter(v => Number.isFinite(v) && v > 0);
    const curveCapKmH = caps.length ? Math.min(...caps) : null;
    return { ok: true, errors: [], polyline, lengthM, curveCapKmH, arcs };
}

// Check every line connected to a host line after the host shape changes. All connected lines of
// the same mode must still build with the host mode's curve rule. Returns one entry per invalid
// line with its geometry errors; an empty list means every dependent line is still valid.
export function validateDependentLines(hostLine, lines, curveRule, routeSpeedKmH = 20) {
    if (!hostLine || !Array.isArray(lines)) return [];
    const hostMode = normalizeMode(hostLine.mode);
    const problems = [];
    for (const other of lines) {
        if (!other || other.id === hostLine.id || !Array.isArray(other.corners)) continue;
        if (normalizeMode(other.mode) !== hostMode) continue;
        const dependent = other.corners.some(c => c && c.connection && c.connection.lineId === hostLine.id);
        if (!dependent) continue;
        const geometry = buildTrackGeometry({ corners: other.corners }, curveRule, routeSpeedKmH);
        if (!geometry.ok) {
            problems.push({ lineId: other.id, name: other.name || other.id, errors: geometry.errors });
        }
    }
    return problems;
}

// Solve the curve options for ONE interior corner (normally the newest vertex of a blueprint).
// The first two vertices of a polyline are a straight line; when a later vertex makes a turn,
// the editor asks this solver for the curves that can connect the two straight legs. Each option
// is a full trial polyline so the map can draw it dashed and the user can confirm one by click.
// Candidate radii are the mode's minimum and the largest radius that still fits the legs; both
// obey the same overlap, self-cross, minimum-radius and spiral rules as buildTrackGeometry.
export function solveCornerCurveOptions(line, curveRule, routeSpeedKmH = 20, cornerIndex = null) {
    const corners = line && Array.isArray(line.corners) ? line.corners : [];
    if (!curveRule || corners.length < 3) return [];
    const idx = cornerIndex == null ? corners.length - 2 : Math.round(Number(cornerIndex));
    if (!Number.isFinite(idx) || idx <= 0 || idx >= corners.length - 1) return [];
    for (const c of corners) {
        if (!c || !Number.isFinite(Number(c.lat)) || !Number.isFinite(Number(c.lon))) return [];
    }
    const proj = makeProjection(corners);
    const P = corners.map(c => proj.toM(Number(c.lat), Number(c.lon)));
    const u = unit(sub(P[idx], P[idx - 1]));
    const v = unit(sub(P[idx + 1], P[idx]));
    const theta = Math.acos(clamp(dot(u, v), -1, 1));
    if (theta < 1e-4) return [];
    const minR = Number(curveRule.minRadiusM) > 0 ? Number(curveRule.minRadiusM) : 1;
    const inLen = len(sub(P[idx], P[idx - 1]));
    const outLen = len(sub(P[idx + 1], P[idx]));
    const limit = Math.min(minR * 32, Math.max(minR * 1.5, Math.min(inLen, outLen) * 3));
    const trial = (radiusM) => {
        const trialCorners = corners.map((c, i) => ({
            lat: c.lat,
            lon: c.lon,
            radiusM: i === idx ? radiusM : c.radiusM
        }));
        const geometry = buildTrackGeometry({ corners: trialCorners }, curveRule, routeSpeedKmH);
        if (!geometry.ok) return null;
        const arc = geometry.arcs.find(a => a.cornerIndex === idx) || null;
        if (!arc) return null;
        return {
            radiusM,
            polyline: geometry.polyline,
            lengthM: geometry.lengthM,
            curveCapKmH: geometry.curveCapKmH,
            arc
        };
    };
    const first = trial(minR);
    if (!first) return [];
    const options = [first];
    let best = first;
    for (let k = 1; k <= 12; k++) {
        const radiusM = Math.round(minR * Math.pow(1.5, k));
        if (radiusM > limit + 1e-6) break;
        const option = trial(radiusM);
        if (!option) break;
        best = option;
    }
    if (best.radiusM > first.radiusM * 1.08) options.push(best);
    return options;
}

// The cap a route carries from its own line: the lowest arc speed on that line. Returns null
// when the route has no line, the line is missing or its mode does not match the route's mode.
export function routeCurveCapKmH(route, curveRules, trackLines, routeSpeedKmH) {
    const lineId = route && route.lineId;
    if (!lineId) return null;
    const line = (Array.isArray(trackLines) ? trackLines : []).find(l => l && l.id === lineId);
    if (!line || normalizeMode(line.mode) !== normalizeMode(route.mode)) return null;
    if (normalizeMode(line.mode) === 'ferry') return null;
    const rule = curveRules && curveRules[normalizeMode(line.mode)];
    if (!rule) return null;
    const geometry = buildTrackGeometry(line, rule, routeSpeedKmH);
    return geometry.ok ? geometry.curveCapKmH : null;
}

// The point at a given distance along a line, so a stop keeps its chainage when a radius moves
// the geometry. Returns { ok, lat, lon } or { ok: false, reason }.
export function pointAtChainage(line, curveRule, chainageM, routeSpeedKmH = 20) {
    const geometry = buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok) return { ok: false, reason: geometry.errors.map(e => e.message).join(' ') };
    const pts = geometry.polyline;
    if (pts.length < 2) return { ok: false, reason: 'the line has no shape' };
    const proj = makeProjection(pts.map(([la, lo]) => ({ lat: la, lon: lo })));
    const ms = pts.map(([la, lo]) => proj.toM(la, lo));
    const want = clamp(Number(chainageM) || 0, 0, geometry.lengthM);
    let chain = 0;
    for (let i = 1; i < ms.length; i++) {
        const segLen = len(sub(ms[i], ms[i - 1]));
        if (chain + segLen >= want || i === ms.length - 1) {
            const t = segLen > 0 ? clamp((want - chain) / segLen, 0, 1) : 0;
            const p = add(ms[i - 1], mul(sub(ms[i], ms[i - 1]), t));
            const [lat, lon] = proj.toLatLon(p);
            return { ok: true, lat, lon, chainageM: want };
        }
        chain += segLen;
    }
    const [lat, lon] = proj.toLatLon(ms[ms.length - 1]);
    return { ok: true, lat, lon, chainageM: geometry.lengthM };
}

// Attach a new stop to a route's line: within 40 m of the line the stop snaps to its nearest
// point and stores its chainage; farther away it stays where it was placed as an off-line stop
// (Route Settings then names it and offers "Move to line").
export function syncStopWithLine(route, stop, curveRules, trackLines, routeSpeedKmH = 20) {
    if (!route || !stop || !route.lineId) return { ok: false, reason: 'no-line' };
    const mode = normalizeMode(route.mode);
    const line = (Array.isArray(trackLines) ? trackLines : []).find(l => l && l.id === route.lineId);
    if (!line || normalizeMode(line.mode) !== mode) return { ok: false, reason: 'line-missing' };
    const rule = mode === 'ferry' ? null : (curveRules && curveRules[mode]) || null;
    if (route.stopChainage && typeof route.stopChainage === 'object') delete route.stopChainage[stop.id];
    const snap = projectStopOnLine(line, rule, stop.lat, stop.lon, routeSpeedKmH);
    if (!snap.ok) return snap;
    if (snap.distanceM > 40) {
        return { ok: true, snapped: false, offLine: true, distanceM: snap.distanceM };
    }
    stop.lat = snap.lat;
    stop.lon = snap.lon;
    route.stopChainage = route.stopChainage || {};
    route.stopChainage[stop.id] = snap.chainageM;
    return { ok: true, snapped: true, onLine: true, chainageM: snap.chainageM, distanceM: snap.distanceM };
}

// Nearest point on a line to a stop, by distance along the geometry polyline.
// Returns { ok, lat, lon, chainageM, distanceM } or { ok: false, reason }.
export function projectStopOnLine(line, curveRule, lat, lon, routeSpeedKmH = 20) {
    const geometry = buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok) return { ok: false, reason: geometry.errors.map(e => e.message).join(' ') };
    const pts = geometry.polyline;
    if (pts.length < 2) return { ok: false, reason: 'the line has no shape' };
    const proj = makeProjection(pts.map(([la, lo]) => ({ lat: la, lon: lo })));
    const q = proj.toM(Number(lat), Number(lon));
    let best = null;
    let chain = 0;
    for (let i = 1; i < pts.length; i++) {
        const a = proj.toM(pts[i - 1][0], pts[i - 1][1]);
        const b = proj.toM(pts[i][0], pts[i][1]);
        const ab = sub(b, a);
        const l2 = dot(ab, ab);
        const t = l2 > 0 ? clamp(dot(sub(q, a), ab) / l2, 0, 1) : 0;
        const foot = add(a, mul(ab, t));
        const d = len(sub(q, foot));
        const segLen = Math.sqrt(l2);
        if (!best || d < best.distanceM) {
            best = { distanceM: d, foot, chainageM: chain + t * segLen };
        }
        chain += segLen;
    }
    const [la, lo] = proj.toLatLon(best.foot);
    return { ok: true, lat: la, lon: lo, chainageM: best.chainageM, distanceM: best.distanceM };
}
