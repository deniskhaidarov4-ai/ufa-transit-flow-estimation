// schemeGeometry.js — editor-only geometry waypoints and spur removal.
//
// Backend Metro edges can have intermediate vertices (bends, curves or short
// spurs). In the Editor every intermediate vertex becomes a blue waypoint
// handle, shared by all routes on that edge. New handles can be inserted on a
// segment by clicking it. These edits live only in the scheme's editor state;
// the workspace and the stored Metro GeoJSON are never changed.

import { octiIndex, octiUnit } from './octilinearSnap.js';

function isCoord(c) {
    return Array.isArray(c) && c.length >= 2 && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1]));
}

function copyCoord(c) {
    return [Number(c[0]), Number(c[1])];
}

export function emptyGeometryEdits() {
    return { edges: {}, removedWaypoints: [] };
}

export function geometryEditsEmpty(edits) {
    if (!edits || typeof edits !== 'object' || Array.isArray(edits)) return true;
    const edges = edits.edges && typeof edits.edges === 'object' && !Array.isArray(edits.edges) ? edits.edges : {};
    const removed = Array.isArray(edits.removedWaypoints) ? edits.removedWaypoints : [];
    return !Object.keys(edges).length && !removed.length;
}

export function sanitizeGeometryEdits(raw) {
    const out = emptyGeometryEdits();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const edges = raw.edges && typeof raw.edges === 'object' && !Array.isArray(raw.edges) ? raw.edges : {};
    for (const [edgeId, entry] of Object.entries(edges)) {
        if (!edgeId || !entry || typeof entry !== 'object') continue;
        const coords = Array.isArray(entry.coords) ? entry.coords.filter(isCoord).map(copyCoord) : [];
        if (coords.length < 2) continue;
        const rawIds = Array.isArray(entry.ids) ? entry.ids : [];
        const ids = coords.map((_, i) => (rawIds[i] == null ? '' : String(rawIds[i])));
        out.edges[String(edgeId)] = { coords, ids };
    }
    const removed = Array.isArray(raw.removedWaypoints) ? raw.removedWaypoints.map(String).filter(Boolean) : [];
    out.removedWaypoints = [...new Set(removed)];
    return out;
}

export function geometryVertexId(baseEdgeId, index) {
    return `gw:${String(baseEdgeId)}:v${Math.round(Number(index) || 0)}`;
}

function pointIdOf(feature) {
    const p = (feature && feature.properties) || {};
    return String(p.station_id || p.id || '');
}

function edgeIdOf(feature) {
    const p = (feature && feature.properties) || {};
    const from = String(p.from || '');
    const to = String(p.to || '');
    return String(p.id || `seg_${from}__${to}`);
}

function copyLines(lines) {
    if (!Array.isArray(lines)) return [];
    return lines.map((line) => ({ ...line }));
}

function mergeLines(a, b) {
    const out = [];
    const seen = new Set();
    for (const line of [...(a || []), ...(b || [])]) {
        if (!line || typeof line !== 'object') continue;
        const id = String(line.id == null ? '' : line.id);
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        out.push({ ...line });
    }
    out.sort((x, y) => String(x.id || '').localeCompare(String(y.id || '')));
    return out;
}

function orientedEdge(edge, startId, endId) {
    if (edge.from === startId && edge.to === endId) {
        return { coords: edge.coords.map(copyCoord), ids: edge.ids.slice() };
    }
    if (edge.from === endId && edge.to === startId) {
        return {
            coords: edge.coords.slice().reverse().map(copyCoord),
            ids: edge.ids.slice().reverse(),
        };
    }
    return null;
}

function applyEdgeOverride(edge, override) {
    if (!override || !Array.isArray(override.coords) || override.coords.length < 2) return;
    const coords = override.coords.map(copyCoord);
    const last = coords.length - 1;
    edge.coords = coords;
    edge.ids = coords.map((_, i) => {
        if (i === 0) return edge.from;
        if (i === last) return edge.to;
        return override.ids[i] || geometryVertexId(edge.baseId, i);
    });
}

