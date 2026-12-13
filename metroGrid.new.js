// metroGrid.new.js — stop-first 90° grid for the Schemes metro builder.
//
// The design (owner, 2026-12-13):
//   1. Stops are placed on ONE integer grid, independent of route order and
//      of the route list order. Real geography decides which cell, so a far
//      component stays far away and a stop keeps its side of the network.
//   2. The grid axis is set by the straightest chain of segments: the chain
//      with the most routes on it wins, then the most stops, then the longest
//      real distance. Its mean azimuth snaps to the nearest 90°.
//   3. Routes are drawn AFTER placement, by connecting their stops in stop
//      order with 90° legs. A leg that changes both grid coordinates gets one
//      corner cell.
//   4. A 45° leg is drawn only when BOTH corner cells already hold another
//      stop (an L would run through a stop that is not on this route) and no
//      stop sits on the diagonal. Otherwise the free corner is used.
//   5. Two branches that leave one stop and meet again are pushed apart by
//      max(stops on either branch) + 1 cells (at least 2), so a divergence
//      with stops on both sides draws two parallel lines instead of one bent
//      line.
//
// A merged stop key (a de-looped pair, or one Place) is ONE node, as the
// caller's key already says. This module is pure: it receives geometry
// through options.geoOfKey(key) and never reads state.

export const METRO_CELL_PX = 44;
const TURN_RAD = Math.PI / 4;          // 45°: the widest a "straight" run may bend
const MIN_CELL_M = 40;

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

