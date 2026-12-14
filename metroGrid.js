// metroGrid.js — pure grid-based metro layout module.
// 
// Projects stops onto an integer (col, row) grid and connects them with
// 90° H/V lines (45° only for topological triangles and real diagonal
// streets with colliding L-corners). Imports only getDistance from geo.js
// so the layout logic is clean and testable.

import { getDistance } from './geo.js';

export const CELL_PX = 48;
export const BUNDLE_OFFSET_PX = 7;

/* ────────────────────────────────────────────────────────────────────
   directedEdgeKey — strictly ordered directed edge key "u->v"
   Principle 3: edges keyed as directed traversals, never sorted undirected pairs (a<b).
   Callers must use this key consistently; a<b sorting is strictly forbidden.
   -------------------------------------------------------- */
export function directedEdgeKey(fromKey, toKey) {
    // Strictly ordered: fromKey -> toKey in the traversal direction.
    // No sorting, no a<b logic. The caller must ensure the traversal direction
    // matches the route descriptor sequence order.
    return `${String(fromKey)}->${String(toKey)}`;
}

/* ────────────────────────────────────────────────────────────────────
   toAxisCoord — convert screen cell (col, row) to axis (axisCol, axisRow)
   Principle 1: coordinate frame transpose. axisCol = row, axisRow = col.
   -------------------------------------------------------- */
export function toAxisCoord(cell) {
    // cell = { col, row } -> { axisCol, axisRow } where axisCol = row, axisRow = col
    const { col, row } = cell;
    return { axisCol: row, axisRow: col };
}

/* ────────────────────────────────────────────────────────────────────
   fromAxisCoord — convert axis (axisCol, axisRow) to screen cell (col, row)
   Principle 1: reverse transpose. axisCol = row, axisRow = col => col = axisRow, row = axisCol.
   -------------------------------------------------------- */
export function fromAxisCoord(axisCol, axisRow) {
    // axisCol = row, axisRow = col => col = axisRow, row = axisCol
    return { col: axisRow, row: axisCol };
}

// removed directedEdgeKey: directed edges use directedEdgeKey(u->v) only, no a<b sorting

// Helper: median of array
function median(arr) {
    if (!arr.length) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Helper: bearing in radians from (dx, dy) where dy is -lat (north is up)
function bearingAngle(dx, dy) {
    return Math.atan2(dy, dx);
}

// Helper: angular difference normalized to [-PI, PI]
function angularDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return d;
}

// Compute corridors (shared edges) from descriptor sequences
function computeCorridors(seqs, routeOrder) {
    const edgeRoutes = new Map();
    for (const s of seqs || []) {
        const keys = s.nodeKeys || [];
        for (let i = 1; i < keys.length; i++) {
            if (keys[i - 1] === keys[i]) continue;
            const ek = directedEdgeKey(String(keys[i - 1]), String(keys[i]));
            if (!edgeRoutes.has(ek)) edgeRoutes.set(ek, new Set());
            edgeRoutes.get(ek).add(s.routeKey);
        }
    }
    const ordered = (set) => (routeOrder || []).filter((k) => set.has(k));
    return { edgeRoutes, ordered };
}

// Project stops to flat meters (gx, gy) using cosLat
function projectStops(stopsById, nodeKeys, descs, centerLL, cosLat) {
    const gxgy = new Map(); // key -> {gx, gy, lat, lon}
    
    // Collect all node keys from descriptors
    const allKeys = new Set();
    for (const d of descs) {
        for (const k of d.keys) allKeys.add(k);
    }
    
    // Get lat/lon for each key (use representative stop)
    const repByKey = new Map();
    for (const d of descs) {
        for (let i = 0; i < d.keys.length; i++) {
            const k = d.keys[i];
            if (!repByKey.has(k)) {
                const ref = d.seq.refs.find(r => r.id === d.keys[i]);
                if (ref) repByKey.set(k, ref.id);
            }
        }
    }
    
    for (const k of allKeys) {
        const repId = repByKey.get(k);
        const stop = repId ? stopsById[repId] : null;
        if (!stop || stop.lat == null || stop.lon == null) continue;
        const gx = (stop.lon - centerLL.lon) * cosLat * 111.32 * 1000; // meters
        const gy = -(stop.lat - centerLL.lat) * 111.32 * 1000; // meters, north is -y
        gxgy.set(k, { gx, gy, lat: stop.lat, lon: stop.lon, repId });
    }
    
    return { gxgy, repByKey };
}