// Build the GeoJSON used only by the Editor and its downloads. Every
// intermediate edge vertex becomes a waypoint Point and every edge is split
// at its vertices, so dragging or deleting a waypoint moves or removes the
// connected line pieces for all routes together.
export function buildEditorGeometry(geojson, edits = emptyGeometryEdits()) {
    const clean = sanitizeGeometryEdits(edits);
    const features = Array.isArray(geojson && geojson.features) ? geojson.features : [];
    const basePoints = [];
    const workEdges = [];

    for (const f of features) {
        if (!f || !f.geometry) continue;
        if (f.geometry.type === 'Point') {
            basePoints.push(f);
            continue;
        }
        if (f.geometry.type !== 'LineString') continue;
        const p = f.properties || {};
        const from = String(p.from || '');
        const to = String(p.to || '');
        if (!from || !to) continue;
        const baseId = edgeIdOf(f);
        const coords = Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates.filter(isCoord).map(copyCoord) : [];
        if (coords.length < 2) continue;
        // A self-loop needs at least one interior vertex; a two-point loop has
        // no editable geometry to split.
        if (from === to && coords.length < 3) continue;
        const last = coords.length - 1;
        const ids = coords.map((_, i) => (i === 0 ? from : i === last ? to : geometryVertexId(baseId, i)));
        const edge = {
            baseId, from, to, lines: copyLines(p.lines), coords, ids,
            props: { ...p, id: baseId, from, to, lines: copyLines(p.lines) },
        };
        applyEdgeOverride(edge, clean.edges[baseId]);
        workEdges.push(edge);
    }

    const pointById = new Map();
    for (const pt of basePoints) {
        const p = pt.properties || {};
        const id = pointIdOf(pt);
        if (id) pointById.set(id, pt);
    }

    // Remove selected original waypoint Points and join the two edges that
    // meet there into one straight-through edge.
    const removedPoints = new Set();
    let edges = workEdges;
    for (const wid of clean.removedWaypoints) {
        const pt = pointById.get(wid);
        if (!pt || !(pt.properties && pt.properties.waypoint)) continue;
        const incident = edges.filter((e) => e.from === wid || e.to === wid);
        if (incident.length !== 2) continue;
        const other = (e) => (e.from === wid ? e.to : e.from);
        const a = other(incident[0]);
        const b = other(incident[1]);
        if (!a || !b || a === wid || b === wid || a === b) continue;
        const left = orientedEdge(incident[0], a, wid);
        const right = orientedEdge(incident[1], wid, b);
        if (!left || !right) continue;
        const mergedId = `merged:${[incident[0].baseId, incident[1].baseId].sort().join('+')}`;
        const coords = left.coords.slice(0, -1).concat(right.coords.slice(1));
        const ids = left.ids.slice(0, -1).concat(right.ids.slice(1));
        const lines = mergeLines(incident[0].lines, incident[1].lines);
        const merged = {
            baseId: mergedId, from: a, to: b, lines, coords, ids,
            props: { ...incident[0].props, id: mergedId, from: a, to: b, lines: copyLines(lines) },
        };
        edges = edges.filter((e) => e !== incident[0] && e !== incident[1]);
        edges.push(merged);
        removedPoints.add(wid);
    }

    const outFeatures = [];
    const waypointMeta = {};
    const segmentMeta = {};
    const edgeMeta = {};

    for (const pt of basePoints) {
        const p = pt.properties || {};
        const id = pointIdOf(pt);
        if (id && p.waypoint) {
            if (removedPoints.has(id)) continue;
            waypointMeta[id] = { type: 'point', id };
        }
        outFeatures.push(pt);
    }

    for (const edge of edges) {
        if (edge.coords.length < 2 || edge.ids.length !== edge.coords.length) continue;
        edgeMeta[edge.baseId] = {
            baseEdgeId: edge.baseId, from: edge.from, to: edge.to,
            coords: edge.coords.map(copyCoord), ids: edge.ids.slice(),
        };
        const routeIds = edge.lines.map((line) => String(line.id == null ? '' : line.id)).filter(Boolean);

        for (let i = 1; i < edge.coords.length - 1; i++) {
            const id = edge.ids[i];
            if (!id) continue;
            outFeatures.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: copyCoord(edge.coords[i]) },
                properties: {
                    id, station_id: id, station_label: '', label: '', waypoint: true,
                    editorOnly: true, editorBaseEdgeId: edge.baseId, editorVertexIndex: i,
                    routeIds: routeIds.slice(),
                },
            });
            waypointMeta[id] = { type: 'vertex', baseEdgeId: edge.baseId, vertexIndex: i };
        }

        const last = edge.coords.length - 1;
        for (let j = 0; j < last; j++) {
            const outId = `gs:${encodeURIComponent(edge.baseId)}:${j}`;
            const fromId = j === 0 ? edge.from : edge.ids[j];
            const toId = j === last - 1 ? edge.to : edge.ids[j + 1];
            outFeatures.push({
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: [copyCoord(edge.coords[j]), copyCoord(edge.coords[j + 1])] },
                properties: {
                    ...edge.props, id: outId, from: fromId, to: toId,
                    lines: copyLines(edge.lines),
                    editorBaseEdgeId: edge.baseId, editorSegmentIndex: j,
                },
            });
            segmentMeta[outId] = {
                baseEdgeId: edge.baseId, segmentIndex: j,
                coords: [copyCoord(edge.coords[j]), copyCoord(edge.coords[j + 1])],
            };
        }
    }

    return {
        geojson: { ...geojson, features: outFeatures },
        segmentMeta, waypointMeta, edgeMeta,
    };
}

function snapshotEdgeEdit(edits, edgeMeta, baseEdgeId) {
    if (!edits || typeof edits !== 'object') return null;
    if (!edits.edges || typeof edits.edges !== 'object' || Array.isArray(edits.edges)) edits.edges = {};
    const key = String(baseEdgeId);
    if (!edits.edges[key]) {
        if (!edgeMeta || !Array.isArray(edgeMeta.coords) || edgeMeta.coords.length < 2) return null;
        edits.edges[key] = {
            coords: edgeMeta.coords.map(copyCoord),
            ids: edgeMeta.ids.slice(),
        };
    }
    return edits.edges[key];
}

export function addGeometryWaypoint(edits, edgeMeta, baseEdgeId, segmentIndex, coord, id) {
    if (!edits || !edgeMeta || !isCoord(coord) || !id) return null;
    const store = snapshotEdgeEdit(edits, edgeMeta, baseEdgeId);
    if (!store) return null;
    const n = store.coords.length;
    const seg = Math.round(Number(segmentIndex));
    if (!Number.isFinite(seg) || seg < 0 || seg >= n - 1) return null;
    const at = seg + 1;
    store.coords.splice(at, 0, copyCoord(coord));
    if (!Array.isArray(store.ids)) store.ids = [];
    while (store.ids.length < n) store.ids.push('');
    store.ids.splice(at, 0, String(id));
    return String(id);
}

export function deleteGeometryVertex(edits, edgeMeta, baseEdgeId, vertexIndex, expectedId = null) {
    if (!edits || !edgeMeta) return false;
    const store = snapshotEdgeEdit(edits, edgeMeta, baseEdgeId);
    if (!store) return false;
    const i = Math.round(Number(vertexIndex));
    if (!Number.isFinite(i) || i <= 0 || i >= store.coords.length - 1) return false;
    if (expectedId && store.ids[i] && String(store.ids[i]) !== String(expectedId)) return false;
    store.coords.splice(i, 1);
    store.ids.splice(i, 1);
    return true;
}

