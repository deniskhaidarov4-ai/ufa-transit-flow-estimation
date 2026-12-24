// routeOrder.js — marker order stored on Metro stop nodes.
//
// A chain is a path of edges with two or more routes between two border
// capsules. Reordering a chain writes the marker order to every stop node on
// that path. Edges store no order: each route line attaches to the port of its
// own route marker at both ends. Pure helpers so the browser and checks share one rule.

function pointId(feature) {
    const p = (feature && feature.properties) || {};
    return String(p.station_id || p.id || '');
}

function edgeIdOf(edge) {
    const p = (edge && edge.properties) || {};
    if (p.id) return String(p.id);
    const from = String(p.from || '');
    const to = String(p.to || '');
    return `seg_${from}__${to}`;
}

function addToMapSet(map, key, value) {
    if (!key || !value) return;
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    set.add(value);
}

// Index the Metro GeoJSON into points, edges, adjacency and border capsules.
// A point is a capsule under the same rule the renderer uses: a terminal stop
// or a topological node where routes have different neighbours.
export function buildChainGraph(geojson) {
    const nodes = new Map();
    const edges = new Map();
    const adjacency = new Map();
    const features = (geojson && Array.isArray(geojson.features)) ? geojson.features : [];

    for (const f of features) {
        if (!f || !f.geometry || f.geometry.type !== 'Point') continue;
        const p = f.properties || {};
        if (p.waypoint) continue;
        const id = pointId(f);
        if (!id) continue;
        nodes.set(id, {
            id,
            label: p.station_label || p.label || id,
            raw: p,
        });
    }
    for (const f of features) {
        if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
        const p = f.properties || {};
        const from = String(p.from || '');
        const to = String(p.to || '');
        if (!from || !to || from === to) continue;
        const id = edgeIdOf(f);
        const lines = (Array.isArray(p.lines) ? p.lines : [])
            .filter((l) => l && l.id !== undefined && l.id !== null && l.id !== '')
            .map((l) => ({ ...l, id: String(l.id) }));
        edges.set(id, { id, from, to, lines, raw: f });
        if (!nodes.has(from)) nodes.set(from, { id: from, label: from, raw: {} });
        if (!nodes.has(to)) nodes.set(to, { id: to, label: to, raw: {} });
        let af = adjacency.get(from);
        if (!af) { af = []; adjacency.set(from, af); }
        af.push(id);
        let at = adjacency.get(to);
        if (!at) { at = []; adjacency.set(to, at); }
        at.push(id);
    }

    const incident = new Map();
    const neighbours = new Map(); // stop -> Map(routeId -> Set(neighbour stop ids))
    for (const edge of edges.values()) {
        for (const line of edge.lines) {
            addToMapSet(incident, edge.from, line.id);
            addToMapSet(incident, edge.to, line.id);
            let byRoute = neighbours.get(edge.from);
            if (!byRoute) { byRoute = new Map(); neighbours.set(edge.from, byRoute); }
            addToMapSet(byRoute, line.id, edge.to);
            byRoute = neighbours.get(edge.to);
            if (!byRoute) { byRoute = new Map(); neighbours.set(edge.to, byRoute); }
            addToMapSet(byRoute, line.id, edge.from);
        }
    }

    const capsuleSet = new Set();
    for (const [id, node] of nodes) {
        const raw = node.raw || {};
        const declared = Array.isArray(raw.routeIds) ? raw.routeIds.map(String).filter(Boolean) : [];
        const routes = [...new Set(declared.length ? declared : [...(incident.get(id) || [])])];
        if (!routes.length) continue;
        let isEnd = false;
        if (raw.endByRoute && typeof raw.endByRoute === 'object' && Object.keys(raw.endByRoute).length) {
            isEnd = routes.some((rid) => !!raw.endByRoute[rid]);
        } else {
            isEnd = !!(raw.isEnd || raw.terminal);
        }
        const byRoute = neighbours.get(id);
        let isTopo = false;
        if (routes.length >= 2 && byRoute) {
            const sig = (rid) => {
                const set = byRoute.get(rid);
                return set ? [...set].sort().join('|') : '';
            };
            const first = sig(routes[0]);
            isTopo = routes.some((rid) => sig(rid) !== first);
        }
        if (isEnd || isTopo) capsuleSet.add(id);
    }

    const parallelEdgeIds = [];
    const incidentParallel = new Set();
    for (const edge of edges.values()) {
        if (edge.lines.length >= 2) {
            parallelEdgeIds.push(edge.id);
            incidentParallel.add(edge.from);
            incidentParallel.add(edge.to);
        }
    }
    const capsuleIds = [...capsuleSet].filter((id) => incidentParallel.has(id));

    return { nodes, edges, adjacency, capsuleIds, parallelEdgeIds };
}

