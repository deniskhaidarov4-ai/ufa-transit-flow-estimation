// schemeEditor.js — the Schemes tab's SVG edit layer.
//
// Pure state/geometry helpers plus DOM appliers. Edits are a per-stop map:
//   { [stopKey]: { dx, dy, shape?, rotation?, markerShapes?, markerRotations? } }
// The same functions edit the live preview and a freshly rendered SVG copy
// (for export), so what the user sees is what they download.

import { sanitizeGeometryEdits, angleBetweenRays, segmentAngleFromHorizontalDeg, snapOctilinearPositions, capsuleSpacingFactor, roundedRectUnionPath } from './schemeGeometry.js';
import { sanitizeLineStyleState, readableTextColor } from './schemeStyles.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const EDITOR_WORK_FORMAT = 'scheme-editor-work';
const EDITOR_WORK_VERSION = 1;

function sanitizeNodeOrders(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [nodeId, order] of Object.entries(raw)) {
        if (!nodeId || !Array.isArray(order)) continue;
        const list = [...new Set(order.map(String).filter(Boolean))];
        if (list.length) out[String(nodeId)] = list;
    }
    return out;
}

function sanitizeChainBorders(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!raw.start || !raw.end) return null;
    return { start: String(raw.start), end: String(raw.end) };
}

function sanitizeManualMarks(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
        if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue;
        const m = {};
        if (typeof value.side === 'string' && value.side) m.side = value.side;
        if (Number.isFinite(Number(value.rotation)) && value.rotation != null) {
            m.rotation = ((num(value.rotation) % 360) + 360) % 360;
        }
        if (Number.isFinite(Number(value.labelRotation)) && value.labelRotation != null) {
            m.labelRotation = ((num(value.labelRotation) % 360) + 360) % 360;
        }
        if (typeof value.tag === 'string' && value.tag) m.tag = value.tag;
        if (value.hiddenLabel === true) m.hiddenLabel = true;
        if (value.highlight === true) m.highlight = true;
        if (Object.keys(m).length) out[String(key)] = m;
    }
    return out;
}

export const TRANSFER_LINK_STYLES = ['connector', 'dotted'];

// One stable, undirected key per pair of stop groups. The link id is the key,
// so a pair can have only one transfer link style at a time.
export function transferLinkKey(a, b) {
    const x = String(a || '');
    const y = String(b || '');
    if (!x || !y || x === y) return '';
    return x < y ? `${x}||${y}` : `${y}||${x}`;
}

// What a click on an existing transfer link does while the transfer tool is
// active. A different active style restyles the whole link; the same style
// removes the link at the stop that was clicked.
export function transferLinkClickAction(link, activeStyle, clickedStop = '') {
    if (!link || !link.id) return null;
    const style = activeStyle === 'dotted' ? 'dotted' : 'connector';
    const linkStyle = link.style === 'dotted' ? 'dotted' : 'connector';
    if (linkStyle === style) {
        return { action: 'remove', id: String(link.id), style, stop: clickedStop == null ? '' : String(clickedStop) };
    }
    return { action: 'restyle', id: String(link.id), fromStyle: linkStyle, style };
}

export function sanitizeTransferLinks(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const byKey = new Map();
    for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const from = String(item.from || '');
        const to = String(item.to || '');
        const key = transferLinkKey(from, to);
        if (!key) continue;
        const style = TRANSFER_LINK_STYLES.includes(item.style) ? item.style : null;
        if (!style) continue;
        byKey.set(key, { id: key, from, to, style });
    }
    return [...byKey.values()];
}

// Transfer link stroke layers, painted bottom to top. Both link kinds use
// black. A capsule connector is a black-outlined white corridor; a dotted
// walking link is a row of black round dots.
export function transferLinkLayers(style) {
    if (style === 'dotted') {
        return [{ stroke: '#000000', width: 2, linecap: 'round', dashArray: '1 5', opacity: 1 }];
    }
    return [
        { stroke: '#000000', width: 6, linecap: 'round', opacity: 1 },
        { stroke: '#ffffff', width: 3.4, linecap: 'round', opacity: 1 },
    ];
}

export function sanitizeEditorWorkEdits(raw) {
    const edit = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        markers: sanitizeMarkerEdits(edit.markers),
        anchorStopId: edit.anchorStopId ? String(edit.anchorStopId) : null,
        geometryEdits: sanitizeGeometryEdits(edit.geometryEdits),
        nodeOrders: sanitizeNodeOrders(edit.nodeOrders),
        chainBorders: sanitizeChainBorders(edit.chainBorders),
        manual: sanitizeManualMarks(edit.manual),
        lineStyles: sanitizeLineStyleState(edit.lineStyles),
        transferLinks: sanitizeTransferLinks(edit.transferLinks),
        directionArrows: sanitizeDirectionArrows(edit.directionArrows),
        routePills: sanitizeRoutePills(edit.routePills),
        endStopPills: sanitizeEndStopPills(edit.endStopPills),
        endStopLists: sanitizeEndStopLists(edit.endStopLists),
        sheetExtras: sanitizeSheetExtras(edit.sheetExtras),
    };
}

// Sparse sheet extras: only keys that differ from the default are stored, so
// a selection can override the master cleanly.
export function sanitizeSheetExtras(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    if (raw.showTitle === false) out.showTitle = false;
    if (raw.showLegend === false) out.showLegend = false;
    const title = String(raw.title == null ? '' : raw.title).trim().slice(0, 120);
    const subtitle = String(raw.subtitle == null ? '' : raw.subtitle).trim().slice(0, 160);
    if (title) out.title = title;
    if (subtitle) out.subtitle = subtitle;
    const legendDx = num(raw.legendDx), legendDy = num(raw.legendDy);
    const titleDx = num(raw.titleDx), titleDy = num(raw.titleDy);
    if (legendDx) out.legendDx = legendDx;
    if (legendDy) out.legendDy = legendDy;
    if (titleDx) out.titleDx = titleDx;
    if (titleDy) out.titleDy = titleDy;
    return out;
}

export function sheetExtrasState(raw) {
    const extra = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        showTitle: extra.showTitle !== false,
        showLegend: extra.showLegend !== false,
        title: String(extra.title || '').trim(),
        subtitle: String(extra.subtitle || '').trim(),
        legendDx: num(extra.legendDx),
        legendDy: num(extra.legendDy),
        titleDx: num(extra.titleDx),
        titleDy: num(extra.titleDy),
    };
}

// Per-end-stop pill group offset from its default place near the stop marker.
// Stored as shares of the sheet width, like marker edits.
export function sanitizeEndStopPills(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue;
        const dx = num(value.dx);
        const dy = num(value.dy);
        if (!dx && !dy) continue;
        out[String(key)] = { dx, dy };
    }
    return out;
}

// A table linked to an end-stop. The position is the table centre relative to
// the stop centroid, as a share of the sheet width. One table per stop.
export function sanitizeEndStopLists(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const byStop = new Map();
    for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const stopId = String(item.stopId == null ? '' : item.stopId).trim();
        if (!stopId) continue;
        const id = String(item.id || '').trim() || `endstop:${stopId}`;
        byStop.set(stopId, {
            id,
            stopId,
            dx: num(item.dx),
            dy: num(item.dy),
        });
    }
    return [...byStop.values()];
}

// Portable editor work for one scheme. Export on one device and import on
// another to continue the same edits later.
export function buildEditorWork(input = {}) {
    const data = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    return {
        format: EDITOR_WORK_FORMAT,
        version: EDITOR_WORK_VERSION,
        exportedAt: new Date().toISOString(),
        scheme: {
            key: String(data.schemeKey || ''),
            mode: String(data.mode || ''),
            label: String(data.label || ''),
        },
        edits: sanitizeEditorWorkEdits(data),
    };
}

export function parseEditorWork(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Not an editor work file.');
    }
    if (raw.format !== EDITOR_WORK_FORMAT) {
        throw new Error('Not an editor work file.');
    }
    if (Number(raw.version) !== EDITOR_WORK_VERSION) {
        throw new Error(`Unsupported editor work version: ${raw.version}.`);
    }
    const scheme = raw.scheme && typeof raw.scheme === 'object' && !Array.isArray(raw.scheme) ? raw.scheme : {};
    return {
        schemeKey: String(scheme.key || ''),
        schemeMode: String(scheme.mode || ''),
        schemeLabel: String(scheme.label || ''),
        edits: sanitizeEditorWorkEdits(raw.edits),
    };
}

// Direction arrows are per segment. The segment id is the stable feature id,
// with the undirected endpoint pair as a fallback. Direction is relative to
// the segment's from -> to orientation.
export function directionArrowKey(edgeId, from, to) {
    const e = String(edgeId == null ? '' : edgeId).trim();
    if (e) return e;
    const a = String(from == null ? '' : from);
    const b = String(to == null ? '' : to);
    if (!a || !b || a === b) return '';
    return a < b ? `${a}||${b}` : `${b}||${a}`;
}

export function sanitizeDirectionArrows(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const byId = new Map();
    for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const from = String(item.from == null ? '' : item.from);
        const to = String(item.to == null ? '' : item.to);
        if (!from || !to || from === to) continue;
        const edgeId = String(item.edgeId == null ? '' : item.edgeId);
        const id = String(item.id || '').trim() || directionArrowKey(edgeId, from, to);
        if (!id) continue;
        const direction = item.direction === 'reverse' ? 'reverse' : 'forward';
        byId.set(id, { id, edgeId, from, to, direction });
    }
    return [...byId.values()];
}

function directionArrowLayerFor(root) {
    if (!root || typeof root.querySelector !== 'function') return null;
    let layer = root.querySelector('.scheme-direction-arrows');
    if (layer) {
        if (typeof layer.removeChild === 'function') {
            while (layer.firstChild) layer.removeChild(layer.firstChild);
        } else if (typeof layer.replaceChildren === 'function') {
            layer.replaceChildren();
        }
        return layer;
    }
    const doc = root.ownerDocument || document;
    if (!doc || typeof doc.createElementNS !== 'function') return null;
    layer = doc.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', 'scheme-direction-arrows');
    layer.setAttribute('pointer-events', 'none');
    const anchor = root.querySelector('.metro-stations') || root.querySelector('#stops') || null;
    if (anchor && anchor.parentNode && typeof anchor.parentNode.insertBefore === 'function') {
        anchor.parentNode.insertBefore(layer, anchor);
    } else if (typeof root.appendChild === 'function') {
        root.appendChild(layer);
    } else {
        return null;
    }
    return layer;
}

// Draw a series of small grey triangles along each marked segment. The path
// follows the current marker centers so arrows follow moved stops and edited
// geometry. Missing endpoints are skipped.
export function renderDirectionArrows(root, marks = []) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const layer = directionArrowLayerFor(root);
    if (!layer) return null;
    const clean = sanitizeDirectionArrows(marks);
    if (!clean.length) return layer;
    const byKey = new Map(currentCenters(root).map((c) => [String(c.key), c]));
    const polylines = [...root.querySelectorAll('polyline.metro-edge')];
    const doc = root.ownerDocument || document;
    for (const mark of clean) {
        let a = byKey.get(mark.from);
        let b = byKey.get(mark.to);
        let fromKey = mark.from, toKey = mark.to;
        if (!a || !b) {
            const el = (mark.edgeId && polylines.find((p) => String(p.getAttribute('data-edge-id') || '') === mark.edgeId))
                || polylines.find((p) => {
                    const f = String(p.getAttribute('data-from') || ''), t = String(p.getAttribute('data-to') || '');
                    return (f === mark.from && t === mark.to) || (f === mark.to && t === mark.from);
                });
            if (!el) continue;
            const pts = parsePolylinePoints(el);
            if (pts.length < 2) continue;
            const elFrom = String(el.getAttribute('data-from') || '');
            const elTo = String(el.getAttribute('data-to') || '');
            if (elFrom === mark.to && elTo === mark.from) {
                a = pts[pts.length - 1]; b = pts[0];
            } else if (elFrom === mark.from && elTo === mark.to) {
                a = pts[0]; b = pts[pts.length - 1];
            } else if (mark.from < mark.to) {
                a = pts[0]; b = pts[pts.length - 1];
            } else {
                a = pts[pts.length - 1]; b = pts[0];
            }
            fromKey = mark.from; toKey = mark.to;
        }
        const dx = Number(b.x) - Number(a.x), dy = Number(b.y) - Number(a.y);
        const len = Math.hypot(dx, dy);
        if (!Number.isFinite(len) || len < 8) continue;
        const baseUx = dx / len, baseUy = dy / len;
        const ux = mark.direction === 'reverse' ? -baseUx : baseUx;
        const uy = mark.direction === 'reverse' ? -baseUy : baseUy;
        const nx = -uy, ny = ux;
        const margin = Math.min(22, len * 0.22);
        const usable = len - 2 * margin;
        const spacing = 26;
        const count = usable <= 6 ? 1 : Math.max(1, Math.floor(usable / spacing) + 1);
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'scheme-direction-mark');
        g.setAttribute('data-direction-id', mark.id);
        g.setAttribute('data-edge-id', mark.edgeId || '');
        g.setAttribute('data-from', fromKey);
        g.setAttribute('data-to', toKey);
        g.setAttribute('data-direction', mark.direction);
        g.setAttribute('pointer-events', 'none');
        for (let i = 0; i < count; i++) {
            const dist = count === 1 ? len / 2 : margin + usable * (i / (count - 1));
            const cx = Number(a.x) + baseUx * dist;
            const cy = Number(a.y) + baseUy * dist;
            const tipX = cx + ux * 3.5, tipY = cy + uy * 3.5;
            const baseX = cx - ux * 2.7, baseY = cy - uy * 2.7;
            const half = 3.0;
            const points = `${fmt(tipX)},${fmt(tipY)} ${fmt(baseX + nx * half)},${fmt(baseY + ny * half)} ${fmt(baseX - nx * half)},${fmt(baseY - ny * half)}`;
            const tri = doc.createElementNS(SVG_NS, 'polygon');
            tri.setAttribute('class', 'scheme-direction-arrow');
            tri.setAttribute('points', points);
            tri.setAttribute('fill', '#6c757d');
            tri.setAttribute('stroke', '#ffffff');
            tri.setAttribute('stroke-width', '0.7');
            tri.setAttribute('stroke-linejoin', 'round');
            g.appendChild(tri);
        }
        layer.appendChild(g);
    }
    return layer;
}

