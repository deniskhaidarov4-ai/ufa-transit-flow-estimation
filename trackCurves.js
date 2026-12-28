// trackCurves.js — pure geometry for custom track lines.
//
// A line is an ordered chain of nodes (points on the final line) and segments between them.
// A straight segment is a line. A curve segment is a circular arc with a symmetric transition
// spiral at each end. Its total turn is solved from the chord between its two nodes, radius,
// spiral length and turn direction. Every interior joint must be smooth for a ruled mode.
//
// The builder never changes a stored radius or a segment kind. It returns errors instead.
// Ferry has no radius rules and allows sharp joints.
import { normalizeMode, modeGeometryGroup } from './transitModes.js';

const METERS_PER_DEG_LAT = 111320;
const EPS = 1e-6;
const CHORD_M = 1.5;
const JOINT_TOL_RAD = 0.002;
// Joined slices from two neighbouring lines remove a repeated switch point within this distance.
const JOIN_DEDUPE_M = 0.05;
// A curve tighter than this is still a curve. Above it, a piece that stays smooth as a straight
// becomes one instead.
export const MAX_CURVE_RADIUS_M = 100000;
// Distance between the two track centre lines of a double track line, in metres (centre to centre).
export const DOUBLE_TRACK_SPACING_M = 4.1;
// Default size of the loop that joins the two tracks at an end of a double track line.
export const DOUBLE_TRACK_LOOP_DEPTH_M = 12;
export const DOUBLE_TRACK_LOOP_FLARE_M = 0;
// Sideways shift of the loop's turning point from the track axis, in metres.
export const DOUBLE_TRACK_LOOP_OFFSET_M = 0;
// Default length of a mid-line crossover between the two tracks, in metres.
export const DOUBLE_TRACK_CROSSOVER_LENGTH_M = 30;

// A closed loop has one segment per point: the last segment goes from the last point
// back to point 1. The points stay unique, so no duplicate point sits on point 1.
export function isLoopGeometry(line) {
    const nodes = Array.isArray(line && line.nodes) ? line.nodes : [];
    const segments = Array.isArray(line && line.segments) ? line.segments : [];
    if (nodes.length < 2 || segments.length !== nodes.length) return false;
    const first = nodes[0];
    const lastNode = nodes[nodes.length - 1];
    const closing = segments[segments.length - 1];
    return !!(first && lastNode && closing && closing.from === lastNode.id && closing.to === first.id);
}

