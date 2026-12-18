// routeOrder.js — local route order for chains of Metro segments.
//
// A chain is a path of edges with two or more routes between two border
// capsules. Its order only sorts lines on the chain's edges; every other edge
// keeps the base order. Pure helpers so the browser and dev checks share one rule.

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

// Apply a base order to all edges, then override the listed chain edges with
// their local orders. Returns a new GeoJSON; the input is not modified.
export function applyRouteOrderToGeojson(geojson, baseOrder = [], chainOrders = {}, options = {}) {
    if (!geojson || !Array.isArray(geojson.features)) return geojson;
    const base = Array.isArray(baseOrder) ? baseOrder.map(String) : [];
    const activeChainKey = options && options.activeChainKey != null ? String(options.activeChainKey) : null;
    const edgeOrders = new Map();
    if (chainOrders && typeof chainOrders === 'object') {
        for (const [chainKey, entry] of Object.entries(chainOrders)) {
            if (!entry || !Array.isArray(entry.edgeIds) || !Array.isArray(entry.order)) continue;
            const order = entry.order.map(String);
            const active = activeChainKey !== null && String(chainKey) === activeChainKey;
            for (const edgeId of entry.edgeIds) {
                const id = String(edgeId);
                const prev = edgeOrders.get(id);
                if (!prev || active || !prev.active) edgeOrders.set(id, { order, active });
            }
        }
    }
    if (!base.length && !edgeOrders.size) return geojson;

    const sortLines = (lines, order) => {
        const index = new Map(order.map((id, i) => [id, i]));
        return lines
            .map((line, i) => ({ line, i }))
            .sort((a, b) => {
                const ai = index.has(String(a.line.id)) ? index.get(String(a.line.id)) : Infinity;
                const bi = index.has(String(b.line.id)) ? index.get(String(b.line.id)) : Infinity;
                if (ai !== bi) return ai - bi;
                return a.i - b.i;
            })
            .map((x) => x.line);
    };

    let changed = false;
    const features = geojson.features.map((f) => {
        if (!f || !f.properties || !Array.isArray(f.properties.lines) || f.properties.lines.length < 2) return f;
        const edgeId = edgeIdOf(f);
        const chainOrder = edgeOrders.get(edgeId) || null;
        const order = chainOrder ? chainOrder.order : base;
        if (!order.length) return f;
        const lines = sortLines(f.properties.lines, order);
        changed = true;
        const properties = { ...f.properties, lines };
        // Only chain edges carry a lane order. The renderer uses it to move
        // route lanes and capsule markers, not just paint stacking.
        if (chainOrder) {
            properties.laneOrder = [...order];
            if (chainOrder.active) properties.laneOrderActive = true;
        }
        return {
            ...f,
            properties,
        };
    });
    if (!changed) return geojson;
    return { ...geojson, features };
}
