// metroGrid.new.js — octilinear metro placement.
//
// The method follows the published approaches for schematic transit maps:
//   * Bast et al. 2020 (octilinear grid graphs): stops sit on one integer
//     grid, every drawn leg is a multiple of 45°, and the drawing is polished
//     by local search.
//   * Stott & Rodgers (hill climbing): a weighted cost of edge length,
//     angular resolution, straightness, four-gonality, crossings and node
//     overlap, reduced by moving one node at a time.
//   * Nöllenburg & Wolff: an edge keeps the real direction, or the octilinear
//     direction next to it, and the order of the edges around a node is kept.
//
// This build prefers RIGHT angles. A leg is drawn cardinally unless the real
// bearing is (almost exactly) 45°, so diagonals appear only where the street
// really runs so. The route walks are placed along their real direction, at
// least one cell apart, so a leg is straight by construction: the grid does
// not invent turns or loops.
//
//   1. Real geography (metres, east/north) gives every stop a starting cell
//      and the dominant chain of segments sets the grid axis.
//   2. The main line is laid straight; its neighbours are placed one by one
//      (breadth first) in the direction the real street runs. A stop that
//      would land on a taken cell steps further along the same direction.
//   3. A short, conservative local search moves one stop at a time to a
//      better neighbouring cell. It lowers bearing error, length error, an L
//      corner between two stops, a bend the route does not make, a 45° angle
//      between incident edges, edge crossings and drift from the real spot.
//   4. Routes are drawn after placement: straight legs, and one corner cell
//      only where a leg could not be aligned. A 45° leg only when both L
//      corners are taken and the diagonal is clear.
//
// A merged stop key (a de-looped pair, or one Place) is one node; the caller's
// key already says so. The module is pure: geometry arrives through
// options.geoOfKey(key).

export const METRO_CELL_PX = 44;
const MIN_CELL_M = 40;
const MAX_STEPS = 8;

// Cost weights, roughly one "ugly" unit each.
const W_LCORNER = 220;  // a leg that needs an L corner between two stops
const W_LEN = 6;        // one grid cell of length error
const W_TURN = 22;      // 45° of mismatch between drawn and real turn
const W_ACUTE = 22;     // a 45° angle at a stop that is 90° in reality
const W_CROSS = 320;    // two drawn legs crossing
const W_CLEAR = 140;    // a stop sitting on another route's leg
const W_DRIFT = 4;      // one cell away from the real position

function angularDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return d;
}
function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function keyOfEdge(a, b) {
    return String(a) < String(b) ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}
// The screen direction a real line is drawn in. Exactly diagonal (within 5°)
// stays diagonal; everything else takes the nearest cardinal, so a 28° or 40°
// street is drawn flat.