// Use the first node as the projection origin. Adding a node at the end must not change the
// scale for earlier segments: the old average latitude did that and made the whole line rebuild.
function makeProjection(points) {
    const first = points && points[0] ? points[0] : { lat: 0, lon: 0 };
    const lat0 = Number(first.lat);
    const lon0 = Number(first.lon);
    const mPerDegLon = METERS_PER_DEG_LAT * Math.max(0.01, Math.cos(lat0 * Math.PI / 180));
    return {
        toM: (lat, lon) => ({ x: (Number(lon) - lon0) * mPerDegLon, y: (Number(lat) - lat0) * METERS_PER_DEG_LAT }),
        toLatLon: (p) => [lat0 + p.y / METERS_PER_DEG_LAT, lon0 + p.x / mPerDegLon]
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
function normAngle(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
function angleDiff(a, b) { return Math.abs(normAngle(a - b)); }

export function makeTrackId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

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
    if (pointsM.length < 4) return false;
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

// The old spiral rule capped a long transition when it would take almost the whole turn.
// Keep the same rule so an old line expands into the same path.
function effectiveSpiral(radiusM, spiralM, theta) {
    let ls = Math.max(0, Number(spiralM) || 0);
    if (!(ls > 0) || !(radiusM > 0) || !(theta > 0)) return 0;
    let beta = ls / (2 * radiusM);
    if (2 * beta >= theta * 0.9) ls = radiusM * theta * 0.4;
    return ls;
}

// Local curve starts at (0,0) heading 0. Positive turn goes left.
function localCurvePoints(radiusM, spiralM, theta, turnSign) {
    const ls = effectiveSpiral(radiusM, spiralM, theta);
    const beta = ls / (2 * radiusM);
    const delta = Math.max(0, theta - 2 * beta);
    const pts = [];
    let state = { point: { x: 0, y: 0 }, heading: 0 };
    if (ls > 0) state = pushSpiral(pts, state.point, state.heading, turnSign, radiusM, ls, true);
    const arcHeading = state.heading;
    if (delta > EPS) {
        state.point = pushCircleArc(pts, state.point, arcHeading, turnSign, radiusM, delta, CHORD_M);
        state.heading = arcHeading + turnSign * delta;
    }
    if (ls > 0) state = pushSpiral(pts, state.point, state.heading, turnSign, radiusM, ls, false);
    return { pts, end: state.point, endHeading: state.heading, ls, beta, delta };
}

// A split curve stores a curvature profile: elements with a length and a curvature that
// changes linearly from its start to its end. A split anywhere, including inside a transition
// spiral, becomes two profiles that share the exact split point and tangent.
export function cleanCurveProfile(raw) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const out = [];
    for (const el of raw) {
        if (!el || typeof el !== 'object') return null;
        const lengthM = Number(el.lengthM);
        const k0 = Number(el.fromCurvature);
        const k1 = Number(el.toCurvature);
        if (!(Number.isFinite(lengthM) && lengthM > 0)) return null;
        if (!(Number.isFinite(k0) && k0 >= 0 && Number.isFinite(k1) && k1 >= 0)) return null;
        out.push({ lengthM, fromCurvature: k0, toCurvature: k1 });
    }
    return out;
}

function symmetricCurveProfile(radiusM, spiralM, arcSweepRad) {
    const R = Number(radiusM);
    const ls = Math.max(0, Number(spiralM) || 0);
    const sweep = Math.max(0, Number(arcSweepRad) || 0);
    const out = [];
    if (!(R > 0)) return out;
    if (ls > EPS) out.push({ lengthM: ls, fromCurvature: 0, toCurvature: 1 / R });
    if (R * sweep > EPS) out.push({ lengthM: R * sweep, fromCurvature: 1 / R, toCurvature: 1 / R });
    if (ls > EPS) out.push({ lengthM: ls, fromCurvature: 1 / R, toCurvature: 0 });
    return out;
}

// Tightest radius on a curvature profile: the smallest radius (largest curvature) along it.
// A profile with no curvature has no finite radius.
export function curveProfileRadiusM(raw) {
    const profile = cleanCurveProfile(raw);
    if (!profile) return null;
    let maxK = 0;
    for (const el of profile) maxK = Math.max(maxK, el.fromCurvature, el.toCurvature);
    return maxK > 1e-12 ? 1 / maxK : Infinity;
}

function curveProfileTurnRad(raw) {
    const profile = cleanCurveProfile(raw);
    if (!profile) return 0;
    let turn = 0;
    for (const el of profile) turn += (el.fromCurvature + el.toCurvature) * 0.5 * el.lengthM;
    return turn;
}

export function scaleProfileCurvatures(profile, factor) {
    const clean = cleanCurveProfile(profile);
    return clean ? clean.map(el => ({
        lengthM: el.lengthM,
        fromCurvature: el.fromCurvature * factor,
        toCurvature: el.toCurvature * factor
    })) : [];
}

function pushProfileElement(points, startPoint, heading, turnSign, lengthM, k0, k1) {
    if (!(lengthM > EPS)) return { point: startPoint, heading };
    if (Math.abs(k1 - k0) < 1e-12) {
        if (k0 < 1e-12) {
            const end = {
                x: startPoint.x + Math.cos(heading) * lengthM,
                y: startPoint.y + Math.sin(heading) * lengthM
            };
            points.push(end);
            return { point: end, heading };
        }
        const angle = k0 * lengthM;
        const end = pushCircleArc(points, startPoint, heading, turnSign, 1 / k0, angle, CHORD_M);
        return { point: end, heading: heading + turnSign * angle };
    }
    const n = Math.max(4, Math.ceil(lengthM / CHORD_M));
    const dl = lengthM / n;
    let p = startPoint;
    let h = heading;
    for (let i = 0; i < n; i++) {
        const ka = k0 + (k1 - k0) * (i / n);
        const kb = k0 + (k1 - k0) * ((i + 1) / n);
        const km = (ka + kb) * 0.5;
        const hMid = h + turnSign * km * dl * 0.5;
        p = { x: p.x + Math.cos(hMid) * dl, y: p.y + Math.sin(hMid) * dl };
        h += turnSign * km * dl;
        points.push(p);
    }
    return { point: p, heading: h };
}

function profileCurvePath(startM, startHeading, profile, turnSign) {
    const points = [startM];
    let state = { point: startM, heading: startHeading };
    let totalTurn = 0;
    for (const el of profile) {
        state = pushProfileElement(points, state.point, state.heading, turnSign, el.lengthM, el.fromCurvature, el.toCurvature);
        totalTurn += (el.fromCurvature + el.toCurvature) * 0.5 * el.lengthM;
    }
    return { points, end: state.point, endHeading: state.heading, totalTurn };
}

export function profileCurveEndpointFromStart(startM, startHeading, profile, turnSign) {
    const clean = cleanCurveProfile(profile);
    if (!clean) return null;
    const path = profileCurvePath(startM, startHeading, clean, turnSign);
    return { end: path.end, endHeading: path.endHeading };
}

function splitProfileAt(profile, xM) {
    const left = [];
    const right = [];
    let position = 0;
    for (const el of profile) {
        const len = el.lengthM;
        const start = position;
        const end = position + len;
        if (xM >= end - 1e-9) {
            left.push({ ...el });
        } else if (xM <= start + 1e-9) {
            right.push({ ...el });
        } else {
            const frac = clamp((xM - start) / len, 0, 1);
            const kMid = el.fromCurvature + (el.toCurvature - el.fromCurvature) * frac;
            const leftLen = len * frac;
            const rightLen = len * (1 - frac);
            if (leftLen > EPS) left.push({ lengthM: leftLen, fromCurvature: el.fromCurvature, toCurvature: kMid });
            if (rightLen > EPS) right.push({ lengthM: rightLen, fromCurvature: kMid, toCurvature: el.toCurvature });
        }
        position = end;
    }
    return { left, right };
}

function chordForTheta(radiusM, spiralM, theta, turnSign = 1) {
    const local = localCurvePoints(radiusM, spiralM, theta, turnSign);
    return len(local.end);
}

// Find the total turn (no more than 180 degrees) for a curve with this chord.
function solveCurveTheta(radiusM, spiralM, chordM, turnSign) {
    if (!(radiusM > 0)) return { ok: false, code: 'radius-missing', message: 'A curve needs a radius above zero.' };
    if (!(chordM > EPS)) return { ok: false, code: 'curve-too-short', message: 'A curve needs two different points.' };
    const maxChord = chordForTheta(radiusM, spiralM, Math.PI, turnSign);
    if (maxChord + 0.01 < chordM) {
        return { ok: false, code: 'curve-chord-too-long',
            message: `The curve radius ${Math.round(radiusM)} m is too small for the distance between its points.` };
    }
    let lo = 1e-6;
    let hi = Math.PI;
    for (let i = 0; i < 34; i++) {
        const mid = (lo + hi) / 2;
        if (chordForTheta(radiusM, spiralM, mid, turnSign) < chordM) lo = mid;
        else hi = mid;
    }
    const theta = (lo + hi) / 2;
    const local = localCurvePoints(radiusM, spiralM, theta, turnSign);
    return {
        ok: true,
        theta,
        ls: local.ls,
        beta: local.beta,
        delta: local.delta,
        arcLengthM: radiusM * local.delta,
        spiralM: local.ls
    };
}

export function solveCurveRadiusForTangentPoint(startM, startHeading, endM, spiralM) {
    const d = sub(endM, startM);
    const chordM = len(d);
    if (!(chordM > EPS)) return { ok: false, reason: 'the point is on the previous point' };
    const h = { x: Math.cos(startHeading), y: Math.sin(startHeading) };
    const along = dot(d, h);
    const side = cross(h, d);
    if (along <= 1e-5) return { ok: false, reason: 'the point must lie ahead of the previous heading' };
    if (Math.abs(side) < 0.01) return { ok: false, reason: 'this point is on a straight line' };
    const turnSign = side > 0 ? 1 : -1;
    const theta = 2 * Math.atan2(Math.abs(side), along);
    if (!(theta > 1e-5) || theta >= Math.PI - 1e-5) return { ok: false, reason: 'the turn is too sharp' };
    const chordAtRadius = (r) => chordForTheta(r, spiralM, theta, turnSign);
    let lo = 1e-4;
    let hi = Math.max(1, chordM * 2);
    while (chordAtRadius(hi) < chordM && hi < 1e7) hi *= 2;
    if (chordAtRadius(hi) < chordM) return { ok: false, reason: 'no circle fits this point' };
    for (let i = 0; i < 46; i++) {
        const mid = (lo + hi) / 2;
        if (chordAtRadius(mid) < chordM) lo = mid;
        else hi = mid;
    }
    const radiusM = (lo + hi) / 2;
    return {
        ok: true,
        radiusM,
        turnSign,
        turn: turnSign > 0 ? 'left' : 'right',
        thetaRad: theta,
        chordM
    };
}

export function curveEndpointFromStart(startM, startHeading, radiusM, spiralM, turnSign, theta) {
    const local = localCurvePoints(radiusM, spiralM, theta, turnSign);
    const cos = Math.cos(startHeading);
    const sin = Math.sin(startHeading);
    const end = {
        x: startM.x + local.end.x * cos - local.end.y * sin,
        y: startM.y + local.end.x * sin + local.end.y * cos
    };
    return { end, endHeading: startHeading + turnSign * theta, local };
}

function buildSegmentGeometry(A, B, seg, rule) {
    if (!seg || seg.kind === 'straight') {
        const d = sub(B, A);
        const lengthM = len(d);
        if (!(lengthM > 1e-4)) {
            return { ok: false, error: { code: 'segment-too-short', message: 'A segment has the same point at both ends.' } };
        }
        const heading = Math.atan2(d.y, d.x);
        return {
            ok: true,
            kind: 'straight',
            points: [A, B],
            lengthM,
            startHeadingRad: heading,
            endHeadingRad: heading
        };
    }
    const radiusM = Number(seg.radiusM);
    const turnSign = seg.turn === 'right' ? -1 : 1;
    const hasStartHeading = seg.startHeadingRad !== null && seg.startHeadingRad !== undefined
        && Number.isFinite(Number(seg.startHeadingRad));
    const profile = hasStartHeading ? cleanCurveProfile(seg.profile) : null;
    if (profile) {
        const profileRadiusM = curveProfileRadiusM(profile);
        if (!(profileRadiusM > 0)) {
            return { ok: false, error: { code: 'radius-missing', message: 'A curve segment needs a radius above zero.' } };
        }
        if (rule && Number(rule.minRadiusM) > 0 && Number.isFinite(profileRadiusM)
            && profileRadiusM < Number(rule.minRadiusM) - 1e-9) {
            return { ok: false, error: { code: 'radius-too-small',
                message: `A curve has radius ${Math.round(profileRadiusM)} m, below the minimum ${Number(rule.minRadiusM)} m.` } };
        }
        const startHeadingRad = Number(seg.startHeadingRad);
        const path = profileCurvePath(A, startHeadingRad, profile, turnSign);
        const gap = len(sub(B, path.end));
        if (gap > 0.75) {
            return { ok: false, error: { code: 'curve-end-mismatch',
                message: 'A split curve point does not meet its end point. Move the point or remove it.' } };
        }
        const points = path.points.slice();
        if (gap > 1e-6) points.push(B);
        let lengthM = 0;
        for (let i = 1; i < points.length; i++) lengthM += len(sub(points[i], points[i - 1]));
        const speedKmH = rule && Number.isFinite(profileRadiusM) ? speedCapForRadius(rule, profileRadiusM) : null;
        return {
            ok: true,
            kind: 'curve',
            points,
            lengthM,
            radiusM: profileRadiusM,
            spiralM: Number(seg.spiralM) || 0,
            profile,
            thetaRad: path.totalTurn,
            startHeadingRad,
            endHeadingRad: path.endHeading,
            speedKmH
        };
    }
    if (!Number.isFinite(radiusM) || !(radiusM > 0)) {
        return { ok: false, error: { code: 'radius-missing', message: 'A curve segment needs a radius above zero.' } };
    }
    if (rule && Number(rule.minRadiusM) > 0 && radiusM < Number(rule.minRadiusM) - 1e-9) {
        return { ok: false, error: { code: 'radius-too-small',
            message: `A curve has radius ${Math.round(radiusM)} m, below the minimum ${Number(rule.minRadiusM)} m.` } };
    }
    const d = sub(B, A);
    const chordM = len(d);
    const chordHeading = Math.atan2(d.y, d.x);
    const solved = solveCurveTheta(radiusM, Number(seg.spiralM) || 0, chordM, turnSign);
    if (!solved.ok) return { ok: false, error: solved };
    const startHeadingRad = chordHeading - turnSign * solved.theta / 2;
    const endHeadingRad = chordHeading + turnSign * solved.theta / 2;
    const local = localCurvePoints(radiusM, Number(seg.spiralM) || 0, solved.theta, turnSign);
    const cos = Math.cos(startHeadingRad);
    const sin = Math.sin(startHeadingRad);
    const points = [A];
    for (const p of local.pts) {
        const mapped = {
            x: A.x + p.x * cos - p.y * sin,
            y: A.y + p.x * sin + p.y * cos
        };
        const last = points[points.length - 1];
        if (!last || len(sub(mapped, last)) > 1e-4) points.push(mapped);
    }
    if (len(sub(B, points[points.length - 1])) > 1e-6) points.push(B);
    let lengthM = 0;
    for (let i = 1; i < points.length; i++) lengthM += len(sub(points[i], points[i - 1]));
    const speedKmH = rule ? speedCapForRadius(rule, radiusM) : null;
    return {
        ok: true,
        kind: 'curve',
        points,
        lengthM,
        radiusM,
        spiralM: solved.spiralM,
        thetaRad: solved.theta,
        arcSweepRad: solved.delta,
        arcLengthM: solved.arcLengthM,
        startHeadingRad,
        endHeadingRad,
        speedKmH
    };
}

/**
 * buildTrackGeometry(line, curveRule, routeSpeedKmH)
 *
 * `line` is { nodes: [{ id, lat, lon, connection? }], segments: [{ id, from, to, kind, ... }] }.
 * Returns { ok, errors, polyline, lengthM, curveCapKmH, arcs, segments }.
 */
export function buildTrackGeometry(line, curveRule, routeSpeedKmH = 20) {
    const nodes = line && Array.isArray(line.nodes) ? line.nodes : [];
    const segments = line && Array.isArray(line.segments) ? line.segments : [];
    const errors = [];
    if (nodes.length < 2 || segments.length < 1) {
        return { ok: false, errors: [{ code: 'too-few-corners', message: 'A line needs at least two points and one segment.' }],
            polyline: [], lengthM: 0, curveCapKmH: null, arcs: [], segments: [] };
    }
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (!n || !Number.isFinite(Number(n.lat)) || !Number.isFinite(Number(n.lon))) {
            errors.push({ code: 'bad-node', nodeIndex: i, message: `Point ${i + 1} has no valid position.` });
        }
    }
    const loop = isLoopGeometry(line);
    if (segments.length !== nodes.length - 1 && !loop) {
        errors.push({ code: 'broken-chain', message: 'Every pair of neighbouring points needs one segment, and a closed loop needs a closing segment back to point 1.' });
    }
    for (let i = 0; i < segments.length; i++) {
        const s = segments[i];
        const toIndex = loop && i === nodes.length - 1 ? 0 : i + 1;
        const next = nodes[toIndex];
        if (!s || !next || s.from !== nodes[i].id || s.to !== next.id) {
            errors.push({ code: 'broken-chain', message: `Segment ${i + 1} does not connect points ${i + 1} and ${toIndex + 1}.` });
        }
    }
    if (errors.length) {
        return { ok: false, errors, polyline: [], lengthM: 0, curveCapKmH: null, arcs: [], segments: [] };
    }

    const proj = makeProjection(nodes);
    const P = nodes.map(n => proj.toM(n.lat, n.lon));
    const rule = curveRule || null;
    const built = [];
    const allPoints = [P[0]];
    for (let i = 0; i < segments.length; i++) {
        const toIndex = loop && i === nodes.length - 1 ? 0 : i + 1;
        const part = buildSegmentGeometry(P[i], P[toIndex], segments[i], rule);
        if (!part.ok) {
            const e = part.error || { code: 'bad-segment', message: `Segment ${i + 1} cannot be built.` };
            errors.push({ ...e, segmentIndex: i });
            continue;
        }
        for (let j = 1; j < part.points.length; j++) {
            const last = allPoints[allPoints.length - 1];
            if (!last || len(sub(part.points[j], last)) > 1e-4) allPoints.push(part.points[j]);
        }
        built.push(part);
    }
    if (errors.length) {
        return { ok: false, errors, polyline: [], lengthM: 0, curveCapKmH: null, arcs: [], segments: [] };
    }

    // Smooth joints: the end heading of one segment must equal the start heading of the next.
    if (rule) {
        for (let i = 1; i < built.length; i++) {
            const diff = angleDiff(built[i - 1].endHeadingRad, built[i].startHeadingRad);
            if (diff > JOINT_TOL_RAD) {
                errors.push({
                    code: 'joint-kink', nodeIndex: i,
                    message: `Points ${i + 1} meet at a corner. Change a neighbouring segment to a curve to make the joint smooth.`
                });
                break;
            }
        }
    }
    if (errors.length) {
        return { ok: false, errors, polyline: [], lengthM: 0, curveCapKmH: null, arcs: [], segments: [] };
    }

    let lengthM = 0;
    let chainageM = 0;
    const info = [];
    for (let i = 0; i < built.length; i++) {
        const part = built[i];
        const seg = segments[i];
        lengthM += part.lengthM;
        const toIndex = loop && i === nodes.length - 1 ? 0 : i + 1;
        const entry = {
            index: i,
            id: seg.id,
            kind: part.kind,
            from: nodes[i].id,
            to: nodes[toIndex].id,
            startChainageM: chainageM,
            endChainageM: chainageM + part.lengthM,
            lengthM: part.lengthM,
            startHeadingRad: part.startHeadingRad,
            endHeadingRad: part.endHeadingRad,
            radiusM: part.radiusM,
            spiralM: part.spiralM,
            profile: part.profile,
            thetaRad: part.thetaRad,
            arcSweepRad: part.arcSweepRad,
            arcLengthM: part.arcLengthM,
            speedKmH: part.speedKmH
        };
        chainageM += part.lengthM;
        info.push(entry);
    }

    const cleaned = [];
    for (const p of allPoints) {
        const last = cleaned[cleaned.length - 1];
        if (!last || len(sub(p, last)) > 1e-4) cleaned.push(p);
    }
    if (hasSelfCross(cleaned)) {
        return { ok: false, errors: [{ code: 'self-cross', message: 'The line crosses itself.' }],
            polyline: [], lengthM: 0, curveCapKmH: null, arcs: [], segments: [] };
    }
    const polyline = cleaned.map(p => proj.toLatLon(p));
    const arcs = info.filter(s => s.kind === 'curve');
    const caps = arcs.map(a => a.speedKmH).filter(v => Number.isFinite(v) && v > 0);
    const curveCapKmH = caps.length ? Math.min(...caps) : null;
    return { ok: true, errors: [], polyline, lengthM, curveCapKmH, arcs, segments: info };
}

// Shift a polyline sideways by offsetM. Positive is to the right of the direction of travel
// (east then south), negative is to the left. The centreline stays the chainage reference.
export function offsetPolylineM(polyline, offsetM) {
    if (!Array.isArray(polyline) || polyline.length < 2) return polyline;
    const shift = Number(offsetM);
    if (!Number.isFinite(shift) || Math.abs(shift) < 1e-9) return polyline;
    const proj = makeProjection(polyline.map(([lat, lon]) => ({ lat, lon })));
    const ms = polyline.map(([lat, lon]) => proj.toM(lat, lon));
    const out = [];
    for (let i = 0; i < ms.length; i++) {
        const prev = ms[Math.max(0, i - 1)];
        const next = ms[Math.min(ms.length - 1, i + 1)];
        const dx = next.x - prev.x;
        const dy = next.y - prev.y;
        const length = Math.hypot(dx, dy);
        if (!(length > 1e-9)) {
            out.push([polyline[i][0], polyline[i][1]]);
            continue;
        }
        const nx = dy / length;
        const ny = -dx / length;
        out.push(proj.toLatLon({ x: ms[i].x + nx * shift, y: ms[i].y + ny * shift }));
    }
    return out;
}

// Polylines for drawing a line: one centreline for a single track, two parallel tracks for a
// double track line. Both tracks have the same chainage as the centreline.
function trackSpacingM(value) {
    const n = Number(value);
    return n > 0 ? n : DOUBLE_TRACK_SPACING_M;
}

export function lineTrackPolylines(line, geometry, spacingM = DOUBLE_TRACK_SPACING_M) {
    if (!geometry || !geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) return [];
    if (!line || line.doubleTrack !== true) return [geometry.polyline];
    const spacing = trackSpacingM(spacingM);
    return [
        offsetPolylineM(geometry.polyline, -spacing / 2),
        offsetPolylineM(geometry.polyline, spacing / 2)
    ];
}

// One end loop of a double track line: { depthM, flareM, offsetM }. depthM is how far the loop
// handle reaches past the line end along the line direction. flareM widens the loop at the middle
// of the line from the line end to the handle; any radius is allowed. offsetM moves the handle
// sideways from the track axis (positive is to the right of the outward direction). Bad fields use defaults.
export function cleanEndLoopConfig(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const depth = Number(value.depthM);
    const flare = Number(value.flareM);
    const offset = Number(value.offsetM);
    return {
        depthM: Number.isFinite(depth) && depth > 0 ? depth : DOUBLE_TRACK_LOOP_DEPTH_M,
        flareM: Number.isFinite(flare) && flare >= 0 ? flare : DOUBLE_TRACK_LOOP_FLARE_M,
        offsetM: Number.isFinite(offset) ? offset : DOUBLE_TRACK_LOOP_OFFSET_M
    };
}

// Which ends of this line have a loop: { start, end }, each null or { depthM, flareM }.
// A closed centreline loop has no free ends, so it gets no end loops.
export function lineEndLoopsOf(line) {
    if (!line || line.doubleTrack !== true) return { start: null, end: null };
    if (lineIsClosedLoop(line)) return { start: null, end: null };
    const raw = line.endLoops || {};
    return { start: cleanEndLoopConfig(raw.start), end: cleanEndLoopConfig(raw.end) };
}

// One mid-line crossover: { chainageM, lengthM }. It joins the two tracks at chainageM and
// spans lengthM along the centreline. Bad or missing fields use defaults; a crossover without
// a valid chainage is dropped.
export function cleanCrossoverConfig(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const chainageM = Number(value.chainageM);
    const lengthM = Number(value.lengthM);
    if (!Number.isFinite(chainageM) || chainageM < 0) return null;
    return { chainageM, lengthM: Number.isFinite(lengthM) && lengthM > 0 ? lengthM : DOUBLE_TRACK_CROSSOVER_LENGTH_M };
}

export function cleanCrossoverList(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
        const cfg = cleanCrossoverConfig(item);
        if (cfg) out.push(cfg);
    }
    out.sort((a, b) => a.chainageM - b.chainageM);
    return out;
}