// Return the waypoint ids on the path between two stop markers. The path uses
// the current editor edges, including edge vertices and original waypoint
// Points. A branch that leaves the path is not included.
export function waypointIdsBetweenStops(edgeMeta, waypointMeta, stopA, stopB) {
    const a = String(stopA == null ? '' : stopA);
    const b = String(stopB == null ? '' : stopB);
    if (!a || !b || a === b || !edgeMeta || typeof edgeMeta !== 'object') return [];
    const edges = Object.values(edgeMeta)
        .filter((e) => e && e.from != null && e.to != null && String(e.from) !== String(e.to))
        .slice()
        .sort((x, y) => String(x.baseEdgeId || '').localeCompare(String(y.baseEdgeId || '')));
    const adj = new Map();
    const add = (from, to, edge) => {
        const key = String(from);
        if (!adj.has(key)) adj.set(key, []);
        adj.get(key).push({ to: String(to), edge });
    };
    for (const edge of edges) {
        add(edge.from, edge.to, edge);
        add(edge.to, edge.from, edge);
    }
    if (!adj.has(a) || !adj.has(b)) return [];
    const parent = new Map([[a, null]]);
    const queue = [a];
    while (queue.length) {
        const cur = queue.shift();
        if (cur === b) break;
        for (const step of adj.get(cur) || []) {
            if (parent.has(step.to)) continue;
            parent.set(step.to, { prev: cur, edge: step.edge });
            queue.push(step.to);
        }
    }
    if (!parent.has(b)) return [];
    const nodes = [];
    const pathEdges = [];
    let cur = b;
    while (cur !== null) {
        nodes.push(cur);
        const p = parent.get(cur);
        if (!p) break;
        pathEdges.push(p.edge);
        cur = p.prev;
    }
    nodes.reverse();
    pathEdges.reverse();
    const meta = waypointMeta && typeof waypointMeta === 'object' ? waypointMeta : {};
    const ids = [];
    const seen = new Set();
    const push = (id) => {
        const k = String(id == null ? '' : id);
        if (!k || k === a || k === b || seen.has(k) || !meta[k]) return;
        seen.add(k);
        ids.push(k);
    };
    for (let i = 0; i < pathEdges.length; i++) {
        push(nodes[i]);
        const edge = pathEdges[i];
        const row = Array.isArray(edge.ids) ? edge.ids : [];
        for (let j = 1; j < row.length - 1; j++) push(row[j]);
    }
    return ids;
}

