// schemeEditor.js — the Schemes tab's SVG edit layer.
//
// Pure state/geometry helpers plus DOM appliers. Edits are a per-stop map:
//   { [stopKey]: { dx, dy, shape?, rotation? } }
// The same functions edit the live preview and a freshly rendered SVG copy
// (for export), so what the user sees is what they download.

const SVG_NS = 'http://www.w3.org/2000/svg';

export const MARKER_GRID_PX = 8;
const PATH_MATCH_RADIUS = 10;
const SHAPES = new Set(['dot', 'square', 'triangle']);

function fmt(v) {
    const n = Math.round((Number(v) || 0) * 100) / 100;
    return String(Object.is(n, -0) ? 0 : n);
}

function num(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

// Snap the stop's CENTER to the marker grid, so two stops dragged near each
// other line up on whole grid steps regardless of where they started.
export function snapMarkerDelta(baseX, baseY, rawDx, rawDy, step = MARKER_GRID_PX) {
    const s = Math.max(1, Number(step) || MARKER_GRID_PX);
    const tx = num(baseX) + num(rawDx);
    const ty = num(baseY) + num(rawDy);
    const sx = Math.round(tx / s) * s;
    const sy = Math.round(ty / s) * s;
    const dx = sx - num(baseX);
    const dy = sy - num(baseY);
    return { dx: Object.is(dx, -0) ? 0 : dx, dy: Object.is(dy, -0) ? 0 : dy };
}

// Stable identity for the scheme currently on screen. Edits must not leak
// from one route selection to another or between thermometer and geographic.
export function schemeEditsKey(parts = {}) {
    if (parts.mode === 'thermometer') {
        return ['thermometer', parts.thermoKey || '', parts.collapse ? '1' : '0'].join('|');
    }
    const checked = [...(parts.checked || [])].map(String).sort().join(',');
    return [
        parts.mode || '',
        parts.selMode || 'routes',
        parts.focalStopId || '',
        parts.includeOpposite ? '1' : '0',
        parts.firstNEnabled ? `n${parts.firstN || ''}` : '',
        checked,
    ].join('|');
}

export function sanitizeMarkerEdits(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!key || !value || typeof value !== 'object') continue;
        const m = {};
        if (Number.isFinite(Number(value.dx))) m.dx = num(value.dx);
        if (Number.isFinite(Number(value.dy))) m.dy = num(value.dy);
        if (SHAPES.has(value.shape)) m.shape = value.shape;
        if (Number.isFinite(Number(value.rotation))) {
            m.rotation = ((num(value.rotation) % 360) + 360) % 360;
        }
        if (Number.isFinite(Number(value.labelDx)) && Number(value.labelDx) !== 0) {
            m.labelDx = Math.max(-400, Math.min(400, num(value.labelDx)));
        }
        if (Number.isFinite(Number(value.labelDy)) && Number(value.labelDy) !== 0) {
            m.labelDy = Math.max(-400, Math.min(400, num(value.labelDy)));
        }
        if (value.markerSlots && typeof value.markerSlots === 'object' && !Array.isArray(value.markerSlots)) {
            const slots = {};
            for (const [rid, slot] of Object.entries(value.markerSlots)) {
                const n = Number(slot);
                if (!rid || !Number.isFinite(n)) continue;
                slots[String(rid)] = Math.max(-100, Math.min(100, Math.round(n)));
            }
            if (Object.keys(slots).length) m.markerSlots = slots;
        }
        if (Object.keys(m).length) out[key] = m;
    }
    return out;
}

function keyOf(el) {
    return el.getAttribute('data-node-key') || el.getAttribute('data-stop-id') || '';
}

function isMetroEl(el) {
    return !!el && el.classList && el.classList.contains('metro-stop');
}

function parseTranslate(transform) {
    const s = String(transform || '');
    const m = s.match(/translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)\s*\)/);
    if (!m) return { x: 0, y: 0, rest: s.trim(), present: false };
    return { x: Number(m[1]) || 0, y: Number(m[2]) || 0, rest: s.replace(m[0], '').trim(), present: true };
}

function listMarkers(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return [...root.querySelectorAll('.scheme-stop, .metro-stop')];
}