// Compute median adjacent-hop distance in km
function medianHopKm(descs, gxgy, stopsById) {
    const hops = [];
    for (const d of descs) {
        for (let i = 1; i < d.keys.length; i++) {
            const a = d.keys[i - 1], b = d.keys[i];
            const ga = gxgy.get(a), gb = gxgy.get(b);
            if (ga && gb) {
                const distM = Math.hypot(gb.gx - ga.gx, gb.gy - ga.gy);
                hops.push(distM / 1000);
            }
        }
    }
    return median(hops) || 0.5; // default 0.5 km if no hops
}

// Step A: Quantize stops onto integer grid
function quantizeToGrid(gxgy, scaleKmPerCell) {
    const grid = new Map(); // key -> {col, row}
    const occupied = new Map(); // "col,row" -> key
    
    for (const [key, pos] of gxgy.entries()) {
        let col = Math.round(pos.gx / (scaleKmPerCell * 1000));
        let row = Math.round(pos.gy / (scaleKmPerCell * 1000));
        
        // Handle collisions: nudge by ±1 toward true geographic side
        const cellKey = `${col},${row}`;
        if (occupied.has(cellKey)) {
            // Try nudging toward the true geographic direction
            const dx = pos.gx / (scaleKmPerCell * 1000) - col;
            const dy = pos.gy / (scaleKmPerCell * 1000) - row;
            
            // Try candidates in order of closeness to true position
            const candidates = [];
            for (const dc of [-1, 0, 1]) {
                for (const dr of [-1, 0, 1]) {
                    if (dc === 0 && dr === 0) continue;
                    const nc = col + dc, nr = row + dr;
                    const nk = `${nc},${nr}`;
                    if (!occupied.has(nk)) {
                        const dist = Math.hypot(nc - pos.gx/(scaleKmPerCell*1000), nr - pos.gy/(scaleKmPerCell*1000));
                        candidates.push({ col: nc, row: nr, dist });
                    }
                }
            }
            candidates.sort((a, b) => a.dist - b.dist);
            if (candidates.length) {
                col = candidates[0].col;
                row = candidates[0].row;
            } else {
                // Spiral outward (rare)
                let found = false;
                for (let r = 2; r < 10 && !found; r++) {
                    for (let dc = -r; dc <= r && !found; dc++) {
                        for (let dr = -r; dr <= r && !found; dr++) {
                            const nc = col + dc, nr = row + dr;
                            if (!occupied.has(`${nc},${nr}`)) {
                                col = nc; row = nr; found = true;
                            }
                        }
                    }
                }
            }
        }
        
        grid.set(key, { col, row });
        occupied.set(`${col},${row}`, key);
    }
    
    return grid;
}

// Step B: Align straight corridors onto shared row/col
function alignCorridors(grid, gxgy, descs, edgeRoutes) {
    const pos = new Map(grid); // mutable copy
    
    // Find straight runs in each descriptor
    for (const d of descs) {
        const keys = d.keys;
        if (keys.length < 3) continue;
        
        let runStart = 0;
        let cumulativeAngle = 0;
        let prevAngle = null;
        
        for (let i = 1; i < keys.length; i++) {
            const ga = gxgy.get(keys[i - 1]);
            const gb = gxgy.get(keys[i]);
            if (!ga || !gb) {
                // Break run
                alignRun(keys.slice(runStart, i), pos, gxgy);
                runStart = i;
                cumulativeAngle = 0;
                prevAngle = null;
                continue;
            }
            
            const ang = bearingAngle(gb.gx - ga.gx, gb.gy - ga.gy);
            
            if (prevAngle !== null) {
                cumulativeAngle += Math.abs(angularDiff(ang, prevAngle));
                if (cumulativeAngle > 35 * Math.PI / 180) {
                    // Break at turn
                    alignRun(keys.slice(runStart, i), pos, gxgy);
                    runStart = i - 1;
                    cumulativeAngle = 0;
                }
            }
            
            // Check for terminal/fork/merge (degree > 2)
            const deg = degreeOf(keys[i], descs);
            if (deg > 2 && i > runStart + 1) {
                alignRun(keys.slice(runStart, i), pos, gxgy);
                runStart = i;
                cumulativeAngle = 0;
            }
            
            prevAngle = ang;
            
            // Check route-set change
            if (i < keys.length - 1) {
                const ek1 = directedEdgeKey(String(keys[i - 1]), String(keys[i]));
                const ek2 = directedEdgeKey(String(keys[i]), String(keys[i + 1]));
                const set1 = edgeRoutes.get(ek1);
                const set2 = edgeRoutes.get(ek2);
                if (set1 && set2 && set1.size !== set2.size) {
                    // Different route sets - break (simplified check)
                }
            }
        }
        alignRun(keys.slice(runStart), pos, gxgy);
    }
    
    return pos;
}