// Crossovers of a double track line, sorted by chainage.
export function lineCrossoversOf(line) {
    if (!line || line.doubleTrack !== true) return [];
    return cleanCrossoverList(line.crossovers);
}

function cubicBezierPoint(p0, p1, p2, p3, t) {
    const u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return {
        x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
        y: a * p0.y + b * p1.y + c * p2.y + d * p3.y
    };
}

// Orthogonal frame at one end of a line centreline: endpoint, outward direction and the
// lateral direction to the right of outward. End loops and their handles share this frame.
function endFrame(polyline, end) {
    const proj = makeProjection(polyline.map(([lat, lon]) => ({ lat, lon })));
    const ptsM = polyline.map(([lat, lon]) => proj.toM(lat, lon));
    if (ptsM.length < 2) return null;
    let endpoint, outward;
    if (end === 'end') {
        endpoint = ptsM[ptsM.length - 1];
        outward = unit(sub(endpoint, ptsM[ptsM.length - 2]));
    } else {
        endpoint = ptsM[0];
        const forward = unit(sub(ptsM[1], endpoint));
        outward = { x: -forward.x, y: -forward.y };
    }
    const v = { x: outward.y, y: -outward.x };
    return { proj, endpoint, outward, v };
}

// Curve of one end loop in lat/lon. The loop starts at the right-hand track end, turns round
// and returns to the left-hand track end. Its centre line runs straight from the line end to
// the loop handle, so the flare grows across that line instead of across the original line.
// The loop is widest at the middle of the handle line, then rounds back to the handle.
// Its shape matches the offset track ends so there is no step at the joint.
function endLoopPolyline(polyline, end, spacingM, cfg) {
    const frame = endFrame(polyline, end);
    if (!frame) return null;
    const { proj, endpoint, outward, v } = frame;
    const half = spacingM / 2;
    const depth = Math.max(Number(cfg.depthM) || 0, 0.5);
    const flare = Math.max(Number(cfg.flareM) || 0, 0);
    const offset = Number.isFinite(Number(cfg.offsetM)) ? Number(cfg.offsetM) : 0;
    const halfWidth = half + flare;
    const chord = add(mul(outward, depth), mul(v, offset));
    const span = len(chord);
    const axis = span > EPS ? { x: chord.x / span, y: chord.y / span } : outward;
    const side = { x: axis.y, y: -axis.x };
    const mid = span / 2;
    const smooth = (t) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };
    // Cross-sections leave the track ends along the original lateral axis and turn
    // smoothly to a right angle to the handle line by the widest point.
    const profileAt = (s) => {
        if (s <= mid) {
            const c = smooth(s / mid);
            return {
                halfW: half + flare * c,
                lateral: unit({ x: v.x * (1 - c) + side.x * c, y: v.y * (1 - c) + side.y * c })
            };
        }
        const u = (s - mid) / (span - mid);
        return { halfW: halfWidth * Math.sqrt(Math.max(0, 1 - u * u)), lateral: side };
    };
    const steps = Math.max(24, Math.ceil(span / 0.75));
    const right = [];
    const left = [];
    for (let i = 0; i <= steps; i++) {
        const s = span * (i / steps);
        const { halfW, lateral } = profileAt(s);
        const centre = add(endpoint, mul(axis, s));
        right.push(add(centre, mul(lateral, halfW)));
        left.push(add(centre, mul(lateral, -halfW)));
    }
    const out = right.slice();
    for (let i = steps - 1; i >= 0; i--) out.push(left[i]);
    return out.map(p => proj.toLatLon(p));
}

// Connector polylines for drawing a double track line: one entry for each enabled end loop,
// { end: 'start' | 'end', points }. Points run in the travel order through the loop:
// right track end -> loop -> left track end (start side runs left track -> right track).
export function lineEndConnectorPolylines(line, geometry, spacingM = DOUBLE_TRACK_SPACING_M) {
    const out = [];
    if (!geometry || !geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) return out;
    const loops = lineEndLoopsOf(line);
    const spacing = trackSpacingM(spacingM);
    for (const end of ['start', 'end']) {
        if (!loops[end]) continue;
        const points = endLoopPolyline(geometry.polyline, end, spacing, loops[end]);
        if (points && points.length >= 2) out.push({ end, points });
    }
    return out;
}

// Map handle of one end loop. It sits at the loop nose (turning point): depthM past the line
// end along the outward direction, offsetM to the right of that direction. Only a double-track
// line has end loops, so a single-track or closed line returns null.
export function lineEndLoopHandle(line, end, curveRule, routeSpeedKmH = 20, prebuiltGeometry = null) {
    if (!line || line.doubleTrack !== true) return null;
    if (end !== 'start' && end !== 'end') return null;
    const loop = lineEndLoopsOf(line)[end];
    if (!loop) return null;
    const geometry = prebuiltGeometry && prebuiltGeometry.ok
        ? prebuiltGeometry
        : buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) return null;
    const frame = endFrame(geometry.polyline, end);
    if (!frame) return null;
    const nose = add(frame.endpoint, add(mul(frame.outward, loop.depthM), mul(frame.v, loop.offsetM)));
    const [lat, lon] = frame.proj.toLatLon(nose);
    return { end, lat, lon, depthM: loop.depthM, flareM: loop.flareM, offsetM: loop.offsetM };
}

// Drag one end-loop handle. The drag writes depthM (at least 1 m) and offsetM, rounded to
// metres; flareM stays as typed. Returns the new config and the clamped handle point.
export function dragEndLoopHandle(line, end, lat, lon, curveRule, routeSpeedKmH = 20, prebuiltGeometry = null) {
    if (!line || line.doubleTrack !== true) return { ok: false, reason: 'not-double-track' };
    if (end !== 'start' && end !== 'end') return { ok: false, reason: 'bad-end' };
    const loop = lineEndLoopsOf(line)[end];
    if (!loop) return { ok: false, reason: 'no-loop' };
    const geometry = prebuiltGeometry && prebuiltGeometry.ok
        ? prebuiltGeometry
        : buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) {
        return { ok: false, reason: geometry.errors ? geometry.errors.map(e => e.message).join(' ') : 'no-shape' };
    }
    const frame = endFrame(geometry.polyline, end);
    if (!frame) return { ok: false, reason: 'no-shape' };
    const targetM = frame.proj.toM(Number(lat), Number(lon));
    const rel = sub(targetM, frame.endpoint);
    const depthM = Math.max(1, Math.round(dot(rel, frame.outward)));
    const offsetM = Math.round(dot(rel, frame.v));
    const cfg = cleanEndLoopConfig({ depthM, flareM: loop.flareM, offsetM });
    const nose = add(frame.endpoint, add(mul(frame.outward, cfg.depthM), mul(frame.v, cfg.offsetM)));
    const [handleLat, handleLon] = frame.proj.toLatLon(nose);
    return { ok: true, end, depthM: cfg.depthM, offsetM: cfg.offsetM, flareM: cfg.flareM, lat: handleLat, lon: handleLon };
}

function crossoverPolyline(ms, cumulative, proj, cfg, spacingM) {
    const total = cumulative[cumulative.length - 1];
    const half = cfg.lengthM / 2;
    const a = cfg.chainageM - half;
    const b = cfg.chainageM + half;
    if (a < -1e-6 || b > total + 1e-6) return null;
    const frameAt = (chainageM) => {
        const want = clamp(chainageM, 0, total);
        let i = 1;
        while (i < ms.length - 1 && cumulative[i] < want) i++;
        const segLen = cumulative[i] - cumulative[i - 1];
        const d = sub(ms[i], ms[i - 1]);
        const t = segLen > 0 ? clamp((want - cumulative[i - 1]) / segLen, 0, 1) : 0;
        return { p: add(ms[i - 1], mul(d, t)), u: unit(d) };
    };
    const start = frameAt(a);
    const finish = frameAt(b);
    const halfSpacing = spacingM / 2;
    const rightNormal = (f) => ({ x: f.u.y, y: -f.u.x });
    const p0 = add(start.p, mul(rightNormal(start), halfSpacing));
    const p3 = add(finish.p, mul(rightNormal(finish), -halfSpacing));
    const k = 0.5522847498 * half;
    const p1 = add(p0, mul(start.u, k));
    const p2 = add(p3, mul(finish.u, -k));
    const steps = 20;
    const out = [];
    for (let i = 0; i <= steps; i++) out.push(proj.toLatLon(cubicBezierPoint(p0, p1, p2, p3, i / steps)));
    return out;
}

// Crossover polylines for drawing a double track line: one entry for each crossover that fits
// on the line, { chainageM, lengthM, points }. Points run in the travel order right track ->
// left track going from start to end. Chainage stays metres on the centreline.
export function lineCrossoverPolylines(line, geometry, spacingM = DOUBLE_TRACK_SPACING_M) {
    const out = [];
    if (!geometry || !geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) return out;
    const crossovers = lineCrossoversOf(line);
    if (!crossovers.length) return out;
    const spacing = trackSpacingM(spacingM);
    const proj = makeProjection(geometry.polyline.map(([lat, lon]) => ({ lat, lon })));
    const ms = geometry.polyline.map(([lat, lon]) => proj.toM(lat, lon));
    const cumulative = [0];
    for (let i = 1; i < ms.length; i++) cumulative.push(cumulative[i - 1] + len(sub(ms[i], ms[i - 1])));
    for (const cfg of crossovers) {
        const points = crossoverPolyline(ms, cumulative, proj, cfg, spacing);
        if (points && points.length >= 2) out.push({ chainageM: cfg.chainageM, lengthM: cfg.lengthM, points });
    }
    return out;
}

// Point on the centreline polyline at a chainage in metres.
function pointOnPolylineAtChainage(polyline, chainageM) {
    if (!Array.isArray(polyline) || polyline.length < 2) return null;
    const proj = makeProjection(polyline.map(([lat, lon]) => ({ lat, lon })));
    const ms = polyline.map(([lat, lon]) => proj.toM(lat, lon));
    const want = Math.max(0, Number(chainageM) || 0);
    let chain = 0;
    for (let i = 1; i < ms.length; i++) {
        const a = ms[i - 1], b = ms[i];
        const segLen = len(sub(b, a));
        if (chain + segLen >= want || i === ms.length - 1) {
            const t = segLen > 0 ? clamp((want - chain) / segLen, 0, 1) : 0;
            return proj.toLatLon(add(a, mul(sub(b, a), t)));
        }
        chain += segLen;
    }
    return null;
}