// Shortest path between two stops, using only multi-route edges. Returns the
// path with its border ids, node ids and edge ids, or null when disconnected.
export function findChainPath(graph, startId, endId, { parallelOnly = true } = {}) {
    if (!graph || !startId || !endId || startId === endId) return null;
    const start = String(startId);
    const end = String(endId);
    if (!graph.edges || !graph.adjacency.has(start) || !graph.adjacency.has(end)) return null;
    const queue = [start];
    const seen = new Set([start]);
    const prev = new Map();
    while (queue.length) {
        const node = queue.shift();
        if (node === end) break;
        for (const edgeId of graph.adjacency.get(node) || []) {
            const edge = graph.edges.get(edgeId);
            if (!edge) continue;
            if (parallelOnly && edge.lines.length < 2) continue;
            const next = edge.from === node ? edge.to : edge.from;
            if (seen.has(next)) continue;
            seen.add(next);
            prev.set(next, { node, edgeId });
            queue.push(next);
        }
    }
    if (!seen.has(end)) return null;
    const nodeIds = [end];
    const edgeIds = [];
    let cur = end;
    while (cur !== start) {
        const step = prev.get(cur);
        if (!step) return null;
        edgeIds.push(step.edgeId);
        nodeIds.push(step.node);
        cur = step.node;
    }
    edgeIds.reverse();
    nodeIds.reverse();
    return { startId: start, endId: end, nodeIds, edgeIds };
}

function nearestCapsule(graph, fromId, avoidId = null) {
    if (!graph || !fromId) return null;
    const capsuleSet = new Set(graph.capsuleIds || []);
    const queue = [fromId];
    const seen = new Set([fromId]);
    while (queue.length) {
        const node = queue.shift();
        if (capsuleSet.has(node) && node !== avoidId) return node;
        for (const edgeId of graph.adjacency.get(node) || []) {
            const edge = graph.edges.get(edgeId);
            if (!edge || edge.lines.length < 2) continue;
            const next = edge.from === node ? edge.to : edge.from;
            if (seen.has(next)) continue;
            seen.add(next);
            queue.push(next);
        }
    }
    return null;
}

// Pick a useful default chain: the first parallel corridor bounded by capsules.
export function defaultChainBorders(graph) {
    if (!graph || !graph.parallelEdgeIds || !graph.parallelEdgeIds.length) return null;
    if (!graph.capsuleIds || !graph.capsuleIds.length) return null;
    for (const edgeId of graph.parallelEdgeIds) {
        const edge = graph.edges.get(edgeId);
        if (!edge) continue;
        const start = nearestCapsule(graph, edge.from);
        const end = start ? nearestCapsule(graph, edge.to, start) : null;
        if (!start || !end) continue;
        if (findChainPath(graph, start, end)) return { start, end };
        const swapped = nearestCapsule(graph, edge.from, end);
        const other = swapped ? nearestCapsule(graph, edge.to) : null;
        if (swapped && other && swapped !== other && findChainPath(graph, swapped, other)) {
            return { start: swapped, end: other };
        }
    }
    for (let i = 0; i < graph.capsuleIds.length; i++) {
        for (let j = i + 1; j < graph.capsuleIds.length; j++) {
            if (findChainPath(graph, graph.capsuleIds[i], graph.capsuleIds[j])) {
                return { start: graph.capsuleIds[i], end: graph.capsuleIds[j] };
            }
        }
    }
    return null;
}