// Alignment targets for one drag: marker coordinates plus line endpoints and
// segment midpoints. The dragged markers and their own edges are left out by
// the caller so a stop never snaps to its own moving geometry.
export function alignmentTargets(points = [], segments = []) {
    const out = [];
    const seen = new Set();
    const add = (x, y) => {
        const px = Number(x), py = Number(y);
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;
        const key = `${Math.round(px * 100)},${Math.round(py * 100)}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ x: px, y: py });
    };
    for (const p of points || []) {
        if (p) add(p.x, p.y);
    }
    for (const seg of segments || []) {
        if (!Array.isArray(seg) || !seg.length) continue;
        for (const p of seg) if (p) add(p.x, p.y);
        for (let i = 0; i < seg.length - 1; i++) {
            const a = seg[i], b = seg[i + 1];
            if (!a || !b) continue;
            add((Number(a.x) + Number(b.x)) / 2, (Number(a.y) + Number(b.y)) / 2);
        }
    }
    return out;
}

// Snap one coordinate to the nearest vertical or horizontal axis of another
// marker or line element. Each axis is independent, so a drag can align X only,
// Y only, or both.
export function snapAxisAlignment(point, opts = {}) {
    const x0 = Number(point && point.x);
    const y0 = Number(point && point.y);
    const rawLimit = Number(opts.threshold);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 6;
    const useX = opts.alignX !== false;
    const useY = opts.alignY !== false;
    let bestX = null, bestY = null;
    if (Number.isFinite(x0) && Number.isFinite(y0)) {
        for (const target of opts.targets || []) {
            if (!target) continue;
            const tx = Number(target.x), ty = Number(target.y);
            if (useX && Number.isFinite(tx)) {
                const d = Math.abs(tx - x0);
                if (d <= limit && (!bestX || d < bestX.d)) bestX = { value: tx, d };
            }
            if (useY && Number.isFinite(ty)) {
                const d = Math.abs(ty - y0);
                if (d <= limit && (!bestY || d < bestY.d)) bestY = { value: ty, d };
            }
        }
    }
    return {
        x: bestX ? bestX.value : x0,
        y: bestY ? bestY.value : y0,
        snappedX: !!bestX,
        snappedY: !!bestY,
        targetX: bestX ? bestX.value : null,
        targetY: bestY ? bestY.value : null,
    };
}

// Marker slots inside a tilted stop group or capsule keep their horizontal or
// vertical spread on screen. Callers pass the total angle to the global grid
// (generated axis plus any editor rotation). At 0°/90° the factor is 1; at 45°
// it is about 1.41 (1 / max(|cos|, |sin|)).
export function capsuleSpacingFactor(gridAngleDeg) {
    const deg = Number(gridAngleDeg);
    if (!Number.isFinite(deg)) return 1;
    const rad = deg * Math.PI / 180;
    const major = Math.max(Math.abs(Math.cos(rad)), Math.abs(Math.sin(rad)));
    return major > 1e-6 ? 1 / major : 1;
}

// Angle in degrees (0..180) of a segment from the horizontal grid's 0°.
// Horizontal is 0°, a rising diagonal is 45°, vertical is 90°, and a falling
// diagonal is 135°. SVG y grows downward, so flip dy before atan2.
export function segmentAngleFromHorizontalDeg(a, b) {
    const dx = Number(b && b.x) - Number(a && a.x);
    const dy = Number(b && b.y) - Number(a && a.y);
    if (![dx, dy].every(Number.isFinite) || Math.hypot(dx, dy) < 1e-9) return 0;
    const deg = Math.atan2(-dy, dx) * 180 / Math.PI;
    return ((deg % 180) + 180) % 180;
}

// Angle in degrees (0..180) between two rays given as vectors from one point.
export function angleBetweenRays(a, b) {
    const ax = Number(a && a.x) || 0;
    const ay = Number(a && a.y) || 0;
    const bx = Number(b && b.x) || 0;
    const by = Number(b && b.y) || 0;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (!la || !lb) return 0;
    const dot = (ax * bx + ay * by) / (la * lb);
    return Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
}

// Snap a dragged point so the line from a pivot to that point sits at a
// 45-degree step relative to an example line. The point keeps its distance
// from the pivot. Returns null when the pointer is too far from a step.
export function snapRelativeAngle(point, opts = {}) {
    const px = Number(point && point.x), py = Number(point && point.y);
    const pivot = opts && opts.pivot;
    const qx = Number(pivot && pivot.x), qy = Number(pivot && pivot.y);
    const ref = Number(opts && opts.referenceAngle);
    if (![px, py, qx, qy, ref].every(Number.isFinite)) return null;
    const dx = px - qx, dy = py - qy;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) return null;
    const rawStep = Number(opts && opts.stepDeg);
    const stepDeg = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 45;
    const step = stepDeg * Math.PI / 180;
    const angle = Math.atan2(dy, dx);
    const k = Math.round((angle - ref) / step);
    const target = ref + k * step;
    const twoPi = Math.PI * 2;
    let diff = angle - target;
    diff = ((diff + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
    const rawThreshold = Number(opts && opts.thresholdDeg);
    const threshold = (Number.isFinite(rawThreshold) && rawThreshold >= 0 ? rawThreshold : 10) * Math.PI / 180;
    if (Math.abs(diff) > threshold) return null;
    const deltaDeg = (((target - ref) * 180 / Math.PI) % 180 + 180) % 180;
    const angleDeg = (((target * 180 / Math.PI) % 180) + 180) % 180;
    return {
        x: qx + Math.cos(target) * dist,
        y: qy + Math.sin(target) * dist,
        snapped: true,
        angle: target,
        angleDeg,
        referenceAngle: ref,
        deltaDeg,
        stepDeg,
        diffDeg: diff * 180 / Math.PI,
        distance: dist,
        pivot: { x: qx, y: qy },
    };
}

// Snap a dragged geometry waypoint to a nearby stop/waypoint, to a nearby
// line segment, or else to the editor grid. Points win over lines.
export function snapGeometryPoint(point, opts = {}) {
    const x0 = Number(point && point.x);
    const y0 = Number(point && point.y);
    if (!Number.isFinite(x0) || !Number.isFinite(y0)) return null;
    const grid = Math.max(1, Number(opts.gridStep) || 8);
    const rawThreshold = Number(opts.threshold);
    const limit = Number.isFinite(rawThreshold) && rawThreshold > 0 ? rawThreshold : 10;
    let bestPoint = null;
    for (const p of opts.points || []) {
        const px = Number(p && p.x);
        const py = Number(p && p.y);
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        const d = Math.hypot(px - x0, py - y0);
        if (d <= limit && (!bestPoint || d < bestPoint.d)) bestPoint = { x: px, y: py, d };
    }
    if (bestPoint) return { x: bestPoint.x, y: bestPoint.y, snap: 'point' };
    let bestLine = null;
    for (const seg of opts.segments || []) {
        if (!Array.isArray(seg) || seg.length < 2) continue;
        for (let i = 0; i < seg.length - 1; i++) {
            const a = seg[i], b = seg[i + 1];
            if (!a || !b) continue;
            const ax = Number(a.x), ay = Number(a.y), bx = Number(b.x), by = Number(b.y);
            if (![ax, ay, bx, by].every(Number.isFinite)) continue;
            const dx = bx - ax, dy = by - ay;
            const len2 = dx * dx + dy * dy;
            const t = len2 ? Math.max(0, Math.min(1, ((x0 - ax) * dx + (y0 - ay) * dy) / len2)) : 0;
            const x = ax + dx * t, y = ay + dy * t;
            const d = Math.hypot(x0 - x, y0 - y);
            if (d <= limit && (!bestLine || d < bestLine.d)) bestLine = { x, y, d };
        }
    }
    if (bestLine) return { x: bestLine.x, y: bestLine.y, snap: 'line' };
    return { x: Math.round(x0 / grid) * grid, y: Math.round(y0 / grid) * grid, snap: 'grid' };
}

// Snap a dragged point onto the line through another segment's position. Each
// straight piece defines a full line, so a point dragged past the end of the
// reference segment still snaps onto its line. Returns null when no line is
// within the threshold.
export function snapLineAlignment(point, opts = {}) {
    const x0 = Number(point && point.x);
    const y0 = Number(point && point.y);
    if (!Number.isFinite(x0) || !Number.isFinite(y0)) return null;
    const rawLimit = Number(opts && opts.threshold);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 8;
    let best = null;
    for (const seg of opts.segments || []) {
        if (!Array.isArray(seg) || seg.length < 2) continue;
        for (let i = 0; i < seg.length - 1; i++) {
            const a = seg[i], b = seg[i + 1];
            if (!a || !b) continue;
            const ax = Number(a.x), ay = Number(a.y), bx = Number(b.x), by = Number(b.y);
            if (![ax, ay, bx, by].every(Number.isFinite)) continue;
            const dx = bx - ax, dy = by - ay;
            const len2 = dx * dx + dy * dy;
            if (len2 < 1e-12) continue;
            const len = Math.sqrt(len2);
            const t = ((x0 - ax) * dx + (y0 - ay) * dy) / len2;
            const px = ax + dx * t;
            const py = ay + dy * t;
            const d = Math.hypot(x0 - px, y0 - py);
            if (d <= limit && (!best || d < best.distance)) {
                best = {
                    x: px,
                    y: py,
                    distance: d,
                    segment: i,
                    line: {
                        a: { x: ax, y: ay },
                        b: { x: bx, y: by },
                        unit: { x: dx / len, y: dy / len },
                    },
                };
            }
        }
    }
    return best ? { ...best, snapped: true, snap: 'line' } : null;
}

// Ordered stop keys along the shortest path between two stops in the marker
// graph. Waypoints and other non-stop nodes are left out; the result includes
// the start and end stops. Returns [] when the two stops are not connected.
export function stopPathBetween(stops, edges, startKey, endKey) {
    const start = String(startKey == null ? '' : startKey);
    const end = String(endKey == null ? '' : endKey);
    if (!start || !end) return [];
    if (start === end) return [start];
    const stopSet = new Set((stops || []).map(String).filter(Boolean));
    const adj = new Map();
    const add = (a, b) => {
        const from = String(a == null ? '' : a), to = String(b == null ? '' : b);
        if (!from || !to || from === to) return;
        if (!adj.has(from)) adj.set(from, []);
        if (!adj.has(to)) adj.set(to, []);
        adj.get(from).push(to);
        adj.get(to).push(from);
    };
    for (const edge of edges || []) {
        if (!edge) continue;
        add(edge.from, edge.to);
    }
    for (const list of adj.values()) list.sort();
    if (!adj.has(start) || !adj.has(end)) return [];
    const parent = new Map([[start, null]]);
    const queue = [start];
    while (queue.length) {
        const cur = queue.shift();
        if (cur === end) break;
        for (const next of adj.get(cur) || []) {
            if (parent.has(next)) continue;
            parent.set(next, cur);
            queue.push(next);
        }
    }
    if (!parent.has(end)) return [];
    const path = [];
    let cur = end;
    while (cur !== null) {
        path.push(cur);
        cur = parent.get(cur);
    }
    path.reverse();
    return path.filter((key) => stopSet.has(key) || key === start || key === end);
}

// Place the stops strictly between start and end at equal fractions of the
// straight line from start to end, so every segment between consecutive stops
// has the same length. The two ends stay where they are.
export function equalizeStopsAlongLine(start, end, middleKeys = []) {
    const ax = Number(start?.x), ay = Number(start?.y);
    const bx = Number(end?.x), by = Number(end?.y);
    if (![ax, ay, bx, by].every(Number.isFinite)) return null;
    const keys = [];
    const seen = new Set();
    for (const raw of middleKeys || []) {
        const key = String(raw == null ? '' : raw);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        keys.push(key);
    }
    const segments = keys.length + 1;
    const positions = {};
    for (let i = 0; i < keys.length; i++) {
        const t = (i + 1) / segments;
        positions[keys[i]] = { x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
    }
    return { positions, length: Math.hypot(bx - ax, by - ay) / segments, segments };
}

// Max deviation in degrees from the nearest 45° bearing across a point graph.
export function graphOctilinearDeviation(nodes, edges) {
    const points = new Map();
    for (const n of nodes || []) {
        if (!n) continue;
        const key = String(n.key == null ? '' : n.key);
        const x = Number(n.x), y = Number(n.y);
        if (key && Number.isFinite(x) && Number.isFinite(y)) points.set(key, { x, y });
    }
    let max = 0;
    for (const e of edges || []) {
        const a = points.get(String(e && e.from != null ? e.from : ''));
        const b = points.get(String(e && e.to != null ? e.to : ''));
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        if (Math.hypot(dx, dy) < 1e-9) continue;
        const angle = Math.atan2(dy, dx) / (Math.PI / 4);
        const dev = Math.abs(angle - Math.round(angle)) * 45;
        if (dev > max) max = dev;
    }
    return max;
}

// Rebuild a graph of editor points so every edge is horizontal, vertical, or
// diagonal (a multiple of 45°). Each connected component keeps one pinned
// point (the first requested pin key, else the smallest key).
export function snapOctilinearPositions(nodes, edges, options = {}) {
    const positions = new Map();
    const original = new Map();
    for (const n of nodes || []) {
        if (!n) continue;
        const key = String(n.key == null ? '' : n.key);
        if (!key) continue;
        const x = Number(n.x), y = Number(n.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        positions.set(key, { x, y });
        original.set(key, { x, y });
    }
    const ids = [...positions.keys()].sort();
    if (!ids.length) {
        return {
            positions: {}, edges: [], pinnedKeys: [], changedKeys: [],
            maxDeviationBefore: 0, maxDeviationAfter: 0,
        };
    }

    const edgeList = [];
    const seenEdges = new Set();
    for (const e of edges || []) {
        const from = String(e && e.from != null ? e.from : '');
        const to = String(e && e.to != null ? e.to : '');
        if (!from || !to || from === to || !positions.has(from) || !positions.has(to)) continue;
        const a = from < to ? from : to;
        const b = from < to ? to : from;
        const key = `${a}||${b}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        edgeList.push({ from: a, to: b });
    }

    const before = graphOctilinearDeviation(nodes, edgeList);
    const constraints = [];
    for (const edge of edgeList) {
        const pa = positions.get(edge.from), pb = positions.get(edge.to);
        const dx = pb.x - pa.x, dy = pb.y - pa.y;
        if (Math.hypot(dx, dy) < 1e-9) continue;
        const k = octiIndex(dx, dy);
        constraints.push({ a: edge.from, b: edge.to, k, u: octiUnit(k) });
    }

    const adj = new Map(ids.map((id) => [id, []]));
    for (const edge of edgeList) {
        adj.get(edge.from).push(edge.to);
        adj.get(edge.to).push(edge.from);
    }
    const wantedPins = new Set((Array.isArray(options.pinKeys) ? options.pinKeys : []).map(String).filter(Boolean));
    const pinned = new Set();
    const visited = new Set();
    for (const start of ids) {
        if (visited.has(start)) continue;
        const component = [];
        const stack = [start];
        visited.add(start);
        while (stack.length) {
            const cur = stack.pop();
            component.push(cur);
            for (const next of adj.get(cur) || []) {
                if (!visited.has(next)) { visited.add(next); stack.push(next); }
            }
        }
        component.sort();
        const root = component.find((id) => wantedPins.has(id)) || component[0];
        pinned.add(root);
    }
    const rootSet = new Set(pinned);

    const iterations = Number.isFinite(Number(options.iterations)) ? Number(options.iterations) : 4000;
    const tol = Number.isFinite(Number(options.tolerance)) ? Number(options.tolerance) : 1e-11;

    const project = (passes, stopAt) => {
        for (let pass = 0; pass < passes; pass++) {
            let maxResidual = 0;
            for (const c of constraints) {
                const pa = positions.get(c.a), pb = positions.get(c.b);
                const dx = pb.x - pa.x, dy = pb.y - pa.y;
                let nx, ny;
                if (c.k === 0 || c.k === 4) { nx = 0; ny = 1; }
                else if (c.k === 2 || c.k === 6) { nx = 1; ny = 0; }
                else { nx = -c.u.y; ny = c.u.x; }
                const r = nx * dx + ny * dy;
                if (Math.abs(r) > maxResidual) maxResidual = Math.abs(r);
                if (Math.abs(r) < 1e-15) continue;
                const wa = rootSet.has(c.a) ? 0 : 1;
                const wb = rootSet.has(c.b) ? 0 : 1;
                const total = wa + wb;
                if (!total) continue;
                const ca = wa / total, cb = wb / total;
                pa.x += nx * r * ca;
                pa.y += ny * r * ca;
                pb.x -= nx * r * cb;
                pb.y -= ny * r * cb;
            }
            if (maxResidual < stopAt) return maxResidual;
        }
        return null;
    };

    project(iterations, tol);
    for (const id of pinned) {
        const p = positions.get(id), o = original.get(id);
        p.x = o.x; p.y = o.y;
    }
    for (let pass = 0; pass < 64; pass++) {
        const residual = project(1, 1e-12);
        for (const id of pinned) {
            const p = positions.get(id), o = original.get(id);
            p.x = o.x; p.y = o.y;
        }
        if (residual != null && residual < 1e-12) break;
    }

    const out = {};
    const changedKeys = [];
    for (const id of ids) {
        const p = positions.get(id), o = original.get(id);
        out[id] = { x: p.x, y: p.y };
        if (Math.hypot(p.x - o.x, p.y - o.y) > 0.009) changedKeys.push(id);
    }
    const maxDeviationAfter = graphOctilinearDeviation(ids.map((key) => ({ key, ...out[key] })), edgeList);
    return {
        positions: out,
        edges: edgeList,
        pinnedKeys: [...pinned],
        changedKeys,
        maxDeviationBefore: before,
        maxDeviationAfter,
    };
}