function degreeOf(key, descs) {
    let deg = 0;
    const seen = new Set();
    for (const d of descs) {
        for (let i = 0; i < d.keys.length; i++) {
            if (d.keys[i] === key) {
                if (i > 0) {
                    const ek = directedEdgeKey(String(d.keys[i-1]), String(key));
                    if (!seen.has(ek)) { seen.add(ek); deg++; }
                }
                if (i < d.keys.length - 1) {
                    const ek = directedEdgeKey(String(key), String(d.keys[i+1]));
                    if (!seen.has(ek)) { seen.add(ek); deg++; }
                }
            }
        }
    }
    return deg;
}

function alignRun(keys, pos, gxgy) {
    if (keys.length < 2) return;
    
    // Determine if horizontal-dominant or vertical-dominant
    let totalDx = 0, totalDy = 0;
    for (let i = 1; i < keys.length; i++) {
        const ga = gxgy.get(keys[i-1]), gb = gxgy.get(keys[i]);
        if (ga && gb) {
            totalDx += Math.abs(gb.gx - ga.gx);
            totalDy += Math.abs(gb.gy - ga.gy);
        }
    }
    const isHorizontal = totalDx >= totalDy;
    
    if (isHorizontal) {
        // Align on shared row: use median row
        const rows = keys.map(k => pos.get(k)?.row).filter(v => v != null);
        if (!rows.length) return;
        const targetRow = median(rows);
        
        // Sort by gx to ensure monotonic spacing
        const sorted = [...keys].sort((a, b) => {
            const ga = gxgy.get(a), gb = gxgy.get(b);
            return (ga?.gx || 0) - (gb?.gx || 0);
        });
        
        let prevCol = -Infinity;
        for (const k of sorted) {
            const p = pos.get(k);
            if (!p) continue;
            p.row = Math.round(targetRow);
            // Ensure monotonic >= 1 apart
            if (p.col <= prevCol) p.col = prevCol + 1;
            prevCol = p.col;
        }
    } else {
        // Align on shared col: use median col
        const cols = keys.map(k => pos.get(k)?.col).filter(v => v != null);
        if (!cols.length) return;
        const targetCol = median(cols);
        
        // Sort by gy to ensure monotonic spacing
        const sorted = [...keys].sort((a, b) => {
            const ga = gxgy.get(a), gb = gxgy.get(b);
            return (ga?.gy || 0) - (gb?.gy || 0);
        });
        
        let prevRow = -Infinity;
        for (const k of sorted) {
            const p = pos.get(k);
            if (!p) continue;
            p.col = Math.round(targetCol);
            if (p.row <= prevRow) p.row = prevRow + 1;
            prevRow = p.row;
        }
    }
}