function findMarker(root, key) {
    for (const el of listMarkers(root)) {
        if (keyOf(el) === String(key)) return el;
    }
    return null;
}

function primaryShape(group) {
    if (!group) return null;
    const candidates = [...group.querySelectorAll('circle, rect, polygon')];
    return candidates.find((sh) => sh.classList && sh.classList.contains('stop-end'))
        || candidates.find((sh) => sh.classList && sh.classList.contains('stop-oneway'))
        || candidates.find((sh) => sh.tagName.toLowerCase() === 'circle'
            && !(sh.classList && sh.classList.contains('shared-station-pill'))
            && sh.getAttribute('fill') !== 'none')
        || candidates.find((sh) => !(sh.classList && sh.classList.contains('shared-station-pill')))
        || null;
}

function shapeCenter(shape) {
    if (!shape) return { x: 0, y: 0 };
    const tag = shape.tagName.toLowerCase();
    if (tag === 'circle') return { x: num(shape.getAttribute('cx')), y: num(shape.getAttribute('cy')) };
    if (tag === 'rect') {
        return {
            x: num(shape.getAttribute('x')) + num(shape.getAttribute('width')) / 2,
            y: num(shape.getAttribute('y')) + num(shape.getAttribute('height')) / 2,
        };
    }
    if (tag === 'polygon') {
        const pts = (shape.getAttribute('points') || '').trim().split(/\s+/)
            .map((p) => p.split(',').map((v) => num(v)))
            .filter((p) => p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (!pts.length) return { x: 0, y: 0 };
        if (pts.length === 3) {
            // A one-way triangle is three points on a circle around the stop,
            // so its circumcenter is the stop position (the centroid is not).
            const [a, b, c] = pts;
            const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
            if (Math.abs(d) > 1e-9) {
                const a2 = a[0] * a[0] + a[1] * a[1];
                const b2 = b[0] * b[0] + b[1] * b[1];
                const c2 = c[0] * c[0] + c[1] * c[1];
                const cx = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
                const cy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
                return { x: Math.round(cx * 10) / 10, y: Math.round(cy * 10) / 10 };
            }
        }
        return {
            x: pts.reduce((a, p) => a + p[0], 0) / pts.length,
            y: pts.reduce((a, p) => a + p[1], 0) / pts.length,
        };
    }
    return { x: 0, y: 0 };
}

// Original (unedited) center of a marker element. Works on freshly rendered
// DOM and on DOM that already has an edit applied (base is cached there).
export function markerBaseCenter(el) {
    if (!el) return { x: 0, y: 0 };
    const bx = el.getAttribute('data-edit-base-x');
    const by = el.getAttribute('data-edit-base-y');
    if (bx != null && by != null) return { x: num(bx), y: num(by) };
    if (isMetroEl(el)) {
        if (el.tagName.toLowerCase() === 'circle') {
            return { x: num(el.getAttribute('cx')), y: num(el.getAttribute('cy')) };
        }
        const tr = parseTranslate(el.getAttribute('transform') || '');
        return { x: tr.x, y: tr.y };
    }
    return shapeCenter(primaryShape(el));
}

function markerVisualCenter(el, base) {
    if (isMetroEl(el)) {
        if (el.tagName.toLowerCase() === 'circle') {
            return { x: num(el.getAttribute('cx')), y: num(el.getAttribute('cy')) };
        }
        const tr = parseTranslate(el.getAttribute('transform') || '');
        return { x: tr.x, y: tr.y };
    }
    const tr = parseTranslate(el.getAttribute('transform') || '');
    return { x: base.x + (tr.present ? tr.x : 0), y: base.y + (tr.present ? tr.y : 0) };
}

function currentCenters(root) {
    return listMarkers(root).map((el) => {
        const key = keyOf(el);
        const base = markerBaseCenter(el);
        return { key, el, base, ...markerVisualCenter(el, base) };
    });
}

function applyLabelTransform(el, dx, dy) {
    const cur = el.getAttribute('transform') || '';
    const tr = parseTranslate(cur);
    const rest = tr.present ? tr.rest : cur.trim();
    const parts = [];
    if (dx || dy) parts.push(`translate(${fmt(dx)} ${fmt(dy)})`);
    if (rest) parts.push(rest);
    if (parts.length) el.setAttribute('transform', parts.join(' '));
    else el.removeAttribute('transform');
}

function matchingTextEls(root, key) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const out = [];
    for (const t of root.querySelectorAll('text.scheme-label, text.metro-label')) {
        const k = t.getAttribute('data-node-key') || t.getAttribute('data-stop-id');
        if (k === String(key)) out.push(t);
    }
    return out;
}