// Snapshot an edge's coordinates before a whole-segment move. A straight edge
// gets one new bend at the grabbed point, so the drag has vertices to move.
export function beginGeometryEdgeMove(edits, edgeMeta, baseEdgeId, grabCoord, bendId) {
    const store = snapshotEdgeEdit(edits, edgeMeta, baseEdgeId);
    if (!store || !Array.isArray(store.coords) || store.coords.length < 2) return null;
    if (!Array.isArray(store.ids)) store.ids = store.coords.map((_, i) => (i === 0 ? edgeMeta.from : i === store.coords.length - 1 ? edgeMeta.to : ''));
    if (store.coords.length === 2 && bendId && isCoord(grabCoord)) {
        store.coords.splice(1, 0, copyCoord(grabCoord));
        store.ids.splice(1, 0, String(bendId));
    }
    return {
        baseEdgeId: String(baseEdgeId),
        coords: store.coords.map(copyCoord),
        ids: store.ids.slice(),
    };
}

// Move every interior vertex of an edge by (dx, dy); stop endpoints stay fixed.
export function updateGeometryEdgeMove(edits, snapshot, dx, dy) {
    if (!edits || !edits.edges || !snapshot) return false;
    const entry = edits.edges[snapshot.baseEdgeId];
    if (!entry || !Array.isArray(entry.coords) || entry.coords.length !== snapshot.coords.length) return false;
    const nx = Number(dx) || 0;
    const ny = Number(dy) || 0;
    const last = snapshot.coords.length - 1;
    entry.coords = snapshot.coords.map((c, i) => (i === 0 || i === last ? copyCoord(c) : [c[0] + nx, c[1] + ny]));
    entry.ids = snapshot.ids.slice();
    return true;
}