// Stable key for a chain. Reversing the borders gives the same key.
export function chainKeyOf(startId, endId, edgeIds) {
    const ends = [String(startId || ''), String(endId || '')].sort();
    const edges = (edgeIds || []).map(String).sort();
    return `${ends[0]}~${ends[1]}|${edges.join(',')}`;
}

// Routes present on the chain, ordered by the base order first.
export function chainRoutes(graph, edgeIds, baseOrder = []) {
    const seen = [];
    const set = new Set();
    for (const edgeId of edgeIds || []) {
        const edge = graph && graph.edges.get(edgeId);
        if (!edge) continue;
        for (const line of edge.lines) {
            if (set.has(line.id)) continue;
            set.add(line.id);
            seen.push(line.id);
        }
    }
    const base = Array.isArray(baseOrder) ? baseOrder.map(String) : [];
    const index = new Map(base.map((id, i) => [id, i]));
    const seenIndex = new Map(seen.map((id, i) => [id, i]));
    return seen.sort((a, b) => {
        const ai = index.has(a) ? index.get(a) : Infinity;
        const bi = index.has(b) ? index.get(b) : Infinity;
        if (ai !== bi) return ai - bi;
        return seenIndex.get(a) - seenIndex.get(b);
    });
}

// Routes present at one stop node, in a stable order for base ordering.
export function nodeRouteIds(graph, nodeId) {
    const id = String(nodeId || '');
    const node = graph && graph.nodes ? graph.nodes.get(id) : null;
    const raw = (node && node.raw) || {};
    const routes = [];
    const seen = new Set();
    const add = (rid) => {
        const key = String(rid == null ? '' : rid);
        if (!key || seen.has(key)) return;
        seen.add(key);
        routes.push(key);
    };
    if (Array.isArray(raw.routeIds)) raw.routeIds.forEach(add);
    for (const edgeId of (graph && graph.adjacency && graph.adjacency.get(id)) || []) {
        const edge = graph.edges.get(edgeId);
        if (!edge) continue;
        for (const line of edge.lines) add(line.id);
    }
    return routes;
}

// Default marker order for a node: the base route order first, then any other
// route that serves the node in its original order.
export function nodeBaseOrder(graph, nodeId, baseOrder = []) {
    const routes = nodeRouteIds(graph, nodeId);
    const base = Array.isArray(baseOrder) ? baseOrder.map(String) : [];
    const out = [];
    const seen = new Set();
    for (const rid of base) {
        if (routes.includes(rid) && !seen.has(rid)) { seen.add(rid); out.push(rid); }
    }
    for (const rid of routes) {
        if (!seen.has(rid)) { seen.add(rid); out.push(rid); }
    }
    return out;
}

// Reorder a node's marker order. The desired routes take the slots they
// already occupy in the base order, so routes that branch off stay in place.
export function mergeNodeOrder(baseOrder, desired) {
    const base = Array.isArray(baseOrder) ? baseOrder.map(String) : [];
    const want = [];
    const seen = new Set();
    for (const rid of Array.isArray(desired) ? desired : []) {
        const key = String(rid == null ? '' : rid);
        if (!base.includes(key) || seen.has(key)) continue;
        seen.add(key);
        want.push(key);
    }
    if (!want.length) return base.slice();
    const slots = [];
    base.forEach((rid, i) => { if (want.includes(rid)) slots.push(i); });
    const out = base.slice();
    slots.forEach((slot, i) => { out[slot] = want[i]; });
    return out;
}