function matchingPills(root, key) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return [...root.querySelectorAll('g.route-pills')]
        .filter((g) => g.getAttribute('data-node-key') === String(key));
}

function createShapeOverride(el, sourceShape, base, shapeName) {
    const doc = sourceShape.ownerDocument || document;
    const make = (tag) => doc.createElementNS(SVG_NS, tag);
    const fill = sourceShape.getAttribute('fill') || '#fff';
    const stroke = sourceShape.getAttribute('stroke') || '#212529';
    const strokeWidth = sourceShape.getAttribute('stroke-width') || '1.8';
    let shape;
    if (shapeName === 'square') {
        shape = make('rect');
        const h = 6.5;
        shape.setAttribute('x', fmt(base.x - h));
        shape.setAttribute('y', fmt(base.y - h));
        shape.setAttribute('width', fmt(h * 2));
        shape.setAttribute('height', fmt(h * 2));
        shape.setAttribute('rx', '2');
    } else if (shapeName === 'triangle') {
        shape = make('polygon');
        const r = 8;
        const p = (a) => `${fmt(base.x + Math.cos(a) * r)},${fmt(base.y + Math.sin(a) * r)}`;
        shape.setAttribute('points', `${p(-Math.PI / 2)} ${p(Math.PI / 6)} ${p(Math.PI * 5 / 6)}`);
    } else {
        shape = make('circle');
        const r = sourceShape.tagName.toLowerCase() === 'circle'
            ? Math.max(4, num(sourceShape.getAttribute('r'), 5.5))
            : 5.5;
        shape.setAttribute('cx', fmt(base.x));
        shape.setAttribute('cy', fmt(base.y));
        shape.setAttribute('r', fmt(r));
    }
    shape.setAttribute('fill', fill);
    shape.setAttribute('stroke', stroke);
    shape.setAttribute('stroke-width', strokeWidth);
    shape.setAttribute('stroke-linejoin', 'round');
    shape.classList.add('edit-shape-override');
    shape.setAttribute('data-edit-shape', shapeName);
    return shape;
}

function applyMarkerEdit(el, edit) {
    const base = markerBaseCenter(el);
    el.setAttribute('data-edit-base-x', fmt(base.x));
    el.setAttribute('data-edit-base-y', fmt(base.y));
    const dx = num(edit && edit.dx);
    const dy = num(edit && edit.dy);
    const rot = num(edit && edit.rotation);
    if (isMetroEl(el)) {
        if (el.tagName.toLowerCase() === 'circle') {
            el.setAttribute('cx', fmt(base.x + dx));
            el.setAttribute('cy', fmt(base.y + dy));
        } else {
            const tr = parseTranslate(el.getAttribute('transform') || '');
            const rest = tr.rest;
            let transform = `translate(${fmt(tr.x + dx)} ${fmt(tr.y + dy)})`;
            if (rot) transform += ` rotate(${fmt(rot)})`;
            if (rest) transform += ` ${rest}`;
            el.setAttribute('transform', transform);
        }
    } else {
        el.setAttribute('transform', `translate(${fmt(dx)} ${fmt(dy)})`);
        const shape = primaryShape(el);
        if (shape) {
            let target = shape;
            const wanted = edit && SHAPES.has(edit.shape) ? edit.shape : null;
            if (wanted) {
                const override = createShapeOverride(el, shape, base, wanted);
                shape.setAttribute('display', 'none');
                shape.parentNode.appendChild(override);
                target = override;
            }
            if (rot) target.setAttribute('transform', `rotate(${fmt(rot)} ${fmt(base.x)} ${fmt(base.y)})`);
        }
    }
}