// Mid-route number pills: manually placed route-number pills that sit on one
// route line, parallel to it. Each pill stores the route, the line it belongs
// to, the fraction along that line and a fallback point/angle. The pill shape
// follows the route mode: bus and other modes use a rounded pill, trolleybus a
// stretched hexagon, tram a plain rectangle. Default fill is white with a thin
// black outline; the text uses the route colour and the scheme font.
export const ROUTE_PILL_SHAPES = ['pill', 'hexagon', 'rectangle'];

export function routePillShapeForMode(mode) {
    const id = String(mode == null ? '' : mode).trim().toLowerCase();
    if (id === 'trolleybus') return 'hexagon';
    if (id === 'tram') return 'rectangle';
    return 'pill';
}

function clampFraction(value, fallback = 0.5) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(1, n));
}

function readableLineAngleDeg(deg) {
    const n = Number(deg);
    if (!Number.isFinite(n)) return 0;
    let d = ((n % 180) + 180) % 180;
    if (d > 90) d -= 180;
    return d;
}

export function sanitizeRoutePills(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const byId = new Map();
    for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const routeId = String(item.routeId == null ? '' : item.routeId).trim();
        if (!routeId) continue;
        const x = Number(item.x), y = Number(item.y);
        const angle = Number(item.angle);
        const id = String(item.id || '').trim() || `${routeId}@${String(item.edgeId || '')}:${clampFraction(item.t)}`;
        const pill = {
            id,
            routeId,
            edgeId: String(item.edgeId == null ? '' : item.edgeId),
            baseEdgeId: String(item.baseEdgeId == null ? '' : item.baseEdgeId),
            from: String(item.from == null ? '' : item.from),
            to: String(item.to == null ? '' : item.to),
            t: clampFraction(item.t),
            x: Number.isFinite(x) ? x : 0,
            y: Number.isFinite(y) ? y : 0,
            angle: Number.isFinite(angle) ? readableLineAngleDeg(angle) : 0,
        };
        byId.set(id, pill);
    }
    return [...byId.values()];
}

// Point and readable angle at a fraction (0..1) of a polyline's length.
export function routePillPointAtFraction(points, fraction) {
    const pts = Array.isArray(points) ? points.filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) : [];
    if (pts.length < 2) return null;
    const lens = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        const len = Math.hypot(Number(pts[i + 1].x) - Number(pts[i].x), Number(pts[i + 1].y) - Number(pts[i].y));
        lens.push(len);
        total += len;
    }
    if (!(total > 1e-9)) return null;
    const f = clampFraction(fraction);
    let target = total * f;
    let idx = lens.length - 1;
    for (let i = 0; i < lens.length; i++) {
        if (target <= lens[i] + 1e-9) { idx = i; break; }
        target -= lens[i];
    }
    const a = pts[idx], b = pts[idx + 1];
    const segLen = lens[idx] || 0;
    const u = segLen > 1e-9 ? Math.max(0, Math.min(1, target / segLen)) : 0;
    const x = Number(a.x) + (Number(b.x) - Number(a.x)) * u;
    const y = Number(a.y) + (Number(b.y) - Number(a.y)) * u;
    const angle = Math.atan2(Number(b.y) - Number(a.y), Number(b.x) - Number(a.x)) * 180 / Math.PI;
    return { x, y, angle: readableLineAngleDeg(angle), t: f };
}

// Fraction along a polyline from an editor nearest-point hit ({ segment, t }).
export function routePillFractionFromNearest(points, nearest) {
    const pts = Array.isArray(points) ? points.filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) : [];
    if (pts.length < 2 || !nearest) return 0.5;
    const lens = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        const len = Math.hypot(Number(pts[i + 1].x) - Number(pts[i].x), Number(pts[i + 1].y) - Number(pts[i].y));
        lens.push(len);
        total += len;
    }
    if (!(total > 1e-9)) return 0.5;
    const seg = Math.max(0, Math.min(lens.length - 1, Math.round(Number(nearest.segment) || 0)));
    let before = 0;
    for (let i = 0; i < seg; i++) before += lens[i];
    const within = seg < lens.length ? lens[seg] * clampFraction(nearest.t) : 0;
    return clampFraction((before + within) / total);
}