function sameCoords(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (Math.abs(Number(a[i][0]) - Number(b[i][0])) > 1e-9) return false;
        if (Math.abs(Number(a[i][1]) - Number(b[i][1])) > 1e-9) return false;
    }
    return true;
}

// Drop edge overrides that match the original edge exactly. Deleting every
// added waypoint (or moving a line back) leaves coords equal to the base edge;
// such overrides have no effect and must not show up as changes.
export function pruneGeometryEdits(baseGeojson, edits) {
    const clean = sanitizeGeometryEdits(edits);
    if (!baseGeojson) return clean;
    const baseById = new Map();
    for (const f of Array.isArray(baseGeojson.features) ? baseGeojson.features : []) {
        if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
        const p = f.properties || {};
        const from = String(p.from || '');
        const to = String(p.to || '');
        if (!from || !to || from === to) continue;
        const id = edgeIdOf(f);
        const coords = Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates.filter(isCoord).map(copyCoord) : [];
        if (coords.length < 2) continue;
        const last = coords.length - 1;
        const ids = coords.map((_, i) => (i === 0 ? from : i === last ? to : geometryVertexId(id, i)));
        baseById.set(id, { coords, ids });
    }
    for (const [id, entry] of Object.entries(clean.edges)) {
        const base = baseById.get(id);
        if (!base) continue;
        if (!sameCoords(entry.coords, base.coords)) continue;
        if (!Array.isArray(entry.ids) || entry.ids.length !== base.ids.length) continue;
        if (entry.ids.every((value, i) => String(value) === String(base.ids[i]))) delete clean.edges[id];
    }
    return clean;
}

function routeStopConnectivity(geojson) {
    const features = Array.isArray(geojson && geojson.features) ? geojson.features : [];
    const stops = new Set();
    for (const f of features) {
        if (!f || !f.geometry || f.geometry.type !== 'Point') continue;
        const p = f.properties || {};
        if (p.waypoint) continue;
        const id = String(p.station_id || p.id || '');
        if (id) stops.add(id);
    }
    const edgesByRoute = new Map();
    for (const f of features) {
        if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
        const p = f.properties || {};
        const from = String(p.from || ''), to = String(p.to || '');
        if (!from || !to || from === to) continue;
        for (const line of p.lines || []) {
            const rid = String(line && line.id != null ? line.id : '');
            if (!rid) continue;
            if (!edgesByRoute.has(rid)) edgesByRoute.set(rid, []);
            edgesByRoute.get(rid).push([from, to]);
        }
    }
    const signatures = new Map();
    for (const [rid, pairs] of edgesByRoute) {
        const adj = new Map();
        const add = (a, b) => {
            if (!adj.has(a)) adj.set(a, new Set());
            if (!adj.has(b)) adj.set(b, new Set());
            adj.get(a).add(b);
            adj.get(b).add(a);
        };
        for (const [a, b] of pairs) add(a, b);
        const compOf = new Map();
        let comp = 0;
        for (const node of adj.keys()) {
            if (compOf.has(node)) continue;
            const queue = [node];
            compOf.set(node, comp);
            while (queue.length) {
                const cur = queue.pop();
                for (const next of adj.get(cur) || []) {
                    if (compOf.has(next)) continue;
                    compOf.set(next, comp);
                    queue.push(next);
                }
            }
            comp++;
        }
        const groups = new Map();
        for (const stop of stops) {
            if (!compOf.has(stop)) continue;
            const c = compOf.get(stop);
            if (!groups.has(c)) groups.set(c, []);
            groups.get(c).push(stop);
        }
        const sig = new Set();
        for (const members of groups.values()) {
            members.sort();
            for (let i = 1; i < members.length; i++) sig.add(`${members[0]}|${members[i]}`);
        }
        signatures.set(rid, sig);
    }
    return signatures;
}

// Route ids whose stop-to-stop connectivity would be lost by the edits.
export function routeConnectivityIssues(baseGeojson, edits) {
    if (!baseGeojson) return [];
    const base = routeStopConnectivity(buildEditorGeometry(baseGeojson, emptyGeometryEdits()).geojson);
    const next = routeStopConnectivity(buildEditorGeometry(baseGeojson, edits).geojson);
    const broken = [];
    for (const [rid, before] of base) {
        const after = next.get(rid) || new Set();
        for (const pair of before) {
            if (!after.has(pair)) { broken.push(rid); break; }
        }
    }
    return broken;
}