// Step B continued: Handle diverging/rejoining branches
function handleBranches(pos, gxgy, descs) {
    // Find branch pairs: A -> ... -> B with two different paths
    // Simplified: for each pair of descriptors sharing endpoints, ensure spacing
    
    // Group by (startKey, endKey) pairs
    const pairMap = new Map();
    for (const d of descs) {
        if (d.keys.length < 2) continue;
        const a = d.keys[0], b = d.keys[d.keys.length - 1];
        const pk = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
        if (!pairMap.has(pk)) pairMap.set(pk, []);
        pairMap.get(pk).push(d);
    }
    
    for (const [pk, ds] of pairMap.entries()) {
        if (ds.length < 2) continue;
        
        // Check if they actually diverge (different intermediate stops)
        const [a, b] = pk.split('\u0000');
        const pa = pos.get(a), pb = pos.get(b);
        if (!pa || !pb) continue;
        
        // Find longest branch intermediate count
        const maxIntermediates = Math.max(...ds.map(d => d.keys.length - 2));
        if (maxIntermediates <= 0) continue;
        
        // Ensure grid distance between A and B fits longest branch
        const dx = Math.abs(pb.col - pa.col);
        const dy = Math.abs(pb.row - pa.row);
        const manhattan = dx + dy;
        
        // Need at least maxIntermediates + 1 steps (monotonic path)
        if (manhattan < maxIntermediates + 1) {
            // Shift B away from A monotonically
            const ga = gxgy.get(a), gb = gxgy.get(b);
            if (!ga || !gb) continue;
            
            const need = (maxIntermediates + 1) - manhattan;
            const dirX = pb.col >= pa.col ? 1 : -1;
            const dirY = pb.row >= pa.row ? 1 : -1;
            
            // Prefer shifting in dominant direction
            if (Math.abs(gb.gx - ga.gx) >= Math.abs(gb.gy - ga.gy)) {
                pb.col += dirX * need;
            } else {
                pb.row += dirY * need;
            }
            
            // Shift all nodes beyond B in that direction (monotonic shift)
            shiftBeyond(pos, b, dirX, dirY, need, Math.abs(gb.gx - ga.gx) >= Math.abs(gb.gy - ga.gy));
        }
        
        // Offset diverging branch perpendicular by 1-2 cells on true geographic side
        // Find the branch that diverges most from straight line
        for (const d of ds) {
            if (d.keys.length <= 2) continue;
            // Check intermediate nodes
            for (let i = 1; i < d.keys.length - 1; i++) {
                const k = d.keys[i];
                const p = pos.get(k);
                const g = gxgy.get(k);
                if (!p || !g) continue;
                
                // Compute expected position on straight line A->B
                const ga = gxgy.get(a), gb = gxgy.get(b);
                if (!ga || !gb) continue;
                
                const t = i / (d.keys.length - 1);
                const expGx = ga.gx + t * (gb.gx - ga.gx);
                const expGy = ga.gy + t * (gb.gy - ga.gy);
                
                const offsetX = g.gx - expGx;
                const offsetY = g.gy - expGy;
                
                // If offset is significant, nudge perpendicular
                const perpDist = Math.hypot(offsetX, offsetY);
                if (perpDist > 500) { // > 500m from straight line
                    // Determine perpendicular direction
                    const lineDx = gb.gx - ga.gx, lineDy = gb.gy - ga.gy;
                    const lineLen = Math.hypot(lineDx, lineDy) || 1;
                    const perpX = -lineDy / lineLen;
                    const perpY = lineDx / lineLen;
                    
                    const side = (offsetX * perpX + offsetY * perpY) >= 0 ? 1 : -1;
                    
                    // Offset by 1 cell in perpendicular direction (grid)
                    // Convert perp to grid: if line is mostly horizontal, offset in row
                    if (Math.abs(lineDx) >= Math.abs(lineDy)) {
                        // Horizontal line, offset in row
                        p.row += side * 1;
                    } else {
                        // Vertical line, offset in col
                        p.col += side * 1;
                    }
                }
            }
        }
    }
}

function shiftBeyond(pos, pivotKey, dirX, dirY, amount, isColShift) {
    const pivot = pos.get(pivotKey);
    if (!pivot) return;
    
    for (const [k, p] of pos.entries()) {
        if (isColShift) {
            if (dirX > 0 && p.col > pivot.col) p.col += amount;
            else if (dirX < 0 && p.col < pivot.col) p.col -= amount;
        } else {
            if (dirY > 0 && p.row > pivot.row) p.row += amount;
            else if (dirY < 0 && p.row < pivot.row) p.row -= amount;
        }
    }
}

// Step C: Normalize empty grid gaps
function normalizeGaps(pos) {
    if (!pos.size) return pos;
    
    // Find occupied cols and rows
    const cols = new Set();
    const rows = new Set();
    for (const p of pos.values()) {
        cols.add(p.col);
        rows.add(p.row);
    }
    
    const sortedCols = [...cols].sort((a, b) => a - b);
    const sortedRows = [...rows].sort((a, b) => a - b);
    
    // Build remapping: collapse gaps >= 3 down to 1
    const colMap = new Map();
    let newCol = sortedCols[0];
    colMap.set(sortedCols[0], newCol);
    for (let i = 1; i < sortedCols.length; i++) {
        const gap = sortedCols[i] - sortedCols[i-1] - 1; // empty cells between
        if (gap >= 3) {
            newCol += 2; // 1 empty cell + steps to next occupied
        } else {
            newCol += gap + 1;
        }
        colMap.set(sortedCols[i], newCol);
    }
    
    const rowMap = new Map();
    let newRow = sortedRows[0];
    rowMap.set(sortedRows[0], newRow);
    for (let i = 1; i < sortedRows.length; i++) {
        const gap = sortedRows[i] - sortedRows[i-1] - 1;
        if (gap >= 3) {
            newRow += 2;
        } else {
            newRow += gap + 1;
        }
        rowMap.set(sortedRows[i], newRow);
    }
    
    // Apply remapping
    const result = new Map();
    for (const [k, p] of pos.entries()) {
        result.set(k, { col: colMap.get(p.col), row: rowMap.get(p.row) });
    }
    
    return result;
}