// Map handle of one crossover: the point on the centreline at chainageM. Only a crossover that
// fits on the double-track line draws a handle.
export function lineCrossoverHandle(line, config, curveRule, routeSpeedKmH = 20, prebuiltGeometry = null) {
    if (!line || line.doubleTrack !== true) return null;
    const cfg = cleanCrossoverConfig(config);
    if (!cfg) return null;
    const geometry = prebuiltGeometry && prebuiltGeometry.ok
        ? prebuiltGeometry
        : buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) return null;
    const drawn = lineCrossoverPolylines({ ...line, crossovers: [cfg] }, geometry);
    if (!drawn.length) return null;
    const point = pointOnPolylineAtChainage(geometry.polyline, cfg.chainageM);
    if (!point) return null;
    return { chainageM: cfg.chainageM, lengthM: cfg.lengthM, lat: point[0], lon: point[1] };
}

// Drag one crossover handle. The drag writes chainageM along the centreline, rounded to metres
// and clamped so the whole crossover stays between the line ends. lengthM stays as typed.
export function dragCrossoverHandle(line, config, lat, lon, curveRule, routeSpeedKmH = 20, prebuiltGeometry = null) {
    if (!line || line.doubleTrack !== true) return { ok: false, reason: 'not-double-track' };
    const cfg = cleanCrossoverConfig(config);
    if (!cfg) return { ok: false, reason: 'no-crossover' };
    const geometry = prebuiltGeometry && prebuiltGeometry.ok
        ? prebuiltGeometry
        : buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok || !Array.isArray(geometry.polyline) || geometry.polyline.length < 2) {
        return { ok: false, reason: geometry.errors ? geometry.errors.map(e => e.message).join(' ') : 'no-shape' };
    }
    const total = geometry.lengthM;
    const half = cfg.lengthM / 2;
    if (half * 2 > total + 1e-6) return { ok: false, reason: 'crossover-too-long' };
    const snap = projectPointOnAxis({ ...line, crossovers: [] }, curveRule, Number(lat), Number(lon), routeSpeedKmH, geometry);
    if (!snap.ok) return { ok: false, reason: snap.reason || 'no-shape' };
    const lo = half;
    const hi = total - half;
    const minInt = Math.ceil(lo - 1e-9);
    const maxInt = Math.floor(hi + 1e-9);
    const chainageM = minInt <= maxInt
        ? clamp(Math.round(snap.chainageM), minInt, maxInt)
        : clamp(snap.chainageM, lo, hi);
    const next = { chainageM, lengthM: cfg.lengthM };
    const drawn = lineCrossoverPolylines({ ...line, crossovers: [next] }, geometry);
    if (!drawn.length) return { ok: false, reason: 'crossover-does-not-fit' };
    const point = pointOnPolylineAtChainage(geometry.polyline, chainageM);
    if (!point) return { ok: false, reason: 'no-shape' };
    return { ok: true, chainageM, lengthM: cfg.lengthM, lat: point[0], lon: point[1] };
}

// Pure transformation: move one node and keep the tangent chain smooth.
// Segment kinds do not change. The prefix keeps its shape. The previous segment is re-solved to
// reach the new point and the suffix is rotated around the new point to keep its old tangents.
// Returns { ok, line, geometry, movedNodeIds, reason }. ok=true only when the result builds.
export function moveNodeInLine(line, nodeIndex, lat, lon, curveRule, routeSpeedKmH = 20) {
    const nodes = line && Array.isArray(line.nodes) ? line.nodes : null;
    const segments = line && Array.isArray(line.segments) ? line.segments : null;
    if (!nodes || !segments || nodeIndex < 0 || nodeIndex >= nodes.length) {
        return { ok: false, reason: 'the point does not exist' };
    }
    const before = buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!before.ok) return { ok: false, reason: before.errors.map(e => e.message).join(' ') };
    const next = { ...line, nodes: nodes.map(n => ({ ...n })), segments: segments.map(s => ({ ...s })) };
    const proj = makeProjection(next.nodes);
    const targetM = proj.toM(lat, lon);
    if (nodeIndex === 0) {
        const oldM = proj.toM(next.nodes[0].lat, next.nodes[0].lon);
        const delta = sub(targetM, oldM);
        next.nodes = next.nodes.map(n => {
            const p = add(proj.toM(n.lat, n.lon), delta);
            const [la, lo] = proj.toLatLon(p);
            return { ...n, lat: la, lon: lo };
        });
        const geometry = buildTrackGeometry(next, curveRule, routeSpeedKmH);
        return { ok: geometry.ok, line: next, geometry, movedNodeIds: next.nodes.map(n => n.id), reason: geometry.ok ? null : geometry.errors.map(e => e.message).join(' ') };
    }
    const prevIndex = nodeIndex - 1;
    const segInfo = before.segments[prevIndex];
    const seg = next.segments[prevIndex];
    if (!segInfo || !seg) return { ok: false, reason: 'the previous segment is missing' };
    const startOld = next.nodes[prevIndex];
    const endOld = next.nodes[nodeIndex];
    const startM = proj.toM(startOld.lat, startOld.lon);
    const endOldM = proj.toM(endOld.lat, endOld.lon);
    const startHeading = segInfo.startHeadingRad;
    const oldEndHeading = segInfo.endHeadingRad;
    let newEndM = targetM;
    let newEndHeading = oldEndHeading;
    if (seg.kind === 'straight') {
        const h = { x: Math.cos(startHeading), y: Math.sin(startHeading) };
        const t = dot(sub(targetM, startM), h);
        if (!(t > 0.05)) return { ok: false, reason: 'a straight segment cannot bend backward' };
        newEndM = add(startM, mul(h, t));
        newEndHeading = startHeading;
    } else {
        delete seg.profile;
        delete seg.startHeadingRad;
        const solved = solveCurveRadiusForTangentPoint(startM, startHeading, targetM, Number(seg.spiralM) || 0);
        if (!solved.ok) return { ok: false, reason: solved.reason || 'no curve fits this point' };
        seg.radiusM = solved.radiusM;
        seg.turn = solved.turn;
        newEndM = targetM;
        newEndHeading = startHeading + solved.turnSign * solved.thetaRad;
    }
    const [newLat, newLon] = proj.toLatLon(newEndM);
    next.nodes[nodeIndex] = { ...next.nodes[nodeIndex], lat: newLat, lon: newLon };
    const deltaAngle = normAngle(newEndHeading - oldEndHeading);
    const cos = Math.cos(deltaAngle);
    const sin = Math.sin(deltaAngle);
    for (let j = nodeIndex + 1; j < next.nodes.length; j++) {
        const p = proj.toM(next.nodes[j].lat, next.nodes[j].lon);
        const rel = sub(p, endOldM);
        const moved = add(newEndM, { x: rel.x * cos - rel.y * sin, y: rel.x * sin + rel.y * cos });
        const [la, lo] = proj.toLatLon(moved);
        next.nodes[j] = { ...next.nodes[j], lat: la, lon: lo };
    }
    // A closed loop keeps its last segment back to point 1. The last point turned with the
    // suffix, so solve the closing segment again from its new start heading.
    if (isLoopGeometry(next)) {
        const closeIdx = next.segments.length - 1;
        const closeSeg = next.segments[closeIdx];
        const closeInfo = before.segments[closeIdx];
        const closeStart = next.nodes[next.nodes.length - 1];
        const closeEnd = next.nodes[0];
        const closeStartM = proj.toM(closeStart.lat, closeStart.lon);
        const closeEndM = proj.toM(closeEnd.lat, closeEnd.lon);
        const closeHeading = normAngle(closeInfo.startHeadingRad + deltaAngle);
        if (closeSeg.kind === 'curve') {
            delete closeSeg.profile;
            delete closeSeg.startHeadingRad;
            const solved = solveCurveRadiusForTangentPoint(closeStartM, closeHeading, closeEndM, Number(closeSeg.spiralM) || 0);
            if (!solved.ok) return { ok: false, reason: solved.reason || 'no curve fits the closing segment' };
            if (curveRule && Number(curveRule.minRadiusM) > 0 && solved.radiusM < Number(curveRule.minRadiusM) - 1e-9) {
                return { ok: false, reason: `the closing curve needs radius ${Math.round(solved.radiusM)} m, below the minimum ${Number(curveRule.minRadiusM)} m` };
            }
            closeSeg.radiusM = solved.radiusM;
            closeSeg.turn = solved.turn;
        }
    }
    const geometry = buildTrackGeometry(next, curveRule, routeSpeedKmH);
    return {
        ok: geometry.ok,
        line: next,
        geometry,
        movedNodeIds: next.nodes.slice(nodeIndex).map(n => n.id),
        reason: geometry.ok ? null : geometry.errors.map(e => e.message).join(' ')
    };
}

// Split one segment by inserting a point on it. A straight splits into two straights.
// A curve splits at any point, including inside a transition spiral, into two tangent curves
// that keep the path of the original curve.
export function insertNodeOnLine(line, segmentIndex, lat, lon, curveRule, routeSpeedKmH = 20, options = {}) {
    const nodes = line && Array.isArray(line.nodes) ? line.nodes : null;
    const segments = line && Array.isArray(line.segments) ? line.segments : null;
    if (!nodes || !segments || segmentIndex < 0 || segmentIndex >= segments.length) {
        return { ok: false, reason: 'the segment does not exist' };
    }
    const before = buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!before.ok) return { ok: false, reason: before.errors.map(e => e.message).join(' ') };
    const old = segments[segmentIndex];
    const info = before.segments[segmentIndex];
    const snap = options.axisOnly
        ? projectPointOnAxis(line, curveRule, lat, lon, routeSpeedKmH)
        : projectStopOnLine(line, curveRule, lat, lon, routeSpeedKmH);
    if (!snap.ok) return { ok: false, reason: snap.reason };
    if (old.kind === 'straight') {
        const node = { id: makeTrackId('n'), lat: snap.lat, lon: snap.lon };
        const left = { id: makeTrackId('s'), kind: 'straight', from: old.from, to: node.id };
        const right = { id: makeTrackId('s'), kind: 'straight', from: node.id, to: old.to };
        const next = {
            ...line,
            nodes: nodes.slice(0, segmentIndex + 1).concat([node], nodes.slice(segmentIndex + 1)),
            segments: segments.slice(0, segmentIndex).concat([left, right], segments.slice(segmentIndex + 1))
        };
        const geometry = buildTrackGeometry(next, curveRule, routeSpeedKmH);
        if (!geometry.ok) return { ok: false, reason: geometry.errors.map(e => e.message).join(' '), errors: geometry.errors };
        return { ok: true, line: next, geometry, newNodeIndex: segmentIndex + 1 };
    }
    const radiusM = info.radiusM;
    const turn = old.turn === 'right' ? 'right' : 'left';
    const turnSign = turn === 'right' ? -1 : 1;
    const startHeading = info.startHeadingRad;
    const xM = clamp(snap.chainageM - info.startChainageM, 0, info.lengthM);
    const profile = info.profile || symmetricCurveProfile(radiusM, info.spiralM, info.arcSweepRad);
    const split = splitProfileAt(profile, xM);
    if (!split.left.length || !split.right.length) {
        return { ok: false, reason: 'the split point is too close to the end of the curve' };
    }
    const proj = makeProjection(nodes);
    const A = proj.toM(nodes[segmentIndex].lat, nodes[segmentIndex].lon);
    const leftPath = profileCurvePath(A, startHeading, split.left, turnSign);
    const [nodeLat, nodeLon] = proj.toLatLon(leftPath.end);
    const node = { id: makeTrackId('n'), lat: nodeLat, lon: nodeLon };
    const spiralM = Number(old.spiralM) || 0;
    const leftRadiusM = curveProfileRadiusM(split.left);
    const rightRadiusM = curveProfileRadiusM(split.right);
    const leftId = makeTrackId('s');
    const rightId = makeTrackId('s');
    const curvePiece = (id, from, to, profile, pieceRadiusM, pieceStartHeading) => ({
        id, kind: 'curve', from, to,
        radiusM: Number.isFinite(pieceRadiusM) && pieceRadiusM > 0 ? pieceRadiusM : radiusM,
        turn, spiralM, profile, startHeadingRad: pieceStartHeading
    });
    const leftCurve = curvePiece(leftId, old.from, node.id, split.left, leftRadiusM, startHeading);
    const rightCurve = curvePiece(rightId, node.id, old.to, split.right, rightRadiusM, leftPath.endHeading);
    const leftStraight = { id: leftId, kind: 'straight', from: old.from, to: node.id };
    const rightStraight = { id: rightId, kind: 'straight', from: node.id, to: old.to };
    const hugeLeft = leftRadiusM > MAX_CURVE_RADIUS_M && curveProfileTurnRad(split.left) <= JOINT_TOL_RAD;
    const hugeRight = rightRadiusM > MAX_CURVE_RADIUS_M && curveProfileTurnRad(split.right) <= JOINT_TOL_RAD;
    const nextNodes = nodes.slice(0, segmentIndex + 1).concat([node], nodes.slice(segmentIndex + 1));
    const withPieces = (left, right) => ({
        ...line,
        nodes: nextNodes,
        segments: segments.slice(0, segmentIndex).concat([left, right], segments.slice(segmentIndex + 1))
    });
    let next = withPieces(hugeLeft ? leftStraight : leftCurve, hugeRight ? rightStraight : rightCurve);
    let geometry = buildTrackGeometry(next, curveRule, routeSpeedKmH);
    if (!geometry.ok && (hugeLeft || hugeRight)) {
        // A huge-radius piece may still need its curvature to keep the neighbouring joint smooth.
        next = withPieces(leftCurve, rightCurve);
        geometry = buildTrackGeometry(next, curveRule, routeSpeedKmH);
    }
    if (!geometry.ok) {
        return { ok: false, reason: geometry.errors.map(e => e.message).join(' '), errors: geometry.errors };
    }
    return { ok: true, line: next, geometry, newNodeIndex: segmentIndex + 1 };
}