export function layoutMetroGrid(descriptors, ctx, options = {}) {
    const geoOfKey = typeof options.geoOfKey === 'function'
        ? options.geoOfKey
        : (k) => {
            const s = (ctx && ctx.stopsById && ctx.stopsById[k]) || null;
            return s && s.lat != null && s.lon != null ? { lat: s.lat, lon: s.lon } : null;
        };
    const descs = (descriptors || []).filter((d) => Array.isArray(d.keys) && d.keys.length >= 1);
    if (!descs.length) return { branches: [] };

    // ---- 1. Nodes and their true position in meters -----------------------
    const keys = [];
    const seen = new Set();
    for (const d of descs) for (const k of d.keys) if (!seen.has(k)) { seen.add(k); keys.push(k); }
    const geo = new Map();
    for (const k of keys) {
        const ll = geoOfKey(k);
        if (ll && ll.lat != null && ll.lon != null) geo.set(k, ll);
    }
    if (!geo.size) return { branches: [] };

    let lat0 = 0, lon0 = 0, n0 = 0;
    for (const ll of geo.values()) { lat0 += ll.lat; lon0 += ll.lon; n0 += 1; }
    lat0 /= n0; lon0 /= n0;
    const cosLat = Math.cos(lat0 * Math.PI / 180);
    const meters = new Map();   // key -> {x east, y south}
    for (const [k, ll] of geo.entries()) {
        meters.set(k, {
            x: (ll.lon - lon0) * cosLat * 111320,
            y: -(ll.lat - lat0) * 111320,
        });
    }

    // ---- 2. Edges shared by routes ----------------------------------------
    const edges = new Map();    // edge key -> {a, b, routes:Set, km}
    const edgeOf = (a, b) => {
        const ek = keyOfEdge(a, b);
        let rec = edges.get(ek);
        if (!rec) {
            const pa = meters.get(a), pb = meters.get(b);
            rec = {
                key: ek, a, b, routes: new Set(),
                km: pa && pb ? Math.hypot(pb.x - pa.x, pb.y - pa.y) / 1000 : 0,
            };
            edges.set(ek, rec);
        }
        return rec;
    };
    for (const d of descs) {
        for (let i = 1; i < d.keys.length; i++) {
            const a = d.keys[i - 1], b = d.keys[i];
            if (!a || !b || a === b) continue;
            edgeOf(a, b).routes.add(d.entry.key);
        }
    }
    const bearingOf = (rec) => {
        const pa = meters.get(rec.a), pb = meters.get(rec.b);
        if (!pa || !pb) return null;
        return Math.atan2(pb.y - pa.y, pb.x - pa.x);
    };

    // ---- 3. The straightest chain sets the axis ---------------------------
    // A chain is consecutive edges of one route that stay within 45° of the
    // chain's own mean bearing. Score: routes carried, stops, real length.
    const addVec = (acc, ang, w) => { acc.x += Math.cos(ang) * w; acc.y += Math.sin(ang) * w; return acc; };
    const meanOf = (acc) => (acc.x === 0 && acc.y === 0 ? 0 : Math.atan2(acc.y, acc.x));
    const chains = [];
    for (const d of descs) {
        let chain = [];
        let runKeys = [];
        let acc = { x: 0, y: 0 };
        const flush = () => {
            if (chain.length) chains.push({ edges: chain.slice(), mean: meanOf(acc), runKeys: runKeys.slice() });
            chain = []; runKeys = []; acc = { x: 0, y: 0 };
        };
        for (let i = 1; i < d.keys.length; i++) {
            const a = d.keys[i - 1], b = d.keys[i];
            if (!a || !b || a === b) { flush(); continue; }
            const rec = edges.get(keyOfEdge(a, b));
            const ang = rec ? bearingOf(rec) : null;
            if (ang == null) { flush(); continue; }
            if (chain.length && Math.abs(angularDiff(ang, meanOf(acc))) > TURN_RAD) flush();
            if (!chain.length) runKeys = [a];
            runKeys.push(b);
            chain.push(rec);
            addVec(acc, ang, Math.max(0.1, rec.km));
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
        return sy.shared - sx.shared || sy.stops - sx.stops || sy.km - sx.km;
    });
    const mainChain = chains[0] || null;
    const mainAxis = mainChain ? mainChain.mean : 0;
    const axisQuarter = ((Math.round(mainAxis / (Math.PI / 2)) % 4) + 4) % 4;
    const horizontal = axisQuarter % 2 === 0;

    // ---- 4. Grid placement, from geography alone ---------------------------
    const hops = [];
    for (const rec of edges.values()) if (rec.km > 0) hops.push(rec.km * 1000);
    const alongOf = (m) => (horizontal ? m.x : m.y);
    const acrossOf = (m) => (horizontal ? m.y : m.x);
    // One cell is a typical hop, but a scheme that mixes a dense test route
    // with a 30 km real route must still fit on a sheet: the along extent is
    // held to about 60 cells and the across extent to about 35.
    const alongVals = [...meters.values()].map(alongOf);
    const acrossVals = [...meters.values()].map(acrossOf);
    const alongSpan = Math.max(...alongVals) - Math.min(...alongVals);
    const acrossSpan = Math.max(...acrossVals) - Math.min(...acrossVals);
    const cellM = Math.max(MIN_CELL_M, median(hops) || MIN_CELL_M, alongSpan / 60, acrossSpan / 35);
    const grid = new Map();     // key -> {col, row}
    const used = new Map();     // "col,row" -> key
    const cellKey = (c, r) => `${c},${r}`;
    for (const k of keys) {
        const m = meters.get(k);
        if (!m) continue;
        grid.set(k, {
            col: Math.round(alongOf(m) / cellM),
            row: Math.round(acrossOf(m) / cellM),
        });
    }
    // The axis chain is drawn as one straight line: its stops share one cross
    // coordinate. Otherwise a 45° chain would stair-step against itself.
    const chainKeys = new Set();
    if (mainChain) for (const rec of mainChain.edges) { chainKeys.add(rec.a); chainKeys.add(rec.b); }
    if (chainKeys.size >= 2) {
        const vals = [...chainKeys].filter((k) => grid.has(k)).map((k) => grid.get(k).row);
        const mid = Math.round(median(vals));
        for (const k of chainKeys) if (grid.has(k)) grid.get(k).row = mid;
    }
    // A route run that only wobbles is one line, not a staircase: a run of
    // three or more stops whose drift stays within two cells is flattened to
    // its median cross cell. A real bend (more than two cells) is kept.
    for (const d of descs) {
        let run = [];
        let acc = { x: 0, y: 0 };
        const flush = () => {
            if (run.length >= 3) {
                const vals = run.filter((k) => grid.has(k)).map((k) => grid.get(k).row);
                if (vals.length) {
                    const lo = Math.min(...vals), hi = Math.max(...vals);
                    if (hi - lo <= 2) {
                        const mid = Math.round(median(vals));
                        for (const k of run) if (grid.has(k)) grid.get(k).row = mid;
                    }
                }
            }
            run = []; acc = { x: 0, y: 0 };
        };
        for (let i = 0; i < d.keys.length; i++) {
            const k = d.keys[i];
            if (!grid.has(k)) { flush(); continue; }
            if (i > 0) {
                const pa = meters.get(d.keys[i - 1]), pb = meters.get(k);
                if (pa && pb) {
                    const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x);
                    if (run.length && Math.abs(angularDiff(ang, meanOf(acc))) > TURN_RAD) flush();
                    addVec(acc, ang, Math.max(0.1, Math.hypot(pb.x - pa.x, pb.y - pa.y)));
                } else { flush(); }
            }
            run.push(k);
        }
        flush();
    }
    // Stops that lie on ONE straight street are one line, even when the bus
    // turns round on that street. The rounding above can put three stops of a
    // 300 m hop into two cells and one stair, and the route then closes a
    // small loop that the source does not have. Groups of 3+ stops within
    // 40 m of one line get consecutive cells in their REAL order.
    for (const d of descs) {
        let i = 0;
        while (i < d.keys.length) {
            const group = [d.keys[i]];
            let j = i + 1;
            for (; j < d.keys.length; j++) {
                const k = d.keys[j];
                if (!grid.has(k) || k === group[group.length - 1]) break;
                const m = meters.get(k);
                if (!m) break;
                if (group.length >= 2) {
                    const a = meters.get(group[0]), b = meters.get(group[1]);
                    if (!a || !b) break;
                    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
                    if (len < 1) break;
                    const off = Math.abs((m.x - a.x) * dy - (m.y - a.y) * dx) / len;
                    if (off > 40) break;
                }
                group.push(k);
            }
            if (group.length >= 3) {
                const first = meters.get(group[0]), last = meters.get(group[group.length - 1]);
                if (first && last) {
                    const horiz = Math.abs(last.x - first.x) >= Math.abs(last.y - first.y);
                    const along = (k) => { const m = meters.get(k); return m ? (horiz ? m.x : m.y) : 0; };
                    const order = group.slice().sort((a, b) => along(a) - along(b));
                    const row = Math.round(median(group.map((k) => grid.get(k).row)));
                    const base = Math.min(...group.map((k) => grid.get(k).col));
                    order.forEach((k, t) => { grid.get(k).col = base + t; grid.get(k).row = row; });
                }
            }
            i = Math.max(i + 1, j);
        }
    }
    // The axis chain is one line in route order: its stops are re-spaced
    // along the axis so a shared trunk never doubles back and never stalls in
    // one cell. These cells are reserved before anyone else can take them.
    const reserved = new Set();
    if (mainChain) {
        const ck = [...new Set(mainChain.runKeys.filter((k) => grid.has(k)))];
        if (ck.length >= 2) {
            const along = (k) => { const m = meters.get(k); return m ? alongOf(m) : 0; };
            const sorted = ck.slice().sort((a, b) => along(a) - along(b));
            const dir = along(sorted[sorted.length - 1]) >= along(sorted[0]) ? 1 : -1;
            if (dir < 0) sorted.reverse();
            let col = Math.min(...sorted.map((k) => grid.get(k).col));
            for (const k of sorted) {
                grid.get(k).col = col;
                col += 1;
                reserved.add(k);
                used.set(cellKey(grid.get(k).col, grid.get(k).row), k);
            }
        }
    }
    // Two distinct stops never share a cell. The nearest free cell wins, so
    // the side of the network is preserved.
    const placeCell = (k, col, row) => { used.set(cellKey(col, row), k); grid.get(k).col = col; grid.get(k).row = row; };
    for (const k of [...grid.keys()].sort((a, b) => String(a).localeCompare(String(b)))) {
        if (reserved.has(k)) continue;
        const g = grid.get(k);
        let c = g.col, r = g.row;
        if (!used.has(cellKey(c, r))) { placeCell(k, c, r); continue; }
        let done = false;
        // Move along the axis first: a full line of stops must stay a line,
        // so a collision shifts the stop down the line, not off it.
        for (let ring = 1; ring <= 80 && !done; ring++) {
            const cands = [
                { col: c + ring, row: r }, { col: c - ring, row: r },
                { col: c, row: r + ring }, { col: c, row: r - ring },
            ];
            for (const cand of cands) {
                if (used.has(cellKey(cand.col, cand.row))) continue;
                placeCell(k, cand.col, cand.row); done = true; break;
            }
        }
        if (!done) placeCell(k, c, r);
    }

    // ---- 5. Parallel branches: spacing from the stops between them ---------
    // A fork and a merge with different stops in between draw two lines. Their
    // cross distance is max(interior stops on either side) + 1 cells, min 2.
    const adj = new Map();
    const addAdj = (a, b) => {
        if (!adj.has(a)) adj.set(a, new Set());
        if (!adj.has(b)) adj.set(b, new Set());
        adj.get(a).add(b); adj.get(b).add(a);
    };
    for (const rec of edges.values()) addAdj(rec.a, rec.b);
    const bfs = (start, blocked) => {
        const dist = new Map([[start, 0]]), parent = new Map([[start, null]]);
        const q = [start];
        while (q.length) {
            const u = q.shift();
            for (const v of adj.get(u) || []) {
                if (v === blocked || dist.has(v)) continue;
                dist.set(v, dist.get(u) + 1);
                parent.set(v, u);
                q.push(v);
            }
        }
        return { dist, parent };
    };
    const pathTo = (parent, node) => {
        const out = [];
        let u = node;
        while (u != null) { out.push(u); u = parent.get(u); }
        return out.reverse();
    };
    const routesOnPath = (path) => {
        const set = new Set();
        for (let i = 1; i < path.length; i++) {
            const rec = edges.get(keyOfEdge(path[i - 1], path[i]));
            if (rec) for (const rk of rec.routes) set.add(rk);
        }
        return set;
    };
    const pairsDone = new Set();
    const bubbleMoved = new Set();
    for (const u of [...adj.keys()].sort((a, b) => String(a).localeCompare(String(b)))) {
        const nbrs = [...(adj.get(u) || [])].sort((a, b) => String(a).localeCompare(String(b)));
        for (let i = 0; i < nbrs.length; i++) {
            for (let j = i + 1; j < nbrs.length; j++) {
                const x = nbrs[i], y = nbrs[j];
                const pk = `${x}|${y}`;
                if (pairsDone.has(pk)) continue;
                pairsDone.add(pk);
                const bx = bfs(x, u), by = bfs(y, u);
                let merge = null, best = Infinity;
                for (const [v, dx] of bx.dist) {
                    if (v === x || v === y) continue;
                    if (!by.dist.has(v)) continue;
                    const s = dx + by.dist.get(v);
                    if (s < best) { best = s; merge = v; }
                }
                if (merge == null || merge === x || merge === y) continue;
                const px = pathTo(bx.parent, merge);   // x ... merge
                const py = pathTo(by.parent, merge);
                const ix = px.slice(0, -1), iy = py.slice(0, -1);
                // A shared stop inside the two branches is not a parallel pair.
                const setX = new Set(ix), setY = new Set(iy);
                if ([...setX].some((k) => setY.has(k))) continue;
                // The owner's rule is about TWO ROUTES that diverge and meet
                // again. The two halves of one route's own loop are not two
                // services, and counting the stops round the loop would push
                // the ring across the sheet.
                const rx = routesOnPath(px), ry = routesOnPath(py);
                const differentRoutes = [...rx].some((rk) => !ry.has(rk))
                    || [...ry].some((rk) => !rx.has(rk));
                if (!differentRoutes) continue;
                // A stop is separated once. Re-pricing the same long branch at
                // every fork it passes would walk it off the sheet.
                if ([...ix, ...iy].some((k) => bubbleMoved.has(k))) continue;
                const sep = Math.max(ix.length, iy.length, 1) + 1;
                const valsX = ix.filter((k) => grid.has(k)).map((k) => grid.get(k).row);
                const valsY = iy.filter((k) => grid.has(k)).map((k) => grid.get(k).row);
                if (!valsX.length || !valsY.length) continue;
                const mid = Math.round((median(valsX) + median(valsY)) / 2);
                const half = Math.ceil(sep / 2);
                // Which side is which in reality, not in list order.
                const meanAcross = (arr) => arr.reduce((s, k) => s + acrossOf(meters.get(k) || { x: 0, y: 0 }), 0) / Math.max(1, arr.length);
                const sX = meanAcross(ix), sY = meanAcross(iy);
                const northFirst = sX <= sY;
                const placeSide = (arr, row) => {
                    for (const k of arr) {
                        const g = grid.get(k);
                        if (!g) continue;
                        used.delete(cellKey(g.col, g.row));
                        g.row = row;
                    }
                };
                placeSide(northFirst ? ix : iy, mid - half);
                placeSide(northFirst ? iy : ix, mid + half);
                for (const k of [...ix, ...iy]) {
                    bubbleMoved.add(k);
                    const g = grid.get(k);
                    if (g) used.set(cellKey(g.col, g.row), k);
                }
            }
        }
    }

    // A later pass may have moved a stop onto a taken cell. One final sweep
    // keeps every cell unique: the duplicate moves along the axis.
    {
        const finalUsed = new Map();
        for (const k of [...grid.keys()].sort((a, b) => String(a).localeCompare(String(b)))) {
            const g = grid.get(k);
            let cell = cellKey(g.col, g.row);
            if (!finalUsed.has(cell)) { finalUsed.set(cell, k); continue; }
            for (let ring = 1; ring <= 200; ring++) {
                const cands = [
                    { col: g.col + ring, row: g.row }, { col: g.col - ring, row: g.row },
                    { col: g.col, row: g.row + ring }, { col: g.col, row: g.row - ring },
                ];
                const free = cands.find((c) => !finalUsed.has(cellKey(c.col, c.row)));
                if (free) { g.col = free.col; g.row = free.row; cell = cellKey(g.col, g.row); break; }
            }
            finalUsed.set(cell, k);
        }
    }

    // ---- 6. Draw the routes over the placed stops --------------------------
    const pxCell = Math.max(36, Math.min(METRO_CELL_PX, Math.round(1200 / Math.max(1,
        Math.max(...[...grid.values()].map((g) => g.col)) - Math.min(...[...grid.values()].map((g) => g.col)),
        Math.max(...[...grid.values()].map((g) => g.row)) - Math.min(...[...grid.values()].map((g) => g.row))))));
    // col is the along-axis cell and row the across-axis cell. A vertical
    // axis swaps them back into screen x/y, so north stays up.
    const ptOf = (g) => (horizontal
        ? { x: g.col * pxCell, y: g.row * pxCell }
        : { x: g.row * pxCell, y: g.col * pxCell });
    const nodeAt = new Map();
    for (const [k, g] of grid.entries()) nodeAt.set(cellKey(g.col, g.row), k);
    const occupied = (c, r, self) => {
        const k = nodeAt.get(cellKey(c, r));
        return k != null && !self.has(k);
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
            const needCorner = g.col !== prev.col && g.row !== prev.row;
            if (needCorner) {
                const c1 = { col: g.col, row: prev.row };
                const c2 = { col: prev.col, row: g.row };
                const occ1 = occupied(c1.col, c1.row, own);
                const occ2 = occupied(c2.col, c2.row, own);
                const dc = Math.abs(g.col - prev.col), dr = Math.abs(g.row - prev.row);
                if (occ1 && occ2 && dc === dr && diagonalClear(prev, g)) {
                    // Only when no free L corner exists: the 45° leg.
                    pts.push(ptOf(g));
                } else {
                    const corner = occ1 && !occ2 ? c2 : c1;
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
        branches.push({ entry: d.entry, seq: d.seq || null, keys: d.keys.slice(), endKeys: d.endKeys || new Set(), pts, keyPathIdx });
    }

    return { branches };
}