// Build one stored pill from a clicked route line and the nearest-point hit.
export function routePillFromEdgeHit(el, nearest, id) {
    if (!el || typeof el.getAttribute !== 'function' || !nearest) return null;
    const routeId = String(el.getAttribute('data-route-id') || '').trim();
    if (!routeId) return null;
    const pts = parsePolylinePoints(el);
    const t = routePillFractionFromNearest(pts, nearest);
    const point = routePillPointAtFraction(pts, t);
    if (!point) return null;
    return sanitizeRoutePills([{
        id: id || `pill_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        routeId,
        edgeId: String(el.getAttribute('data-edge-id') || ''),
        baseEdgeId: String(el.getAttribute('data-base-edge-id') || ''),
        from: String(el.getAttribute('data-from') || ''),
        to: String(el.getAttribute('data-to') || ''),
        t: point.t,
        x: point.x,
        y: point.y,
        angle: point.angle,
    }])[0] || null;
}

// Pure pill outline points for a shape. Returns a point list for a hexagon and
// null for the rect shapes (the caller builds their rect element).
export function routePillOutline(shape, width, height) {
    const w = Math.max(1, Number(width) || 1);
    const h = Math.max(1, Number(height) || 1);
    const kind = ROUTE_PILL_SHAPES.includes(shape) ? shape : 'pill';
    if (kind !== 'hexagon') return null;
    const cut = Math.min(h * 0.5, w * 0.3);
    const hw = w / 2, hh = h / 2;
    return [
        { x: -hw + cut, y: -hh },
        { x: hw - cut, y: -hh },
        { x: hw, y: 0 },
        { x: hw - cut, y: hh },
        { x: -hw + cut, y: hh },
        { x: -hw, y: 0 },
    ];
}

export function routePillSize(label, fontSize = 13) {
    const fs = Number.isFinite(Number(fontSize)) && Number(fontSize) > 0 ? Number(fontSize) : 13;
    const height = Math.max(11, Math.round(fs * 0.95));
    const pillFontSize = Math.max(8, Math.round(fs * 0.72));
    const text = String(label == null ? '' : label);
    const width = Math.max(height + 2, 8 + text.length * pillFontSize * 0.62);
    return { width, height, fontSize: pillFontSize };
}

function routePillLayerFor(root) {
    if (!root || typeof root.querySelector !== 'function') return null;
    let layer = root.querySelector('.scheme-route-pills');
    if (layer) {
        if (typeof layer.removeChild === 'function') {
            while (layer.firstChild) layer.removeChild(layer.firstChild);
        } else if (typeof layer.replaceChildren === 'function') {
            layer.replaceChildren();
        }
        return layer;
    }
    const doc = root.ownerDocument || document;
    if (!doc || typeof doc.createElementNS !== 'function') return null;
    layer = doc.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', 'scheme-route-pills');
    const anchor = root.querySelector('.metro-stations') || root.querySelector('#stops') || null;
    if (anchor && anchor.parentNode && typeof anchor.parentNode.insertBefore === 'function') {
        anchor.parentNode.insertBefore(layer, anchor);
    } else if (typeof root.appendChild === 'function') {
        root.appendChild(layer);
    } else {
        return null;
    }
    return layer;
}

// Draw the mid-route number pills. A pill follows its route line when the line
// moves: its centre and angle come from the current polyline at the stored
// fraction, and the stored point is the fallback when the line is gone.
export function renderRoutePills(root, pills = [], options = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const layer = routePillLayerFor(root);
    if (!layer) return null;
    const clean = sanitizeRoutePills(pills);
    if (!clean.length) return layer;
    const polylines = [...root.querySelectorAll('polyline.metro-edge')];
    const resolve = options && typeof options.resolveRoute === 'function' ? options.resolveRoute : null;
    const fontSize = options && options.fontSize != null ? options.fontSize : 13;
    const fontFamily = options && options.fontFamily ? String(options.fontFamily) : '';
    const fill = options && options.fill ? String(options.fill) : '#ffffff';
    const stroke = options && options.stroke ? String(options.stroke) : '#000000';
    const strokeWidth = options && options.strokeWidth != null ? String(options.strokeWidth) : '1';
    const doc = root.ownerDocument || document;
    // A pill belongs to the exact segment that was clicked. If that segment
    // line is gone, keep the pill at its stored point instead of jumping to
    // another segment of the same route.
    const findLine = (pill) => {
        const lines = polylines.filter((el) => String(el.getAttribute('data-route-id') || '') === pill.routeId);
        if (!lines.length) return null;
        if (pill.edgeId) return lines.find((el) => String(el.getAttribute('data-edge-id') || '') === pill.edgeId) || null;
        if (pill.baseEdgeId) return lines.find((el) => String(el.getAttribute('data-base-edge-id') || '') === pill.baseEdgeId) || null;
        return lines.find((el) => pill.from && pill.to && ((String(el.getAttribute('data-from') || '') === pill.from && String(el.getAttribute('data-to') || '') === pill.to)
            || (String(el.getAttribute('data-from') || '') === pill.to && String(el.getAttribute('data-to') || '') === pill.from))) || null;
    };
    for (const pill of clean) {
        const info = (resolve && resolve(pill.routeId)) || {};
        const label = String(info.label == null ? pill.routeId : info.label);
        const color = info.color && String(info.color).trim() ? String(info.color) : '#0d6efd';
        const mode = info.mode == null ? 'bus' : info.mode;
        const shape = routePillShapeForMode(mode);
        const el = findLine(pill);
        const point = el ? routePillPointAtFraction(parsePolylinePoints(el), pill.t) : null;
        const x = point ? point.x : pill.x;
        const y = point ? point.y : pill.y;
        const angle = point ? point.angle : pill.angle;
        const size = routePillSize(label, fontSize);
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'scheme-route-pill');
        g.setAttribute('data-pill-id', pill.id);
        g.setAttribute('data-route-id', pill.routeId);
        g.setAttribute('data-mode', String(mode));
        g.setAttribute('data-shape', shape);
        g.setAttribute('transform', `translate(${fmt(x)} ${fmt(y)}) rotate(${fmt(angle)})`);
        g.setAttribute('pointer-events', 'none');
        let shapeEl;
        if (shape === 'hexagon') {
            shapeEl = doc.createElementNS(SVG_NS, 'polygon');
            const pts = routePillOutline(shape, size.width, size.height) || [];
            shapeEl.setAttribute('points', pts.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' '));
        } else {
            shapeEl = doc.createElementNS(SVG_NS, 'rect');
            shapeEl.setAttribute('x', fmt(-size.width / 2));
            shapeEl.setAttribute('y', fmt(-size.height / 2));
            shapeEl.setAttribute('width', fmt(size.width));
            shapeEl.setAttribute('height', fmt(size.height));
            shapeEl.setAttribute('rx', shape === 'pill' ? fmt(size.height / 2) : '0');
        }
        shapeEl.setAttribute('class', 'scheme-route-pill-shape');
        shapeEl.setAttribute('fill', fill);
        shapeEl.setAttribute('stroke', stroke);
        shapeEl.setAttribute('stroke-width', strokeWidth);
        g.appendChild(shapeEl);
        const text = doc.createElementNS(SVG_NS, 'text');
        text.setAttribute('class', 'scheme-route-pill-text');
        text.setAttribute('x', '0');
        text.setAttribute('y', fmt(size.fontSize * 0.36));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('font-size', fmt(size.fontSize));
        text.setAttribute('font-weight', '700');
        if (fontFamily) text.setAttribute('font-family', fontFamily);
        text.setAttribute('fill', color);
        text.textContent = label;
        g.appendChild(text);
        layer.appendChild(g);
    }
    return layer;
}

const END_STOP_MODE_WORDS = {
    bus: 'Bus', trolleybus: 'Trolleybus', tram: 'Tram',
    railroad: 'Railroad', subway: 'Subway', ferry: 'Ferry',
};

function endStopLayerFor(root, className, beforeStations) {
    if (!root || typeof root.querySelector !== 'function') return null;
    let layer = root.querySelector('.' + className);
    if (layer) {
        if (typeof layer.removeChild === 'function') {
            while (layer.firstChild) layer.removeChild(layer.firstChild);
        } else if (typeof layer.replaceChildren === 'function') {
            layer.replaceChildren();
        }
        return layer;
    }
    const doc = root.ownerDocument || document;
    if (!doc || typeof doc.createElementNS !== 'function') return null;
    layer = doc.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', className);
    layer.setAttribute('pointer-events', 'none');
    if (beforeStations) {
        const anchor = root.querySelector('.metro-stations') || root.querySelector('#stops') || null;
        if (anchor && anchor.parentNode && typeof anchor.parentNode.insertBefore === 'function') {
            anchor.parentNode.insertBefore(layer, anchor);
            return layer;
        }
    }
    if (typeof root.appendChild === 'function') {
        root.appendChild(layer);
        return layer;
    }
    return null;
}

// Draw the end-stop route tables. Each table is linked to its end-stop centroid
// by a gray pointer line. The pointer layer sits below the stop markers and the
// table cards sit above them, so the line is hidden under the end-stop capsule
// and under the table card.
export function endStopRouteIds(root, stopKey) {
    const marker = findMarker(root, stopKey);
    if (!marker) return [];
    const out = [];
    if (typeof marker.querySelectorAll === 'function') {
        for (const sq of marker.querySelectorAll('.metro-stop-square[data-route-id]')) {
            const routeId = String(sq.getAttribute('data-route-id') || '').trim();
            if (routeId && !out.includes(routeId)) out.push(routeId);
        }
    }
    if (out.length) return out;
    const raw = marker.getAttribute ? marker.getAttribute('data-end-routes') : '';
    if (raw) {
        try {
            const list = JSON.parse(raw);
            if (Array.isArray(list)) for (const id of list) {
                const routeId = String(id || '').trim();
                if (routeId && !out.includes(routeId)) out.push(routeId);
            }
        } catch (e) { /* not JSON */ }
    }
    return out;
}

export function renderEndStopLists(root, lists = [], options = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const pointerLayer = endStopLayerFor(root, 'scheme-end-stop-pointers', true);
    const tableLayer = endStopLayerFor(root, 'scheme-end-stop-lists', false);
    if (!pointerLayer || !tableLayer) return null;
    const clean = sanitizeEndStopLists(lists);
    if (!clean.length) return tableLayer;
    const sheetWidth = validSheetWidth(options.sheetWidth) || sheetWidthOf(root);
    const centers = new Map(currentCenters(root).map((c) => [String(c.key), c]));
    const resolve = options && typeof options.resolveRoute === 'function' ? options.resolveRoute : null;
    const modeLabel = options && typeof options.modeLabel === 'function'
        ? options.modeLabel : (mode) => END_STOP_MODE_WORDS[mode] || END_STOP_MODE_WORDS.bus;
    const fontFamily = options && options.fontFamily ? String(options.fontFamily) : '';
    const fontSize = options && options.fontSize != null ? Number(options.fontSize) : 13;
    const doc = root.ownerDocument || document;
    const pad = 8, colGap = 8, headerGap = 4;
    const headFs = Math.max(11, Math.round(fontSize));
    const rowFs = Math.max(9, Math.round(fontSize * 0.78));
    const nameFs = Math.max(9, Math.round(fontSize * 0.85));
    const rowH = Math.max(18, Math.round(fontSize * 1.45));
    const headerH = Math.max(20, Math.round(fontSize * 1.55));
    const textWidth = (text, fs) => String(text == null ? '' : text).length * fs * 0.58;
    const setFontFamily = (el) => { if (fontFamily) el.setAttribute('font-family', fontFamily); };
    for (const list of clean) {
        const center = centers.get(String(list.stopId));
        const marker = findMarker(root, list.stopId);
        if (!center || !marker) continue;
        const rows = [];
        const seen = new Set();
        for (const routeId of endStopRouteIds(root, list.stopId)) {
            if (seen.has(routeId)) continue;
            seen.add(routeId);
            const info = (resolve && resolve(routeId)) || {};
            const mode = info.mode == null ? 'bus' : String(info.mode);
            const label = String(info.label == null ? routeId : info.label);
            const color = info.color && String(info.color).trim() ? String(info.color) : '#0d6efd';
            const size = routePillSize(label, fontSize);
            rows.push({
                routeId, mode, label, color, size,
                name: String(info.name == null ? '' : info.name),
                shape: routePillShapeForMode(mode),
                modeText: String(modeLabel(mode) || END_STOP_MODE_WORDS[mode] || END_STOP_MODE_WORDS.bus),
            });
        }
        if (!rows.length) continue;
        const stopName = markerDisplayName(root, list.stopId) || String(list.stopId);
        const modeW = Math.max(24, ...rows.map((r) => textWidth(r.modeText, rowFs)));
        const pillW = Math.max(...rows.map((r) => r.size.width));
        const nameW = Math.max(24, ...rows.map((r) => textWidth(r.name, nameFs)));
        const columnsW = modeW + colGap + pillW + colGap + nameW;
        const width = Math.max(110, pad * 2 + Math.max(columnsW, textWidth(stopName, headFs)));
        const height = pad * 2 + headerH + headerGap + rows.length * rowH;
        const cx = center.x + offsetPxFromShare(list.dx, sheetWidth);
        const cy = center.y + offsetPxFromShare(list.dy, sheetWidth);
        const pointer = doc.createElementNS(SVG_NS, 'line');
        pointer.setAttribute('class', 'scheme-end-stop-pointer');
        pointer.setAttribute('data-list-id', String(list.id));
        pointer.setAttribute('data-stop-id', String(list.stopId));
        pointer.setAttribute('x1', fmt(center.x));
        pointer.setAttribute('y1', fmt(center.y));
        pointer.setAttribute('x2', fmt(cx));
        pointer.setAttribute('y2', fmt(cy));
        pointer.setAttribute('stroke', '#868e96');
        pointer.setAttribute('stroke-width', '1.5');
        pointer.setAttribute('stroke-linecap', 'round');
        pointer.setAttribute('pointer-events', 'none');
        pointerLayer.appendChild(pointer);

        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'scheme-end-stop-list');
        g.setAttribute('data-list-id', list.id);
        g.setAttribute('data-stop-id', String(list.stopId));
        g.setAttribute('data-table-width', fmt(width));
        g.setAttribute('data-table-height', fmt(height));
        g.setAttribute('transform', `translate(${fmt(cx - width / 2)} ${fmt(cy - height / 2)})`);
        g.setAttribute('pointer-events', 'none');
        const card = doc.createElementNS(SVG_NS, 'rect');
        card.setAttribute('class', 'scheme-end-stop-card');
        card.setAttribute('x', '0');
        card.setAttribute('y', '0');
        card.setAttribute('width', fmt(width));
        card.setAttribute('height', fmt(height));
        card.setAttribute('rx', '8');
        card.setAttribute('fill', '#ffffff');
        card.setAttribute('stroke', '#495057');
        card.setAttribute('stroke-width', '1.2');
        g.appendChild(card);
        const heading = doc.createElementNS(SVG_NS, 'text');
        heading.setAttribute('class', 'scheme-end-stop-heading');
        heading.setAttribute('x', fmt(pad));
        heading.setAttribute('y', fmt(pad + headerH / 2 + headFs * 0.35));
        heading.setAttribute('font-size', fmt(headFs));
        heading.setAttribute('font-weight', '700');
        heading.setAttribute('fill', '#212529');
        setFontFamily(heading);
        heading.textContent = stopName;
        g.appendChild(heading);
        const divider = doc.createElementNS(SVG_NS, 'line');
        divider.setAttribute('class', 'scheme-end-stop-divider');
        divider.setAttribute('x1', fmt(pad));
        divider.setAttribute('x2', fmt(width - pad));
        divider.setAttribute('y1', fmt(pad + headerH + headerGap / 2));
        divider.setAttribute('y2', fmt(pad + headerH + headerGap / 2));
        divider.setAttribute('stroke', '#dee2e6');
        divider.setAttribute('stroke-width', '1');
        g.appendChild(divider);
        const rowTop = pad + headerH + headerGap;
        rows.forEach((row, idx) => {
            const rowMid = rowTop + idx * rowH + rowH / 2;
            const modeText = doc.createElementNS(SVG_NS, 'text');
            modeText.setAttribute('class', 'scheme-end-stop-mode');
            modeText.setAttribute('data-mode', row.mode);
            modeText.setAttribute('x', fmt(pad));
            modeText.setAttribute('y', fmt(rowMid + rowFs * 0.35));
            modeText.setAttribute('font-size', fmt(rowFs));
            modeText.setAttribute('fill', '#495057');
            setFontFamily(modeText);
            modeText.textContent = row.modeText;
            g.appendChild(modeText);
            const pillLeft = pad + modeW + colGap + (pillW - row.size.width) / 2;
            const pill = doc.createElementNS(SVG_NS, 'g');
            pill.setAttribute('class', 'scheme-end-stop-number');
            pill.setAttribute('data-route-id', row.routeId);
            pill.setAttribute('data-mode', row.mode);
            pill.setAttribute('data-shape', row.shape);
            pill.setAttribute('transform', `translate(${fmt(pillLeft + row.size.width / 2)} ${fmt(rowMid)})`);
            let shapeEl;
            if (row.shape === 'hexagon') {
                shapeEl = doc.createElementNS(SVG_NS, 'polygon');
                const pts = routePillOutline(row.shape, row.size.width, row.size.height) || [];
                shapeEl.setAttribute('points', pts.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' '));
            } else {
                shapeEl = doc.createElementNS(SVG_NS, 'rect');
                shapeEl.setAttribute('x', fmt(-row.size.width / 2));
                shapeEl.setAttribute('y', fmt(-row.size.height / 2));
                shapeEl.setAttribute('width', fmt(row.size.width));
                shapeEl.setAttribute('height', fmt(row.size.height));
                shapeEl.setAttribute('rx', row.shape === 'pill' ? fmt(row.size.height / 2) : '0');
            }
            shapeEl.setAttribute('class', 'scheme-end-stop-number-shape');
            shapeEl.setAttribute('fill', row.color);
            pill.appendChild(shapeEl);
            const number = doc.createElementNS(SVG_NS, 'text');
            number.setAttribute('class', 'scheme-end-stop-number-text');
            number.setAttribute('x', '0');
            number.setAttribute('y', fmt(row.size.fontSize * 0.36));
            number.setAttribute('text-anchor', 'middle');
            number.setAttribute('font-size', fmt(row.size.fontSize));
            number.setAttribute('font-weight', '700');
            number.setAttribute('fill', readableTextColor(row.color));
            setFontFamily(number);
            number.textContent = row.label;
            pill.appendChild(number);
            g.appendChild(pill);
            const nameEl = doc.createElementNS(SVG_NS, 'text');
            nameEl.setAttribute('class', 'scheme-end-stop-route-name');
            nameEl.setAttribute('x', fmt(pad + modeW + colGap + pillW + colGap));
            nameEl.setAttribute('y', fmt(rowMid + nameFs * 0.35));
            nameEl.setAttribute('font-size', fmt(nameFs));
            nameEl.setAttribute('fill', '#343a40');
            setFontFamily(nameEl);
            nameEl.textContent = row.name;
            g.appendChild(nameEl);
        });
        tableLayer.appendChild(g);
    }
    return tableLayer;
}

function sheetExtrasLayerFor(root) {
    if (!root || typeof root.querySelector !== 'function') return null;
    let layer = root.querySelector('.scheme-sheet-extras');
    if (layer) {
        if (typeof layer.removeChild === 'function') {
            while (layer.firstChild) layer.removeChild(layer.firstChild);
        } else if (typeof layer.replaceChildren === 'function') {
            layer.replaceChildren();
        }
        return layer;
    }
    const doc = root.ownerDocument || document;
    if (!doc || typeof doc.createElementNS !== 'function') return null;
    layer = doc.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', 'scheme-sheet-extras');
    layer.setAttribute('pointer-events', 'none');
    if (typeof root.appendChild === 'function') {
        root.appendChild(layer);
        return layer;
    }
    return null;
}

function sheetHeightOf(root) {
    if (!root || typeof root.getAttribute !== 'function') return 1;
    const dataHeight = num(root.getAttribute('data-sheet-height'));
    if (dataHeight > 0) return dataHeight;
    const box = String(root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    if (box.length >= 4 && Number.isFinite(box[3]) && box[3] > 0) return box[3];
    const attr = num(root.getAttribute('height'));
    return attr > 0 ? attr : sheetWidthOf(root);
}

// Draw the movable title block and legend on top of the scheme. Existing
// generated title and legend are hidden so the sheet has one of each.
export function renderSheetExtras(root, extras = {}, options = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const layer = sheetExtrasLayerFor(root);
    if (!layer) return null;
    for (const old of root.querySelectorAll('#title, #legend')) old.setAttribute('display', 'none');
    const state = sheetExtrasState(extras);
    const sheetWidth = validSheetWidth(options.sheetWidth) || sheetWidthOf(root);
    const sheetHeight = validSheetWidth(options.sheetHeight) || sheetHeightOf(root);
    const fontFamily = options.fontFamily ? String(options.fontFamily) : '';
    const fontSize = options.fontSize != null ? Number(options.fontSize) : 13;
    const doc = root.ownerDocument || document;
    const setFont = (el) => { if (fontFamily) el.setAttribute('font-family', fontFamily); };
    const textW = (text, fs) => String(text == null ? '' : text).length * fs * 0.58;
    const titleText = state.title || String(options.title || '').trim();
    const subtitleText = state.subtitle || String(options.subtitle || '').trim();
    const dateText = String(options.date || '').trim();
    if (state.showTitle && (titleText || subtitleText || dateText)) {
        const pad = 9;
        const headFs = Math.max(14, Math.round(fontSize * 1.15));
        const subFs = Math.max(10, Math.round(fontSize * 0.82));
        const lineH = Math.max(15, Math.round(fontSize * 1.25));
        const lines = [];
        if (subtitleText) lines.push({ text: subtitleText, fs: subFs, fill: '#495057', weight: '400' });
        if (dateText) lines.push({ text: dateText, fs: subFs, fill: '#868e96', weight: '400' });
        const width = Math.max(160, Math.min(sheetWidth - 32, Math.ceil(Math.max(textW(titleText, headFs), ...lines.map((l) => textW(l.text, l.fs)), 120)) + pad * 2));
        const height = pad * 2 + headFs + lines.length * lineH;
        const x = 16 + offsetPxFromShare(state.titleDx, sheetWidth);
        const y = 16 + offsetPxFromShare(state.titleDy, sheetWidth);
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'scheme-sheet-title');
        g.setAttribute('data-sheet-extra', 'title');
        g.setAttribute('pointer-events', 'none');
        const card = doc.createElementNS(SVG_NS, 'rect');
        card.setAttribute('x', fmt(x)); card.setAttribute('y', fmt(y));
        card.setAttribute('width', fmt(width)); card.setAttribute('height', fmt(height));
        card.setAttribute('rx', '6'); card.setAttribute('fill', '#ffffff');
        card.setAttribute('stroke', '#495057'); card.setAttribute('stroke-width', '1.2');
        g.appendChild(card);
        const titleBaseline = y + pad + headFs * 0.82;
        if (titleText) {
            const t = doc.createElementNS(SVG_NS, 'text');
            t.setAttribute('class', 'scheme-sheet-title-text');
            t.setAttribute('x', fmt(x + pad)); t.setAttribute('y', fmt(titleBaseline));
            t.setAttribute('font-size', fmt(headFs)); t.setAttribute('font-weight', '700');
            t.setAttribute('fill', '#212529'); setFont(t); t.textContent = titleText;
            g.appendChild(t);
        }
        const linesTop = y + pad + (titleText ? headFs + 2 : 0);
        lines.forEach((line, i) => {
            const t = doc.createElementNS(SVG_NS, 'text');
            t.setAttribute('class', 'scheme-sheet-title-sub');
            t.setAttribute('x', fmt(x + pad)); t.setAttribute('y', fmt(linesTop + i * lineH + line.fs * 0.82));
            t.setAttribute('font-size', fmt(line.fs)); t.setAttribute('font-weight', line.weight);
            t.setAttribute('fill', line.fill); setFont(t); t.textContent = line.text;
            g.appendChild(t);
        });
        layer.appendChild(g);
    }
    const items = Array.isArray(options.legendItems) ? options.legendItems : [];
    if (state.showLegend && items.length) {
        const pad = 8, rowH = Math.max(16, Math.round(fontSize * 1.25)), swatchW = 18, swatchH = Math.max(5, Math.round(fontSize * 0.42)), gap = 8, colGap = 16;
        const labels = items.map((it) => `${it.label || it.routeKey || ''}${it.modeText ? ` · ${it.modeText}` : ''}`);
        const rowsPerCol = Math.min(10, items.length);
        const columns = Math.max(1, Math.ceil(items.length / rowsPerCol));
        const colW = swatchW + 6 + Math.max(60, ...labels.map((label) => textW(label, fontSize)));
        const width = pad * 2 + columns * colW + (columns - 1) * colGap;
        const rows = Math.ceil(items.length / columns);
        const height = pad * 2 + rows * rowH;
        const x = 16 + offsetPxFromShare(state.legendDx, sheetWidth);
        const y = sheetHeight - height - 16 + offsetPxFromShare(state.legendDy, sheetWidth);
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'scheme-sheet-legend');
        g.setAttribute('data-sheet-extra', 'legend');
        g.setAttribute('pointer-events', 'none');
        const card = doc.createElementNS(SVG_NS, 'rect');
        card.setAttribute('x', fmt(x)); card.setAttribute('y', fmt(y));
        card.setAttribute('width', fmt(width)); card.setAttribute('height', fmt(height));
        card.setAttribute('rx', '6'); card.setAttribute('fill', '#ffffff');
        card.setAttribute('stroke', '#adb5bd'); card.setAttribute('stroke-width', '1');
        g.appendChild(card);
        items.forEach((it, i) => {
            const col = Math.floor(i / rows), row = i % rows;
            const ix = x + pad + col * (colW + colGap);
            const iy = y + pad + row * rowH + rowH / 2;
            const sw = doc.createElementNS(SVG_NS, 'rect');
            sw.setAttribute('x', fmt(ix)); sw.setAttribute('y', fmt(iy - swatchH / 2));
            sw.setAttribute('width', String(swatchW)); sw.setAttribute('height', String(swatchH));
            sw.setAttribute('rx', String(swatchH / 2)); sw.setAttribute('fill', it.color || '#0d6efd');
            g.appendChild(sw);
            const t = doc.createElementNS(SVG_NS, 'text');
            t.setAttribute('x', fmt(ix + swatchW + 6)); t.setAttribute('y', fmt(iy + fontSize * 0.35));
            t.setAttribute('font-size', fmt(fontSize)); t.setAttribute('fill', '#212529');
            setFont(t); t.textContent = labels[i]; g.appendChild(t);
        });
        layer.appendChild(g);
    }
    return layer;
}

// Report visible export elements whose bounding box hangs outside the sheet.
// Editor-only handles and the white background are ignored. In a browser this
// uses live SVG bounding boxes, so strokes, text and transforms are included.
export function sheetOverflowElements(root, bounds) {
    if (!root || !bounds || typeof root.querySelectorAll !== 'function') return [];
    const sheet = { x: Number(bounds.x) || 0, y: Number(bounds.y) || 0, w: Number(bounds.width) || 0, h: Number(bounds.height) || 0 };
    if (!(sheet.w > 0) || !(sheet.h > 0)) return [];
    const skipSelector = '.scheme-editor-only, .scheme-anchor, .scheme-selected, .scheme-drag-guide, .scheme-drag-guides, .scheme-drag-angles, .scheme-align-guides, .scheme-line-align-guides, .scheme-angle-align-guides, #schemeEditGrid, #schemeEditGridDefs, .transfer-link-hit, .metro-waypoint, defs, #background, #title, #legend';
    const skipped = (el) => {
        let cur = el;
        while (cur) {
            if (typeof cur.matches === 'function') { try { if (cur.matches(skipSelector)) return true; } catch (e) { /* ignore */ } }
            cur = cur.parentNode;
        }
        return false;
    };
    const tolerance = 0.5;
    const out = [];
    let inv = null;
    if (typeof root.getScreenCTM === 'function') {
        try {
            const ctm = root.getScreenCTM();
            if (ctm && typeof ctm.inverse === 'function') inv = ctm.inverse();
        } catch (e) { /* fall back to getBBox */ }
    }
    const screenBox = (el) => {
        if (!inv || typeof el.getBoundingClientRect !== 'function') return null;
        const r = el.getBoundingClientRect();
        if (!r || (!(r.width > 0) && !(r.height > 0))) return { x: 0, y: 0, width: 0, height: 0 };
        const corners = [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [px, py] of corners) {
            const x = inv.a * px + inv.c * py + inv.e;
            const y = inv.b * px + inv.d * py + inv.f;
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    };
    for (const el of root.querySelectorAll('path, polyline, polygon, rect, circle, line, text, image, use')) {
        if (skipped(el)) continue;
        if (el.getAttribute) {
            if (String(el.getAttribute('visibility') || '') === 'hidden' || String(el.getAttribute('display') || '') === 'none') continue;
        }
        let b = screenBox(el);
        if (!b) {
            if (typeof el.getBBox !== 'function') continue;
            try { b = el.getBBox(); } catch (e) { continue; }
        }
        if (!b || (!(b.width > 0) && !(b.height > 0))) continue;
        const x = Number(b.x) || 0, y = Number(b.y) || 0, w = Number(b.width) || 0, h = Number(b.height) || 0;
        if (x >= sheet.x - tolerance && y >= sheet.y - tolerance
            && x + w <= sheet.x + sheet.w + tolerance && y + h <= sheet.y + sheet.h + tolerance) continue;
        out.push({
            tag: String(el.tagName || '').toLowerCase(),
            id: el.getAttribute ? String(el.getAttribute('id') || '') : '',
            cls: el.getAttribute ? String(el.getAttribute('class') || '') : '',
            x, y, width: w, height: h,
            node: el,
        });
    }
    return out;
}

// Measure overflow for export markup. The SVG is attached off-screen for the
// synchronous measurement, so the save dialog can still open from the click.
export function measureSvgOverflow(markup, width, height) {
    if (typeof document === 'undefined' || typeof DOMParser === 'undefined') return [];
    try {
        const doc = new DOMParser().parseFromString(String(markup || ''), 'image/svg+xml');
        const root = doc.documentElement;
        if (!root || String(root.nodeName).toLowerCase() === 'parsererror') return [];
        const host = document.createElement('div');
        host.setAttribute('aria-hidden', 'true');
        host.style.cssText = 'position:fixed;left:-100000px;top:-100000px;opacity:0;pointer-events:none;';
        const svg = document.importNode(root, true);
        host.appendChild(svg);
        document.body.appendChild(host);
        const out = sheetOverflowElements(svg, { x: 0, y: 0, width, height });
        host.remove();
        return out;
    } catch (e) {
        return [];
    }
}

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

// Stored marker offsets are a share of the sheet width. A sheet change only
// redraws; the same share scales to the new sheet width.
export function sheetWidthOf(root) {
    if (!root || typeof root.getAttribute !== 'function') return 1;
    const dataWidth = num(root.getAttribute('data-sheet-width'));
    if (dataWidth > 0) return dataWidth;
    const box = String(root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    if (box.length >= 3 && Number.isFinite(box[2]) && box[2] > 0) return box[2];
    const attrWidth = num(root.getAttribute('width'));
    return attrWidth > 0 ? attrWidth : 1;
}

function validSheetWidth(value) {
    const width = Number(value);
    return Number.isFinite(width) && width > 0 ? width : 0;
}

export function offsetPxFromShare(value, sheetWidth) {
    const share = num(value);
    const width = validSheetWidth(sheetWidth);
    return width ? share * width : share;
}

export function offsetShareFromPx(value, sheetWidth) {
    const px = num(value);
    const width = validSheetWidth(sheetWidth);
    if (!width) return px;
    const share = px / width;
    return Math.round((share + Number.EPSILON) * 1e6) / 1e6;
}

// Legacy screen-state key. Kept only for the one-time copy of old localStorage
// edits into a selection item; saved schemes use their own stable item id.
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

// Changes list order (item 7): the newest change sits at the top. A row is
// stamped by its content, so a second edit to the same stop or line moves that
// row back to the top. `prev` is the stamp state from the previous call.
export function stampChangesNewestFirst(changes, prev) {
    const list = Array.isArray(changes) ? changes : [];
    const prevStamps = (prev && prev.stamps) || {};
    const stamps = {};
    let seq = Number(prev && prev.seq) || 0;
    const keyed = list.map((change) => {
        const id = `${change.kind}:${change.key}`;
        const sig = `${change.label || ''}|${change.detail || ''}`;
        const old = prevStamps[id];
        if (old && old.sig === sig) stamps[id] = { sig, seq: old.seq };
        else {
            seq += 1;
            stamps[id] = { sig, seq };
        }
        return { change, seq: stamps[id].seq };
    });
    keyed.sort((a, b) => b.seq - a.seq);
    return { changes: keyed.map((k) => k.change), stamps, seq };
}

// Route colour helpers (item 11): one colour per route. The workspace route.color is the
// stored value (six hex digits, no '#'), and the open scheme keeps the same value in S.colors.
export function normalizeRouteColor(color) {
    const raw = String(color == null ? '' : color).trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
    if (/^[0-9a-fA-F]{3}$/.test(raw)) return raw.toLowerCase().split('').map((c) => c + c).join('');
    return '';
}

// Colour edits made in this session: key -> { from, to }. `from` is the original workspace colour
// ('' when the route had none). Picking the original back drops the entry.
export function routeColorEditsAfter(edits, key, from, to) {
    const next = { ...(edits && typeof edits === 'object' ? edits : {}) };
    const before = normalizeRouteColor(from);
    const after = normalizeRouteColor(to);
    if (!key || !after) return next;
    const current = next[key] && typeof next[key] === 'object' ? next[key] : null;
    const original = current ? normalizeRouteColor(current.from) : before;
    if (after === original) delete next[key];
    else next[key] = { from: original, to: after };
    return next;
}

// Metro keys take no colour: a colour change is a redraw, never a layout rebuild.
export function metroRoutesKeyFor(mode, checked) {
    return `${mode || ''}::` + [...(checked || [])].map(String).sort().join('|');
}

// Recolour the line records of a Metro GeoJSON before a redraw. Line ids, order and coordinates
// stay as they are; only lines whose route has a colour in `colorsByKey` change.
export function recolorMetroGeojson(geojson, colorsByKey) {
    if (!geojson || !Array.isArray(geojson.features)) return geojson;
    const colors = colorsByKey && typeof colorsByKey === 'object' ? colorsByKey : {};
    let changed = false;
    const features = geojson.features.map((f) => {
        const lines = f && f.properties && Array.isArray(f.properties.lines) ? f.properties.lines : null;
        if (!lines || !lines.length) return f;
        let lineChanged = false;
        const nextLines = lines.map((line) => {
            const key = String(line && line.id != null ? line.id : '');
            const color = normalizeRouteColor(colors[key] || '');
            if (!color) return line;
            const hex = `#${color}`;
            if (String((line && line.color) || '').toLowerCase() === hex) return line;
            lineChanged = true;
            return { ...line, color: hex };
        });
        if (!lineChanged) return f;
        changed = true;
        return { ...f, properties: { ...f.properties, lines: nextLines } };
    });
    return changed ? { ...geojson, features } : geojson;
}