// Step D: Connect stops with 90° H/V + 45° for triangles
function buildConnections(pos, descs, gxgy) {
    // Build adjacency for triangle detection
    const adj = new Map();
    const addAdj = (a, b) => {
        if (!adj.has(a)) adj.set(a, new Set());
        if (!adj.has(b)) adj.set(b, new Set());
        adj.get(a).add(b);
        adj.get(b).add(a);
    };
    
    const edges = new Map(); // ek -> {a, b, descs: []}
    for (const d of descs) {
        for (let i = 1; i < d.keys.length; i++) {
            const a = d.keys[i-1], b = d.keys[i];
            if (a === b) continue;
            addAdj(a, b);
            const ek = directedEdgeKey(String(a), String(b));
            if (!edges.has(ek)) edges.set(ek, { a, b, descs: [] });
            edges.get(ek).descs.push(d);
        }
    }
    
    // Find triangles (3-cycles)
    const triangleEdges = new Set();
    for (const [ek, e] of edges.entries()) {
        const { a, b } = e;
        // Common neighbors of a and b form triangle
        const na = adj.get(a) || new Set();
        const nb = adj.get(b) || new Set();
        for (const c of na) {
            if (nb.has(c) && c !== a && c !== b) {
                triangleEdges.add(ek);
                triangleEdges.add(directedEdgeKey(String(a), String(c)));
                triangleEdges.add(directedEdgeKey(String(b), String(c)));
                break;
            }
        }
    }
    
    // For each edge, determine path points
    const edgePaths = new Map(); // ek -> [{x,y}, ...] in pixels
    for (const [ek, e] of edges.entries()) {
        const pa = pos.get(e.a), pb = pos.get(e.b);
        if (!pa || !pb) continue;
        
        const ax = pa.col * CELL_PX, ay = pa.row * CELL_PX;
        const bx = pb.col * CELL_PX, by = pb.row * CELL_PX;
        const dc = pb.col - pa.col, dr = pb.row - pa.row;
        
        let pts;
        const isAligned = dc === 0 || dr === 0;
        const is45 = Math.abs(dc) === Math.abs(dr);
        
        if (isAligned) {
            // Straight H or V
            pts = [{ x: ax, y: ay }, { x: bx, y: by }];
        } else if (is45 && triangleEdges.has(ek)) {
            // Exact 45° diagonal for triangle
            pts = [{ x: ax, y: ay }, { x: bx, y: by }];
        } else if (is45 && needsDiagonal(e.a, e.b, pos, adj, edges, gxgy)) {
            // 45° diagonal with possible stub
            pts = diagonalPath(ax, ay, bx, by, dc, dr);
        } else {
            // L-corner
            pts = lCornerPath(ax, ay, bx, by, e.a, e.b, descs, pos, gxgy);
        }
        
        edgePaths.set(ek, pts);
    }
    
    return { edgePaths, triangleEdges, adj };
}

function needsDiagonal(a, b, pos, adj, edges, gxgy) {
    const pa = pos.get(a), pb = pos.get(b);
    if (!pa || !pb) return false;
    
    const dc = pb.col - pa.col, dr = pb.row - pa.row;
    if (Math.abs(dc) !== Math.abs(dr)) return false;
    
    // Check if junction has > 4 branches
    const degA = (adj.get(a) || new Set()).size;
    const degB = (adj.get(b) || new Set()).size;
    if (degA > 4 || degB > 4) return true;
    
    // Check real diagonal street bearing (~30°-60°)
    const ga = gxgy.get(a), gb = gxgy.get(b);
    if (ga && gb) {
        const dx = gb.gx - ga.gx, dy = gb.gy - ga.gy;
        const bearing = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI) % 180;
        const angleFromHorizontal = Math.min(bearing, 180 - bearing);
        if (angleFromHorizontal >= 30 && angleFromHorizontal <= 60) {
            // Check if both L-corners collide (simplified: check if corners occupied)
            const ax = pa.col * CELL_PX, ay = pa.row * CELL_PX;
            const bx = pb.col * CELL_PX, by = pb.row * CELL_PX;
            const corner1 = { x: bx, y: ay };
            const corner2 = { x: ax, y: by };
            
            const occupied = new Set();
            for (const p of pos.values()) {
                occupied.add(`${p.col * CELL_PX},${p.row * CELL_PX}`);
            }
            
            const c1Hit = occupied.has(`${corner1.x},${corner1.y}`);
            const c2Hit = occupied.has(`${corner2.x},${corner2.y}`);
            
            if (c1Hit && c2Hit) return true;
        }
    }
    
    return false;
}

