// trackModel.js — the stored shape of custom track geometry and its curve rules.
//
// A LINE is geometry on its own:
// { id, name, mode, nodes, segments, blueprint?, doubleTrack?, endLoops? }.
// A blueprint line is a saved draft that may have open ends; routes can still use it. A double
// track line keeps one centreline for nodes, segments and chainage. Two parallel tracks are
// derived from that centreline, so every stop chainage keeps the same value. An optional end
// loop joins the two tracks at the start or the end: `endLoops: { start?, end? }`, each
// { depthM, flareM, offsetM }. Optional mid-line crossovers join the tracks at a chosen chainage:
// `crossovers: [{ chainageM, lengthM }]`. Loops and crossovers are derived too; only their
// position and size are stored.
// A node is a point on the final line: { id, lat, lon, connection? }.
// A segment is an explicit straight or curve between two neighbouring nodes:
//   straight: { id, kind: 'straight', from, to }
//   curve:    { id, kind: 'curve', from, to, radiusM, turn: 'left'|'right', spiralM }
// A route stores an ordered line sequence in `route.lines`. Each entry is
// { lineId, enterNodeId?, exitNodeId? }. A switch between neighbouring entries names the exit
// node of the previous line and the entry node of the next line; those nodes must share an
// explicit connection. A stop on a route stores its position on one line in
// `route.stopPositions[stopId] = { lineId, chainageM }`. Old single-line route fields
// (route.lineId / route.stopChainage) are migrated to this shape at schema 37.
// The curve rules per custom mode say the hard minimum radius, the transition (spiral) time and
// the speed allowed by radius. Trolleybus and bus are not track modes: they share road geometry.
//
// Stored geometry is nodes, segment kinds, curve radii, turns and spiral lengths. The path is
// built on every read by trackCurves.js; changing a rule never silently changes the saved shape.
import { normalizeMode } from './transitModes.js';
import { convertCornerLineToSegments, cleanCurveProfile, curveProfileRadiusM, cleanEndLoopConfig, cleanCrossoverList } from './trackCurves.js';

export const TRACK_MODES = ['tram', 'railroad', 'subway', 'ferry'];
export const RULE_MODES = ['tram', 'railroad', 'subway'];

// Rule table per custom mode (owner, 2026-12-19). `minRadiusM` is a hard minimum and is NOT a
// speed row. Ferry has no rules: sharp corners are allowed and speed is not capped by a curve.
const DEFAULT_RULES = {
    tram: {
        minRadiusM: 25,
        transitionSeconds: 2,
        speedByRadius: [
            { radiusM: 25, speedKmH: 25 },
            { radiusM: 50, speedKmH: 35 },
            { radiusM: 100, speedKmH: 50 }
        ]
    },
    railroad: {
        minRadiusM: 300,
        transitionSeconds: 3,
        speedByRadius: [
            { radiusM: 300, speedKmH: 86 },
            { radiusM: 600, speedKmH: 122 },
            { radiusM: 1000, speedKmH: 157 }
        ]
    },
    subway: {
        minRadiusM: 200,
        transitionSeconds: 3,
        speedByRadius: [
            { radiusM: 200, speedKmH: 70 },
            { radiusM: 400, speedKmH: 99 },
            { radiusM: 800, speedKmH: 140 }
        ]
    }
};

export function defaultCurveRules() {
    return JSON.parse(JSON.stringify(DEFAULT_RULES));
}

// Speed used to draw and project a line: the route's own speed, else the workspace speed.
export function routeDesignSpeedKmH(route, fallbackKmH) {
    const own = Number(route && route.speedKmH);
    if (Number.isFinite(own) && own > 0) return own;
    const fallback = Number(fallbackKmH);
    return Number.isFinite(fallback) && fallback > 0 ? fallback : 20;
}