const CAPSULE_ROTATION_STEP_DEG = 15;

function normalizeRotationDeg(deg) {
    const n = Number(deg);
    if (!Number.isFinite(n)) return 0;
    return ((n % 360) + 360) % 360;
}

// Round the effective capsule angle (base + edit) to the nearest step, and
// return the edit rotation that lands the live SVG on that step.
export function capsuleRotationSnap(baseDeg, editDeg = 0, step = CAPSULE_ROTATION_STEP_DEG) {
    const safeStep = Number.isFinite(Number(step)) && Number(step) > 0 ? Number(step) : CAPSULE_ROTATION_STEP_DEG;
    const base = normalizeRotationDeg(baseDeg);
    const edit = normalizeRotationDeg(editDeg);
    const currentDeg = normalizeRotationDeg(base + edit);
    const snappedDeg = normalizeRotationDeg(Math.round(currentDeg / safeStep) * safeStep);
    let nextEdit = normalizeRotationDeg(snappedDeg - base);
    nextEdit = Math.round(nextEdit * 1000) / 1000;
    if (nextEdit >= 359.9995) nextEdit = 0;
    let diff = Math.abs(snappedDeg - currentDeg);
    if (diff > 180) diff = 360 - diff;
    return {
        baseDeg: base,
        currentDeg,
        snappedDeg,
        editDeg: nextEdit ? nextEdit : null,
        changed: diff > 1e-6,
    };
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
        if (Number.isFinite(Number(value.markerRows))) {
            const rows = Math.max(1, Math.min(8, Math.round(num(value.markerRows))));
            if (rows > 1) m.markerRows = rows;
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
        if (value.markerRotations && typeof value.markerRotations === 'object' && !Array.isArray(value.markerRotations)) {
            const rotations = {};
            for (const [rid, degrees] of Object.entries(value.markerRotations)) {
                const n = Number(degrees);
                if (!rid || !Number.isFinite(n)) continue;
                const angle = ((n % 360) + 360) % 360;
                if (angle) rotations[String(rid)] = angle;
            }
            if (Object.keys(rotations).length) m.markerRotations = rotations;
        }
        if (value.markerShapes && typeof value.markerShapes === 'object' && !Array.isArray(value.markerShapes)) {
            const shapes = {};
            for (const [rid, shapeName] of Object.entries(value.markerShapes)) {
                if (!rid || !SHAPES.has(shapeName)) continue;
                shapes[String(rid)] = shapeName;
            }
            if (Object.keys(shapes).length) m.markerShapes = shapes;
        }
        if (value.autoPlaced === true) m.autoPlaced = true;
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

export function routeMarkerShapeKind(shape) {
    const cls = shape && shape.classList;
    if (!cls) return null;
    if (cls.contains('metro-stop-square')) return 'square';
    if (cls.contains('metro-stop-triangle') || cls.contains('stop-oneway')) return 'triangle';
    if (cls.contains('metro-stop-dot') || cls.contains('metro-stop-small-shape')) return 'dot';
    return null;
}

// Rotate one route's triangle or square marker around its own center inside a
// stop group. The base transform is kept so repeated applies do not stack.
function applyRouteMarkerRotations(el, rotations) {
    if (!el || typeof el.querySelectorAll !== 'function') return;
    const map = rotations && typeof rotations === 'object' ? rotations : {};
    for (const shape of el.querySelectorAll('[data-route-id]')) {
        const kind = routeMarkerShapeKind(shape);
        if (kind !== 'square' && kind !== 'triangle') continue;
        const rid = String(shape.getAttribute('data-route-id') || '');
        let base = shape.getAttribute('data-edit-route-base');
        if (base == null) {
            base = shape.getAttribute('transform') || '';
            shape.setAttribute('data-edit-route-base', base);
        }
        const rot = num(map[rid]);
        if (!rot) {
            if (base) shape.setAttribute('transform', base);
            else shape.removeAttribute?.('transform');
            continue;
        }
        let transform;
        if (kind === 'square') {
            const cx = num(shape.getAttribute('x')) + num(shape.getAttribute('width')) / 2;
            const cy = num(shape.getAttribute('y')) + num(shape.getAttribute('height')) / 2;
            transform = `${base ? base + ' ' : ''}rotate(${fmt(rot)} ${fmt(cx)} ${fmt(cy)})`;
        } else {
            transform = `${base ? base + ' ' : ''}rotate(${fmt(rot)})`;
        }
        shape.setAttribute('transform', transform);
    }
}

function metroTriangleD(side) {
    const h = side * Math.sqrt(3) / 2;
    const ap = 2 * h / 3;
    const bs = h / 3;
    const half = side / 2;
    return `M ${fmt(ap)} 0 L ${fmt(-bs)} ${fmt(-half)} L ${fmt(-bs)} ${fmt(half)} Z`;
}

// Replace route marker shapes inside a Metro stop or waypoint group with the
// chosen shape. With onlyRouteId set, only that route marker changes. The
// override keeps the route, slot and paint, so lines, reorder drag and
// per-route rotation keep working.
function applyMetroShapeOverride(el, shapeName, onlyRouteId = null) {
    if (!el || !SHAPES.has(shapeName) || typeof el.querySelectorAll !== 'function') return;
    const small = !!(el.classList && el.classList.contains('metro-stop-small'));
    const baseR = small ? 2 : 2.3;
    const squareSide = small ? baseR * 2 : baseR * 1.85;
    const triSide = small ? baseR * 2 : baseR * 1.75;
    const doc = el.ownerDocument || document;
    const make = (tag) => doc.createElementNS(SVG_NS, tag);
    for (const source of [...el.querySelectorAll('[data-route-id]')]) {
        if (onlyRouteId != null && String(source.getAttribute('data-route-id') || '') !== String(onlyRouteId)) continue;
        const srcCls = source.classList;
        const tag = source.tagName.toLowerCase();
        const currentKind = routeMarkerShapeKind(source) || (tag === 'circle' ? 'dot' : null);
        if (currentKind === shapeName) continue;
        let cx;
        let cy;
        if (tag === 'circle') {
            cx = num(source.getAttribute('cx'));
            cy = num(source.getAttribute('cy'));
        } else if (tag === 'rect') {
            cx = num(source.getAttribute('x')) + num(source.getAttribute('width')) / 2;
            cy = num(source.getAttribute('y')) + num(source.getAttribute('height')) / 2;
        } else {
            const tr = parseTranslate(source.getAttribute('transform') || '');
            cx = tr.x;
            cy = tr.y;
        }
        let shape;
        if (shapeName === 'square') {
            shape = make('rect');
            shape.setAttribute('x', fmt(cx - squareSide / 2));
            shape.setAttribute('y', fmt(cy - squareSide / 2));
            shape.setAttribute('width', fmt(squareSide));
            shape.setAttribute('height', fmt(squareSide));
            shape.setAttribute('rx', '0.5');
        } else if (shapeName === 'triangle') {
            shape = make('path');
            shape.setAttribute('d', metroTriangleD(triSide));
            shape.setAttribute('transform', `translate(${fmt(cx)} ${fmt(cy)}) rotate(-90)`);
        } else {
            shape = make('circle');
            shape.setAttribute('cx', fmt(cx));
            shape.setAttribute('cy', fmt(cy));
            shape.setAttribute('r', fmt(baseR));
        }
        for (const attr of ['fill', 'stroke', 'stroke-width', 'stroke-linejoin']) {
            const value = source.getAttribute(attr);
            if (value != null) shape.setAttribute(attr, value);
        }
        if (shapeName === 'square' || shapeName === 'triangle') shape.setAttribute('stroke-linejoin', 'round');
        const rid = source.getAttribute('data-route-id');
        const slot = source.getAttribute('data-slot-index');
        if (rid) shape.setAttribute('data-route-id', rid);
        if (slot != null) shape.setAttribute('data-slot-index', slot);
        if (srcCls && srcCls.contains('metro-stop-small-shape')) shape.classList.add('metro-stop-small-shape');
        if (shapeName === 'square') shape.classList.add('metro-stop-square');
        else if (shapeName === 'triangle') shape.classList.add('metro-stop-triangle');
        else shape.classList.add('metro-stop-dot');
        shape.classList.add('edit-shape-override');
        shape.setAttribute('data-edit-shape', shapeName);
        source.setAttribute('display', 'none');
        source.removeAttribute('data-route-id');
        source.removeAttribute('data-slot-index');
        el.appendChild(shape);
    }
}

// Shape overrides for single route markers, keyed by route id.
function applyRouteMarkerShapes(el, shapes) {
    if (!el || !shapes || typeof shapes !== 'object' || typeof el.querySelectorAll !== 'function') return;
    for (const [rid, shapeName] of Object.entries(shapes)) {
        if (!SHAPES.has(shapeName)) continue;
        applyMetroShapeOverride(el, shapeName, rid);
    }
}

function parsePillRects(raw) {
    if (!raw) return [];
    const out = [];
    for (const part of String(raw).split(';')) {
        const nums = part.split(',').map(Number);
        if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
            out.push({ x: nums[0], y: nums[1], width: nums[2], height: nums[3] });
        }
    }
    return out;
}

function applyPillOutline(el, rects, radius) {
    if (!el || !rects.length) return;
    el.setAttribute('d', roundedRectUnionPath(rects, radius));
    el.setAttribute('data-pill-radius', Number(radius).toFixed(2));
    el.setAttribute('data-pill-rects', rects
        .map((r) => [r.x, r.y, r.width, r.height].map((v) => Number(v).toFixed(6)).join(','))
        .join(';'));
}

function pillOutlineRadius(rects, hasSquare) {
    if (hasSquare) return 2.2;
    if (!rects.length) return 0;
    const minX = Math.min(...rects.map((r) => r.x));
    const minY = Math.min(...rects.map((r) => r.y));
    const maxX = Math.max(...rects.map((r) => r.x + r.width));
    const maxY = Math.max(...rects.map((r) => r.y + r.height));
    return Math.min(maxX - minX, maxY - minY) / 2;
}

// A capsule takes its shape from the markers inside it: square-ended when at
// least one square end-stop marker is present, a regular rounded capsule when
// no square marker is present. Run this after shape overrides so the capsule
// switches together with its markers.
export function syncCapsuleShapes(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    // A capsule is either one body rect (one row) or one outline path (multi-row).
    const pills = [
        ...root.querySelectorAll('rect.metro-stop-pill'),
        ...root.querySelectorAll('.metro-stop-pill-group'),
    ];
    for (const pill of pills) {
        const group = pill.parentNode;
        if (!group || typeof group.querySelectorAll !== 'function') continue;
        const hasSquare = [...group.querySelectorAll('[data-route-id]')]
            .some((sh) => sh.classList && sh.classList.contains('metro-stop-square'));
        const cls = group.classList;
        if (cls) {
            if (hasSquare) cls.add?.('stop-end');
            else cls.remove?.('stop-end');
        }
        if (pill.classList && pill.classList.contains('metro-stop-pill-group')) {
            const rects = parsePillRects(typeof pill.getAttribute === 'function' ? pill.getAttribute('data-pill-rects') : null);
            if (rects.length) {
                applyPillOutline(pill, rects, pillOutlineRadius(rects, hasSquare));
            } else if (typeof pill.querySelectorAll === 'function') {
                for (const row of pill.querySelectorAll('.metro-stop-pill-row')) {
                    const height = num(row.getAttribute('height'));
                    row.setAttribute('rx', (hasSquare ? 2.2 : height / 2).toFixed(2));
                }
            }
            continue;
        }
        const height = num(pill.getAttribute('height'));
        pill.setAttribute('rx', (hasSquare ? 2.2 : height / 2).toFixed(2));
    }
}

function metroShapeLocalCenter(shape) {
    if (!shape) return { x: 0, y: 0 };
    const tag = shape.tagName.toLowerCase();
    if (tag === 'circle') return { x: num(shape.getAttribute('cx')), y: num(shape.getAttribute('cy')) };
    if (tag === 'rect') {
        return {
            x: num(shape.getAttribute('x')) + num(shape.getAttribute('width')) / 2,
            y: num(shape.getAttribute('y')) + num(shape.getAttribute('height')) / 2,
        };
    }
    const tr = parseTranslate(shape.getAttribute('transform') || '');
    return { x: tr.x, y: tr.y };
}

function scaleMetroShape(shape, ratio, bothAxes) {
    if (!shape || Math.abs(ratio - 1) < 1e-9) return;
    const tag = shape.tagName.toLowerCase();
    if (tag === 'circle') {
        shape.setAttribute('cx', fmt(num(shape.getAttribute('cx')) * ratio));
        if (bothAxes) shape.setAttribute('cy', fmt(num(shape.getAttribute('cy')) * ratio));
        return;
    }
    if (tag === 'rect') {
        const w = num(shape.getAttribute('width'));
        const cx = (num(shape.getAttribute('x')) + w / 2) * ratio;
        shape.setAttribute('x', fmt(cx - w / 2));
        if (bothAxes) {
            const h = num(shape.getAttribute('height'));
            const cy = (num(shape.getAttribute('y')) + h / 2) * ratio;
            shape.setAttribute('y', fmt(cy - h / 2));
        }
        return;
    }
    const tr = parseTranslate(shape.getAttribute('transform') || '');
    if (!tr.present) return;
    const nx = tr.x * ratio;
    const ny = bothAxes ? tr.y * ratio : tr.y;
    shape.setAttribute('transform', `translate(${fmt(nx)} ${fmt(ny)})${tr.rest ? ' ' + tr.rest : ''}`);
}

// Re-space a stop or waypoint group when an edit rotates it. The spacing
// factor keeps the marker spread on the 15° turns, and connected line ports
// follow the markers.
function applyMetroSpacingEdit(el, editRot) {
    if (!el || !isMetroEl(el)) return;
    const axisAttr = el.getAttribute('data-slot-axis');
    if (axisAttr == null || axisAttr === '') return;
    const baseDeg = Number(axisAttr);
    if (!Number.isFinite(baseDeg)) return;
    const rot = num(editRot);
    const totalDeg = baseDeg + rot;
    const baseFactor = capsuleSpacingFactor(baseDeg);
    const totalFactor = capsuleSpacingFactor(totalDeg);
    const ratio = baseFactor > 0 ? totalFactor / baseFactor : 1;
    const baseSpacingRaw = Number(el.getAttribute('data-slot-base-spacing'));
    const renderedSpacing = Number(el.getAttribute('data-slot-spacing'));
    const baseSpacing = Number.isFinite(baseSpacingRaw) && baseSpacingRaw > 0
        ? baseSpacingRaw
        : (Number.isFinite(renderedSpacing) && renderedSpacing > 0 ? renderedSpacing / baseFactor : 8);
    el.setAttribute('data-slot-spacing', String(Math.round(baseSpacing * totalFactor * 1000) / 1000));
    if (Math.abs(ratio - 1) < 1e-9) return;
    const small = !!(el.classList && el.classList.contains('metro-stop-small'));
    const shapes = typeof el.querySelectorAll === 'function' ? [...el.querySelectorAll('[data-route-id]')] : [];
    const pillGroup = typeof el.querySelector === 'function' ? el.querySelector('.metro-stop-pill-group') : null;
    const bothAxes = small || !!pillGroup;
    for (const shape of shapes) scaleMetroShape(shape, ratio, bothAxes);
    if (pillGroup && shapes.length) {
        const rects = parsePillRects(typeof pillGroup.getAttribute === 'function' ? pillGroup.getAttribute('data-pill-rects') : null);
        if (rects.length) {
            // Scale the capsule body on both axes with the marker grid, so rows
            // stay fused and round ends keep their circular shape when tilted.
            const scaled = rects.map((r) => ({
                x: r.x * ratio,
                y: r.y * ratio,
                width: r.width * ratio,
                height: r.height * ratio,
            }));
            const storedRadius = Number(pillGroup.getAttribute('data-pill-radius'));
            const radius = Number.isFinite(storedRadius) && storedRadius > 0
                ? storedRadius * ratio
                : pillOutlineRadius(scaled, false);
            applyPillOutline(pillGroup, scaled, radius);
        } else if (typeof pillGroup.querySelectorAll === 'function') {
            for (const row of pillGroup.querySelectorAll('.metro-stop-pill-row')) {
                const w = num(row.getAttribute('width'));
                const h = num(row.getAttribute('height'));
                const cx = (num(row.getAttribute('x')) + w / 2) * ratio;
                const cy = (num(row.getAttribute('y')) + h / 2) * ratio;
                row.setAttribute('x', fmt(cx - (w * ratio) / 2));
                row.setAttribute('width', fmt(w * ratio));
                row.setAttribute('y', fmt(cy - (h * ratio) / 2));
                row.setAttribute('height', fmt(h * ratio));
            }
        }
        return;
    }
    const pill = typeof el.querySelector === 'function' ? el.querySelector('rect.metro-stop-pill') : null;
    if (pill && shapes.length) {
        const centers = shapes.map((shape) => metroShapeLocalCenter(shape));
        const xs = centers.map((c) => c.x);
        const ys = centers.map((c) => c.y);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        const th = num(pill.getAttribute('height')) || 10.2;
        const len = th + (maxX - minX);
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        pill.setAttribute('x', fmt(centerX - len / 2));
        pill.setAttribute('y', fmt(centerY - th / 2));
        pill.setAttribute('width', fmt(len));
    }
}

function applyMarkerEdit(el, edit, sheetWidth = 1) {
    const base = markerBaseCenter(el);
    el.setAttribute('data-edit-base-x', fmt(base.x));
    el.setAttribute('data-edit-base-y', fmt(base.y));
    const dx = offsetPxFromShare(edit && edit.dx, sheetWidth);
    const dy = offsetPxFromShare(edit && edit.dy, sheetWidth);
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
        if (rot) applyMetroSpacingEdit(el, rot);
        if (edit && SHAPES.has(edit.shape)) applyMetroShapeOverride(el, edit.shape);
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

function shiftSchematicPaths(root, edits, centers, sheetWidth = 1) {
    const dxByKey = new Map();
    const dyByKey = new Map();
    for (const [key, m] of Object.entries(edits || {})) {
        dxByKey.set(key, offsetPxFromShare(m && m.dx, sheetWidth));
        dyByKey.set(key, offsetPxFromShare(m && m.dy, sheetWidth));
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

function shiftMetroEdges(root, edits, sheetWidth = 1) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    // Move an edge endpoint with its stop: rotate the port around the stop
    // center (a rotated marker group turns its route markers), then translate.
    const movePoint = (key, p) => {
        const m = edits && edits[key];
        if (!m) return p;
        const dx = offsetPxFromShare(m.dx, sheetWidth);
        const dy = offsetPxFromShare(m.dy, sheetWidth);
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
                const baseDeg = Number(marker.getAttribute('data-slot-axis'));
                const ratio = Number.isFinite(baseDeg)
                    ? capsuleSpacingFactor(baseDeg + rot) / capsuleSpacingFactor(baseDeg) : 1;
                x = base.x + (vx * cos - vy * sin) * ratio;
                y = base.y + (vx * sin + vy * cos) * ratio;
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
export function applyEditsToSvg(root, edits = {}, options = {}) {
    if (!root || !edits || typeof edits !== 'object') return;
    const opts = options && typeof options === 'object' ? options : {};
    const markerEdits = edits && typeof edits === 'object' && !Array.isArray(edits) ? edits : {};
    const endStopPills = sanitizeEndStopPills(opts.endStopPills);
    const entries = new Map(Object.entries(markerEdits).filter(([, m]) => m && typeof m === 'object'));
    for (const key of Object.keys(endStopPills)) if (!entries.has(key)) entries.set(key, {});
    if (!entries.size) return;
    const explicitWidth = validSheetWidth(opts.sheetWidth);
    const sheetWidth = explicitWidth || sheetWidthOf(root);
    const centers = currentCenters(root);
    for (const [key, edit] of entries) {
        const el = findMarker(root, key);
        if (!el) continue;
        const markerEdit = markerEdits[key] && typeof markerEdits[key] === 'object' ? markerEdits[key] : null;
        if (markerEdit) {
            if (el.classList) {
                if (markerEdit.autoPlaced) el.classList.add('edit-auto-placed');
                else if (typeof el.classList.remove === 'function') el.classList.remove('edit-auto-placed');
            }
            applyMarkerEdit(el, markerEdit, sheetWidth);
            applyRouteMarkerShapes(el, markerEdit.markerShapes);
            applyRouteMarkerRotations(el, markerEdit.markerRotations);
        }
        const dx = markerEdit ? offsetPxFromShare(markerEdit.dx, sheetWidth) : 0;
        const dy = markerEdit ? offsetPxFromShare(markerEdit.dy, sheetWidth) : 0;
        if (markerEdit) {
            const labelDx = dx + num(markerEdit.labelDx);
            const labelDy = dy + num(markerEdit.labelDy);
            for (const label of matchingTextEls(root, key)) applyLabelTransform(label, labelDx, labelDy);
        }
        const pillEdit = endStopPills[key] || {};
        const pillDx = dx + offsetPxFromShare(pillEdit.dx, sheetWidth);
        const pillDy = dy + offsetPxFromShare(pillEdit.dy, sheetWidth);
        for (const pill of matchingPills(root, key)) {
            if (pillDx || pillDy) pill.setAttribute('transform', `translate(${fmt(pillDx)} ${fmt(pillDy)})`);
            else pill.removeAttribute('transform');
        }
    }
    syncCapsuleShapes(root);
    shiftSchematicPaths(root, markerEdits, centers, sheetWidth);
    shiftMetroEdges(root, markerEdits, sheetWidth);
}

function transferLayerFor(root) {
    if (!root || typeof root.querySelector !== 'function') return null;
    let layer = root.querySelector('.scheme-transfer-links');
    if (layer) {
        if (typeof layer.removeChild === 'function') {
            while (layer.firstChild) layer.removeChild(layer.firstChild);
        } else if (typeof layer.replaceChildren === 'function') {
            layer.replaceChildren();
        }
        return layer;
    }
    const doc = root.ownerDocument || document;
    if (!doc || typeof doc.createElementNS !== 'function') return null;
    layer = doc.createElementNS(SVG_NS, 'g');
    layer.setAttribute('class', 'scheme-transfer-links');
    const anchor = root.querySelector('.metro-stations') || root.querySelector('#stops') || null;
    if (anchor && anchor.parentNode && typeof anchor.parentNode.insertBefore === 'function') {
        anchor.parentNode.insertBefore(layer, anchor);
    } else if (typeof root.appendChild === 'function') {
        root.appendChild(layer);
    } else {
        return null;
    }
    return layer;
}

// Draw editor-only transfer links below the stop groups. Keys are marker keys
// (data-node-key in Geographic, data-stop-id in Metro). Missing or waypoint
// endpoints are skipped; links follow stops through edits and live drags.
export function renderTransferLinks(root, links = []) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const layer = transferLayerFor(root);
    if (!layer) return null;
    const clean = sanitizeTransferLinks(links);
    if (!clean.length) return layer;
    const byKey = new Map(currentCenters(root).map((c) => [String(c.key), c]));
    const doc = root.ownerDocument || document;
    for (const link of clean) {
        const a = byKey.get(link.from);
        const b = byKey.get(link.to);
        if (!a || !b) continue;
        if (markerIsWaypoint(root, link.from) || markerIsWaypoint(root, link.to)) continue;
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'scheme-transfer-link');
        g.setAttribute('data-link-id', link.id);
        g.setAttribute('data-link-style', link.style);
        g.setAttribute('data-from', link.from);
        g.setAttribute('data-to', link.to);
        for (const spec of transferLinkLayers(link.style)) {
            const line = doc.createElementNS(SVG_NS, 'line');
            line.setAttribute('x1', fmt(a.x));
            line.setAttribute('y1', fmt(a.y));
            line.setAttribute('x2', fmt(b.x));
            line.setAttribute('y2', fmt(b.y));
            line.setAttribute('fill', 'none');
            line.setAttribute('stroke', spec.stroke);
            line.setAttribute('stroke-width', String(spec.width));
            line.setAttribute('stroke-linecap', spec.linecap || 'round');
            if (spec.dashArray) line.setAttribute('stroke-dasharray', spec.dashArray);
            if (spec.opacity != null && spec.opacity !== 1) line.setAttribute('stroke-opacity', String(spec.opacity));
            g.appendChild(line);
        }
        const hit = doc.createElementNS(SVG_NS, 'line');
        hit.setAttribute('class', 'transfer-link-hit');
        hit.setAttribute('x1', fmt(a.x));
        hit.setAttribute('y1', fmt(a.y));
        hit.setAttribute('x2', fmt(b.x));
        hit.setAttribute('y2', fmt(b.y));
        hit.setAttribute('fill', 'none');
        hit.setAttribute('stroke', '#000000');
        hit.setAttribute('stroke-opacity', '0');
        hit.setAttribute('stroke-width', '12');
        hit.setAttribute('stroke-linecap', 'round');
        hit.setAttribute('pointer-events', 'stroke');
        g.appendChild(hit);
        layer.appendChild(g);
    }
    return layer;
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

// Build the connected marker graph of the editor canvas and snap it so every
// drawn line is horizontal, vertical, or 45° diagonal. Works for Metro edges
// (polyline.metro-edge) and for route paths in the other scheme types.
export function editorOctilinearPlan(root, options = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const centers = currentCenters(root);
    const nodes = [];
    const byKey = new Map();
    for (const c of centers) {
        const key = c.key == null ? '' : String(c.key);
        if (!key || byKey.has(key)) continue;
        const node = { key, x: c.x, y: c.y, base: { x: c.base.x, y: c.base.y } };
        byKey.set(key, node);
        nodes.push(node);
    }
    if (!nodes.length) return null;

    const edges = [];
    const seen = new Set();
    const addEdge = (from, to) => {
        const a = String(from == null ? '' : from);
        const b = String(to == null ? '' : to);
        if (!a || !b || a === b || !byKey.has(a) || !byKey.has(b)) return;
        const x = a < b ? a : b, y = a < b ? b : a;
        const key = `${x}||${y}`;
        if (seen.has(key)) return;
        seen.add(key);
        edges.push({ from: x, to: y });
    };

    for (const line of root.querySelectorAll('polyline.metro-edge')) {
        addEdge(line.getAttribute('data-from'), line.getAttribute('data-to'));
    }
    const routeLayer = root.querySelector('#routes');
    if (routeLayer && typeof routeLayer.querySelectorAll === 'function') {
        const list = nodes.map((n) => ({ key: n.key, x: n.x, y: n.y }));
        for (const line of routeLayer.querySelectorAll('path, polyline')) {
            const isPolyline = String(line.tagName || '').toLowerCase() === 'polyline';
            const pts = isPolyline ? parsePolylinePoints(line) : parsePathPoints(line);
            if (!pts || !pts.length) continue;
            let prevKey = null;
            for (const p of pts) {
                if (!isPolyline && p.cmd === 'M') prevKey = null;
                const best = nearestCenter(p, list);
                if (!best) continue;
                const key = String(best.key);
                if (prevKey && prevKey !== key) addEdge(prevKey, key);
                prevKey = key;
            }
        }
    }

    const pinKeys = options.anchorKey ? [options.anchorKey] : [];
    const plan = snapOctilinearPositions(nodes, edges, { pinKeys });
    return { nodes, ...plan };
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
    const marker = findMarker(root, key);
    const stored = marker && marker.getAttribute ? String(marker.getAttribute('data-stop-name') || '').trim() : '';
    return stored || String(key);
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
    } else {
        // Sum every rotate() in the transform: base axis plus any edit rotation.
        const angles = [...transform.matchAll(/rotate\(\s*(-?[\d.]+)/g)].map((m) => Number(m[1])).filter(Number.isFinite);
        if (angles.length) angle = angles.reduce((a, b) => a + b, 0);
    }
    const rad = angle * Math.PI / 180;
    const spacingRaw = Number(group.getAttribute('data-slot-spacing'));
    const spacing = Number.isFinite(spacingRaw) && spacingRaw > 0 ? spacingRaw : 8;
    const slots = {};
    const cells = {};
    for (const shape of group.querySelectorAll('[data-route-id]')) {
        const rid = String(shape.getAttribute('data-route-id') || '');
        const idx = Number(shape.getAttribute('data-slot-index'));
        if (!rid || !Number.isFinite(idx)) continue;
        slots[rid] = Math.round(idx);
        cells[rid] = metroShapeLocalCenter(shape);
    }
    const routeIds = Object.keys(slots);
    if (!routeIds.length) return null;
    const countRaw = Number(group.getAttribute('data-slot-count'));
    const count = Number.isFinite(countRaw) && countRaw > 0 ? Math.round(countRaw) : routeIds.length;
    const rowsRaw = Number(group.getAttribute('data-marker-rows'));
    const rows = Number.isFinite(rowsRaw) && rowsRaw > 1 ? Math.round(rowsRaw) : 1;
    return {
        origin: { x: origin.x, y: origin.y },
        axis: { x: Math.cos(rad), y: Math.sin(rad) },
        spacing,
        count,
        cols: count,
        rows,
        slots,
        cells,
    };
}

// A transparent grey 8 px grid, drawn under the scheme content. It lives in
// user space, so it follows the editor's viewBox while panning and zooming.
// The 45° guides form a diamond grid whose vertices are regular grid lattice
// points. One diagonal per cell, alternating by checkerboard, keeps them
// crossing only at those grid points (never at cell centres). The diagonal
// lines are drawn thinner and fainter than the axis grid.
export function installEditorGrid(root, step = MARKER_GRID_PX) {
    if (!root || typeof root.querySelector !== 'function' || typeof root.insertBefore !== 'function') return;
    for (const old of root.querySelectorAll('#schemeEditGrid, #schemeEditGridDefs')) old.remove();
    const doc = root.ownerDocument || document;
    const period = step * 2;
    const defs = doc.createElementNS(SVG_NS, 'defs');
    defs.setAttribute('id', 'schemeEditGridDefs');
    const pattern = doc.createElementNS(SVG_NS, 'pattern');
    pattern.setAttribute('id', 'schemeEditGridPattern');
    pattern.setAttribute('width', String(period));
    pattern.setAttribute('height', String(period));
    pattern.setAttribute('patternUnits', 'userSpaceOnUse');
    const line = doc.createElementNS(SVG_NS, 'path');
    line.setAttribute('d', `M 0 0 H ${period} M 0 ${step} H ${period} M 0 0 V ${period} M ${step} 0 V ${period}`);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#6c757d');
    line.setAttribute('stroke-opacity', '0.24');
    line.setAttribute('stroke-width', '1');
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    pattern.appendChild(line);
    const diagonal = doc.createElementNS(SVG_NS, 'path');
    diagonal.setAttribute('class', 'scheme-edit-grid-diagonals');
    diagonal.setAttribute('d', `M 0 0 L ${step} ${step} L ${period} 0 M 0 ${period} L ${step} ${step} L ${period} ${period}`);
    diagonal.setAttribute('fill', 'none');
    diagonal.setAttribute('stroke', '#6c757d');
    diagonal.setAttribute('stroke-opacity', '0.12');
    diagonal.setAttribute('stroke-width', '0.5');
    diagonal.setAttribute('vector-effect', 'non-scaling-stroke');
    pattern.appendChild(diagonal);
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

function keysAlongPoints(pts, centers) {
    const out = [];
    for (const p of pts || []) {
        const best = nearestCenter(p, centers);
        const key = best ? String(best.key) : '';
        if (!key) continue;
        if (out[out.length - 1] !== key) out.push(key);
    }
    return out;
}

// Keep copies of the segment paths that touch the stops being moved. The
// copies stay at the pre-drag positions while the live segments move. Add one
// bolder centreline per stop-group segment, so multiple routes sharing the
// same segment do not hide the whole segment's axis.
export function captureDragGuides(root, movedKeys) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const moved = new Set([...(movedKeys || [])].map(String));
    if (!moved.size) return null;
    clearDragGuides(root);
    const doc = root.ownerDocument || document;
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'scheme-drag-guides');
    group.setAttribute('pointer-events', 'none');
    let pairSeq = 0;
    const addGuide = (liveLine, tag) => {
        const clone = guideClone(liveLine, tag);
        const pairId = `dg${++pairSeq}`;
        liveLine.setAttribute('data-guide-pair', pairId);
        clone.setAttribute('data-guide-pair', pairId);
        group.appendChild(clone);
    };

    const routeLayer = root.querySelector('#routes');
    const centers = currentCenters(root);
    const centersByKey = new Map(centers.map((c) => [String(c.key), c]));
    const movedCenters = centers.filter((c) => moved.has(String(c.key)));
    const segmentPairs = [];
    const seenSegments = new Set();
    const addSegmentGuide = (a, b) => {
        const from = String(a || ''), to = String(b || '');
        if (!from || !to || from === to) return;
        if (!moved.has(from) && !moved.has(to)) return;
        if (!centersByKey.has(from) || !centersByKey.has(to)) return;
        const key = from < to ? `${from}||${to}` : `${to}||${from}`;
        if (seenSegments.has(key)) return;
        seenSegments.add(key);
        segmentPairs.push({ from, to });
    };
    if (routeLayer && movedCenters.length) {
        for (const line of routeLayer.querySelectorAll('path, polyline')) {
            const tag = line.tagName.toLowerCase();
            const pts = tag === 'polyline' ? parsePolylinePoints(line) : parsePathPoints(line);
            if (!pts || !pts.length) continue;
            if (!pts.some((p) => nearestCenter(p, movedCenters))) continue;
            addGuide(line, tag);
            const keys = keysAlongPoints(pts, centers);
            for (let i = 1; i < keys.length; i++) addSegmentGuide(keys[i - 1], keys[i]);
        }
    }
    for (const line of root.querySelectorAll('polyline.metro-edge')) {
        if (line.classList && line.classList.contains('metro-edge-inner')) continue;
        const from = String(line.getAttribute('data-from') || '');
        const to = String(line.getAttribute('data-to') || '');
        if (!moved.has(from) && !moved.has(to)) continue;
        addGuide(line, 'polyline');
        addSegmentGuide(from, to);
    }
    for (const pair of segmentPairs) {
        const a = centersByKey.get(pair.from), b = centersByKey.get(pair.to);
        if (!a || !b) continue;
        const line = doc.createElementNS(SVG_NS, 'line');
        line.setAttribute('class', 'scheme-drag-segment-guide');
        line.setAttribute('data-segment-from', pair.from);
        line.setAttribute('data-segment-to', pair.to);
        line.setAttribute('x1', fmt(a.x));
        line.setAttribute('y1', fmt(a.y));
        line.setAttribute('x2', fmt(b.x));
        line.setAttribute('y2', fmt(b.y));
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', '#0d6efd');
        line.setAttribute('stroke-width', '2.6');
        line.setAttribute('stroke-opacity', '0.85');
        line.setAttribute('stroke-dasharray', '10 5');
        line.setAttribute('stroke-linecap', 'round');
        line.setAttribute('vector-effect', 'non-scaling-stroke');
        line.setAttribute('pointer-events', 'none');
        group.appendChild(line);
    }
    if (!group.childNodes.length) return null;
    root.appendChild(group);
    return group;
}

function guideLinePoints(el) {
    if (!el) return null;
    const tag = el.tagName.toLowerCase();
    const pts = tag === 'polyline' ? parsePolylinePoints(el) : parsePathPoints(el);
    return pts && pts.length >= 2 ? pts : null;
}

// Update the bold whole-segment guides, then show the angle between each blue
// pre-drag guide and the live colored line at every moved endpoint, plus the
// absolute angle of each whole segment from the horizontal grid's 0°.
export function updateDragGuideAngles(root, options = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const showAngles = options.showAngles !== false;
    const centers = currentCenters(root);
    const centersByKey = new Map(centers.map((c) => [String(c.key), c]));
    for (const line of root.querySelectorAll('.scheme-drag-segment-guide')) {
        const from = centersByKey.get(String(line.getAttribute('data-segment-from') || ''));
        const to = centersByKey.get(String(line.getAttribute('data-segment-to') || ''));
        if (!from || !to) continue;
        line.setAttribute('x1', fmt(from.x));
        line.setAttribute('y1', fmt(from.y));
        line.setAttribute('x2', fmt(to.x));
        line.setAttribute('y2', fmt(to.y));
    }
    for (const old of root.querySelectorAll('.scheme-drag-angles')) old.remove();
    if (!showAngles) return;
    const labels = [];
    for (const line of root.querySelectorAll('.scheme-drag-segment-guide')) {
        const p1 = { x: Number(line.getAttribute('x1')), y: Number(line.getAttribute('y1')) };
        const p2 = { x: Number(line.getAttribute('x2')), y: Number(line.getAttribute('y2')) };
        const dx = p2.x - p1.x, dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy);
        if (!Number.isFinite(len) || len < 0.01) continue;
        const angle = segmentAngleFromHorizontalDeg(p1, p2);
        const rounded = Math.round(angle * 10) / 10;
        let nx = -dy / len, ny = dx / len;
        if (ny > 0) { nx = -nx; ny = -ny; }
        labels.push({
            kind: 'segment',
            cls: 'scheme-angle-label scheme-segment-angle-label',
            x: (p1.x + p2.x) / 2 + nx * 16,
            y: (p1.y + p2.y) / 2 + ny * 16,
            text: `${(rounded >= 180 ? 0 : rounded).toFixed(1)}°`,
        });
    }
    const liveByPair = new Map();
    for (const el of root.querySelectorAll('polyline.metro-edge, #routes path, #routes polyline')) {
        const pid = el.getAttribute('data-guide-pair');
        if (pid && !liveByPair.has(pid)) liveByPair.set(pid, el);
    }
    const counts = new Map();
    for (const guide of root.querySelectorAll('.scheme-drag-guides [data-guide-pair]')) {
        const pid = guide.getAttribute('data-guide-pair');
        const live = liveByPair.get(pid);
        if (!live) continue;
        const gPts = guideLinePoints(guide);
        const lPts = guideLinePoints(live);
        if (!gPts || !lPts || gPts.length !== lPts.length) continue;
        const last = gPts.length - 1;
        for (const end of [0, last]) {
            const gp = gPts[end], lp = lPts[end];
            if (Math.hypot(gp.x - lp.x, gp.y - lp.y) < 0.01) continue;
            const gRay = end === 0
                ? { x: gPts[1].x - gPts[0].x, y: gPts[1].y - gPts[0].y }
                : { x: gPts[last - 1].x - gPts[last].x, y: gPts[last - 1].y - gPts[last].y };
            const lRay = end === 0
                ? { x: lPts[1].x - lPts[0].x, y: lPts[1].y - lPts[0].y }
                : { x: lPts[last - 1].x - lPts[last].x, y: lPts[last - 1].y - lPts[last].y };
            const angle = angleBetweenRays(gRay, lRay);
            if (angle < 0.05) continue;
            const gLen = Math.hypot(gRay.x, gRay.y) || 1;
            const lLen = Math.hypot(lRay.x, lRay.y) || 1;
            let bx = gRay.x / gLen + lRay.x / lLen;
            let by = gRay.y / gLen + lRay.y / lLen;
            if (Math.hypot(bx, by) < 0.2) { bx = -lRay.y / lLen; by = lRay.x / lLen; }
            const bl = Math.hypot(bx, by) || 1;
            const spot = `${Math.round(lp.x)},${Math.round(lp.y)}`;
            const idx = counts.get(spot) || 0;
            counts.set(spot, idx + 1);
            const radius = 26 + idx * 15;
            labels.push({
                kind: 'delta',
                cls: 'scheme-angle-label',
                x: lp.x + (bx / bl) * radius,
                y: lp.y + (by / bl) * radius,
                text: `${angle.toFixed(1)}°`,
            });
        }
    }
    if (!labels.length) return;
    const doc = root.ownerDocument || document;
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'scheme-drag-angles');
    group.setAttribute('pointer-events', 'none');
    for (const label of labels) {
        const text = doc.createElementNS(SVG_NS, 'text');
        text.setAttribute('class', label.cls || 'scheme-angle-label');
        text.setAttribute('data-angle-kind', label.kind);
        text.setAttribute('x', fmt(label.x));
        text.setAttribute('y', fmt(label.y));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('dominant-baseline', 'middle');
        text.textContent = label.text;
        group.appendChild(text);
    }
    root.appendChild(group);
}

export function clearAlignmentGuides(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const g of root.querySelectorAll('.scheme-align-guides')) g.remove();
}