function parsePolylinePoints(el) {
    const raw = (el.getAttribute('points') || '').trim();
    if (!raw) return [];
    const pts = raw.split(/\s+/).map((pair) => {
        const [x, y] = pair.split(',').map((v) => Number(v));
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    });
    return pts.every(Boolean) ? pts : [];
}

function writePolylinePoints(el, pts) {
    el.setAttribute('points', pts.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' '));
}

function parsePathPoints(el) {
    const d = el.getAttribute('d') || '';
    const re = /([ML])\s*(-?[\d.]+)(?:,|\s)\s*(-?[\d.]+)/gi;
    const tokens = [];
    let m;
    while ((m = re.exec(d))) {
        tokens.push({ cmd: m[1].toUpperCase(), x: Number(m[2]), y: Number(m[3]) });
    }
    if (!tokens.length) return null;
    const leftover = d.replace(re, '').replace(/[\s,]+/g, '');
    if (leftover) return null;
    return tokens;
}

function writePathPoints(el, tokens) {
    el.setAttribute('d', tokens.map((t) => `${t.cmd}${fmt(t.x)},${fmt(t.y)}`).join(' '));
}

function nearestCenter(p, centers) {
    let best = null;
    let bestDist = PATH_MATCH_RADIUS;
    for (const c of centers) {
        const d = Math.hypot(p.x - c.x, p.y - c.y);
        if (d <= bestDist) { bestDist = d; best = c; }
    }
    return best;
}

function nearestShift(points, centers, dxByKey, dyByKey) {
    return points.map((p) => {
        const best = nearestCenter(p, centers);
        if (!best) return p;
        const dx = num(dxByKey.get(best.key));
        const dy = num(dyByKey.get(best.key));
        return (dx || dy) ? { x: p.x + dx, y: p.y + dy } : p;
    });
}

function shiftSchematicPaths(root, edits, centers) {
    const dxByKey = new Map();
    const dyByKey = new Map();
    for (const [key, m] of Object.entries(edits || {})) {
        dxByKey.set(key, m && Number(m.dx) || 0);
        dyByKey.set(key, m && Number(m.dy) || 0);
    }
    if (!centers.length) return;
    const routeLayer = root.querySelector ? root.querySelector('#routes') : null;
    if (!routeLayer) return;
    for (const el of routeLayer.querySelectorAll('path, polyline')) {
        if (el.tagName.toLowerCase() === 'polyline') {
            const pts = parsePolylinePoints(el);
            if (pts.length) writePolylinePoints(el, nearestShift(pts, centers, dxByKey, dyByKey));
        } else {
            const tokens = parsePathPoints(el);
            if (!tokens) continue;
            const shifted = nearestShift(tokens, centers, dxByKey, dyByKey);
            writePathPoints(el, shifted.map((p, i) => ({ ...p, x: p.x, y: p.y, cmd: tokens[i].cmd })));
        }
    }
}

function shiftMetroEdges(root, edits) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    // Move an edge endpoint with its stop: rotate the port around the stop
    // center (a rotated marker group turns its route markers), then translate.
    const movePoint = (key, p) => {
        const m = edits && edits[key];
        if (!m) return p;
        const dx = num(m.dx);
        const dy = num(m.dy);
        const rot = num(m.rotation);
        let x = p.x;
        let y = p.y;
        if (rot) {
            const marker = findMarker(root, key);
            if (marker && isMetroEl(marker) && marker.tagName.toLowerCase() !== 'circle') {
                const base = markerBaseCenter(marker);
                const rad = rot * Math.PI / 180;
                const cos = Math.cos(rad);
                const sin = Math.sin(rad);
                const vx = x - base.x;
                const vy = y - base.y;
                x = base.x + vx * cos - vy * sin;
                y = base.y + vx * sin + vy * cos;
            }
        }
        return { x: x + dx, y: y + dy };
    };
    for (const el of root.querySelectorAll('polyline.metro-edge')) {
        const from = el.getAttribute('data-from') || '';
        const to = el.getAttribute('data-to') || '';
        const fd = edits && edits[from];
        const td = edits && edits[to];
        if (!fd && !td) continue;
        const pts = parsePolylinePoints(el);
        if (pts.length < 2) continue;
        const out = pts.map((p) => ({ ...p }));
        if (fd) { const moved = movePoint(from, out[0]); out[0].x = moved.x; out[0].y = moved.y; }
        if (td) {
            const last = out.length - 1;
            const moved = movePoint(to, out[last]);
            out[last].x = moved.x;
            out[last].y = moved.y;
        }
        writePolylinePoints(el, out);
    }
}