// Convert the legacy per-chain orders (schemeChainOrders.v1) into per-node
// marker orders. Every stop on a chain path takes the chain's route order,
// merged into its own base order so branch routes keep their slots.
export function migrateChainOrdersToNodeOrders(chains, graph, baseOrder = []) {
    const orders = {};
    if (!graph || !chains || typeof chains !== 'object' || Array.isArray(chains)) return orders;
    for (const entry of Object.values(chains)) {
        if (!entry || !Array.isArray(entry.edgeIds) || !Array.isArray(entry.order)) continue;
        const order = entry.order.map(String).filter(Boolean);
        if (order.length < 2) continue;
        const nodeIds = new Set();
        if (entry.start) nodeIds.add(String(entry.start));
        if (entry.end) nodeIds.add(String(entry.end));
        for (const edgeId of entry.edgeIds) {
            const edge = graph.edges && graph.edges.get(String(edgeId));
            if (!edge) continue;
            nodeIds.add(edge.from);
            nodeIds.add(edge.to);
        }
        for (const nodeId of nodeIds) {
            if (!graph.nodes || !graph.nodes.has(nodeId)) continue;
            const base = nodeBaseOrder(graph, nodeId, baseOrder);
            const merged = mergeNodeOrder(base, order);
            if (merged.length >= 2) orders[nodeId] = merged;
        }
    }
    return orders;
}

// Store the marker render order on each stop node. Edges carry no order:
// every route line attaches to the port of its own route marker at both ends.
// Returns a new GeoJSON; the input is not modified.
export function applyNodeOrdersToGeojson(geojson, baseOrder = [], nodeOrders = {}) {
    if (!geojson || !Array.isArray(geojson.features)) return geojson;
    const base = Array.isArray(baseOrder) ? baseOrder.map(String) : [];
    const orders = nodeOrders && typeof nodeOrders === 'object' && !Array.isArray(nodeOrders) ? nodeOrders : {};
    if (!base.length && !Object.keys(orders).length) return geojson;
    const graph = buildChainGraph(geojson);
    let changed = false;
    const features = geojson.features.map((f) => {
        if (!f || !f.geometry || f.geometry.type !== 'Point' || !f.properties) return f;
        const p = f.properties;
        if (p.waypoint) return f;
        const id = pointId(f);
        if (!id) return f;
        const ordered = mergeNodeOrder(nodeBaseOrder(graph, id, base), orders[id]);
        if (!ordered.length) return f;
        const prev = Array.isArray(p.markerOrder) ? p.markerOrder.map(String) : null;
        if (prev && prev.length === ordered.length && prev.every((rid, i) => rid === ordered[i])) return f;
        changed = true;
        return { ...f, properties: { ...p, markerOrder: ordered } };
    });
    if (!changed) return geojson;
    return { ...geojson, features };
}

// Fixed slot grid for a capsule: `count` columns (one column per route
// marker) and `rowsWanted` rows. Slot indices are row-major, so row 0 keeps
// the one-row positions and extra rows add empty cells below it. Markers keep
// their own slots; reorder mode moves them between these cells. Returns
// positions in marker-pitch units.
export function capsuleMarkerGrid(count, rowsWanted = 1) {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    const wanted = Math.max(1, Math.min(8, Math.floor(Number(rowsWanted) || 1)));
    if (!n) return { rows: 0, cols: 0, capacity: 0, rowCounts: [], positions: [], rowDefs: [] };
    const cols = n;
    const rowCount = wanted;
    const positions = [];
    const rowDefs = [];
    for (let ri = 0; ri < rowCount; ri++) {
        rowDefs.push({
            row: ri, len: cols, left: -(cols - 1) / 2, right: (cols - 1) / 2, centerY: ri,
        });
        for (let col = 0; col < cols; col++) {
            positions.push({ x: col - (cols - 1) / 2, y: ri, row: ri, col, rowLength: cols });
        }
    }
    return {
        rows: rowCount, cols, capacity: rowCount * cols,
        rowCounts: Array.from({ length: rowCount }, () => cols),
        positions, rowDefs,
    };
}