function viewBoxRect(root) {
    const raw = root && root.getAttribute ? String(root.getAttribute('viewBox') || '') : '';
    const vb = raw.trim().split(/[ ,]+/).map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) {
        return { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
    }
    const w = Number(root && root.getAttribute && root.getAttribute('width')) || 2000;
    const h = Number(root && root.getAttribute && root.getAttribute('height')) || 2000;
    return { x: 0, y: 0, w: Number.isFinite(w) && w > 0 ? w : 2000, h: Number.isFinite(h) && h > 0 ? h : 2000 };
}

// Blue alignment guides across the visible editor canvas for a snapped X or Y.
export function renderAlignmentGuides(root, opts = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    clearAlignmentGuides(root);
    const x = Number(opts.x), y = Number(opts.y);
    const hasX = opts.x != null && Number.isFinite(x);
    const hasY = opts.y != null && Number.isFinite(y);
    if (!hasX && !hasY) return;
    const doc = root.ownerDocument || document;
    const vb = viewBoxRect(root);
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'scheme-align-guides');
    group.setAttribute('pointer-events', 'none');
    const addLine = (x1, y1, x2, y2, axis) => {
        const line = doc.createElementNS(SVG_NS, 'line');
        line.setAttribute('class', 'scheme-align-guide');
        line.setAttribute('data-axis', axis);
        line.setAttribute('x1', fmt(x1)); line.setAttribute('y1', fmt(y1));
        line.setAttribute('x2', fmt(x2)); line.setAttribute('y2', fmt(y2));
        group.appendChild(line);
    };
    if (hasX) addLine(x, vb.y, x, vb.y + vb.h, 'x');
    if (hasY) addLine(vb.x, y, vb.x + vb.w, y, 'y');
    root.appendChild(group);
}