// Apply every edit to a freshly rendered SVG root. Idempotent from a clean
// render; also used on the detached copy built for SVG/PNG export.
export function applyEditsToSvg(root, edits = {}) {
    if (!root || !edits || typeof edits !== 'object') return;
    const entries = Object.entries(edits).filter(([, m]) => m && typeof m === 'object');
    if (!entries.length) return;
    const centers = currentCenters(root);
    for (const [key, edit] of entries) {
        const el = findMarker(root, key);
        if (!el) continue;
        applyMarkerEdit(el, edit);
        const labelDx = num(edit.dx) + num(edit.labelDx);
        const labelDy = num(edit.dy) + num(edit.labelDy);
        for (const label of matchingTextEls(root, key)) applyLabelTransform(label, labelDx, labelDy);
        for (const pill of matchingPills(root, key)) {
            const dx = num(edit.dx), dy = num(edit.dy);
            if (dx || dy) pill.setAttribute('transform', `translate(${fmt(dx)} ${fmt(dy)})`);
        }
    }
    shiftSchematicPaths(root, edits, centers);
    shiftMetroEdges(root, edits);
}

// Live increment during a drag: move one stop from (fromDx,fromDy) to
// (toDx,toDy) without re-rendering the whole preview. Labels, pills and
// connected route lines follow by the same step.
export function shiftStopLive(root, key, fromDx, fromDy, toDx, toDy) {
    if (!root) return;
    const stepX = num(toDx) - num(fromDx);
    const stepY = num(toDy) - num(fromDy);
    if (!stepX && !stepY) return;
    const centers = currentCenters(root);
    const el = findMarker(root, key);
    if (!el) return;
    if (isMetroEl(el)) {
        if (el.tagName.toLowerCase() === 'circle') {
            el.setAttribute('cx', fmt(num(el.getAttribute('cx')) + stepX));
            el.setAttribute('cy', fmt(num(el.getAttribute('cy')) + stepY));
        } else {
            const tr = parseTranslate(el.getAttribute('transform') || '');
            let transform = `translate(${fmt(tr.x + stepX)} ${fmt(tr.y + stepY)})`;
            if (tr.rest) transform += ` ${tr.rest}`;
            el.setAttribute('transform', transform);
        }
    } else {
        el.setAttribute('transform', `translate(${fmt(toDx)} ${fmt(toDy)})`);
    }
    for (const label of matchingTextEls(root, key)) {
        const tr = parseTranslate(label.getAttribute('transform') || '');
        applyLabelTransform(label, (tr.present ? tr.x : 0) + stepX, (tr.present ? tr.y : 0) + stepY);
    }
    for (const pill of matchingPills(root, key)) {
        const tr = parseTranslate(pill.getAttribute('transform') || '');
        pill.setAttribute('transform', `translate(${fmt((tr.present ? tr.x : 0) + stepX)} ${fmt((tr.present ? tr.y : 0) + stepY)})`);
    }
    // Route lines: move vertices that belong to this stop.
    const routeLayer = root.querySelector ? root.querySelector('#routes') : null;
    if (routeLayer && centers.length) {
        for (const line of routeLayer.querySelectorAll('path, polyline')) {
            if (line.tagName.toLowerCase() === 'polyline') {
                const pts = parsePolylinePoints(line);
                if (!pts.length) continue;
                const shifted = pts.map((p) => {
                    const best = nearestCenter(p, centers);
                    return best && best.key === String(key) ? { x: p.x + stepX, y: p.y + stepY } : p;
                });
                writePolylinePoints(line, shifted);
            } else {
                const tokens = parsePathPoints(line);
                if (!tokens) continue;
                const shifted = tokens.map((p) => {
                    const best = nearestCenter(p, centers);
                    return best && best.key === String(key) ? { ...p, x: p.x + stepX, y: p.y + stepY } : p;
                });
                writePathPoints(line, shifted);
            }
        }
    }
    if (root.querySelectorAll) {
        for (const line of root.querySelectorAll('polyline.metro-edge')) {
            const from = line.getAttribute('data-from') === String(key);
            const to = line.getAttribute('data-to') === String(key);
            if (!from && !to) continue;
            const pts = parsePolylinePoints(line);
            if (pts.length < 2) continue;
            const out = pts.map((p) => ({ ...p }));
            if (from) { out[0].x += stepX; out[0].y += stepY; }
            if (to) { const last = out.length - 1; out[last].x += stepX; out[last].y += stepY; }
            writePolylinePoints(line, out);
        }
    }
}