// One capsule body must stay in one piece even when marker cells are sparse.
// Take the occupied grid cells and add empty bridge cells until all occupied
// cells belong to one 4-connected component. Bridge cells carry no marker, so
// they show as white spots inside the capsule. Shortest bridges win; ties go
// to the bridge nearest the marker centre of mass, which keeps an H-like grid
// joined through its middle row.
export function capsuleConnectedCells(cells = []) {
    const keyOf = (row, col) => `${row},${col}`;
    const byKey = new Map();
    for (const cell of Array.isArray(cells) ? cells : []) {
        const row = Math.round(Number(cell && cell.row));
        const col = Math.round(Number(cell && cell.col));
        if (!Number.isFinite(row) || !Number.isFinite(col) || row < 0 || col < 0) continue;
        byKey.set(keyOf(row, col), { row, col });
    }
    if (byKey.size <= 1) {
        return [...byKey.values()].sort((a, b) => a.row - b.row || a.col - b.col);
    }
    const centerOf = () => {
        const list = [...byKey.values()];
        return {
            row: list.reduce((sum, cell) => sum + cell.row, 0) / list.length,
            col: list.reduce((sum, cell) => sum + cell.col, 0) / list.length,
        };
    };
    const components = () => {
        const seen = new Set();
        const out = [];
        for (const start of [...byKey.keys()].sort()) {
            if (seen.has(start)) continue;
            const comp = [];
            const stack = [start];
            seen.add(start);
            while (stack.length) {
                const cur = stack.pop();
                comp.push(cur);
                const cell = byKey.get(cur);
                for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                    const nextKey = keyOf(cell.row + dr, cell.col + dc);
                    if (byKey.has(nextKey) && !seen.has(nextKey)) {
                        seen.add(nextKey);
                        stack.push(nextKey);
                    }
                }
            }
            out.push(comp.sort());
        }
        return out;
    };
    const pathBetween = (a, b, horizontalFirst) => {
        const out = [];
        const stepCol = b.col === a.col ? 0 : (b.col > a.col ? 1 : -1);
        const stepRow = b.row === a.row ? 0 : (b.row > a.row ? 1 : -1);
        let row = a.row;
        let col = a.col;
        if (horizontalFirst) {
            while (col !== b.col) { col += stepCol; out.push({ row, col }); }
            while (row !== b.row) { row += stepRow; out.push({ row, col }); }
        } else {
            while (row !== b.row) { row += stepRow; out.push({ row, col }); }
            while (col !== b.col) { col += stepCol; out.push({ row, col }); }
        }
        return out;
    };
    let comps = components();
    let guard = 0;
    while (comps.length > 1 && guard++ < 10000) {
        const center = centerOf();
        let best = null;
        for (let ci = 0; ci < comps.length; ci++) {
            for (let cj = ci + 1; cj < comps.length; cj++) {
                for (const ak of comps[ci]) {
                    for (const bk of comps[cj]) {
                        const a = byKey.get(ak);
                        const b = byKey.get(bk);
                        const distance = Math.abs(a.row - b.row) + Math.abs(a.col - b.col);
                        for (const horizontalFirst of [true, false]) {
                            const path = pathBetween(a, b, horizontalFirst);
                            let nearest = Infinity;
                            for (const cell of path.length ? path : [a]) {
                                const d = Math.hypot(cell.row - center.row, cell.col - center.col);
                                if (d < nearest) nearest = d;
                            }
                            const score = [distance, nearest, path.length, a.row, a.col, b.row, b.col, horizontalFirst ? 0 : 1];
                            let better = !best;
                            if (!better) {
                                for (let i = 0; i < score.length; i++) {
                                    if (Math.abs(score[i] - best.score[i]) < 1e-9) continue;
                                    better = score[i] < best.score[i];
                                    break;
                                }
                            }
                            if (better) best = { path, score };
                        }
                    }
                }
            }
        }
        if (!best) break;
        let added = false;
        for (const cell of best.path) {
            const key = keyOf(cell.row, cell.col);
            if (!byKey.has(key)) {
                byKey.set(key, cell);
                added = true;
            }
        }
        if (!added) break;
        comps = components();
    }
    return [...byKey.values()].sort((a, b) => a.row - b.row || a.col - b.col);
}