export function clearLineAlignGuide(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const g of root.querySelectorAll('.scheme-line-align-guides')) g.remove();
}

// Blue guide along another line when a dragged point snaps onto its position.
export function renderLineAlignmentGuide(root, opts = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    clearLineAlignGuide(root);
    const point = opts.point;
    const line = opts.line;
    const px = Number(point && point.x), py = Number(point && point.y);
    const ux = Number(line && line.unit && line.unit.x), uy = Number(line && line.unit && line.unit.y);
    if (![px, py, ux, uy].every(Number.isFinite) || Math.hypot(ux, uy) < 1e-9) return;
    const doc = root.ownerDocument || document;
    const vb = viewBoxRect(root);
    const cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2;
    const t = (cx - px) * ux + (cy - py) * uy;
    const ox = px + ux * t, oy = py + uy * t;
    const span = Math.hypot(vb.w, vb.h) || 1000;
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'scheme-line-align-guides');
    group.setAttribute('pointer-events', 'none');
    const guide = doc.createElementNS(SVG_NS, 'line');
    guide.setAttribute('class', 'scheme-line-align-guide');
    guide.setAttribute('x1', fmt(ox - ux * span));
    guide.setAttribute('y1', fmt(oy - uy * span));
    guide.setAttribute('x2', fmt(ox + ux * span));
    guide.setAttribute('y2', fmt(oy + uy * span));
    group.appendChild(guide);
    root.appendChild(group);
}