function finitePositive(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function finiteNonNegative(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

// One row is valid only when its radius is at or above the mode's hard minimum. A row below the
// minimum is refused here, so a stored rule table can never contain one.
export function validateCurveRule(mode, rule) {
    const wanted = normalizeMode(mode);
    if (!RULE_MODES.includes(wanted)) return { ok: false, reason: `${wanted} has no curve rules` };
    const minRadiusM = finitePositive(rule && rule.minRadiusM);
    if (minRadiusM === null) return { ok: false, reason: 'minimum radius must be greater than zero' };
    const transitionSeconds = finiteNonNegative(rule && rule.transitionSeconds);
    if (transitionSeconds === null) return { ok: false, reason: 'transition time must be zero or more seconds' };
    if (transitionSeconds > 30) return { ok: false, reason: 'transition time above 30 seconds is not realistic' };
    const rows = Array.isArray(rule && rule.speedByRadius) ? rule.speedByRadius : [];
    if (!rows.length) return { ok: false, reason: 'at least one speed row is required' };
    const seen = new Set();
    const cleanRows = [];
    for (const row of rows) {
        const radiusM = finitePositive(row && row.radiusM);
        const speedKmH = finitePositive(row && row.speedKmH);
        if (radiusM === null || speedKmH === null) return { ok: false, reason: 'each speed row needs a radius and a speed above zero' };
        if (radiusM < minRadiusM) return { ok: false, reason: `a speed row at ${radiusM} m is below the ${minRadiusM} m minimum` };
        if (seen.has(radiusM)) return { ok: false, reason: `two speed rows share the radius ${radiusM} m` };
        seen.add(radiusM);
        cleanRows.push({ radiusM, speedKmH });
    }
    cleanRows.sort((a, b) => a.radiusM - b.radiusM);
    for (let i = 1; i < cleanRows.length; i++) {
        if (cleanRows[i].speedKmH < cleanRows[i - 1].speedKmH) {
            return { ok: false, reason: 'speed must not fall as the radius grows' };
        }
    }
    return { ok: true, rule: { minRadiusM, transitionSeconds, speedByRadius: cleanRows } };
}

export function normalizeCurveRules(raw) {
    const out = defaultCurveRules();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const mode of RULE_MODES) {
        if (!(mode in raw)) continue;
        const checked = validateCurveRule(mode, raw[mode]);
        // An invalid stored/resumed block falls back to the mode's default rather than dropping
        // the table: a broken editor write must not remove the rules for a whole mode.
        if (checked.ok) out[mode] = checked.rule;
    }
    return out;
}

export function defaultTrackLineName(mode, lines) {
    const existing = Array.isArray(lines) ? lines : [];
    const base = `${normalizeMode(mode)} line`;
    for (let n = 1; n < 10000; n++) {
        const name = `${base} ${n}`;
        if (!existing.some(l => l && l.name === name)) return name;
    }
    return base;
}

export function newTrackLineId() {
    return `line_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// 2026-12-23 rule: a track side belongs to a single-track line on a double-track host.
// Two double-track lines join axis to axis, and a single-track host has no side.
export function connectionSideRule(selfDoubleTrack, hostDoubleTrack) {
    if (hostDoubleTrack !== true) return 'none';
    return selfDoubleTrack === true ? 'axis' : 'side';
}

// Return a copy of the connection with the side applied only where the rule allows it.
export function connectionWithSide(connection, side, selfDoubleTrack, hostDoubleTrack) {
    if (!connection || typeof connection !== 'object') return null;
    const out = { ...connection };
    if (connectionSideRule(selfDoubleTrack === true, hostDoubleTrack === true) === 'side'
        && (side === 1 || side === -1)) {
        out.side = side;
    } else {
        delete out.side;
    }
    return out;
}

function normalizeConnection(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lineId = typeof raw.lineId === 'string' ? raw.lineId.trim() : '';
    const at = raw.at === 'start' || raw.at === 'end' || raw.at === 'interior' ? raw.at : null;
    const chainageM = Number(raw.chainageM);
    if (!lineId || !at || !Number.isFinite(chainageM) || chainageM < 0) return null;
    // side +1 or -1 places the point on that track of a double track target line.
    const out = { lineId, at, chainageM };
    if (raw.side === 1 || raw.side === -1) out.side = raw.side;
    return out;
}

export function newTrackNodeId() {
    return `node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function newTrackSegmentId() {
    return `seg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// Ordered line sequence of a route. Invalid entries are dropped; absent stays absent.
export function normalizeRouteLineSequence(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const lineId = typeof item.lineId === 'string' ? item.lineId.trim() : '';
        if (!lineId) continue;
        const entry = { lineId };
        const enterNodeId = typeof item.enterNodeId === 'string' && item.enterNodeId.trim() ? item.enterNodeId.trim() : null;
        const exitNodeId = typeof item.exitNodeId === 'string' && item.exitNodeId.trim() ? item.exitNodeId.trim() : null;
        if (enterNodeId) entry.enterNodeId = enterNodeId;
        if (exitNodeId) entry.exitNodeId = exitNodeId;
        out.push(entry);
    }
    return out;
}

// Stops attached to a line: [{ id, chainageM }]. The stop record stays in stopDatabase; the line
// owns the attachment and its chainage in metres from the first node. Invalid rows are dropped.
export function normalizeLineStops(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const id = typeof item.id === 'string' ? item.id.trim() : '';
        const chainageM = Number(item.chainageM);
        if (!id || seen.has(id) || !Number.isFinite(chainageM) || chainageM < 0) continue;
        seen.add(id);
        out.push({ id, chainageM });
    }
    return out;
}

// One line's attachment row for a stop, or null when the stop is not a child of this line.
export function lineStopOf(line, stopId) {
    if (!line || !Array.isArray(line.stops) || !stopId) return null;
    return line.stops.find(row => row && row.id === stopId) || null;
}

// Stop positions on a route: stopId -> { lineId, chainageM }. A chainage is metres from the
// first node of that line. Invalid rows are dropped.
export function normalizeRouteStopPositions(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const stopId of Object.keys(raw)) {
        if (!stopId) continue;
        const row = raw[stopId];
        if (!row || typeof row !== 'object') continue;
        const lineId = typeof row.lineId === 'string' ? row.lineId.trim() : '';
        const chainageM = Number(row.chainageM);
        if (!lineId || !Number.isFinite(chainageM) || chainageM < 0) continue;
        out[stopId] = { lineId, chainageM };
    }
    return out;
}

export function normalizeTrackLines(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const usedIds = new Set();
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const mode = normalizeMode(item.mode);
        if (!TRACK_MODES.includes(mode)) continue;
        let source = item;
        // Old saved lines with corners are expanded with the default rule for their mode. The
        // v35 -> v36 migration normally does this earlier with the workspace rule table.
        if (!Array.isArray(source.nodes) && !Array.isArray(source.segments)
            && Array.isArray(source.corners) && source.corners.length >= 2) {
            const rule = mode === 'ferry' ? null : defaultCurveRules()[mode];
            source = convertCornerLineToSegments(source, rule, 20);
        }
        const nodes = [];
        const usedNodeIds = new Set();
        for (const n of Array.isArray(source.nodes) ? source.nodes : []) {
            if (!n || typeof n !== 'object') continue;
            const lat = Number(n.lat);
            const lon = Number(n.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
            let nodeId = typeof n.id === 'string' && n.id.trim() ? n.id.trim() : '';
            if (!nodeId || usedNodeIds.has(nodeId)) nodeId = newTrackNodeId();
            const node = { id: nodeId, lat, lon };
            const connection = normalizeConnection(n.connection);
            if (connection) node.connection = connection;
            usedNodeIds.add(nodeId);
            nodes.push(node);
        }
        if (nodes.length < 2) continue;
        const byNode = new Map(nodes.map(n => [n.id, n]));
        const segments = [];
        const rawSegments = Array.isArray(source.segments) ? source.segments : [];
        // A closed loop has one segment per point: the last segment returns to point 1.
        const loop = rawSegments.length === nodes.length;
        let broken = !loop && rawSegments.length !== nodes.length - 1;
        for (let i = 0; !broken && i < rawSegments.length; i++) {
            const s = rawSegments[i];
            if (!s || typeof s !== 'object') { broken = true; break; }
            const from = typeof s.from === 'string' ? s.from.trim() : '';
            const to = typeof s.to === 'string' ? s.to.trim() : '';
            const toIndex = loop && i === nodes.length - 1 ? 0 : i + 1;
            if (from !== nodes[i].id || to !== nodes[toIndex].id || !byNode.has(from) || !byNode.has(to)) {
                broken = true; break;
            }
            if (s.kind !== 'straight' && s.kind !== 'curve') { broken = true; break; }
            let segId = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : newTrackSegmentId();
            if (segments.some(x => x.id === segId)) segId = newTrackSegmentId();
            if (s.kind === 'straight') {
                segments.push({ id: segId, kind: 'straight', from, to });
            } else {
                const radiusM = finitePositive(s.radiusM);
                const turn = s.turn === 'left' || s.turn === 'right' ? s.turn : null;
                const spiralM = finiteNonNegative(s.spiralM);
                if (radiusM === null || !turn || spiralM === null) { broken = true; break; }
                const curve = { id: segId, kind: 'curve', from, to, radiusM, turn, spiralM };
                if (s.startHeadingRad !== null && s.startHeadingRad !== undefined && Number.isFinite(Number(s.startHeadingRad))) {
                    const profile = cleanCurveProfile(s.profile);
                    if (profile) {
                        curve.profile = profile;
                        curve.startHeadingRad = Number(s.startHeadingRad);
                        const profileRadiusM = curveProfileRadiusM(profile);
                        if (Number.isFinite(profileRadiusM) && profileRadiusM > 0) curve.radiusM = profileRadiusM;
                    }
                }
                segments.push(curve);
            }
        }
        if (broken || segments.length !== (loop ? nodes.length : nodes.length - 1)) continue;
        let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : newTrackLineId();
        while (usedIds.has(id)) id = newTrackLineId();
        usedIds.add(id);
        const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : defaultTrackLineName(mode, out);
        const line = { id, name, mode, nodes, segments };
        const rawStops = (Array.isArray(item.stops) ? item.stops : null)
            || (Array.isArray(source.stops) ? source.stops : null);
        const stops = normalizeLineStops(rawStops);
        if (stops.length) line.stops = stops;
        if (item.needsReview === true || source.needsReview === true) line.needsReview = true;
        if (item.blueprint === true || source.blueprint === true) line.blueprint = true;
        if (item.doubleTrack === true || source.doubleTrack === true) line.doubleTrack = true;
        if (line.doubleTrack === true) {
            const rawLoops = (item.endLoops && typeof item.endLoops === 'object' ? item.endLoops : null)
                || (source.endLoops && typeof source.endLoops === 'object' ? source.endLoops : null);
            const start = cleanEndLoopConfig(rawLoops && rawLoops.start);
            const end = cleanEndLoopConfig(rawLoops && rawLoops.end);
            if (start || end) {
                line.endLoops = {};
                if (start) line.endLoops.start = start;
                if (end) line.endLoops.end = end;
            }
            const rawCrossovers = (Array.isArray(item.crossovers) ? item.crossovers : null)
                || (Array.isArray(source.crossovers) ? source.crossovers : null);
            const crossovers = cleanCrossoverList(rawCrossovers);
            if (crossovers.length) line.crossovers = crossovers;
        }
        out.push(line);
    }
    // A connection is valid only when it points to another existing line of the same mode.
    // Broken references are dropped; the stored coordinate stays where it was.
    const byId = new Map(out.map(line => [line.id, line]));
    for (const line of out) {
        for (const node of line.nodes) {
            const connection = node.connection;
            if (!connection) continue;
            const target = connection.lineId === line.id ? null : byId.get(connection.lineId);
            if (!target || target.mode !== line.mode) delete node.connection;
        }
    }
    return out;
}

// One Undo step of the track editor (item 1). The snapshot holds every draft
// field an edit can change, not only the line geometry, so Undo also steps back
// over the double-track toggle, end loops, crossovers, name, speed and rules.
export function trackDraftSnapshot(editor) {
    if (!editor) return null;
    return JSON.parse(JSON.stringify({
        nodes: Array.isArray(editor.nodes) ? editor.nodes : [],
        segments: Array.isArray(editor.segments) ? editor.segments : [],
        selectedNode: editor.selectedNode == null ? null : editor.selectedNode,
        selectedSegment: editor.selectedSegment == null ? null : editor.selectedSegment,
        name: editor.name,
        speedKmH: editor.speedKmH,
        doubleTrack: editor.doubleTrack === true,
        endLoops: editor.endLoops || null,
        crossovers: Array.isArray(editor.crossovers) ? editor.crossovers : [],
        rules: editor.rules || null
    }));
}

export function applyTrackDraftSnapshot(editor, snapshot) {
    if (!editor || !snapshot) return false;
    const copy = (value) => JSON.parse(JSON.stringify(value));
    editor.nodes = Array.isArray(snapshot.nodes) ? copy(snapshot.nodes) : [];
    editor.segments = Array.isArray(snapshot.segments) ? copy(snapshot.segments) : [];
    editor.selectedNode = snapshot.selectedNode == null ? null : snapshot.selectedNode;
    editor.selectedSegment = snapshot.selectedSegment == null ? null : snapshot.selectedSegment;
    if (typeof snapshot.name === 'string') editor.name = snapshot.name;
    if (Number.isFinite(Number(snapshot.speedKmH))) editor.speedKmH = Number(snapshot.speedKmH);
    editor.doubleTrack = snapshot.doubleTrack === true;
    editor.endLoops = snapshot.endLoops && typeof snapshot.endLoops === 'object'
        ? copy(snapshot.endLoops) : { start: null, end: null };
    editor.crossovers = Array.isArray(snapshot.crossovers) ? copy(snapshot.crossovers) : [];
    editor.rules = snapshot.rules && typeof snapshot.rules === 'object' ? copy(snapshot.rules) : null;
    return true;
}