// Expand an old corner-radius line into nodes and explicit segments. The old corner builder
// gives the tangent points, arc radius, turn and spiral length; those become straight and curve
// segments. Connections move to the nearest new node (end points stay exact).
export function convertCornerLineToSegments(oldLine, curveRule, routeSpeedKmH = 20) {
    const mode = normalizeMode(oldLine && oldLine.mode);
    const corners = Array.isArray(oldLine && oldLine.corners) ? oldLine.corners : [];
    const plan = [];
    const makeStraightLine = (needsReview) => {
        const nodes = corners.map((c, i) => {
            const node = { id: `n${i + 1}`, lat: Number(c.lat), lon: Number(c.lon) };
            if (c.connection) node.connection = c.connection;
            return node;
        });
        const segments = [];
        for (let i = 0; i < nodes.length - 1; i++) {
            segments.push({ id: `s${i + 1}`, kind: 'straight', from: nodes[i].id, to: nodes[i + 1].id });
        }
        const out = { ...oldLine, nodes, segments };
        delete out.corners;
        if (needsReview) out.needsReview = true;
        return out;
    };
    if (corners.length < 2) {
        return { ...oldLine, nodes: [], segments: [], needsReview: true, corners: undefined };
    }
    if (!curveRule || mode === 'ferry') return makeStraightLine(false);
    const proj = makeProjection(corners);
    const P = corners.map(c => proj.toM(c.lat, c.lon));
    const speedMs = (Number(routeSpeedKmH) > 0 ? Number(routeSpeedKmH) : 20) / 3.6;
    const names = [];
    const segments = [];
    let nodeCounter = 0;
    const addNode = (p, connection) => {
        nodeCounter++;
        const [lat, lon] = proj.toLatLon(p);
        const node = { id: `n${nodeCounter}`, lat, lon };
        if (connection) node.connection = connection;
        names.push(node);
        return node;
    };
    let currentM = P[0];
    const first = addNode(P[0], corners[0] && corners[0].connection);
    const curves = [];
    for (let i = 1; i < corners.length - 1; i++) {
        const c = corners[i];
        const u = unit(sub(P[i], P[i - 1]));
        const v = unit(sub(P[i + 1], P[i]));
        const theta = Math.acos(clamp(dot(u, v), -1, 1));
        if (theta < 1e-4) continue;
        const Rraw = c.radiusM;
        const R = Number(Rraw);
        if (Rraw === null || Rraw === undefined || Rraw === '' || !Number.isFinite(R) || !(R > 0)) {
            return makeStraightLine(true);
        }
        const turn = cross(u, v) >= 0 ? 1 : -1;
        let Ls = (Number(curveRule.transitionSeconds) || 0) > 0 ? speedMs * Number(curveRule.transitionSeconds) : 0;
        let beta = 0;
        let pShift = 0;
        let qShift = 0;
        if (Ls > 0) {
            beta = Ls / (2 * R);
            if (2 * beta >= theta * 0.9) {
                Ls = R * theta * 0.4;
                beta = Ls / (2 * R);
            }
            pShift = (Ls * Ls) / (24 * R);
            qShift = Ls / 2 - (Ls * Ls * Ls) / (240 * R * R);
        }
        const T = (R + pShift) * Math.tan(theta / 2) + qShift;
        const TS = sub(P[i], mul(u, T));
        const ST = add(P[i], mul(v, T));
        const conn = c.connection || null;
        const storeAtCurve = {};
        curves.push({ i, TS, ST, R, Ls, theta, turn, conn, storeAtCurve });
    }
    for (const curve of curves) {
        if (len(sub(curve.TS, currentM)) >= 0.05) {
            const prev = names[names.length - 1];
            const toNode = addNode(curve.TS);
            segments.push({ id: `s${segments.length + 1}`, kind: 'straight', from: prev.id, to: toNode.id });
            currentM = curve.TS;
        }
        const fromNode = names[names.length - 1];
        const toNode = addNode(curve.ST);
        segments.push({
            id: `s${segments.length + 1}`, kind: 'curve', from: fromNode.id, to: toNode.id,
            radiusM: curve.R, turn: curve.turn > 0 ? 'left' : 'right', spiralM: curve.Ls
        });
        currentM = curve.ST;
        curve.fromNode = fromNode;
        curve.toNode = toNode;
    }
    const endConnection = corners[corners.length - 1] && corners[corners.length - 1].connection;
    if (len(sub(P[P.length - 1], currentM)) >= 0.05) {
        const prev = names[names.length - 1];
        const endNode = addNode(P[P.length - 1], endConnection);
        segments.push({ id: `s${segments.length + 1}`, kind: 'straight', from: prev.id, to: endNode.id });
    } else if (endConnection) {
        const lastNode = names[names.length - 1];
        if (lastNode && !lastNode.connection) lastNode.connection = endConnection;
    }
    // Move old corner connections to the nearest new node. End connections are exact.
    const allNodes = names;
    const nearestNode = (pt) => {
        let best = null;
        for (const n of allNodes) {
            const p = proj.toM(n.lat, n.lon);
            const d = len(sub(p, pt));
            if (!best || d < best.d) best = { n, d };
        }
        return best && best.n;
    };
    for (let i = 1; i < corners.length - 1; i++) {
        const c = corners[i];
        if (!c.connection) continue;
        const target = nearestNode(P[i]);
        if (target && !target.connection) target.connection = c.connection;
    }
    let out = { ...oldLine, nodes: allNodes, segments };
    delete out.corners;
    let geometry = buildTrackGeometry(out, curveRule, routeSpeedKmH);
    if (!geometry.ok) {
        // A line that only had valid corners can still differ by a tiny rounding step. Try the
        // straight fallback so no user data is lost.
        out = makeStraightLine(true);
        geometry = buildTrackGeometry(out, curveRule, routeSpeedKmH);
    }
    return out;
}

// Build a reusable sampler over a line's built polyline. Route paths for custom modes use this
// instead of OSRM. Chainages are metres from the first node.
export function buildTrackPathSampler(line, curveRule, routeSpeedKmH = 20) {
    const geometry = buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok) return { ok: false, reason: geometry.errors.map(e => e.message).join(' '), geometry };
    const pts = geometry.polyline;
    if (pts.length < 2) return { ok: false, reason: 'the line has no shape', geometry };
    const proj = makeProjection(pts.map(([lat, lon]) => ({ lat, lon })));
    const ms = pts.map(([lat, lon]) => proj.toM(lat, lon));
    const cumulative = [0];
    for (let i = 1; i < ms.length; i++) cumulative.push(cumulative[i - 1] + len(sub(ms[i], ms[i - 1])));
    const lengthM = cumulative[cumulative.length - 1];
    const pointAt = (chainageM) => {
        const want = clamp(Number(chainageM) || 0, 0, lengthM);
        for (let i = 1; i < ms.length; i++) {
            if (cumulative[i] >= want || i === ms.length - 1) {
                const segLen = cumulative[i] - cumulative[i - 1];
                const t = segLen > 0 ? clamp((want - cumulative[i - 1]) / segLen, 0, 1) : 0;
                const p = add(ms[i - 1], mul(sub(ms[i], ms[i - 1]), t));
                const [lat, lon] = proj.toLatLon(p);
                return { lat, lon, chainageM: want };
            }
        }
        const [lat, lon] = pts[pts.length - 1];
        return { lat, lon, chainageM: lengthM };
    };
    const loopClosed = lineIsClosedLoop(line);
    const appendUnique = (out, p) => {
        const last = out[out.length - 1];
        if (last && latLonDistanceM({ lat: last[0], lon: last[1] }, { lat: p[0], lon: p[1] }) <= JOIN_DEDUPE_M) return;
        out.push([p[0], p[1]]);
    };
    const forwardSlice = (fromC, toC) => {
        const out = [];
        const start = pointAt(fromC);
        appendUnique(out, [start.lat, start.lon]);
        for (let i = 1; i < pts.length - 1; i++) {
            if (cumulative[i] > fromC + 1e-6 && cumulative[i] < toC - 1e-6) appendUnique(out, pts[i]);
        }
        const end = pointAt(toC);
        appendUnique(out, [end.lat, end.lon]);
        return out;
    };
    const pathBetween = (fromChainageM, toChainageM) => {
        const a = clamp(Number(fromChainageM) || 0, 0, lengthM);
        const b = clamp(Number(toChainageM) || 0, 0, lengthM);
        if (Math.abs(b - a) < 1e-6) return { ok: true, points: [], lengthM: 0 };
        const directLen = Math.abs(b - a);
        // On a closed loop, a leg can cross point 1 through the closing segment. Use that
        // wrap when it is shorter than walking back over the rest of the line.
        const wrapLen = loopClosed ? Math.max(0, lengthM - directLen) : Infinity;
        if (loopClosed && wrapLen < directLen - 1e-6) {
            let points;
            if (b < a) {
                points = forwardSlice(a, lengthM);
                for (const p of forwardSlice(0, b)) appendUnique(points, p);
            } else {
                points = forwardSlice(b, lengthM);
                for (const p of forwardSlice(0, a)) appendUnique(points, p);
                points.reverse();
            }
            return { ok: true, points, lengthM: wrapLen };
        }
        const forward = b > a;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const points = [];
        const start = pointAt(a);
        points.push([start.lat, start.lon]);
        const inner = [];
        for (let i = 1; i < pts.length - 1; i++) {
            if (cumulative[i] > lo + 1e-6 && cumulative[i] < hi - 1e-6) inner.push(pts[i]);
        }
        if (!forward) inner.reverse();
        for (const p of inner) points.push(p);
        const end = pointAt(b);
        points.push([end.lat, end.lon]);
        return { ok: true, points, lengthM: hi - lo };
    };
    const centrePathBetween = pathBetween;
    const directedPathBetween = (fromChainageM, toChainageM, side = 0) => {
        const result = centrePathBetween(fromChainageM, toChainageM);
        if (!result.ok || line.doubleTrack !== true) return result;
        // The chainage stays measured along the centreline, so stops and switches keep their values.
        // side is the physical track: +1 right of the line direction, -1 left of it. Without a
        // side, the path runs on the right-hand track of the travel direction.
        const a = Number(fromChainageM) || 0;
        const b = Number(toChainageM) || 0;
        const half = DOUBLE_TRACK_SPACING_M / 2;
        const offsetM = (side === 1 || side === -1) ? side * (b >= a ? 1 : -1) * half : half;
        return { ...result, points: offsetPolylineM(result.points, offsetM) };
    };
    const connectorByEnd = new Map(lineEndConnectorPolylines(line, geometry).map(item => {
        let loopLengthM = 0;
        for (let i = 1; i < item.points.length; i++) {
            loopLengthM += latLonDistanceM({ lat: item.points[i - 1][0], lon: item.points[i - 1][1] }, { lat: item.points[i][0], lon: item.points[i][1] });
        }
        return [item.end, { points: item.points, lengthM: loopLengthM }];
    }));
    // A path that runs through the end loop at one end: it goes out along the right-hand track
    // to the line end, round the loop onto the other track, and comes back on that track.
    // Chainage stays metres on the centreline; the loop adds only travel length.
    const pathThroughLoop = (fromChainageM, toChainageM, loopEnd, startSide = 0) => {
        const connector = connectorByEnd.get(loopEnd);
        if (!connector) return { ok: false, points: [], lengthM: 0 };
        const a = clamp(Number(fromChainageM) || 0, 0, lengthM);
        const b = clamp(Number(toChainageM) || 0, 0, lengthM);
        // The connector runs from the right-hand track of the outward direction to the other track.
        // Choosing the stop's side may need the opposite travel direction along the same loop.
        const connectorStartSide = loopEnd === 'end' ? 1 : -1;
        const outgoingSide = (startSide === 1 || startSide === -1) ? startSide : connectorStartSide;
        const lineEndC = loopEnd === 'end' ? lengthM : 0;
        const points = [];
        let total = 0;
        const append = (list) => { for (const p of list) appendUnique(points, p); };
        const addTrack = (fromC, toC, side) => {
            const slice = directedPathBetween(fromC, toC, side);
            if (!slice.ok || !slice.points.length) return;
            total += slice.lengthM;
            append(slice.points);
        };
        addTrack(a, lineEndC, outgoingSide);
        append(outgoingSide === connectorStartSide ? connector.points : connector.points.slice().reverse());
        total += connector.lengthM;
        addTrack(lineEndC, b, -outgoingSide);
        return points.length >= 2 ? { ok: true, points, lengthM: total, viaLoop: loopEnd } : { ok: false, points: [], lengthM: 0 };
    };
    const project = (lat, lon) => {
        const q = proj.toM(Number(lat), Number(lon));
        let best = null;
        for (let i = 1; i < ms.length; i++) {
            const a = ms[i - 1], b = ms[i];
            const ab = sub(b, a);
            const l2 = dot(ab, ab);
            const t = l2 > 0 ? clamp(dot(sub(q, a), ab) / l2, 0, 1) : 0;
            const foot = add(a, mul(ab, t));
            const d = len(sub(q, foot));
            if (!best || d < best.distanceM) {
                const segLen = cumulative[i] - cumulative[i - 1];
                const [la, lo] = proj.toLatLon(foot);
                const dir = unit(ab);
                const right = { x: dir.y, y: -dir.x };
                const signedOffsetM = dot(sub(q, foot), right);
                best = { lat: la, lon: lo, chainageM: cumulative[i - 1] + t * segLen, distanceM: d, signedOffsetM };
            }
        }
        return best ? { ok: true, ...best } : { ok: false, reason: 'the line has no shape' };
    };
    return { ok: true, geometry, lengthM, pointAt, pathBetween: directedPathBetween, pathThroughLoop, project };
}