export function clearAngleAlignGuide(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const g of root.querySelectorAll('.scheme-angle-align-guides')) g.remove();
}

// Orange guide for angle alignment: the example line direction through the
// pivot point, the snapped line to the dragged point, and its step label.
export function renderAngleAlignGuide(root, opts = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    clearAngleAlignGuide(root);
    const pivot = opts.pivot, point = opts.point;
    const px = Number(pivot && pivot.x), py = Number(pivot && pivot.y);
    const tx = Number(point && point.x), ty = Number(point && point.y);
    if (![px, py, tx, ty].every(Number.isFinite)) return;
    const doc = root.ownerDocument || document;
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'scheme-angle-align-guides');
    group.setAttribute('pointer-events', 'none');
    const ref = Number(opts.referenceAngle);
    if (Number.isFinite(ref)) {
        const r = 110;
        const refLine = doc.createElementNS(SVG_NS, 'line');
        refLine.setAttribute('class', 'scheme-angle-ref-line');
        refLine.setAttribute('x1', fmt(px - Math.cos(ref) * r));
        refLine.setAttribute('y1', fmt(py - Math.sin(ref) * r));
        refLine.setAttribute('x2', fmt(px + Math.cos(ref) * r));
        refLine.setAttribute('y2', fmt(py + Math.sin(ref) * r));
        group.appendChild(refLine);
    }
    const snapLine = doc.createElementNS(SVG_NS, 'line');
    snapLine.setAttribute('class', 'scheme-angle-snap-line');
    snapLine.setAttribute('x1', fmt(px));
    snapLine.setAttribute('y1', fmt(py));
    snapLine.setAttribute('x2', fmt(tx));
    snapLine.setAttribute('y2', fmt(ty));
    group.appendChild(snapLine);
    const label = doc.createElementNS(SVG_NS, 'text');
    label.setAttribute('class', 'scheme-angle-label scheme-angle-align-label');
    label.setAttribute('x', fmt(tx + 8));
    label.setAttribute('y', fmt(ty - 8));
    label.textContent = `${Math.round(Number(opts.deltaDeg) || 0)}° from example`;
    group.appendChild(label);
    root.appendChild(group);
}

export function clearDragGuides(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('[data-guide-pair]')) el.removeAttribute?.('data-guide-pair');
    for (const g of root.querySelectorAll('.scheme-drag-guides, .scheme-drag-angles, .scheme-align-guides, .scheme-line-align-guides, .scheme-angle-align-guides')) g.remove();
}
