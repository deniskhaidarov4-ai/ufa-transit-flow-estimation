// schemeGeometry.js — editor-only geometry waypoints and spur removal.
//
// Backend Metro edges can have intermediate vertices (bends, curves or short
// spurs). In the Editor every intermediate vertex becomes a blue waypoint
// handle, shared by all routes on that edge. New handles can be inserted on a
// segment by clicking it. These edits live only in the scheme's editor state;
// the workspace and the stored Metro GeoJSON are never changed.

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
        if (!from || !to || from === to) continue;
        const baseId = edgeIdOf(f);
        const coords = Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates.filter(isCoord).map(copyCoord) : [];
        if (coords.length < 2) continue;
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