// Ordered line sequence of a route. A saved `route.lines` sequence wins; an old single-line
// route (route.lineId) is read as a one-line sequence so runtime UI code keeps working.
export function routeLineSequenceOf(route) {
    const raw = route && Array.isArray(route.lines) ? route.lines : [];
    const sequence = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const lineId = typeof item.lineId === 'string' ? item.lineId.trim() : '';
        if (!lineId) continue;
        const entry = { lineId };
        if (typeof item.enterNodeId === 'string' && item.enterNodeId.trim()) entry.enterNodeId = item.enterNodeId.trim();
        if (typeof item.exitNodeId === 'string' && item.exitNodeId.trim()) entry.exitNodeId = item.exitNodeId.trim();
        sequence.push(entry);
    }
    if (sequence.length) return sequence;
    const legacyId = route && typeof route.lineId === 'string' ? route.lineId.trim() : '';
    return legacyId ? [{ lineId: legacyId }] : [];
}

// Stop positions of a route. A saved `route.stopPositions` map wins; an old single-line route
// converts its stopChainage map on its one line. Invalid rows are dropped.
export function routeStopPositionsOf(route) {
    const out = {};
    const raw = route && route.stopPositions;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const stopId of Object.keys(raw)) {
            if (!stopId) continue;
            const row = raw[stopId];
            if (!row || typeof row !== 'object') continue;
            const lineId = typeof row.lineId === 'string' ? row.lineId.trim() : '';
            const chainageM = Number(row.chainageM);
            if (!lineId || !Number.isFinite(chainageM) || chainageM < 0) continue;
            out[stopId] = { lineId, chainageM };
        }
        if (Object.keys(out).length) return out;
    }
    const sequence = routeLineSequenceOf(route);
    const legacy = route && route.stopChainage;
    if (sequence.length === 1 && legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
        for (const stopId of Object.keys(legacy)) {
            if (!stopId) continue;
            const chainageM = Number(legacy[stopId]);
            if (!Number.isFinite(chainageM) || chainageM < 0) continue;
            out[stopId] = { lineId: sequence[0].lineId, chainageM };
        }
    }
    return out;
}

// Chainage of a named node on one sequence entry, measured along the entry's built line.
function entryNodeChainageM(entry, nodeId) {
    const nodes = entry && entry.line && Array.isArray(entry.line.nodes) ? entry.line.nodes : [];
    const index = nodes.findIndex(n => n && n.id === nodeId);
    if (index < 0) return null;
    if (index === 0) return 0;
    const segment = entry.geometry && Array.isArray(entry.geometry.segments)
        ? entry.geometry.segments[index - 1] : null;
    if (!segment || !Number.isFinite(segment.endChainageM)) return null;
    return clamp(segment.endChainageM, 0, entry.sampler.lengthM);
}

// A switch needs both node IDs, an explicit connection between the two lines, and one shared
// point. The connection is required: matching coordinates alone are not a switch.
function switchProblemBetweenItems(prevItem, nextItem, prevLine, nextLine) {
    if (!prevLine || !nextLine) return { code: 'switch-line-unusable' };
    if (!prevItem || !nextItem || !prevItem.exitNodeId || !nextItem.enterNodeId) return { code: 'switch-node-missing' };
    const prevNodes = Array.isArray(prevLine.nodes) ? prevLine.nodes : [];
    const nextNodes = Array.isArray(nextLine.nodes) ? nextLine.nodes : [];
    const prevNode = prevNodes.find(n => n && n.id === prevItem.exitNodeId);
    const nextNode = nextNodes.find(n => n && n.id === nextItem.enterNodeId);
    if (!prevNode || !nextNode) return { code: 'switch-node-missing' };
    const linked = Boolean(prevNode.connection && prevNode.connection.lineId === nextLine.id)
        || Boolean(nextNode.connection && nextNode.connection.lineId === prevLine.id);
    if (!linked) return { code: 'switch-not-connected' };
    if (latLonDistanceM(prevNode, nextNode) > CLOSED_LOOP_TOLERANCE_M) return { code: 'switch-gap' };
    return null;
}

function switchProblemBetween(prevEntry, prevItem, nextEntry, nextItem) {
    if (!prevEntry.ok || !nextEntry.ok) return { code: 'switch-line-unusable' };
    return switchProblemBetweenItems(prevItem, nextItem, prevEntry.line, nextEntry.line);
}

// Problems at every switch of a route's line sequence, in order. The list is empty when every
// neighbouring pair shares a named, connected, coincident switch point.
export function routeSwitchProblems(route, trackLines) {
    const mode = normalizeMode(route && route.mode);
    if (modeGeometryGroup(mode) !== 'line' || !route) return [];
    const sequence = routeLineSequenceOf(route);
    if (sequence.length < 2) return [];
    const allLines = Array.isArray(trackLines) ? trackLines : [];
    const byId = new Map();
    for (const line of allLines) {
        if (line && typeof line.id === 'string' && normalizeMode(line.mode) === mode) byId.set(line.id, line);
    }
    const problems = [];
    for (let i = 0; i + 1 < sequence.length; i++) {
        const problem = switchProblemBetweenItems(sequence[i], sequence[i + 1], byId.get(sequence[i].lineId), byId.get(sequence[i + 1].lineId));
        if (problem) {
            problems.push({ ...problem, boundary: i, fromLineId: sequence[i].lineId, toLineId: sequence[i + 1].lineId });
        }
    }
    return problems;
}