export function canRemoveWaypoint(geojson, waypointId) {
    const id = String(waypointId || '');
    if (!id) return false;
    let incident = 0;
    const others = new Set();
    for (const f of (geojson && geojson.features) || []) {
        if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
        const p = f.properties || {};
        const from = String(p.from || '');
        const to = String(p.to || '');
        if (from !== id && to !== id) continue;
        const other = from === id ? to : from;
        if (!other || other === id) return false;
        incident++;
        others.add(other);
    }
    return incident === 2 && others.size === 2;
}

// SVG path for the union of axis-aligned rectangles with rounded outer corners.
// Overlapping row rects merge into one outline, so lines between rows stay
// straight. Only convex corners of an outer loop get an arc; concave steps and
// hole corners stay sharp, and short edges clamp the corner radius.
export function roundedRectUnionPath(rects, radius = 0) {
    // Row runs and scaled columns can differ by tiny float remainders. Snap
    // edges before the sweep so those slivers never split one body into
    // disconnected outlines.
    const snap = (v) => Math.round(v * 1e4) / 1e4;
    const list = (Array.isArray(rects) ? rects : [])
        .map((r) => {
            const x = Number(r && r.x);
            const y = Number(r && r.y);
            const w = Number(r && (r.width != null ? r.width : r.w));
            const h = Number(r && (r.height != null ? r.height : r.h));
            if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
            const x1 = snap(x), y1 = snap(y);
            const x2 = snap(x + w), y2 = snap(y + h);
            if (x2 - x1 <= 1e-6 || y2 - y1 <= 1e-6) return null;
            return { x: x1, y: y1, x2, y2, w: x2 - x1, h: y2 - y1 };
        })
        .filter(Boolean);
    if (!list.length) return '';
    const charge = Math.max(0, Number(radius) || 0);
    const xs = [...new Set(list.flatMap((r) => [r.x, r.x2]))].sort((a, b) => a - b);
    const ys = [...new Set(list.flatMap((r) => [r.y, r.y2]))].sort((a, b) => a - b);
    if (xs.length < 2 || ys.length < 2) return '';
    const ix = new Map(xs.map((v, i) => [v, i]));
    const iy = new Map(ys.map((v, i) => [v, i]));
    const nx = xs.length - 1;
    const ny = ys.length - 1;
    const covered = new Uint8Array(nx * ny);
    for (const r of list) {
        const i1 = ix.get(r.x), i2 = ix.get(r.x2);
        const j1 = iy.get(r.y), j2 = iy.get(r.y2);
        for (let j = j1; j < j2; j++) {
            for (let i = i1; i < i2; i++) covered[j * nx + i] = 1;
        }
    }
    const isCovered = (i, j) => i >= 0 && i < nx && j >= 0 && j < ny && covered[j * nx + i] === 1;
    const edges = [];
    const outgoing = new Map();
    const addEdge = (ax, ay, bx, by) => {
        const idx = edges.length;
        edges.push({ ax, ay, bx, by, used: false });
        const key = `${ax},${ay}`;
        if (!outgoing.has(key)) outgoing.set(key, []);
        outgoing.get(key).push(idx);
    };
    for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
            if (!isCovered(i, j)) continue;
            if (!isCovered(i, j - 1)) addEdge(i, j, i + 1, j);
            if (!isCovered(i + 1, j)) addEdge(i + 1, j, i + 1, j + 1);
            if (!isCovered(i, j + 1)) addEdge(i + 1, j + 1, i, j + 1);
            if (!isCovered(i - 1, j)) addEdge(i, j + 1, i, j);
        }
    }
    const loops = [];
    for (let start = 0; start < edges.length; start++) {
        if (edges[start].used) continue;
        const startKey = `${edges[start].ax},${edges[start].ay}`;
        const pts = [];
        let edge = edges[start];
        let guard = 0;
        while (edge && !edge.used && guard++ <= edges.length) {
            edge.used = true;
            pts.push([edge.ax, edge.ay]);
            const endKey = `${edge.bx},${edge.by}`;
            if (endKey === startKey) break;
            const next = (outgoing.get(endKey) || []).find((i) => !edges[i].used);
            edge = next == null ? null : edges[next];
        }
        if (pts.length >= 3) loops.push(pts);
    }
    const fmt = (v) => (Math.abs(v) < 0.005 ? '0' : (Math.round(v * 100) / 100).toString());
    const parts = [];
    for (const loop of loops) {
        const raw = loop.map(([i, j]) => [xs[i], ys[j]]);
        const pts = [];
        for (let i = 0; i < raw.length; i++) {
            const prev = raw[(i + raw.length - 1) % raw.length];
            const cur = raw[i];
            const next = raw[(i + 1) % raw.length];
            const cross = (cur[0] - prev[0]) * (next[1] - cur[1]) - (cur[1] - prev[1]) * (next[0] - cur[0]);
            if (Math.abs(cross) > 1e-9) pts.push(cur);
        }
        const n = pts.length;
        if (n < 3) continue;
        const area2 = pts.reduce((sum, p, i) => {
            const q = pts[(i + 1) % n];
            return sum + p[0] * q[1] - q[0] * p[1];
        }, 0);
        // A hole is an inner loop. Leave it out of the path: the outer loop
        // fills it white, so empty cells stay white with no black inner lines.
        if (area2 <= 0) continue;
        const outer = true;
        const turns = [];
        const convex = [];
        const lens = [];
        for (let i = 0; i < n; i++) {
            const prev = pts[(i + n - 1) % n];
            const cur = pts[i];
            const next = pts[(i + 1) % n];
            const cross = (cur[0] - prev[0]) * (next[1] - cur[1]) - (cur[1] - prev[1]) * (next[0] - cur[0]);
            turns.push(cross);
            convex.push(outer && cross > 1e-9);
            lens.push(Math.hypot(next[0] - cur[0], next[1] - cur[1]));
        }
        // Use one circular radius for every outer corner. Clamping corners by
        // different amounts on short edges made neighbouring arcs differ and
        // turned round capsule ends into egg-shaped ellipses.
        let cornerRadius = charge;
        if (outer) {
            for (let i = 0; i < n; i++) {
                const j = (i + 1) % n;
                if (!convex[i] && !convex[j]) continue;
                const limit = convex[i] && convex[j] ? lens[i] / 2 : lens[i];
                if (limit < cornerRadius) cornerRadius = limit;
            }
        }
        const radii = convex.map((isConvex) => (isConvex && cornerRadius > 1e-6 ? cornerRadius : 0));
        const entry = [];
        const exit = [];
        for (let i = 0; i < n; i++) {
            const prev = pts[(i + n - 1) % n];
            const cur = pts[i];
            const next = pts[(i + 1) % n];
            const inLen = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) || 1;
            const outLen = Math.hypot(next[0] - cur[0], next[1] - cur[1]) || 1;
            const r = radii[i];
            if (r > 1e-6) {
                entry.push([cur[0] - ((cur[0] - prev[0]) / inLen) * r, cur[1] - ((cur[1] - prev[1]) / inLen) * r]);
                exit.push([cur[0] + ((next[0] - cur[0]) / outLen) * r, cur[1] + ((next[1] - cur[1]) / outLen) * r]);
            } else {
                entry.push(cur);
                exit.push(cur);
            }
        }
        let d = `M${fmt(entry[0][0])} ${fmt(entry[0][1])}`;
        for (let i = 0; i < n; i++) {
            if (radii[i] > 1e-6) {
                const sweep = turns[i] > 0 ? 1 : 0;
                d += `A${fmt(radii[i])} ${fmt(radii[i])} 0 0 ${sweep} ${fmt(exit[i][0])} ${fmt(exit[i][1])}`;
            }
            if (i < n - 1) {
                const nextEntry = entry[i + 1];
                const cur = exit[i];
                if (Math.hypot(nextEntry[0] - cur[0], nextEntry[1] - cur[1]) > 1e-6) {
                    d += `L${fmt(nextEntry[0])} ${fmt(nextEntry[1])}`;
                }
            }
        }
        d += 'Z';
        parts.push(d);
    }
    return parts.join(' ');
}

