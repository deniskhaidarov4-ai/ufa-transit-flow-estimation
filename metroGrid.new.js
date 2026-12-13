// metroGrid.new.js — clean 90° orthogonal grid with triangle-only 45° diagonals
// Stops normalized independently; axis from most-routes line; parallel spacing by stop count

export function layoutMetroGrid(descriptors, ctx, options = {}) {
    const stopsById = ctx.stopsById || {};
    const { hubStopId } = options;

    // ---- Step 1: Collect all stop IDs and project to grid ----
    const allStopIds = new Set();
    for (const d of descriptors) for (const s of d.stops) allStopIds.add(s);

    // Find center of all stops for projection
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const sid of allStopIds) {
        const s = stopsById[sid];
        if (s && s.lat != null && s.lon != null) {
            minLat = Math.min(minLat, s.lat); maxLat = Math.max(maxLat, s.lat);
            minLon = Math.min(minLon, s.lon); maxLon = Math.max(maxLon, s.lon);
        }
    }
    if (!Number.isFinite(minLat)) { minLat = 54.7; maxLat = 54.8; minLon = 55.9; maxLon = 56.0; }
    const centerLat = (minLat + maxLat) / 2;
    const centerLon = (minLon + maxLon) / 2;
    const cosLat = Math.cos(centerLat * Math.PI / 180);

    // Median hop distance for scale
    const hops = [];
    for (const d of descriptors)
        for (let i = 1; i < d.keys.length; i++) {
            const ga = stopsById[d.keys[i-1]], gb = stopsById[d.keys[i]];
            if (ga && gb && ga.lat != null && ga.lon != null && gb.lat != null && gb.lon != null) {
                const dx = gb.lon - ga.lon, dy = gb.lat - ga.lat;
                hops.push(Math.hypot(dx, dy));
            }
        }
    const medianHop = hops.length ? hops.sort((a,b)=>a-b)[Math.floor(hops.length/2)] : 1.0;
    const scaleKmPerCell = Math.max(0.1, medianHop / 2); // ~0.25km default

    // Project each stop to grid cell (col, row)
    const stopGrid = new Map(); sid -> {col, row}
    const gridOcc = new Set(); "col,row" -> true
    for (const sid of allStopIds) {
        const s = stopsById[sid]; if (!s || s.lat == null || s.lon == null) continue;
        const gx = (s.lon - centerLon) * cosLat * 111320; // meters east
        const gy = -(s.lat - centerLat) * 111320;       // meters north (screen coords)
        let col = Math.round(gx / (scaleKmPerCell * 1000));
        let row = Math.round(gy / (scaleKmPerCell * 1000));
        const ck = `${col},${row}`;
        if (gridOcc.has(ck)) { col += (col % 2 === 0 ? 1 : -1); } // simple nudge
        stopGrid.set(sid, {col, row}); gridOcc.add(ck);
    }

    // ---- Step 2: Determine primary axis from routes ----
    // Count how many routes have H-dominant vs V-dominant spread
    let hCount = 0, vCount = 0;
    for (const d of descriptors) {
        const keys = d.keys; if (keys.length < 2) continue;
        let dx = 0, dy = 0;
        for (let i = 1; i < keys.length; i++) {
            const ga = stopGrid.get(keys[i-1]), gb = stopGrid.get(keys[i]);
            if (ga && gb) { dx += Math.abs(ga.col - gb.col); dy += Math.abs(ga.row - gb.row); }
        }
        (dx >= dy ? hCount : vCount)++;
    }
    // Also check for diagonal routes
    let dCount = 0;
    for (const d of descriptors) {
        const keys = d.keys; if (keys.length < 3) continue;
        let dx = 0, dy = 0;
        for (let i = 1; i < keys.length; i++) {
            const ga = stopGrid.get(keys[i-1]), gb = stopGrid.get(keys[i]);
            if (ga && gb) { dx += Math.abs(ga.col - gb.col); dy += Math.abs(ga.row - gb.row); }
        }
        if (Math.abs(dx - dy) <= 1) dCount++; // roughly 45°
    }

    // Primary axis: H if more routes horizontal, V if more vertical, else diagonal if present
    let primary;
    if (hCount > vCount) primary = 'horizontal';
    else if (vCount > hCount) primary = 'vertical';
    else if (dCount > 0) primary = 'diagonal';
    else primary = 'horizontal'; // default

    // ---- Step 3: Sort each route's stops along the primary axis ----
    const routeStopOrder = new Map(); routeKey -> stopId[]
    for (const d of descriptors) {
        const routeKey = d.entry.key; const keys = d.keys; if (keys.length < 2) continue;
        const stops = d.stops;
        // Sort keys by projection onto axis
        const sorted = [...keys].sort((a, b) => {
            const ga = stopGrid.get(a), gb = stopGrid.get(b);
            if (!ga || !gb) return 0;
            if (primary === 'horizontal') return ga.col - gb.col;
            if (primary === 'vertical') return ga.row - gb.row;
            // diagonal: project onto x+y line
            const sa = ga.col + ga.row, sb = gb.col + gb.row;
            return sa - sb;
        });
        routeStopOrder.set(routeKey, sorted.map(k => stops.find(s => /* find by id */ true) || ''));
    }

    // ---- Step 4: Build connection paths (90° H/V, 45° only for triangles) ----
    const edgePaths = new Map(); routeKey -> [{x,y}, ...]
    for (const d of descriptors) {
        const routeKey = d.entry.key; const keys = d.keys; if (keys.length < 2) continue;
        const stops = d.stops;
        const path = [];
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]; const stopId = stops[i];
            const gp = stopGrid.get(key); if (!gp) continue;
            if (i === 0) { path.push({x: gp.col*CELL_PX, y: gp.row*CELL_PX, stopId}); continue; }
            const prevKey = keys[i-1]; const prevGp = stopGrid.get(prevKey); if (!prevGp) continue;
            const dx = gp.col - prevGp.col; const dy = gp.row - prevGp.row;

            let seg = [];
            const isAligned = dx === 0 || dy === 0;
            const is45 = Math.abs(dx) === Math.abs(dy);

            if (isAligned) {
                // Straight H or V
                const sx = prevGp.col * CELL_PX, sy = prevGp.row * CELL_PX;
                const ex = gp.col * CELL_PX, ey = gp.row * CELL_PX;
                const steps = Math.max(Math.abs(dx), Math.abs(dy));
                for (let s = 1; s < steps; s++) {
                    const x = sx + Math.sign(dx) * s * CELL_PX;
                    const y = sy + Math.sign(dy) * s * CELL_PX;
                    seg.push({x, y});
                }
            } else if (is45 && primary !== 'diagonal') {
                // 45° diagonal only when NOT primary diagonal direction (triangle-only constraint)
                const sx = prevGp.col * CELL_PX, sy = prevGp.row * CELL_PX;
                const ex = gp.col * CELL_PX, ey = gp.row * CELL_PX;
                const diag = Math.min(Math.abs(dx), Math.abs(dy));
                const stubX = Math.abs(dx) - diag;
                const stubY = Math.abs(dy) - diag;
                const sx1 = sx + Math.sign(dx) * diag * CELL_PX;
                const sy1 = sy + Math.sign(dy) * diag * CELL_PX;
                for (let s = 1; s < diag; s++) {
                    seg.push({x: sx1 - Math.sign(dx) * s * CELL_PX, y: sy1 - Math.sign(dy) * s * CELL_PX});
                }
                // stub along remaining axis
                if (stubX > 0) {
                    for (let s = 1; s <= stubX; s++) seg.push({x: sx1 + Math.sign(dx) * s * CELL_PX, y: sy1});
                }
                if (stubY > 0) {
                    for (let s = 1; s <= stubY; s++) seg.push({x: sx1, y: sy1 + Math.sign(dy) * s * CELL_PX});
                }
            } else {
                // L-corner: (prevX, currentY) or (currentX, prevY) - choose less-occupied
                const px = prevGp.col * CELL_PX, py = prevGp.row * CELL_PX;
                const cx = gp.col * CELL_PX, cy = gp.row * CELL_PX;
                const occ1 = `${px},${cy}`; const occ2 = `${cx},${py}`;
                // Simple: prefer corner that doesn't repeat the first stop position
                seg = [{x: px, y: py}, isAligned ? (dx !== 0 ? {x: cx, y: py} : {x: px, y: cy}) : {x: cx, y: cy}, {x: cx, y: cy}];
            }
            path.push(...seg, {x: gp.col * CELL_PX, y: gp.row * CELL_PX, stopId});
        }
        edgePaths.set(routeKey, path);
    }

    // ---- Step 5: Identify one-way stops (from without to) ----
    const stopUsage = new Map(); stopId -> {from, to}
    for (const d of descriptors) {
        const keys = d.keys; const stops = d.stops;
        for (let i = 0; i < keys.length; i++) {
            const sid = stops[i];
            if (!stopUsage.has(sid)) stopUsage.set(sid, {from: 0, to: 0});
            stopUsage.get(sid).from++;
            if (keys[i+1]) { if (!stopUsage.has(stops[i+1])) stopUsage.set(stops[i+1], {from: 0, to: 0}); stopUsage.get(stops[i+1]).to++; }
        }
    }
    const oneWayStops = new Set();
    for (const [sid, {from, to}] of stopUsage.entries()) if (from > 0 && to === 0) oneWayStops.add(sid);

    // ---- Step 6: Build branches and node info ----
    const branches = []; const sharedStops = new Set(); const stopRouteCount = new Map();
    for (const d of descriptors) {
        for (const sid of d.stops) { stopRouteCount.set(sid, (stopRouteCount.get(sid) || 0) + 1); }
    }
    for (const [sid, cnt] of stopRouteCount.entries()) if (cnt >= 2) sharedStops.add(sid);

    for (const d of descriptors) {
        const routeKey = d.entry.key; const keys = d.keys; const stops = d.stops;
        const path = edgePaths.get(routeKey) || [];
        const branchPts = stops.map((sid, i) => {
            const gp = stopGrid.get(keys[i]); if (!gp) return null;
            return {x: gp.col * CELL_PX, y: gp.row * CELL_PX, stopId: sid, isOneWay: oneWayStops.has(sid)};
        }).filter(Boolean);
        branches.push({entry: d.entry, seq: d.seq, pts: branchPts, stops, nodeKeys: keys, endKeys: d.endKeys});
    }

    // Compute bundle spans for shared stops
    const nodeInfo = new Map();
    for (const [sid, routeCt] of stopRouteCount.entries()) {
        if (!sharedStops.has(sid)) continue;
        nodeInfo.set(sid, {
            bundleSpan: (routeCt - 1) * 8 + 12, // 8px per extra route + padding
            bundleAngleDeg: primary === 'horizontal' ? 90 : primary === 'vertical' ? 0 : 45,
            metroDefaultRotation: 0,
            metroLabelHint: primary,
            isSharedStop: true,
            sharedCount: routeCt,
            maxRoutes: routeCt,
        });
    }

    // Convert grid to pixel positions
    const pixelPos = new Map();
    for (const [sid, gp] of stopGrid.entries()) pixelPos.set(sid, {x: gp.col * CELL_PX, y: gp.row * CELL_PX});

    return {
        branches, pixelPos, gridPos: stopGrid, edgePaths,
        sharedStops: [...sharedStops], oneWayStops: [...oneWayStops],
        primaryDirection: primary, primaryAxis: primary === 'horizontal' ? 0 : primary === 'vertical' ? 90 : 45,
        nodeInfo,
    };
}