// One route's path resolver over its ordered custom lines. Returns null for road routes or a
// route without a line. Each stop is placed by a route.stopPositions row on one line; an old
// single-line route uses stopChainage; a stop with neither falls back to the nearest point.
// A path crosses a switch only when the switch is valid; otherwise it returns null so the
// caller draws a straight between stops. Every switch problem is named in resolver.warnings.
export function customRoutePathResolver(route, stopDb, trackLines, curveRules, routeSpeedKmH = 20) {
    const mode = normalizeMode(route && route.mode);
    if (modeGeometryGroup(mode) !== 'line' || !route) return null;
    const sequence = routeLineSequenceOf(route);
    if (!sequence.length) return null;
    const allLines = Array.isArray(trackLines) ? trackLines : [];
    const rule = mode === 'ferry' ? null : (curveRules && curveRules[mode]) || null;
    const warnings = [];
    const warn = (warning) => {
        const key = JSON.stringify(warning);
        if (!warnings.some(w => JSON.stringify(w) === key)) warnings.push(warning);
    };
    const entries = sequence.map((item, index) => {
        const line = allLines.find(l => l && l.id === item.lineId && normalizeMode(l.mode) === mode);
        if (!line) {
            warn({ code: 'line-missing', index, lineId: item.lineId });
            return { index, lineId: item.lineId, ok: false };
        }
        const sampler = buildTrackPathSampler(line, rule, routeSpeedKmH);
        if (!sampler.ok) {
            warn({ code: 'line-broken', index, lineId: item.lineId });
            return { index, lineId: item.lineId, ok: false, reason: sampler.reason };
        }
        let enterChainageM = 0;
        let exitChainageM = sampler.lengthM;
        if (item.enterNodeId) {
            const chainageM = entryNodeChainageM({ line, geometry: sampler.geometry, sampler }, item.enterNodeId);
            if (chainageM == null) {
                warn({ code: 'switch-node-missing', index, lineId: item.lineId, side: 'enter', nodeId: item.enterNodeId });
                return { index, lineId: item.lineId, ok: false };
            }
            enterChainageM = chainageM;
        }
        if (item.exitNodeId) {
            const chainageM = entryNodeChainageM({ line, geometry: sampler.geometry, sampler }, item.exitNodeId);
            if (chainageM == null) {
                warn({ code: 'switch-node-missing', index, lineId: item.lineId, side: 'exit', nodeId: item.exitNodeId });
                return { index, lineId: item.lineId, ok: false };
            }
            exitChainageM = chainageM;
        }
        return { index, lineId: item.lineId, ok: true, line, sampler, geometry: sampler.geometry, enterChainageM, exitChainageM };
    });
    const switchProblems = [];
    for (let i = 0; i + 1 < entries.length; i++) {
        const problem = switchProblemBetween(entries[i], sequence[i], entries[i + 1], sequence[i + 1]);
        switchProblems.push(problem);
        if (problem) {
            warn({ ...problem, boundary: i, fromLineId: sequence[i].lineId, toLineId: sequence[i + 1].lineId });
        }
    }
    const stopCache = new Map();
    const storedPosition = (stopId) => {
        const positions = route.stopPositions && typeof route.stopPositions === 'object' ? route.stopPositions : null;
        const row = positions && positions[stopId];
        if (!row || typeof row !== 'object') return { absent: true };
        const lineId = typeof row.lineId === 'string' ? row.lineId.trim() : '';
        const chainageM = Number(row.chainageM);
        if (!lineId || !Number.isFinite(chainageM) || chainageM < 0) return { absent: true };
        const index = entries.findIndex(entry => entry.ok && entry.lineId === lineId);
        if (index < 0) {
            warn({ code: 'stop-line-not-in-route', stopId, lineId });
            return { invalid: true };
        }
        return { position: { index, chainageM: clamp(chainageM, 0, entries[index].sampler.lengthM), source: 'position' } };
    };
    const stopInfo = (stopId) => {
        if (stopCache.has(stopId)) return stopCache.get(stopId);
        const stored = storedPosition(stopId);
        if (stored.invalid) {
            stopCache.set(stopId, null);
            return null;
        }
        let position = stored.position || null;
        if (!position) {
            const legacyChainage = route.stopChainage && Number(route.stopChainage[stopId]);
            if (Number.isFinite(legacyChainage) && entries.length === 1 && entries[0].ok) {
                position = { index: 0, chainageM: clamp(legacyChainage, 0, entries[0].sampler.lengthM), source: 'legacy-chainage' };
            } else {
                const stop = stopDb && stopDb[stopId];
                if (!stop) {
                    warn({ code: 'stop-missing', stopId });
                    stopCache.set(stopId, null);
                    return null;
                }
                let best = null;
                for (const entry of entries) {
                    if (!entry.ok) continue;
                    const projected = entry.sampler.project(Number(stop.lat), Number(stop.lon));
                    if (projected.ok && (!best || projected.distanceM < best.projected.distanceM)) {
                        best = { entry, projected };
                    }
                }
                if (!best) {
                    stopCache.set(stopId, null);
                    return null;
                }
                position = {
                    index: best.entry.index,
                    chainageM: clamp(best.projected.chainageM, 0, best.entry.sampler.lengthM),
                    source: 'projected'
                };
            }
        }
        const entry = entries[position.index];
        if (!entry || !entry.ok) {
            stopCache.set(stopId, null);
            return null;
        }
        const lo = Math.min(entry.enterChainageM, entry.exitChainageM);
        const hi = Math.max(entry.enterChainageM, entry.exitChainageM);
        const info = { ...position, chainageM: clamp(position.chainageM, lo, hi) };
        // Which side of a double track line the stop is attached to: +1 right, -1 left.
        // A legacy stop on the centreline has no side, so routing keeps the right-hand track.
        if (entry.line.doubleTrack === true) {
            const stop = stopDb && stopDb[stopId];
            const projected = stop ? entry.sampler.project(Number(stop.lat), Number(stop.lon)) : null;
            const lateralM = projected && projected.ok ? Number(projected.signedOffsetM) : 0;
            info.side = Math.abs(lateralM) < 0.25 ? 0 : (lateralM > 0 ? 1 : -1);
        } else {
            info.side = 0;
        }
        stopCache.set(stopId, info);
        return info;
    };
    const slicePiece = (entry, fromChainageM, toChainageM, side = 0) => {
        const slice = entry.sampler.pathBetween(fromChainageM, toChainageM, side);
        return slice && slice.ok ? slice.points : null;
    };
    const joinPieces = (pieces) => {
        const points = [];
        for (const piece of pieces) {
            for (const p of piece) {
                const last = points[points.length - 1];
                if (last && latLonDistanceM({ lat: last[0], lon: last[1] }, { lat: p[0], lon: p[1] }) <= JOIN_DEDUPE_M) continue;
                points.push([p[0], p[1]]);
            }
        }
        return points.length >= 2 ? points : null;
    };
    const stopOrder = (Array.isArray(route.stopRefs) ? route.stopRefs : [])
        .map(ref => ref && ref.id).filter(Boolean);
    // A reversal at the stop on this leg: the previous leg came one way and this leg goes the
    // other way. Use the end loop at the far end of the current direction of travel.
    const reversalLoopEnd = (fromStopId, toStopId, from, to) => {
        if (from.index !== to.index) return null;
        const entry = entries[from.index];
        if (!entry || !entry.ok || entry.line.doubleTrack !== true) return null;
        for (let i = 1; i + 1 < stopOrder.length; i++) {
            if (stopOrder[i] !== fromStopId || stopOrder[i + 1] !== toStopId) continue;
            const prev = stopInfo(stopOrder[i - 1]);
            if (!prev || prev.index !== from.index) continue;
            const came = from.chainageM - prev.chainageM;
            const goes = to.chainageM - from.chainageM;
            if (came > 1e-6 && goes < -1e-6) return 'end';
            if (came < -1e-6 && goes > 1e-6) return 'start';
        }
        return null;
    };
    // The loop end that continues the route direction for a stop pair on different tracks.
    // Prefer the direction the route arrived from (previous stop), then the direction it
    // continues after the turn (next stop). Closed routes whose last ref repeats the first
    // also read the stop on the other side of the seam. With no direction context, use the
    // nearer line end.
    const sideChangeLoopEnd = (fromStopId, toStopId, from, to) => {
        if (from.index !== to.index) return null;
        const entry = entries[from.index];
        if (!entry || !entry.ok || entry.line.doubleTrack !== true) return null;
        const closed = stopOrder.length > 2 && stopOrder[0] === stopOrder[stopOrder.length - 1];
        const sameEntryAt = (index) => {
            if (index < 0 || index >= stopOrder.length) return null;
            const info = stopInfo(stopOrder[index]);
            return info && info.index === from.index ? info : null;
        };
        for (let i = 0; i + 1 < stopOrder.length; i++) {
            if (stopOrder[i] !== fromStopId || stopOrder[i + 1] !== toStopId) continue;
            let prev = null;
            for (let j = i - 1; j >= 0; j--) {
                const info = sameEntryAt(j);
                if (info && stopOrder[j] !== fromStopId) { prev = info; break; }
            }
            if (!prev && closed && i === 0) {
                for (let j = stopOrder.length - 2; j >= 0; j--) {
                    const info = sameEntryAt(j);
                    if (info && stopOrder[j] !== fromStopId) { prev = info; break; }
                }
            }
            if (prev) {
                const arrived = from.chainageM - prev.chainageM;
                if (arrived > 1e-6) return 'end';
                if (arrived < -1e-6) return 'start';
            }
            let next = null;
            for (let j = i + 2; j < stopOrder.length; j++) {
                const info = sameEntryAt(j);
                if (info && stopOrder[j] !== toStopId) { next = info; break; }
            }
            if (!next && closed && i + 2 >= stopOrder.length) {
                for (let j = 1; j < stopOrder.length; j++) {
                    const info = sameEntryAt(j);
                    if (info && stopOrder[j] !== toStopId && stopOrder[j] !== fromStopId) { next = info; break; }
                }
            }
            if (next) {
                const after = next.chainageM - to.chainageM;
                // After the turn the route runs backward from the end loop, or forward from the
                // start loop.
                if (after < -1e-6) return 'end';
                if (after > 1e-6) return 'start';
            }
            break;
        }
        return from.chainageM <= entry.sampler.lengthM / 2 ? 'start' : 'end';
    };
    const tryLoopPath = (entry, fromC, toC, startSide, preferred) => {
        const ends = preferred
            ? [preferred, preferred === 'end' ? 'start' : 'end']
            : (fromC <= entry.sampler.lengthM / 2 ? ['start', 'end'] : ['end', 'start']);
        for (const loopEnd of ends) {
            const via = entry.sampler.pathThroughLoop(fromC, toC, loopEnd, startSide);
            if (via.ok && via.points.length >= 2) return via.points;
        }
        return null;
    };
    const firstOk = entries.find(entry => entry.ok) || null;
    return {
        mode,
        sequence,
        entries,
        switchProblems,
        warnings,
        line: firstOk ? firstOk.line : null,
        geometry: firstOk ? firstOk.geometry : null,
        sampler: firstOk ? firstOk.sampler : null,
        stopInfo,
        chainageOf(stopId) {
            const info = stopInfo(stopId);
            return info ? info.chainageM : null;
        },
        pathBetween(fromStopId, toStopId) {
            if (fromStopId === toStopId) return null;
            const from = stopInfo(fromStopId);
            const to = stopInfo(toStopId);
            if (!from || !to) return null;
            if (from.index === to.index) {
                const entry = entries[from.index];
                if (!entry || !entry.ok) return null;
                const fromSide = from.side || 0;
                const toSide = to.side || 0;
                const bothSides = fromSide !== 0 && toSide !== 0;
                if (entry.line.doubleTrack === true) {
                    if (bothSides && fromSide !== toSide) {
                        // The two stops sit on different tracks: go out to the line end and come
                        // back through the end loop onto the track of the arrival stop.
                        const loopEnd = sideChangeLoopEnd(fromStopId, toStopId, from, to);
                        const via = loopEnd ? tryLoopPath(entry, from.chainageM, to.chainageM, fromSide, loopEnd) : null;
                        if (via) return via;
                    } else if (!bothSides) {
                        // Legacy centreline stops: a reversal at a stop goes on to the nearest
                        // line end and turns round there through the end loop.
                        const loopEnd = reversalLoopEnd(fromStopId, toStopId, from, to);
                        if (loopEnd) {
                            const startSide = fromSide || (loopEnd === 'end' ? 1 : -1);
                            const via = tryLoopPath(entry, from.chainageM, to.chainageM, startSide, loopEnd);
                            if (via) return via;
                        }
                    }
                }
                // A stop attached to a side keeps the route on that side's track.
                const side = fromSide || toSide || 0;
                const slice = entry.sampler.pathBetween(from.chainageM, to.chainageM, side);
                return slice.ok && slice.points.length >= 2 ? slice.points : null;
            }
            const loIndex = Math.min(from.index, to.index);
            const hiIndex = Math.max(from.index, to.index);
            for (let i = loIndex; i < hiIndex; i++) if (switchProblems[i]) return null;
            const pieces = [];
            if (from.index < to.index) {
                pieces.push(slicePiece(entries[from.index], from.chainageM, entries[from.index].exitChainageM, from.side));
                for (let i = from.index + 1; i < to.index; i++) {
                    pieces.push(slicePiece(entries[i], entries[i].enterChainageM, entries[i].exitChainageM));
                }
                pieces.push(slicePiece(entries[to.index], entries[to.index].enterChainageM, to.chainageM, to.side));
            } else {
                pieces.push(slicePiece(entries[from.index], from.chainageM, entries[from.index].enterChainageM, from.side));
                for (let i = from.index - 1; i > to.index; i--) {
                    pieces.push(slicePiece(entries[i], entries[i].exitChainageM, entries[i].enterChainageM));
                }
                pieces.push(slicePiece(entries[to.index], entries[to.index].exitChainageM, to.chainageM, to.side));
            }
            if (pieces.some(piece => piece === null)) return null;
            return joinPieces(pieces);
        }
    };
}

// Check every line connected to a host line after the host shape changes.
export function validateDependentLines(hostLine, lines, curveRule, routeSpeedKmH = 20) {
    if (!hostLine || !Array.isArray(lines)) return [];
    const hostMode = normalizeMode(hostLine.mode);
    const problems = [];
    for (const other of lines) {
        if (!other || other.id === hostLine.id || !Array.isArray(other.nodes)) continue;
        if (normalizeMode(other.mode) !== hostMode) continue;
        const dependent = other.nodes.some(n => n && n.connection && n.connection.lineId === hostLine.id);
        if (!dependent) continue;
        const geometry = buildTrackGeometry({ nodes: other.nodes, segments: other.segments }, curveRule, routeSpeedKmH);
        if (!geometry.ok) {
            problems.push({ lineId: other.id, name: other.name || other.id, errors: geometry.errors });
        }
    }
    return problems;
}

// A line is closed when its two ends are not free. An end is closed when the line itself loops
// back to its first point (a closing segment to point 1, or an older saved loop whose last point
// sits on point 1), or when the end node has a connection to another line of the same mode.
// A connected network is closed when every line in its connected component passes this test.
export const CLOSED_LOOP_TOLERANCE_M = 0.5;

function latLonDistanceM(a, b) {
    const lat0 = (Number(a.lat) + Number(b.lat)) / 2 * Math.PI / 180;
    const dx = (Number(b.lon) - Number(a.lon)) * METERS_PER_DEG_LAT * Math.max(0.01, Math.cos(lat0));
    const dy = (Number(b.lat) - Number(a.lat)) * METERS_PER_DEG_LAT;
    return Math.hypot(dx, dy);
}

export function lineIsClosedLoop(line) {
    if (isLoopGeometry(line)) return true;
    const nodes = Array.isArray(line && line.nodes) ? line.nodes : [];
    if (nodes.length < 2) return false;
    const a = nodes[0], b = nodes[nodes.length - 1];
    if (!a || !b) return false;
    const coords = [Number(a.lat), Number(a.lon), Number(b.lat), Number(b.lon)];
    if (!coords.every(Number.isFinite)) return false;
    return latLonDistanceM(a, b) <= CLOSED_LOOP_TOLERANCE_M;
}

function lineMapOf(lines) {
    const byId = new Map();
    for (const line of Array.isArray(lines) ? lines : []) {
        if (line && typeof line.id === 'string' && line.id) byId.set(line.id, line);
    }
    return byId;
}

function endConnectedToOtherLine(line, node, byId) {
    const connection = node && node.connection;
    if (!connection || typeof connection !== 'object') return false;
    const target = byId.get(connection.lineId);
    if (!target || target.id === line.id) return false;
    return normalizeMode(target.mode) === normalizeMode(line.mode);
}

export function lineEndClosure(line, lineById = null, lines = null) {
    const byId = lineById instanceof Map ? lineById : lineMapOf(lines || []);
    const nodes = Array.isArray(line && line.nodes) ? line.nodes : [];
    const loop = lineIsClosedLoop(line);
    const startClosed = loop || endConnectedToOtherLine(line, nodes[0], byId);
    const endClosed = loop || endConnectedToOtherLine(line, nodes[nodes.length - 1], byId);
    return { closed: startClosed && endClosed, loop, startClosed, endClosed };
}

function connectedLineIds(lines, seedIds = null) {
    const all = Array.isArray(lines) ? lines : [];
    const byId = lineMapOf(all);
    const adjacency = new Map();
    for (const line of all) {
        if (!line || !byId.has(line.id)) continue;
        if (!adjacency.has(line.id)) adjacency.set(line.id, new Set());
        for (const node of Array.isArray(line.nodes) ? line.nodes : []) {
            const connection = node && node.connection;
            const target = connection && byId.get(connection.lineId);
            if (!target || target.id === line.id) continue;
            if (normalizeMode(target.mode) !== normalizeMode(line.mode)) continue;
            if (!adjacency.has(target.id)) adjacency.set(target.id, new Set());
            adjacency.get(line.id).add(target.id);
            adjacency.get(target.id).add(line.id);
        }
    }
    const seeds = seedIds == null
        ? all.map(line => line && line.id).filter(id => id && byId.has(id))
        : (Array.isArray(seedIds) ? seedIds : [seedIds]).filter(id => byId.has(id));
    const seen = new Set();
    const queue = [];
    for (const id of seeds) if (!seen.has(id)) { seen.add(id); queue.push(id); }
    while (queue.length) {
        const id = queue.shift();
        for (const next of adjacency.get(id) || []) {
            if (seen.has(next)) continue;
            seen.add(next);
            queue.push(next);
        }
    }
    return seen;
}