function diagonalPath(ax, ay, bx, by, dc, dr) {
    // Exact 45° if possible, else add short H/V stub
    if (Math.abs(dc) === Math.abs(dr)) {
        return [{ x: ax, y: ay }, { x: bx, y: by }];
    }
    // Add stub along longer axis then diagonal
    const diagSteps = Math.min(Math.abs(dc), Math.abs(dr));
    const stubX = Math.sign(dc) * (Math.abs(dc) - diagSteps) * CELL_PX;
    const stubY = Math.sign(dr) * (Math.abs(dr) - diagSteps) * CELL_PX;
    
    if (Math.abs(dc) > Math.abs(dr)) {
        return [
            { x: ax, y: ay },
            { x: ax + stubX, y: ay },
            { x: bx, y: by }
        ];
    } else {
        return [
            { x: ax, y: ay },
            { x: ax, y: ay + stubY },
            { x: bx, y: by }
        ];
    }
}

function lCornerPath(ax, ay, bx, by, aKey, bKey, descs, pos, gxgy) {
    // Two candidates: (bx, ay) and (ax, by)
    const c1 = { x: bx, y: ay };
    const c2 = { x: ax, y: by };
    
    // Score by: continues incoming direction, avoids nodes, closer to geographic midpoint
    const ga = gxgy.get(aKey), gb = gxgy.get(bKey);
    let score1 = 0, score2 = 0;
    
    // Geographic midpoint
    if (ga && gb) {
        const midGx = (ga.gx + gb.gx) / 2;
        const midGy = (ga.gy + gb.gy) / 2;
        
        // Convert corners to grid coords for distance comparison (simplified)
        const c1Gx = (c1.x / CELL_PX) * 1000; // approximate
        const c1Gy = (c1.y / CELL_PX) * 1000;
        const c2Gx = (c2.x / CELL_PX) * 1000;
        const c2Gy = (c2.y / CELL_PX) * 1000;
        
        // This is approximate since grid scale differs, but relative ordering works
        score1 += Math.hypot(c1Gx - midGx, c1Gy - midGy) * 0.001;
        score2 += Math.hypot(c2Gx - midGx, c2Gy - midGy) * 0.001;
    }
    
    // Avoid other nodes
    const occupied = new Set();
    for (const [k, p] of pos.entries()) {
        if (k !== aKey && k !== bKey) {
            occupied.add(`${p.col * CELL_PX},${p.row * CELL_PX}`);
        }
    }
    if (occupied.has(`${c1.x},${c1.y}`)) score1 += 10000;
    if (occupied.has(`${c2.x},${c2.y}`)) score2 += 10000;
    
    // Continue incoming direction (check descriptor containing this edge)
    for (const d of descs) {
        for (let i = 1; i < d.keys.length; i++) {
            if ((d.keys[i-1] === aKey && d.keys[i] === bKey) || 
                (d.keys[i-1] === bKey && d.keys[i] === aKey)) {
                // Has incoming edge at aKey (if i > 1)
                if (i > 1) {
                    const prevKey = d.keys[i-2];
                    const pp = pos.get(prevKey);
                    const pa = pos.get(aKey);
                    if (pp && pa) {
                        const inDx = Math.sign(pa.col - pp.col);
                        const inDy = Math.sign(pa.row - pp.row);
                        
                        // Corner1 goes horizontal first (bx, ay)
                        const c1Dx = Math.sign(bx - ax);
                        const c1Dy = 0;
                        // Corner2 goes vertical first (ax, by)
                        const c2Dx = 0;
                        const c2Dy = Math.sign(by - ay);
                        
                        if (inDx !== 0 && c1Dx === inDx && inDy !== 0) score1 -= 100;
                        if (inDx !== 0 && c2Dx === inDx) score2 -= 100;
                        if (inDy !== 0 && c2Dy === inDy) score2 -= 100;
                        if (inDy !== 0 && c1Dy === inDy) score1 -= 100;
                    }
                }
                break;
            }
        }
    }
    
    const corner = score1 <= score2 ? c1 : c2;
    return [{ x: ax, y: ay }, corner, { x: bx, y: by }];
}