export function setSelectedMarker(root, key) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('.edit-selected')) el.classList.remove('edit-selected');
    if (!key) return;
    const el = findMarker(root, key);
    if (el) el.classList.add('edit-selected');
}

export function setAnchorMarker(root, key) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('.edit-anchor')) el.classList.remove('edit-anchor');
    if (!key) return;
    const el = findMarker(root, key);
    if (el) el.classList.add('edit-anchor');
}

export function markerPositions(root) {
    return currentCenters(root).map((c) => ({ key: c.key, base: { x: c.base.x, y: c.base.y } }));
}

// Current on-canvas centers of all markers (edits already applied), for
// snapping a dragged waypoint to other stops and waypoints.
export function markerCurrentPositions(root, excludeKey = null) {
    const skip = excludeKey == null ? null : String(excludeKey);
    return currentCenters(root)
        .filter((c) => c.key && String(c.key) !== skip)
        .map((c) => ({ key: String(c.key), x: c.x, y: c.y }));
}

// Keys of the stops on the path between the anchor and the dragged stop,
// including the dragged stop and excluding the anchor. The segment graph is
// preferred so a branch is not dragged as a side effect; a marker-order
// interval is the fallback when the lines cannot be matched to markers.
export function stopsBetweenMarkers(root, anchorKey, draggedKey) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const anchor = String(anchorKey || '');
    const dragged = String(draggedKey || '');
    if (!anchor || !dragged) return [];
    if (anchor === dragged) return [dragged];

    const order = [];
    const known = new Set();
    for (const m of markerPositions(root)) {
        const key = String(m.key);
        if (!key || known.has(key)) continue;
        known.add(key);
        order.push(key);
    }
    if (!known.has(dragged)) return [];
    if (!known.has(anchor)) return [dragged];

    const centers = currentCenters(root);
    const adjacency = new Map();
    const addEdge = (a, b) => {
        if (!a || !b || a === b) return;
        if (!known.has(a) || !known.has(b)) return;
        let na = adjacency.get(a);
        if (!na) { na = new Set(); adjacency.set(a, na); }
        let nb = adjacency.get(b);
        if (!nb) { nb = new Set(); adjacency.set(b, nb); }
        na.add(b);
        nb.add(a);
    };

    for (const line of root.querySelectorAll('polyline.metro-edge')) {
        addEdge(String(line.getAttribute('data-from') || ''), String(line.getAttribute('data-to') || ''));
    }
    const routeLayer = root.querySelector('#routes');
    if (routeLayer && centers.length) {
        for (const line of routeLayer.querySelectorAll('path, polyline')) {
            const tag = line.tagName.toLowerCase();
            const pts = tag === 'polyline' ? parsePolylinePoints(line) : parsePathPoints(line);
            if (!pts || !pts.length) continue;
            let prevKey = null;
            for (let i = 0; i < pts.length; i++) {
                if (tag !== 'polyline' && i > 0 && pts[i].cmd === 'M') prevKey = null;
                const best = nearestCenter(pts[i], centers);
                const key = best ? String(best.key) : '';
                if (key) {
                    if (prevKey) addEdge(prevKey, key);
                    prevKey = key;
                }
            }
        }
    }

    const prev = new Map();
    const queue = [anchor];
    const visited = new Set([anchor]);
    while (queue.length) {
        const cur = queue.shift();
        if (cur === dragged) break;
        for (const next of adjacency.get(cur) || []) {
            if (visited.has(next)) continue;
            visited.add(next);
            prev.set(next, cur);
            queue.push(next);
        }
    }
    if (visited.has(dragged)) {
        const path = [dragged];
        let cur = dragged;
        while (cur !== anchor) {
            cur = prev.get(cur);
            if (!cur) break;
            path.push(cur);
        }
        if (cur === anchor) return path.reverse().slice(1);
    }

    const ia = order.indexOf(anchor);
    const ik = order.indexOf(dragged);
    if (ia >= 0 && ik >= 0) return ia < ik ? order.slice(ia + 1, ik + 1) : order.slice(ik, ia);
    return [dragged];
}