// D2: place the missing stops of a route added to the current canvas.
// routeStops is the route's ordered canonical stop ids. placedPositions holds
// the canvas positions of stops already on the canvas (stop id -> { x, y }).
// mapPositions holds the route stops in the canvas map projection, used for
// route distance shares, bearings and the stop's own map position.
//
// Rules (Phase 3 refinement.md, item 10):
//  - a stop already placed keeps its position and gets no new marker;
//  - a missing stop whose immediate route neighbours are both placed sits on
//    the straight link by route distance share;
//  - a missing stop whose nearest placed neighbours are not adjacent on the
//    route uses its own map position;
//  - a missing stop beyond an end starts at the nearest placed stop and follows
//    the route's own bearing from the map geometry;
//  - every new position snaps to the 45°/90° grid from its reference stop.
function finitePoint(p) {
    return !!p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y));
}

function round2(v) {
    return Math.round(v * 100) / 100;
}

function snapToOctiRay(anchor, point) {
    const dx = Number(point.x) - Number(anchor.x);
    const dy = Number(point.y) - Number(anchor.y);
    const len = Math.hypot(dx, dy);
    if (!Number.isFinite(len) || len < 1e-9) {
        return { x: round2(anchor.x), y: round2(anchor.y) };
    }
    const unit = octiUnit(octiIndex(dx, dy));
    return {
        x: round2(Number(anchor.x) + unit.x * len),
        y: round2(Number(anchor.y) + unit.y * len),
    };
}

export function autoPlaceRouteStops({ routeStops, placedPositions, mapPositions } = {}) {
    const ids = [];
    for (const entry of Array.isArray(routeStops) ? routeStops : []) {
        const id = entry && typeof entry === 'object'
            ? String(entry.id == null ? '' : entry.id)
            : String(entry == null ? '' : entry);
        if (id) ids.push(id);
    }
    const known = {};
    for (const [id, p] of Object.entries(placedPositions || {})) {
        if (id && finitePoint(p)) known[id] = { x: Number(p.x), y: Number(p.y) };
    }
    const map = {};
    for (const [id, p] of Object.entries(mapPositions || {})) {
        if (id && finitePoint(p)) map[id] = { x: Number(p.x), y: Number(p.y) };
    }
    const cumulative = [0];
    for (let i = 1; i < ids.length; i++) {
        const a = map[ids[i - 1]];
        const b = map[ids[i]];
        const step = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
        cumulative.push(cumulative[i - 1] + step);
    }

    const placed = {};
    const how = {};
    const skipped = [];
    for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        if (known[id] || placed[id]) continue;
        let prev = i - 1;
        while (prev >= 0 && !known[ids[prev]]) prev -= 1;
        let next = i + 1;
        while (next < ids.length && !known[ids[next]]) next += 1;
        const ownMap = map[id] || null;
        let point = null;
        let kind = '';
        if (prev >= 0 && next < ids.length) {
            const a = known[ids[prev]];
            if (prev === i - 1 && next === i + 1) {
                const b = known[ids[next]];
                const total = cumulative[next] - cumulative[prev];
                let share = total > 1e-9
                    ? (cumulative[i] - cumulative[prev]) / total
                    : (i - prev) / (next - prev);
                share = Math.max(0, Math.min(1, share));
                const raw = { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
                point = snapToOctiRay(a, raw);
                kind = 'link';
            } else if (ownMap) {
                point = snapToOctiRay(a, ownMap);
                kind = 'map';
            } else {
                skipped.push(id);
                continue;
            }
        } else if (prev >= 0 || next < ids.length) {
            const refId = prev >= 0 ? ids[prev] : ids[next];
            const anchor = known[refId];
            if (ownMap && map[refId]) {
                const raw = {
                    x: anchor.x + (ownMap.x - map[refId].x),
                    y: anchor.y + (ownMap.y - map[refId].y),
                };
                point = snapToOctiRay(anchor, raw);
                kind = 'end';
            } else if (ownMap) {
                point = snapToOctiRay(anchor, ownMap);
                kind = 'end';
            } else {
                skipped.push(id);
                continue;
            }
        } else if (ownMap) {
            point = { x: round2(ownMap.x), y: round2(ownMap.y) };
            kind = 'map';
        } else {
            skipped.push(id);
            continue;
        }
        placed[id] = point;
        how[id] = kind;
    }
    return { placed, how, skipped, known: Object.keys(known) };
}