// Main entry point
export function layoutMetroGrid(descriptors, ctx, options = {}) {
    const { hubStopId } = options;
    const stopsById = ctx.stopsById || {};
    
    // Sort descriptors canonically by route key
    const sortedDescs = [...descriptors].sort((a, b) => {
        const ka = String(a.entry.key), kb = String(b.entry.key);
        if (ka < kb) return -1;
        if (ka > kb) return 1;
        return (a.order || 0) - (b.order || 0);
    });
    
    // Compute center for projection
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const d of sortedDescs) {
        for (const k of d.keys) {
            const s = stopsById[k];
            if (s && s.lat != null && s.lon != null) {
                minLat = Math.min(minLat, s.lat);
                maxLat = Math.max(maxLat, s.lat);
                minLon = Math.min(minLon, s.lon);
                maxLon = Math.max(maxLon, s.lon);
            }
        }
    }
    if (!Number.isFinite(minLat)) {
        minLat = 54.7; maxLat = 54.8; minLon = 55.9; maxLon = 56.0;
    }
    const centerLL = { lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2 };
    const cosLat = Math.cos(centerLL.lat * Math.PI / 180);
    
    // Step A: Project & quantize
    const { gxgy } = projectStops(stopsById, null, sortedDescs, centerLL, cosLat);
    const medKm = medianHopKm(sortedDescs, gxgy, stopsById);
    const scaleKmPerCell = medKm || 0.5;
    
    let pos = quantizeToGrid(gxgy, scaleKmPerCell);
    
    // Step B: Align corridors & handle branches
    const { edgeRoutes } = computeCorridors(
        sortedDescs.map(d => ({ routeKey: d.entry.key, nodeKeys: d.keys })),
        [...new Set(sortedDescs.map(d => d.entry.key))]
    );
    pos = alignCorridors(pos, gxgy, sortedDescs, edgeRoutes);
    
    // Re-quantize after alignment to fix any collisions (should be rare)
    let occupied = new Set();
    for (const [k, p] of pos.entries()) {
        const ck = `${p.col},${p.row}`;
        if (occupied.has(ck)) {
            // Nudge
            p.col += 1;
            occupied.add(`${p.col},${p.row}`);
        } else {
            occupied.add(ck);
        }
    }
    
    handleBranches(pos, gxgy, sortedDescs);
    
    // Step C: Normalize gaps
    pos = normalizeGaps(pos);
    
    // Hub mode: shift so hub is at (0,0)
    if (hubStopId) {
        // Find hub key (the descriptor key containing hubStopId at start)
        let hubKey = null;
        for (const d of sortedDescs) {
            if (d.stops[0] === hubStopId) {
                hubKey = d.keys[0];
                break;
            }
        }
        if (hubKey && pos.has(hubKey)) {
            const hp = pos.get(hubKey);
            for (const p of pos.values()) {
                p.col -= hp.col;
                p.row -= hp.row;
            }
        }
    }
    
    // Convert to pixels
    const pixelPos = new Map();
    for (const [k, p] of pos.entries()) {
        pixelPos.set(k, { x: p.col * CELL_PX, y: p.row * CELL_PX, col: p.col, row: p.row });
    }
    
    // Step D: Build connections
    const { edgePaths, triangleEdges } = buildConnections(pos, sortedDescs, gxgy);
    
    // Build branches with pixel points (including L-corner intermediate points)
    const branches = [];
    for (const d of sortedDescs) {
        const pts = [];
        for (let i = 0; i < d.keys.length; i++) {
            const k = d.keys[i];
            const p = pixelPos.get(k);
            if (!p) continue;
            
            if (i === 0) {
                pts.push({ x: p.x, y: p.y });
            } else {
                const prevK = d.keys[i-1];
                const ek = directedEdgeKey(String(prevK), String(k));
                const path = edgePaths.get(ek);
                if (path) {
                    // Path includes start point; skip first if duplicate
                    for (let j = 1; j < path.length; j++) {
                        pts.push(path[j]);
                    }
                } else {
                    pts.push({ x: p.x, y: p.y });
                }
            }
        }
        branches.push({
            entry: d.entry,
            seq: d.seq,
            pts,
            stops: d.stops,
            nodeKeys: d.keys,
            endKeys: d.endKeys,
            // Map from node index to pts index (for node lookup)
            nodePtIndex: (() => {
                const map = new Map();
                let ptIdx = 0;
                for (let i = 0; i < d.keys.length; i++) {
                    if (i === 0) {
                        map.set(i, 0);
                        ptIdx = 1;
                    } else {
                        const prevK = d.keys[i-1];
                        const ek = directedEdgeKey(String(prevK), String(d.keys[i]));
                        const path = edgePaths.get(ek);
                        const pathLen = path ? path.length - 1 : 1;
                        map.set(i, ptIdx + pathLen - 1);
                        ptIdx += pathLen;
                    }
                }
                return map;
            })(),
        });
    }
    
    // Compute shared edges and bundle info
    const sharedEdges = new Set();
    for (const [ek, set] of edgeRoutes.entries()) {
        if (set.size >= 2) sharedEdges.add(ek);
    }
    
    // Max routes at node (for capsule span)
    const nodeRouteCount = new Map();
    for (const d of sortedDescs) {
        for (const k of d.keys) {
            if (!nodeRouteCount.has(k)) nodeRouteCount.set(k, new Set());
            nodeRouteCount.get(k).add(d.entry.key);
        }
    }
    
    // Build node info with bundle spans and label hints
    const nodeInfo = new Map();
    for (const [k, p] of pixelPos.entries()) {
        const routeSet = nodeRouteCount.get(k) || new Set();
        const maxRoutes = routeSet.size;
        
        // Count shared incident edges
        let sharedCount = 0;
        for (const ek of sharedEdges) {
            const [a, b] = ek.split('\u0000');
            if (a === k || b === k) sharedCount++;
        }
        
        // Determine if end stop (from descriptors)
        let isEnd = false;
        for (const d of sortedDescs) {
            if (d.endKeys && d.endKeys.has(k)) { isEnd = true; break; }
        }
        
        // Find incident segment directions for bundle angle and label rotation
        let bundleAngleDeg = 0;
        let metroDefaultRotation = 0;
        let metroLabelAngle = 0;
        let metroLabelHint = null;
        
        // Find a branch containing this node to get direction
        for (const br of branches) {
            const idx = br.nodeKeys.indexOf(k);
            if (idx >= 0) {
                const ptIdx = br.nodePtIndex.get(idx);
                const pt = br.pts[ptIdx];
                if (pt) {
                    // Next point direction
                    const nextPt = br.pts[ptIdx + 1] || br.pts[ptIdx - 1];
                    if (nextPt) {
                        const dx = nextPt.x - pt.x, dy = nextPt.y - pt.y;
                        metroLabelAngle = Math.atan2(dy, dx) * 180 / Math.PI;
                        
                        // Bundle angle: 90 on horizontal corridors, 0 on vertical
                        const isHoriz = Math.abs(dx) > Math.abs(dy);
                        bundleAngleDeg = isHoriz ? 90 : 0;
                        
                        // Label rotation: horizontal corridors tilt ±45° if dense, vertical stays 0°
                        // Simplified: check if horizontal segment
                        if (isHoriz) {
                            // Horizontal: default rotation depends on density (neighbor distance)
                            // If neighbors are close (dense), tilt; else 0
                            // For now, set 0 and let placeLabels fallback handle collisions
                            metroDefaultRotation = 0;
                            metroLabelHint = dy < 0 ? 'above' : 'below';
                        } else {
                            metroDefaultRotation = 0; // vertical stays horizontal
                        }
                    }
                }
                break;
            }
        }
        
        const radius = isEnd ? 6.5 : 5.5;
        const bundleSpan = (maxRoutes > 1 && sharedCount >= 1 && !isEnd) 
            ? (maxRoutes - 1) * BUNDLE_OFFSET_PX + radius * 2 + 4 
            : 0;
        
        nodeInfo.set(k, {
            bundleSpan,
            bundleAngleDeg,
            metroDefaultRotation,
            metroLabelAngle,
            metroLabelHint,
            isSharedStop: sharedCount >= 2 && maxRoutes >= 2,
            sharedCount,
            maxRoutes,
        });
    }
    
    return {
        branches,
        pixelPos,
        gridPos: pos,
        edgePaths,
        sharedEdges,
        edgeRoutes,
        nodeInfo,
        triangleEdges,
    };
}