export function layoutMetroGrid(descriptors, ctx, options = {}) {
    const geoOfKey = typeof options.geoOfKey === 'function'
        ? options.geoOfKey
        : (k) => {
            const s = (ctx && ctx.stopsById && ctx.stopsById[k]) || null;
            return s && s.lat != null && s.lon != null ? { lat: s.lat, lon: s.lon } : null;
        };
    // Canonical order, so the drawing never depends on the route list order.
    const descs = (descriptors || [])
        .filter((d) => Array.isArray(d.keys) && d.keys.length >= 1)
        .slice()
        .sort((a, b) => {
            const ka = String(a.entry && a.entry.key), kb = String(b.entry && b.entry.key);
            return ka < kb ? -1 : ka > kb ? 1 : String(a.keys.join('|')).localeCompare(String(b.keys.join('|')));
        });
    if (!descs.length) return { branches: [] };

    // ---- 1. Nodes and their real position in metres -----------------------
    const keys = [];
    const seen = new Set();
    for (const d of descs) for (const k of d.keys) if (!seen.has(k)) { seen.add(k); keys.push(k); }
    const geo = new Map();
    for (const k of keys) {
        const ll = geoOfKey(k);
        if (ll && ll.lat != null && ll.lon != null) geo.set(k, ll);
    }
    if (!geo.size) return { branches: [] };
    let lat0 = 0, lon0 = 0;
    for (const ll of geo.values()) { lat0 += ll.lat; lon0 += ll.lon; }
    lat0 /= geo.size; lon0 /= geo.size;
    const cosLat = Math.cos(lat0 * Math.PI / 180);
    const meters = new Map();
    for (const [k, ll] of geo.entries()) {
        meters.set(k, { x: (ll.lon - lon0) * cosLat * 111320, y: -(ll.lat - lat0) * 111320 });
    }

    // ---- 2. Edges, their routes and real bearing --------------------------
    const edges = new Map();
    const edgeOf = (a, b) => {
        const ek = keyOfEdge(a, b);
        let rec = edges.get(ek);
        if (!rec) {
            const pa = meters.get(a), pb = meters.get(b);
            rec = { key: ek, a, b, routes: new Set(), km: 0, bearing: null };
            if (pa && pb) {
                rec.km = Math.hypot(pb.x - pa.x, pb.y - pa.y) / 1000;
                rec.bearing = Math.atan2(pb.y - pa.y, pb.x - pa.x);
            }
            edges.set(ek, rec);
        }
        return rec;
    };
    const adj = new Map();
    const addAdj = (a, b) => {
        if (!adj.has(a)) adj.set(a, new Set());
        if (!adj.has(b)) adj.set(b, new Set());
        adj.get(a).add(b); adj.get(b).add(a);
    };
    for (const d of descs) {
        for (let i = 1; i < d.keys.length; i++) {
            const a = d.keys[i - 1], b = d.keys[i];
            if (!a || !b || a === b) continue;
            edgeOf(a, b).routes.add(d.entry.key);
            addAdj(a, b);
        }
    }
    // A route's consecutive stops at a node, for the turn cost. The turn is
    // priced at every stop it touches: moving any of the three changes it.
    const turnsAt = new Map();
    for (const d of descs) {
        for (let i = 1; i < d.keys.length - 1; i++) {
            const a = d.keys[i - 1], b = d.keys[i], c = d.keys[i + 1];
            if (!a || !b || !c || a === b || b === c) continue;
            const e1 = edges.get(keyOfEdge(a, b)), e2 = edges.get(keyOfEdge(b, c));
            if (!e1 || !e2 || e1.bearing == null || e2.bearing == null) continue;
            const cls = turnMap.get(tripleKey(a, b, c));
            const t = { a, b, c, isTurn: !!(cls && cls.isTurn) };
            for (const k of new Set([a, b, c])) {
                if (!turnsAt.has(k)) turnsAt.set(k, []);
                turnsAt.get(k).push(t);
            }
        }
    }

// A real turn is drawn as a 90° turn iff it is within TURN_TOL of π/2.
const TURN_TOL = Math.PI / 6;   // 30°
const tripleKey = (a, b, c) => `${a}\u0001${b}\u0001${c}`;
const turnMap = new Map();
for (const d of descs) {
    for (let i = 1; i < d.keys.length - 1; i++) {
        const a = d.keys[i - 1], b = d.keys[i], c = d.keys[i + 1];
        if (!a || !b || !c || a === b || b === c) continue;
        const e1 = edges.get(keyOfEdge(a, b));
        const e2 = edges.get(keyOfEdge(b, c));
        if (!e1 || !e2 || e1.bearing == null || e2.bearing == null) continue;
        const turn = angularDiff(e2.bearing, e1.bearing);
        const isTurn = Math.abs(Math.abs(turn) - Math.PI / 2) < TURN_TOL;
        const k = tripleKey(a, b, c);
        const prev = turnMap.get(k);
        if (!prev) turnMap.set(k, { isTurn, weight: 1, signedTurn: turn });
        else {
            prev.weight += 1;
            if (prev.weight === 2 && prev.isTurn !== isTurn) prev.isTurn = isTurn;
        }
    }
}

    // ---- 3. The dominant chain sets the grid axis -------------------------
    // The chain (consecutive segments of one route within 45° of its mean)
    // with the most routes, then the most stops, then the most length, is the
    // scheme's main line. It is laid flat on the sheet.
    const chains = [];
    for (const d of descs) {
        let chain = [], acc = { x: 0, y: 0 }, runKeys = [];
        const flush = () => {
            if (chain.length) {
                chains.push({
                    edges: chain.slice(), mean: Math.atan2(acc.y, acc.x), runKeys,
                    first: chain[0].key, last: chain[chain.length - 1].key,
                });
            }
            chain = []; acc = { x: 0, y: 0 }; runKeys = [];
        };
        for (let i = 1; i < d.keys.length; i++) {
            const a = d.keys[i - 1], b = d.keys[i];
            if (!a || !b || a === b) { flush(); continue; }
            const rec = edges.get(keyOfEdge(a, b));
            if (!rec || rec.bearing == null) { flush(); continue; }
            if (chain.length && Math.abs(angularDiff(rec.bearing, Math.atan2(acc.y, acc.x))) > Math.PI / 4) flush();
            if (!chain.length) runKeys = [a];
            runKeys.push(b);
            chain.push(rec);
            acc.x += Math.cos(rec.bearing) * Math.max(0.1, rec.km);
            acc.y += Math.sin(rec.bearing) * Math.max(0.1, rec.km);
        }
        flush();
    }
    const scoreChain = (c) => {
        let shared = 0, km = 0;
        for (const rec of c.edges) { shared += rec.routes.size; km += rec.km; }
        return { shared, stops: c.edges.length + 1, km };
    };
    chains.sort((x, y) => {
        const sx = scoreChain(x), sy = scoreChain(y);
        return sy.shared - sx.shared || sy.stops - sx.stops || sy.km - sx.km
            || String(x.first).localeCompare(String(y.first)) || String(x.last).localeCompare(String(y.last));
    });
    const mainChain = chains[0] || null;
    const horizontal = mainChain
    ? Math.abs(Math.cos(mainChain.mean)) >= Math.abs(Math.sin(mainChain.mean))
    : true;
    const alongOf = (m) => (horizontal ? m.x : m.y);
    const acrossOf = (m) => (horizontal ? m.y : m.x);

    // ---- 4. One cell, and the real home cell of every stop ----------------
    const hops = [];
    for (const rec of edges.values()) if (rec.km > 0) hops.push(rec.km * 1000);
    const alongVals = [...meters.values()].map(alongOf);
    const acrossVals = [...meters.values()].map(acrossOf);
    const alongSpan = Math.max(...alongVals) - Math.min(...alongVals);
    const acrossSpan = Math.max(...acrossVals) - Math.min(...acrossVals);
    const cellM = Math.max(MIN_CELL_M, median(hops) || MIN_CELL_M, alongSpan / 60, acrossSpan / 35);
    const cellKey = (c, r) => `${c},${r}`;
    const grid = new Map();          // key -> {col, row}: col = along, row = across
    const home = new Map();
    for (const k of keys) {
        const m = meters.get(k);
        if (!m) continue;
        grid.set(k, { col: Math.round(alongOf(m) / cellM), row: Math.round(acrossOf(m) / cellM) });
        home.set(k, { ...grid.get(k) });
    }
    // Screen cells are the sheet's x and y; col/row are the axis frame.
    const cellXY = (g) => (horizontal ? { x: g.col, y: g.row } : { x: g.row, y: g.col });
    const setXY = (g, sx, sy) => { if (horizontal) { g.col = sx; g.row = sy; } else { g.row = sx; g.col = sy; } };
    const occupied = new Map();
    const place = (k, sx, sy) => {
        const g = grid.get(k);
        if (!g) return false;
        const was = occupied.get(cellKey(g.col, g.row));
        if (was === k) occupied.delete(cellKey(g.col, g.row));
        setXY(g, sx, sy);
        occupied.set(cellKey(g.col, g.row), k);
        return true;
    };
    const freeAt = (sx, sy, self) => {
        const other = occupied.get(cellKey(horizontal ? sx : sy, horizontal ? sy : sx));
        if (!other) return true;
        return !!(self && self.has(other));
    };

    // ---- 5. Lay the main line, then walk the network out ------------------
    // The main line is straight; every other stop is placed from an already
    // placed neighbour along the direction its real street runs. One cell is
    // the step, and a taken cell pushes the stop further down the same line,
    // so a leg is always straight and never doubles back.
    const placed = new Set();
    const queue = [];
    const incomingDir = (u) => {
        for (const nb of adj.get(u) || []) {
            if (!placed.has(nb)) continue;
            const gu = grid.get(u), gn = grid.get(nb);
            if (!gu || !gn) continue;
            const dx = gu.col - gn.col, dy = gu.row - gn.row;
            if (dx || dy) {
                const len = Math.hypot(dx, dy);
                return { dx: dx / len, dy: dy / len, from: nb };
            }
        }
        return null;
    };
    const stepOfBFS = (u, v) => {
        const inc = incomingDir(u);
        if (!inc) return horizontal ? { dx: 1, dy: 0 } : { dx: 0, dy: 1 };
        const t = turnMap.get(tripleKey(inc.from, u, v));
        if (t && t.isTurn) {
            const side = t.signedTurn > 0 ? 1 : -1;
            return { dx: -inc.dy * side, dy: inc.dx * side };
        }
        return { dx: inc.dx, dy: inc.dy };
    };
    const idealSteps = (u, v) => {
        const rec = edges.get(keyOfEdge(u, v));
        const km = rec ? rec.km : 0;
        return Math.max(1, Math.min(4, Math.round((km * 1000) / cellM)));
    };
    if (mainChain) {
        const runKeys = [...new Set(mainChain.runKeys.filter((k) => grid.has(k)))];
        if (runKeys.length >= 2) {
            const realAlong = (k) => {
                const m = meters.get(k) || { x: 0, y: 0 };
                return horizontal ? m.x : m.y;;
;
            };
        const order = runKeys.slice();
        if (realAlong(order[order.length - 1]) < realAlong(order[0])) order.reverse();

        let dir = horizontal ? { dx: 1, dy: 0 } : { dx: 0, dy: 1 };
        let pos = { x: 0, y: 0 };
        place(order[0], pos.x, pos.y);
        placed.add(order[0]);
        queue.push(order[0]);

        for (let i = 1; i < order.length; i++) {
            const prev = order[i - 1], cur = order[i], next = order[i + 1];
            if (next) {
                const t = turnMap.get(tripleKey(prev, cur, next));
                if (t && t.isTurn) {
                    const side = t.signedTurn > 0 ? 1 : -1;
                    dir = { dx: -dir.dy * side, dy: dir.dx * side };
                }
            }
            const nSteps = idealSteps(prev, cur);
            let landed = false, cx = pos.x, cy = pos.y;
            for (let s = 1; s <= nSteps + 3 && !landed; s++) {
                const nx = pos.x + dir.dx * s, ny = pos.y + dir.dy * s;
                if (freeAt(nx, ny, new Set([cur]))) { cx = nx; cy = ny; landed = true; }
            }
            if (!landed) { cx = pos.x + dir.dx; cy = pos.y + dir.dy; }
            place(cur, cx, cy);
            pos = { x: cx, y: cy };
            placed.add(cur);
            queue.push(cur);
        }
    }
    const tryPlaceNeighbour = (u, v) => {
        const dir = stepOfBFS(u, v);
        const uxy = cellXY(grid.get(u));
        const own = new Set([u]);
        const step = idealSteps(u, v);
        const attempts = [];
        for (let s = step; s <= step + 3; s++) attempts.push([s, 0]);
        for (const side of [1, -1]) {
            for (let off = 1; off <= 3; off++) {
                attempts.push([step, side * off]);
                attempts.push([step + 1, side * off]);
            }
        }
        for (const [s, off] of attempts) {
            const sx = Math.round(uxy.x + dir.dx * s + (dir.dx === 0 ? off : 0) + (dir.dx !== 0 ? -dir.dy * off : 0));
            const sy = Math.round(uxy.y + dir.dy * s + (dir.dy === 0 ? off : 0) + (dir.dx !== 0 ? dir.dx * off : 0));
            if (!freeAt(sx, sy, own)) continue;
            // The cells between must be free too: a leg cannot jump a stop.
            let clear = true;
            for (let t = 1; t < s && clear; t++) {
                const mx = Math.round(uxy.x + dir.dx * t + (dir.dx !== 0 ? -dir.dy * off : 0));
                const my = Math.round(uxy.y + dir.dy * t + (dir.dx !== 0 ? dir.dx * off : 0));
                if (!freeAt(mx, my, own)) clear = false;
            }
            if (!clear) continue;
            place(v, sx, sy);
            return true;
        }
        return false;
    };
    // Corridor stops: a stop whose two neighbours are themselves connected by
    // an edge (a route skips it) and which lies between them geographically.
    // Such a stop is placed ON that corridor leg instead of taking its own
    // cell, so it does not create a detour/loop.
    const corridorParent = new Map();
    // Loop routes are those whose stop list repeats (out and back).
    const loopRouteKeys = new Set(descs.filter((d) => new Set(d.keys).size < d.keys.length).map((d) => d.entry.key));
    // End-stop keys: these are terminals, never corridor-placed (they must
    // keep their own cell and square glyph).
    const endKeysAll = new Set();
    for (const d of descs) for (const k of (d.endKeys || [])) endKeysAll.add(k);
    // Occurrence count: a one-direction stop appears once across descriptors.
    const occCount = new Map();
    for (const d of descs) for (const k of d.keys) occCount.set(k, (occCount.get(k) || 0) + 1);
    // Actual route neighbours of each stop (from its single occurrence).
    const neighborsOf = new Map();
    for (const d of descs) {
        for (let i = 0; i < d.keys.length; i++) {
            const v = d.keys[i];
            if (neighborsOf.has(v)) continue;
            neighborsOf.set(v, [i > 0 ? d.keys[i - 1] : null, i < d.keys.length - 1 ? d.keys[i + 1] : null]);
        }
    }
    // Route membership per stop.
    const routesOf = (v) => descs.filter((d) => d.keys.includes(v)).map((d) => d.entry.key);
    for (const v of keys) {
        const occ = occCount.get(v) || 0;
        if (occ < 1 || occ > 2) continue;
        if (endKeysAll.has(v)) continue;
        const nbr = neighborsOf.get(v);
        if (!nbr || !nbr[0] || !nbr[1]) continue;
        const pv = meters.get(v);
        if (!pv) continue;
        const vRoutes = new Set(routesOf(v));
        let best = null, bestScore = Infinity;
        for (const rec of edges.values()) {
            if (rec.a === v || rec.b === v) continue;
            const isLoopEdge = [...rec.routes].some((r) => loopRouteKeys.has(r));
            if (!isLoopEdge) continue;
            const ridesRoute = [...rec.routes].some((r) => vRoutes.has(r));
            const exactSkip = (rec.a === nbr[0] && rec.b === nbr[1]) || (rec.a === nbr[1] && rec.b === nbr[0]);
            // Allow snapping to a loop-route leg of the same route that this
            // stop rides, so a one-direction stop on a bidirectional street sits
            // on the corridor even when the opposite pass uses a different stop
            // variant. Unrelated routes are excluded to avoid false loops.
            if (!exactSkip && !ridesRoute) continue;
            const pu = meters.get(rec.a), pw = meters.get(rec.b);
            if (!pu || !pw) continue;
            const dx = pw.x - pu.x, dy = pw.y - pu.y;
            const len2 = dx * dx + dy * dy;
            if (len2 < 1e-6) continue;
            const t = len2 ? ((pv.x - pu.x) * dx + (pv.y - pu.y) * dy) / len2 : 0.5;
            if (t <= 0.05 || t >= 0.95) continue;
            const perp = Math.abs((pv.x - pu.x) * dy - (pv.y - pu.y) * dx) / Math.sqrt(len2);
            if (perp > cellM * 1.5) continue;
            const shared = (rec.routes.size >= 2) ? 0 : 1;
            const ridePenalty = ridesRoute ? 0 : 1e3;
            const score = shared * 1e6 + ridePenalty + Math.sqrt(len2);
            if (score < bestScore) { bestScore = score; best = { u: rec.a, w: rec.b }; }
        }
        if (best) corridorParent.set(v, best);
    }
    const placeCorridorStop = (v, u, w) => {
        const gu = grid.get(u), gw = grid.get(w);
        if (!gu || !gw) return false;
        const pu = cellXY(gu), pw = cellXY(gw);
        const pm = meters.get(v), puM = meters.get(u), pwM = meters.get(w);
        if (!pm || !puM || !pwM) return false;
        const dxm = pwM.x - puM.x, dym = pwM.y - puM.y;
        const len2m = dxm * dxm + dym * dym;
        const t = len2m ? Math.max(0.1, Math.min(0.9, ((pm.x - puM.x) * dxm + (pm.y - puM.y) * dym) / len2m)) : 0.5;
        const own = new Set([v]);
        const cands = [];
        const steps = Math.max(1, Math.round(Math.hypot(pw.x - pu.x, pw.y - pu.y)));
        for (let i = 1; i < steps; i++) {
            const f = i / steps;
            cands.push([Math.round(pu.x + f * (pw.x - pu.x)), Math.round(pu.y + f * (pw.y - pu.y))]);
        }
        const sx = pu.x + t * (pw.x - pu.x);
        const sy = pu.y + t * (pw.y - pu.y);
        cands.push([Math.round(sx), Math.round(sy)]);

        for (const [cx, cy] of cands) {
            if (!freeAt(cx, cy, own)) continue;
            place(v, cx, cy);
            return true;
        }
        return false;
    };
    // Components with no link to the main line start at their real cell, so a
    // far route keeps its place on the sheet.
    const components = [];
    {
        const seenC = new Set();
        for (const k of [...keys].sort((a, b) => String(a).localeCompare(String(b)))) {
            if (seenC.has(k) || !grid.has(k)) continue;
            const comp = [];
            const stack = [k];
            seenC.add(k);
            while (stack.length) {
                const u = stack.pop();
                comp.push(u);
                for (const v of adj.get(u) || []) if (!seenC.has(v) && grid.has(v)) { seenC.add(v); stack.push(v); }
            }
            components.push(comp);
        }
    }
    for (const comp of components) {
        if (comp.some((k) => placed.has(k))) continue;
        const seed = comp.slice().sort((a, b) => String(a).localeCompare(String(b)))[0];
        const h = cellXY(grid.get(seed));
        const homeFree = (() => {
            for (const other of occupied.values()) if (other === seed) return true;
            return !occupied.has(cellKey(horizontal ? h.x : h.y, horizontal ? h.y : h.x));
        })();
        if (homeFree) { place(seed, h.x, h.y); }
        else {
            let done = false;
            for (let ring = 1; ring <= 40 && !done; ring++) {
                for (const [dx, dy] of [[ring, 0], [-ring, 0], [0, ring], [0, -ring]]) {
                    if (!freeAt(h.x + dx, h.y + dy)) continue;
                    place(seed, h.x + dx, h.y + dy); done = true; break;
                }
            }
            if (!done) place(seed, h.x, h.y);
        }
        placed.add(seed);
        queue.push(seed);
    }
    for (let qi = 0; qi < queue.length; qi++) {
        const u = queue[qi];
        for (const v of [...(adj.get(u) || [])].sort((a, b) => String(a).localeCompare(String(b)))) {
            if (placed.has(v) || !grid.has(v)) continue;
            const cp = corridorParent.get(v);
            let corridorPlaced = false;
            if (cp && placed.has(cp.u) && placed.has(cp.w)) {
                corridorPlaced = placeCorridorStop(v, cp.u, cp.w);
            }
            if (!corridorPlaced) {
            if (!tryPlaceNeighbour(u, v)) {
                // No free cell on the line: take the nearest free one.
                const uxy = cellXY(grid.get(u));
                let done = false;
                for (let ring = 1; ring <= 60 && !done; ring++) {
                    for (const [dx, dy] of [[ring, 0], [0, ring], [-ring, 0], [0, -ring], [ring, ring], [-ring, ring], [ring, -ring], [-ring, -ring]]) {
                        if (!freeAt(uxy.x + dx, uxy.y + dy)) continue;
                        place(v, uxy.x + dx, uxy.y + dy); done = true; break;
                    }
                }
                if (!done) place(v, uxy.x, uxy.y);
            }
            }
            placed.add(v);
            queue.push(v);
        }
    }

    // ---- 6. Conservative local search -------------------------------------
    const edgeCost = (a, ca, b, cb) => {
        const rec = edges.get(keyOfEdge(a, b));
        if (!rec || rec.bearing == null) return 0;
        const dc = cb.col - ca.col, dr = cb.row - ca.row;
        if (!dc && !dr) return 1000;
        const routes = Math.max(1, rec.routes.size);
        let c = 0;
        if (dc && dr && Math.abs(dc) !== Math.abs(dr)) c += W_LCORNER * (1 + 0.25 * (routes - 1));
        const steps = Math.hypot(dc, dr);
        const ideal = Math.max(1, Math.min(MAX_STEPS, (rec.km * 1000) / cellM));
        c += W_LEN * Math.abs(steps - ideal);
        return c;
    };
    const W_BEND = 60;
    const W_NOTURN = 40;
    const turnCost = (t, moveKey, cand) => {
        const posOf = (k) => (k === moveKey ? cand : grid.get(k));
        const ca = posOf(t.a), cb = posOf(t.b), cc = posOf(t.c);
        if (!ca || !cb || !cc) return 0;
        const d1 = Math.atan2(cb.row - ca.row, cb.col - ca.col);
        const d2 = Math.atan2(cc.row - cb.row, cc.col - cb.col);
        let drawn = Math.abs(angularDiff(d2, d1));
        if (Math.abs(drawn - Math.PI) < 1e-6) drawn = 0;
        const cls = turnMap.get(tripleKey(t.a, t.b, t.c));
        if (!cls) return 0;
        let c = 0;
        if (cls.isTurn) c += W_NOTURN * (Math.abs(drawn - Math.PI / 2) / (Math.PI / 2));
        else c += W_BEND * (drawn / (Math.PI / 2));
        if (Math.abs(drawn - Math.PI / 4) < 1e-6) c += 0.5 * W_BEND;
        return c;
    };
    const crosses = (p1, p2, p3, p4) => {
        const o = (ax, ay, bx, by, cx, cy) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
        const d1 = o(p1.col, p1.row, p2.col, p2.row, p3.col, p3.row);
        const d2 = o(p1.col, p1.row, p2.col, p2.row, p4.col, p4.row);
        const d3 = o(p3.col, p3.row, p4.col, p4.row, p1.col, p1.row);
        const d4 = o(p3.col, p3.row, p4.col, p4.row, p2.col, p2.row);
        return d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0 && d1 !== d2 && d3 !== d4;
    };
    const edgeList = [...edges.values()];
    const ptSegDist = (p, a, b) => {
        const dx = b.col - a.col, dy = b.row - a.row;
        const l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((p.col - a.col) * dx + (p.row - a.row) * dy) / l2)) : 0;
        return Math.hypot(p.col - (a.col + t * dx), p.row - (a.row + t * dy));
    };
    const nodeCost = (k, cand) => {
        const cp = corridorParent.get(k);
        const h = home.get(k) || cand;
        let c = W_DRIFT * (Math.abs(cand.col - h.col) + Math.abs(cand.row - h.row));
        for (const nb of adj.get(k) || []) {
            const p = grid.get(nb);
            if (p) { const ec = edgeCost(k, cand, nb, p); c += ec; }
        }
        for (const t of turnsAt.get(k) || []) { const tc = turnCost(t, k, cand); c += tc; }
        for (const nb of adj.get(k) || []) {
            const p = grid.get(nb);
            if (!p) continue;
            for (const rec of edgeList) {
                if (rec.a === k || rec.b === k) continue;
                if (rec.a === nb || rec.b === nb) continue;
                const qa = grid.get(rec.a), qb = grid.get(rec.b);
                if (!qa || !qb) continue;
                if (crosses(cand, p, qa, qb)) c += W_CROSS;
            }
        }
        // A stop must not sit on another route's leg: a foreign leg passing
        // through a node reads as a stop that nobody serves.
        for (const rec of edgeList) {
            if (rec.a === k || rec.b === k) continue;
            if (cp && ((rec.a === cp.u && rec.b === cp.w) || (rec.a === cp.w && rec.b === cp.u))) continue;
            const qa = grid.get(rec.a), qb = grid.get(rec.b);
            if (!qa || !qb) continue;
            if (ptSegDist(cand, qa, qb) < 0.9) c += W_CLEAR;
        }
        return c;
    };
    const order = [...grid.keys()].sort((a, b) => String(a).localeCompare(String(b)));
    const big = order.length > 260;
    let sweeps = 0;
    let improved = true;
    while (improved && sweeps < (big ? 2 : 6)) {
        improved = false;
        sweeps += 1;
        for (const k of order) {
            const cur = grid.get(k);
            if (!cur) continue;
            if (corridorParent.has(k)) continue;
            let bestCost = nodeCost(k, cur);
            let best = null;
            for (let dcol = -1; dcol <= 1; dcol++) {
                for (let drow = -1; drow <= 1; drow++) {
                    if (!dcol && !drow) continue;
                    const cand = { col: cur.col + dcol, row: cur.row + drow };
                    if (occupied.has(cellKey(cand.col, cand.row))) continue;
                    const cost = nodeCost(k, cand);
                    if (cost < bestCost - 1e-9) { bestCost = cost; best = cand; }
                }
            }
            if (best) {
                occupied.delete(cellKey(cur.col, cur.row));
                occupied.set(cellKey(best.col, best.row), k);
                cur.col = best.col; cur.row = best.row;
                improved = true;
            }
        }
    }

    // ---- 6b. The main line stays straight --------------------------------
    // The search may nudge a trunk stop off its line to dodge a neighbour.
    // A schema shows the main line as ONE straight line, so those cells are
    // restored last; any other stop sitting on them steps one cell aside.
    if (mainChain) {
        const chainKeys = [...new Set(mainChain.runKeys.filter((k) => grid.has(k)))];
        if (chainKeys.length >= 2) {
            const alongScreen = horizontal ? 'x' : 'y';
            const crossOf = (k) => (alongScreen === 'x' ? cellXY(grid.get(k)).y : cellXY(grid.get(k)).x);
            const alongOfCell = (k) => (alongScreen === 'x' ? cellXY(grid.get(k)).x : cellXY(grid.get(k)).y);
            const cross = Math.round(median(chainKeys.map(crossOf)));
            const along = chainKeys.map(alongOfCell);
            const ordered = chainKeys.slice().sort((a, b) => along[chainKeys.indexOf(a)] - along[chainKeys.indexOf(b)]);
            for (const k of ordered) {
                const g = grid.get(k);
                const at = alongOfCell(k);
                const sx = alongScreen === 'x' ? at : cross;
                const sy = alongScreen === 'x' ? cross : at;
                const holder = occupied.get(cellKey(horizontal ? sx : sy, horizontal ? sy : sx));
                if (holder != null && holder !== k) {
                    // Step the intruder aside, to the first free cell off the line.
                    let done = false;
                    for (let ring = 1; ring <= 8 && !done; ring++) {
                        for (const side of [1, -1]) {
                            const ox = alongScreen === 'x' ? sx : sx + side * ring;
                            const oy = alongScreen === 'x' ? sy + side * ring : sy;
                            if (!freeAt(ox, oy)) continue;
                            const hg = grid.get(holder);
                            occupied.delete(cellKey(hg.col, hg.row));
                            setXY(hg, ox, oy);
                            occupied.set(cellKey(hg.col, hg.row), holder);
                            done = true;
                            break;
                        }
                    }
                }
                const hg = grid.get(k);
                occupied.delete(cellKey(hg.col, hg.row));
                setXY(g, sx, sy);
                occupied.set(cellKey(g.col, g.row), k);
            }
        }
    }

    // ---- 7. Draw the routes over the placed stops -------------------------
    const cols = [...grid.values()].map((g) => g.col), rows = [...grid.values()].map((g) => g.row);
    const span = Math.max(1, Math.max(...cols) - Math.min(...cols), Math.max(...rows) - Math.min(...rows));
    const pxCell = Math.max(36, Math.min(METRO_CELL_PX, Math.round(1200 / span)));
    const ptOf = (g) => (horizontal ? { x: g.col * pxCell, y: g.row * pxCell } : { x: g.row * pxCell, y: g.col * pxCell });
    const nodeAt = new Map();
    for (const [k, g] of grid.entries()) nodeAt.set(cellKey(g.col, g.row), k);
    const occupiedByOther = (c, r, own) => {
        const k = nodeAt.get(cellKey(c, r));
        return k != null && !own.has(k);
    };
    const diagonalClear = (a, b) => {
        const dc = Math.sign(b.col - a.col), dr = Math.sign(b.row - a.row);
        if (!dc || !dr) return true;
        let c = a.col + dc, r = a.row + dr;
        while (c !== b.col && r !== b.row) {
            if (nodeAt.has(cellKey(c, r))) return false;
            c += dc; r += dr;
        }
        return true;
    };
    // Cells that must not become an L-corner: any stop cell, and any cell
    // that already lies in the interior of a straight segment between two
    // adjacent stops. Landing a corner there dead-ends the new leg on a
    // passing segment (a dangling stub).
    const forbiddenCorners = new Set();
    for (const [, g] of grid.entries()) forbiddenCorners.add(`${g.col},${g.row}`);
    for (const d of descs) {
        for (let i = 1; i < d.keys.length; i++) {
            const ga = grid.get(d.keys[i - 1]), gb = grid.get(d.keys[i]);
            if (!ga || !gb) continue;
            if (ga.col === gb.col) {
                const step = Math.sign(gb.row - ga.row);
                if (!step) continue;
                for (let r = ga.row + step; r !== gb.row; r += step) forbiddenCorners.add(`${ga.col},${r}`);
            } else if (ga.row === gb.row) {
                const step = Math.sign(gb.col - ga.col);
                if (!step) continue;
                for (let c = ga.col + step; c !== gb.col; c += step) forbiddenCorners.add(`${c},${ga.row}`);
            }
        }
    }
    const branches = [];
    for (const d of descs) {
        const own = new Set(d.keys);
        const pts = [];
        const keyPathIdx = new Array(d.keys.length).fill(-1);
        let prev = null;
        for (let i = 0; i < d.keys.length; i++) {
            const k = d.keys[i];
            const g = grid.get(k);
            if (!g) continue;
            if (!prev) {
                pts.push(ptOf(g));
                keyPathIdx[i] = pts.length - 1;
                prev = g;
                continue;
            }
            if (g.col !== prev.col && g.row !== prev.row) {
                const c1 = { col: g.col, row: prev.row };
                const c2 = { col: prev.col, row: g.row };
                const occ1 = occupiedByOther(c1.col, c1.row, own);
                const occ2 = occupiedByOther(c2.col, c2.row, own);
                const diagonal = Math.abs(g.col - prev.col) === Math.abs(g.row - prev.row);
                // The corner must not depend on the travel direction: a route
                // that comes back along the same stops has to pass the SAME
                // corner cell, or the two passes draw a one-cell rectangle.
                const ahead = c1.col < c2.col || (c1.col === c2.col && c1.row <= c2.row) ? c1 : c2;
                if (diagonal && occ1 && occ2 && diagonalClear(prev, g)) {
                    const prevKey = i - 2 >= 0 ? d.keys[i - 2] : null;
                    const nextKey = i < d.keys.length ? d.keys[i] : null;
                    const cls = (prevKey && nextKey) ? turnMap.get(tripleKey(prevKey, k, nextKey)) : null;
                    if (!cls || !cls.isTurn) {
                        pts.push(ptOf(g));            // diagonal fallback for a straight triple
                    } else {
                        pts.push(ptOf(ahead));        // forced L corner preserves the turn
                        pts.push(ptOf(g));
                    }
                } else {
                    const c1Forbidden = forbiddenCorners.has(`${c1.col},${c1.row}`);
                    const c2Forbidden = forbiddenCorners.has(`${c2.col},${c2.row}`);
                    let corner;
                    if (c1Forbidden && !c2Forbidden) corner = c2;
                    else if (c2Forbidden && !c1Forbidden) corner = c1;
                    else corner = occ1 && !occ2 ? c2 : occ2 && !occ1 ? c1 : ahead;
                    pts.push(ptOf(corner));
                    pts.push(ptOf(g));
                }
            } else {
                pts.push(ptOf(g));
            }
            keyPathIdx[i] = pts.length - 1;
            prev = g;
        }
        if (!pts.length) continue;
        branches.push({
            entry: d.entry, seq: d.seq || null, keys: d.keys.slice(),
            endKeys: d.endKeys || new Set(), pts, keyPathIdx,
        });
    }
    return { branches };
}