export function markerIsMetro(root, key) {
    const el = findMarker(root, key);
    return isMetroEl(el);
}

export function markerIsWaypoint(root, key) {
    const el = findMarker(root, key);
    return !!(el && el.classList && el.classList.contains('metro-waypoint'));
}

export function markerDisplayName(root, key) {
    if (!root || !key) return '';
    if (markerIsWaypoint(root, key)) return `Waypoint (${String(key)})`;
    for (const t of matchingTextEls(root, key)) {
        const text = (t.textContent || '').trim();
        if (text) return text;
    }
    return String(key);
}

// Move one route marker to a slot inside its stop group. Dropping on an
// occupied slot swaps the two markers; an empty slot leaves a gap.
export function moveMarkerSlot(slots, routeId, targetSlot) {
    const rid = String(routeId || '');
    const next = { ...(slots || {}) };
    const from = Number(next[rid]);
    const to = Math.round(Number(targetSlot));
    if (!rid || !Number.isFinite(from) || !Number.isFinite(to)) return next;
    const other = Object.keys(next).find((key) => key !== rid && Number(next[key]) === to);
    next[rid] = to;
    if (other) next[other] = Math.round(from);
    return next;
}

// Slot layout of a rendered Metro stop group: its origin, axis, spacing and
// the current route -> slot map. Used by the editor to drag one marker.
export function metroMarkerLayout(group) {
    if (!group || typeof group.querySelectorAll !== 'function') return null;
    const transform = group.getAttribute('transform') || '';
    const origin = parseTranslate(transform);
    let angle = Number(group.getAttribute('data-slot-axis'));
    if (!Number.isFinite(angle)) {
        const m = transform.match(/rotate\(\s*(-?[\d.]+)/);
        angle = m ? Number(m[1]) : 0;
    }
    const rad = angle * Math.PI / 180;
    const spacingRaw = Number(group.getAttribute('data-slot-spacing'));
    const spacing = Number.isFinite(spacingRaw) && spacingRaw > 0 ? spacingRaw : 8;
    const slots = {};
    for (const shape of group.querySelectorAll('[data-route-id]')) {
        const rid = String(shape.getAttribute('data-route-id') || '');
        const idx = Number(shape.getAttribute('data-slot-index'));
        if (!rid || !Number.isFinite(idx)) continue;
        slots[rid] = Math.round(idx);
    }
    const routeIds = Object.keys(slots);
    if (!routeIds.length) return null;
    const countRaw = Number(group.getAttribute('data-slot-count'));
    const count = Number.isFinite(countRaw) && countRaw > 0 ? Math.round(countRaw) : routeIds.length;
    return {
        origin: { x: origin.x, y: origin.y },
        axis: { x: Math.cos(rad), y: Math.sin(rad) },
        spacing,
        count,
        slots,
    };
}

// A transparent grey 8 px grid, drawn under the scheme content. It lives in
// user space, so it follows the editor's viewBox while panning and zooming.
export function installEditorGrid(root, step = MARKER_GRID_PX) {
    if (!root || typeof root.querySelector !== 'function' || typeof root.insertBefore !== 'function') return;
    for (const old of root.querySelectorAll('#schemeEditGrid, #schemeEditGridDefs')) old.remove();
    const doc = root.ownerDocument || document;
    const defs = doc.createElementNS(SVG_NS, 'defs');
    defs.setAttribute('id', 'schemeEditGridDefs');
    const pattern = doc.createElementNS(SVG_NS, 'pattern');
    pattern.setAttribute('id', 'schemeEditGridPattern');
    pattern.setAttribute('width', String(step));
    pattern.setAttribute('height', String(step));
    pattern.setAttribute('patternUnits', 'userSpaceOnUse');
    const line = doc.createElementNS(SVG_NS, 'path');
    line.setAttribute('d', `M ${step} 0 H 0 V ${step}`);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#6c757d');
    line.setAttribute('stroke-opacity', '0.24');
    line.setAttribute('stroke-width', '1');
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    pattern.appendChild(line);
    defs.appendChild(pattern);
    const rect = doc.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('id', 'schemeEditGrid');
    rect.setAttribute('class', 'scheme-edit-grid');
    rect.setAttribute('x', '-100000');
    rect.setAttribute('y', '-100000');
    rect.setAttribute('width', '200000');
    rect.setAttribute('height', '200000');
    rect.setAttribute('fill', 'url(#schemeEditGridPattern)');
    rect.setAttribute('pointer-events', 'none');
    let anchor = root.firstChild;
    while (anchor && anchor.nodeType !== 1) anchor = anchor.nextSibling;
    if (anchor && anchor.nodeName.toLowerCase() === 'rect' && anchor.getAttribute('fill') === '#ffffff') {
        anchor = anchor.nextSibling;
        while (anchor && anchor.nodeType !== 1) anchor = anchor.nextSibling;
    } else {
        while (anchor && (anchor.nodeName.toLowerCase() === 'defs' || anchor.id === 'background')) {
            anchor = anchor.nextSibling;
            while (anchor && anchor.nodeType !== 1) anchor = anchor.nextSibling;
        }
    }
    root.insertBefore(defs, anchor || null);
    root.insertBefore(rect, anchor || null);
}

function guideClone(el, tag) {
    const clone = el.cloneNode(false);
    clone.setAttribute('class', 'scheme-drag-guide');
    clone.setAttribute('fill', 'none');
    clone.setAttribute('stroke', '#1971c2');
    clone.setAttribute('stroke-opacity', '0.6');
    clone.setAttribute('stroke-width', '1.5');
    clone.setAttribute('stroke-dasharray', '5 4');
    clone.setAttribute('stroke-linecap', 'round');
    clone.setAttribute('stroke-linejoin', 'round');
    clone.setAttribute('vector-effect', 'non-scaling-stroke');
    clone.setAttribute('pointer-events', 'none');
    if (tag === 'polyline') clone.setAttribute('points', el.getAttribute('points') || '');
    else clone.setAttribute('d', el.getAttribute('d') || '');
    return clone;
}

// Keep copies of the segment paths that touch the stops being moved. The
// copies stay at the pre-drag positions while the live segments move.
export function captureDragGuides(root, movedKeys) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const moved = new Set([...(movedKeys || [])].map(String));
    if (!moved.size) return null;
    clearDragGuides(root);
    const doc = root.ownerDocument || document;
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'scheme-drag-guides');
    group.setAttribute('pointer-events', 'none');

    const routeLayer = root.querySelector('#routes');
    const centers = currentCenters(root);
    const movedCenters = centers.filter((c) => moved.has(String(c.key)));
    if (routeLayer && movedCenters.length) {
        for (const line of routeLayer.querySelectorAll('path, polyline')) {
            const tag = line.tagName.toLowerCase();
            const pts = tag === 'polyline' ? parsePolylinePoints(line) : parsePathPoints(line);
            if (!pts || !pts.length) continue;
            if (!pts.some((p) => nearestCenter(p, movedCenters))) continue;
            group.appendChild(guideClone(line, tag));
        }
    }
    for (const line of root.querySelectorAll('polyline.metro-edge')) {
        const from = String(line.getAttribute('data-from') || '');
        const to = String(line.getAttribute('data-to') || '');
        if (!moved.has(from) && !moved.has(to)) continue;
        group.appendChild(guideClone(line, 'polyline'));
    }
    if (!group.childNodes.length) return null;
    root.appendChild(group);
    return group;
}

export function clearDragGuides(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const g of root.querySelectorAll('.scheme-drag-guides')) g.remove();
}