// One problem for each line in the component (all lines when seedIds is omitted) that has a free
// start or end. Each problem names its open ends. A blueprint line is exempt: it is saved even
// with open ends and routes can use it.
export function lineClosureProblems(lines, seedIds = null) {
    const all = Array.isArray(lines) ? lines : [];
    const byId = lineMapOf(all);
    const ids = connectedLineIds(all, seedIds);
    const problems = [];
    for (const line of all) {
        if (!line || !ids.has(line.id)) continue;
        if (line.blueprint === true) continue;
        // A double track line is two parallel tracks; open ends are allowed, so no closure check.
        if (line.doubleTrack === true) continue;
        const ends = lineEndClosure(line, byId, all);
        if (ends.closed) continue;
        const openEnds = [];
        if (!ends.startClosed) openEnds.push('start');
        if (!ends.endClosed) openEnds.push('end');
        problems.push({ lineId: line.id, name: line.name || line.id, openEnds });
    }
    return problems;
}

// Radius that the rule's default transition should use for a new curve of this mode.
export function defaultSpiralM(curveRule, speedKmH) {
    if (!curveRule) return 0;
    const sec = Number(curveRule.transitionSeconds) || 0;
    if (!(sec > 0)) return 0;
    const speed = Number(speedKmH) > 0 ? Number(speedKmH) : 20;
    return (speed / 3.6) * sec;
}

// The route runs at the lowest curve cap of every line in its sequence. A missing, wrong-mode,
// broken or ferry line gives no cap of its own.
export function routeCurveCapKmH(route, curveRules, trackLines, routeSpeedKmH) {
    const mode = normalizeMode(route && route.mode);
    if (modeGeometryGroup(mode) !== 'line') return null;
    const sequence = routeLineSequenceOf(route);
    if (!sequence.length || mode === 'ferry') return null;
    const rule = curveRules && curveRules[mode];
    if (!rule) return null;
    const allLines = Array.isArray(trackLines) ? trackLines : [];
    let cap = null;
    for (const item of sequence) {
        const line = allLines.find(l => l && l.id === item.lineId && normalizeMode(l.mode) === mode);
        if (!line) continue;
        const geometry = buildTrackGeometry(line, rule, routeSpeedKmH);
        if (geometry.ok && Number.isFinite(geometry.curveCapKmH) && geometry.curveCapKmH > 0) {
            cap = cap == null ? geometry.curveCapKmH : Math.min(cap, geometry.curveCapKmH);
        }
    }
    return cap;
}

// Point at a distance along the line. Used by stops and connected points. side (+1 right of the
// line direction, -1 left) places the point on that track of a double track line; 0 is centreline.
export function pointAtChainage(line, curveRule, chainageM, routeSpeedKmH = 20, side = 0) {
    const geometry = buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok) return { ok: false, reason: geometry.errors.map(e => e.message).join(' ') };
    const pts = geometry.polyline;
    if (pts.length < 2) return { ok: false, reason: 'the line has no shape' };
    const proj = makeProjection(pts.map(([la, lo]) => ({ lat: la, lon: lo })));
    const ms = pts.map(([la, lo]) => proj.toM(la, lo));
    const want = clamp(Number(chainageM) || 0, 0, geometry.lengthM);
    const onTrack = line && line.doubleTrack === true && (side === 1 || side === -1);
    const half = DOUBLE_TRACK_SPACING_M / 2;
    let chain = 0;
    for (let i = 1; i < ms.length; i++) {
        const segLen = len(sub(ms[i], ms[i - 1]));
        if (chain + segLen >= want || i === ms.length - 1) {
            const t = segLen > 0 ? clamp((want - chain) / segLen, 0, 1) : 0;
            const ab = sub(ms[i], ms[i - 1]);
            let p = add(ms[i - 1], mul(ab, t));
            if (onTrack) {
                const dir = unit(ab);
                p = add(p, mul({ x: dir.y, y: -dir.x }, side * half));
            }
            const [lat, lon] = proj.toLatLon(p);
            return { ok: true, lat, lon, chainageM: want };
        }
        chain += segLen;
    }
    const [lat, lon] = proj.toLatLon(ms[ms.length - 1]);
    return { ok: true, lat, lon, chainageM: geometry.lengthM };
}

function routeLineSnap(route, lat, lon, curveRules, trackLines, routeSpeedKmH) {
    const sequence = routeLineSequenceOf(route);
    if (!sequence.length) return { ok: false, reason: 'no-line' };
    const mode = normalizeMode(route.mode);
    const available = Array.isArray(trackLines) ? trackLines : [];
    const candidates = [];
    for (const item of sequence) {
        const line = available.find(l => l && l.id === item.lineId && normalizeMode(l.mode) === mode);
        if (line) candidates.push(line);
    }
    if (!candidates.length) return { ok: false, reason: 'line-missing' };
    const rule = mode === 'ferry' ? null : (curveRules && curveRules[mode]) || null;
    let best = null;
    for (const line of candidates) {
        const snap = projectStopOnLine(line, rule, lat, lon, routeSpeedKmH);
        if (snap.ok && (!best || snap.distanceM < best.snap.distanceM)) best = { line, snap };
    }
    if (!best) return { ok: false, reason: 'the line has no shape' };
    return { ok: true, sequence, best };
}

// A stop attached to one of the route's lines keeps that line's stored chainage. The stop keeps
// its own map position (an editor stop sits off the line with a straight connector).
function attachedLineStopForRoute(route, stopId, trackLines) {
    if (!route || !stopId) return null;
    const sequence = routeLineSequenceOf(route);
    if (!sequence.length) return null;
    const mode = normalizeMode(route.mode);
    const available = Array.isArray(trackLines) ? trackLines : [];
    for (const item of sequence) {
        const line = available.find(l => l && l.id === item.lineId && normalizeMode(l.mode) === mode);
        if (!line || !Array.isArray(line.stops)) continue;
        const row = line.stops.find(s => s && s.id === stopId);
        if (row) return { line, chainageM: Number(row.chainageM) };
    }
    return null;
}

export function syncStopWithLine(route, stop, curveRules, trackLines, routeSpeedKmH = 20) {
    if (!route || !stop) return { ok: false, reason: 'no-line' };
    const sequence = routeLineSequenceOf(route);
    if (!sequence.length) return { ok: false, reason: 'no-line' };
    const attached = attachedLineStopForRoute(route, stop.id, trackLines);
    if (attached && Number.isFinite(attached.chainageM)) {
        const positions = routeStopPositionsOf(route);
        positions[stop.id] = { lineId: attached.line.id, chainageM: attached.chainageM };
        route.lines = sequence.map(item => ({ ...item }));
        route.stopPositions = positions;
        delete route.lineId;
        delete route.stopChainage;
        return { ok: true, snapped: true, onLine: true, attached: true, lineId: attached.line.id, chainageM: attached.chainageM, distanceM: 0 };
    }
    const found = routeLineSnap(route, stop.lat, stop.lon, curveRules, trackLines, routeSpeedKmH);
    if (!found.ok) return found;
    const { line, snap } = found.best;
    if (snap.distanceM > 40) {
        return { ok: true, snapped: false, offLine: true, distanceM: snap.distanceM };
    }
    stop.lat = snap.lat;
    stop.lon = snap.lon;
    const positions = routeStopPositionsOf(route);
    positions[stop.id] = { lineId: line.id, chainageM: snap.chainageM };
    // A write promotes an old single-line route to the schema 37 shape.
    route.lines = found.sequence.map(item => ({ ...item }));
    route.stopPositions = positions;
    delete route.lineId;
    delete route.stopChainage;
    return { ok: true, snapped: true, onLine: true, lineId: line.id, chainageM: snap.chainageM, distanceM: snap.distanceM };
}

// Attach every unattached non-waypoint stop of a route to the nearest route line within 40 m.
export function syncRouteStopsWithLines(route, stopDb, curveRules, trackLines, routeSpeedKmH = 20) {
    if (!route) return { ok: false, reason: 'no-line', attached: 0 };
    const sequence = routeLineSequenceOf(route);
    if (!sequence.length) return { ok: false, reason: 'no-line', attached: 0 };
    const lineIds = new Set(sequence.map(item => item.lineId));
    const positions = routeStopPositionsOf(route);
    let attached = 0;
    for (const ref of Array.isArray(route.stopRefs) ? route.stopRefs : []) {
        const id = ref && ref.id;
        if (!id) continue;
        const stop = stopDb && stopDb[id];
        if (!stop || stop.isWaypoint) continue;
        if (positions[id] && lineIds.has(positions[id].lineId)) continue;
        // A stop already attached to one of the route's lines keeps its stored chainage and its
        // map position; the editor connector stays a straight line to the track.
        const lineAttached = attachedLineStopForRoute(route, id, trackLines);
        if (lineAttached && Number.isFinite(lineAttached.chainageM)) {
            positions[id] = { lineId: lineAttached.line.id, chainageM: lineAttached.chainageM };
            attached++;
            continue;
        }
        const found = routeLineSnap(route, stop.lat, stop.lon, curveRules, trackLines, routeSpeedKmH);
        if (!found.ok || !found.best.snap.ok || found.best.snap.distanceM > 40) continue;
        stop.lat = found.best.snap.lat;
        stop.lon = found.best.snap.lon;
        positions[id] = { lineId: found.best.line.id, chainageM: found.best.snap.chainageM };
        attached++;
    }
    if (!attached) return { ok: true, attached: 0 };
    route.lines = sequence.map(item => ({ ...item }));
    route.stopPositions = positions;
    delete route.lineId;
    delete route.stopChainage;
    return { ok: true, attached };
}

// Nearest point on a line to a location, by distance along the sampled geometry. On a double
// track line the stop attaches to the closer track (right on a tie); chainage stays centreline.
// With axisOnly a double track line is read on its centreline, between the two tracks.
function projectOnLine(line, curveRule, lat, lon, routeSpeedKmH, prebuiltGeometry, axisOnly) {
    const geometry = prebuiltGeometry || buildTrackGeometry(line, curveRule, routeSpeedKmH);
    if (!geometry.ok) return { ok: false, reason: geometry.errors.map(e => e.message).join(' ') };
    const pts = geometry.polyline;
    if (pts.length < 2) return { ok: false, reason: 'the line has no shape' };
    const proj = makeProjection(pts.map(([la, lo]) => ({ lat: la, lon: lo })));
    const q = proj.toM(Number(lat), Number(lon));
    const doubleTrack = line && line.doubleTrack === true;
    const half = DOUBLE_TRACK_SPACING_M / 2;
    // Right track first so an exactly centred stop takes the right-hand side.
    const bases = doubleTrack && !axisOnly ? [half, -half] : [0];
    let best = null;
    let chain = 0;
    for (let i = 1; i < pts.length; i++) {
        const a = proj.toM(pts[i - 1][0], pts[i - 1][1]);
        const b = proj.toM(pts[i][0], pts[i][1]);
        const ab = sub(b, a);
        const l2 = dot(ab, ab);
        const segLen = Math.sqrt(l2);
        const dir = unit(ab);
        const normal = { x: dir.y, y: -dir.x };
        for (const base of bases) {
            const a2 = add(a, mul(normal, base));
            const b2 = add(b, mul(normal, base));
            const ab2 = sub(b2, a2);
            const l22 = dot(ab2, ab2);
            const t = l22 > 0 ? clamp(dot(sub(q, a2), ab2) / l22, 0, 1) : 0;
            const foot = add(a2, mul(ab2, t));
            const d = len(sub(q, foot));
            if (!best || d < best.distanceM - 1e-9) {
                best = {
                    distanceM: d, foot, chainageM: chain + t * segLen,
                    side: doubleTrack && !axisOnly ? (base > 0 ? 1 : -1) : 0
                };
            }
        }
        chain += segLen;
    }
    const [la, lo] = proj.toLatLon(best.foot);
    return { ok: true, lat: la, lon: lo, chainageM: best.chainageM, distanceM: best.distanceM, side: best.side };
}

export function projectStopOnLine(line, curveRule, lat, lon, routeSpeedKmH = 20, prebuiltGeometry = null) {
    return projectOnLine(line, curveRule, lat, lon, routeSpeedKmH, prebuiltGeometry, false);
}

// Nearest point on the line axis (its centreline). Line connections use this point: two double
// track lines join where their axes cross, between the tracks of both lines.
export function projectPointOnAxis(line, curveRule, lat, lon, routeSpeedKmH = 20, prebuiltGeometry = null) {
    return projectOnLine(line, curveRule, lat, lon, routeSpeedKmH, prebuiltGeometry, true);
}
