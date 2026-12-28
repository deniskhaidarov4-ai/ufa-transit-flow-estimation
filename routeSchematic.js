// routeSchematic.js — pure SVG schematic builders for the Schemes tab.
//
// No state, no DOM, no places.js, no api.js: every input (stop records, place
// map, link geometry, badge sets) is injected by schemesTab.js as plain data,
// so Tier 1 node checks can pin the behaviour without a browser. Only geo.js
// (pure geodesic helpers) is imported. Text escaping is local on purpose:
// utils.js imports the state hub, and a pure module must not pull it in.

import { getDistance, getMercatorY } from './geo.js';
import { lineStyleFor, lineLayers, routeStyleFor, sanitizeLineStyleOptions, segmentKey, readableTextColor } from './schemeStyles.js';
import { routeTitle } from './routeIdentity.js';

export const MERGE_MAX_KM = 1.0;
export const BUNDLE_OFFSET_PX = 7;
export const GEO_BUNDLE_OFFSET_PX = 4.5;
export const METRO_MIN_STEP_PX = 36;
export const METRO_GRID_PX = 6;
export const SEGMENT_CLEARANCE_PX = 18;
export const RUN_CARDINAL_SNAP_DEG = 0;
export const METRO_ABSORB_MAX_KM = 0.250;
export const SKELETON_BEND_DEG = 35;
export const METRO_VIEWBOX_PAD_PX = 32;

function esc(v) {
    return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const num = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return 0;
    const r = Math.round(v * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v) => Number.isFinite(Number(v)) ? Number(v) : null;

export function normalizeBaseName(name) {
    let s = String(name ?? '');
    s = s.replace(/\([^)]*\)/g, ' ');
    s = s.toLowerCase().replace(/['"]/g, '').replace(/ё/g, 'е');
    s = s.replace(/(?:№|#|no\.?|n(?=\s*\d)|номер)\s*/g, '№');
    s = s.replace(/\s+/g, ' ').trim().replace(/[\s.,;:]+$/g, '').trim();
    s = s.replace(/№\s+/g, '№');
    return s;
}

function stopOf(ctx, id) { return ctx && ctx.stopsById ? ctx.stopsById[id] : null; }
function latLon(ctx, id) {
    const s = stopOf(ctx, id);
    if (!s) return null;
    const lat = finite(s.lat), lon = finite(s.lon);
    return (lat != null && lon != null) ? { lat, lon } : null;
}
export function displayName(ctx, id) {
    const s = stopOf(ctx, id);
    return (s && s.name) || id || '?';
}

export function samePlacePair(aId, bId, ctx) {
    if (!aId || !bId || !ctx) return false;
    if (String(aId) === String(bId)) return true;
    const pa = ctx.placeOfStop ? ctx.placeOfStop[aId] : null;
    const pb = ctx.placeOfStop ? ctx.placeOfStop[bId] : null;
    if (pa && pb && String(pa) === String(pb)) return true;
    const sa = stopOf(ctx, aId), sb = stopOf(ctx, bId);
    if (!sa || !sb) return false;
    if (normalizeBaseName(sa.name) !== normalizeBaseName(sb.name) || !normalizeBaseName(sa.name)) return false;
    const a = latLon(ctx, aId), b = latLon(ctx, bId);
    if (!a || !b) return false;
    return getDistance(a.lat, a.lon, b.lat, b.lon) <= MERGE_MAX_KM;
}

export function matchingStopIds(focalId, ctx, { includeOpposite = false } = {}) {
    if (!focalId || !ctx || !ctx.stopsById) return [];
    if (!includeOpposite) return [focalId];
    return Object.keys(ctx.stopsById).filter((id) => samePlacePair(focalId, id, ctx));
}

export function forwardLeg(entry, focalIndex, ctx, { firstN = null } = {}) {
    const refs = entry && Array.isArray(entry.refs) ? entry.refs : [];
    const i = Number(focalIndex);
    if (!Number.isInteger(i) || i < 0 || i >= refs.length - 1) return null;
    if (!refs[i] || !refs[i].id) return null;
    const focalId = refs[i].id;
    let end = refs.length - 1;
    let endReason = 'routeEnd';
    // Places already visited on this leg, grouped by samePlacePair against a
    // representative stop. A revisit to a place that holds several stops,
    // after leaving it (non-consecutive refs), closes the loop: the leg ends
    // there instead of running round again. Consecutive platforms of one
    // place (the bus calls at both sides back to back) do not stop it.
    const multiCache = new Map();
    const placeHasMultipleStops = (id) => {
        if (multiCache.has(id)) return multiCache.get(id);
        let multi = false;
        if (ctx && ctx.stopsById) {
            let n = 0;
            for (const other of Object.keys(ctx.stopsById)) {
                if (samePlacePair(id, other, ctx) && ++n >= 2) { multi = true; break; }
            }
        }
        multiCache.set(id, multi);
        return multi;
    };
    const visitedPlaces = [{ repId: focalId, lastIndex: i, stopIds: new Set([focalId]) }];
    for (let k = i + 1; k < refs.length; k++) {
        const ref = refs[k];
        if (!ref || !ref.id) continue;
        if (ref.isEndStop === true) { end = k; endReason = 'endStop'; break; }
        if (samePlacePair(ref.id, focalId, ctx)) { end = k; endReason = 'returnPlace'; break; }
        const host = visitedPlaces.find((v) => samePlacePair(ref.id, v.repId, ctx));
        if (host) {
            const ids = new Set(host.stopIds); ids.add(ref.id);
            if (host.lastIndex < k - 1 && (ids.size > 1 || placeHasMultipleStops(ref.id))) { end = k; endReason = 'multiStopPlaceReturn'; break; }
            host.stopIds = ids; host.lastIndex = k;
        } else {
            visitedPlaces.push({ repId: ref.id, lastIndex: k, stopIds: new Set([ref.id]) });
        }
    }
    const clippedAll = refs.slice(i, end + 1).filter((r, k) => r && r.id && (k === 0 || !r.isWaypoint));
    let refsOut = clippedAll;
    let clipped = false;
    const n = firstN == null ? null : Math.floor(Number(firstN));
    if (n != null && Number.isFinite(n) && n >= 1 && clippedAll.length > n + 1) {
        refsOut = clippedAll.slice(0, n + 1);
        clipped = true;
    }
    const destId = clippedAll.length ? clippedAll[clippedAll.length - 1].id : focalId;
    return {
        routeKey: entry.key, focalStopId: focalId, focalIndex: i,
        refs: refsOut, destinationStopId: destId,
        destinationName: displayName(ctx, destId),
        clipped, endReason: clipped ? 'firstN' : endReason, fullEndReason: endReason,
    };
}

export function legsForStop(entries, focalId, ctx, { includeOpposite = false, firstN = null } = {}) {
    const wanted = new Set(matchingStopIds(focalId, ctx, { includeOpposite }));
    const out = [];
    const seen = new Set();
    for (const entry of entries || []) {
        const refs = entry && Array.isArray(entry.refs) ? entry.refs : [];
        refs.forEach((ref, idx) => {
            if (!ref || !wanted.has(ref.id)) return;
            const leg = forwardLeg(entry, idx, ctx, { firstN });
            if (!leg) return;
            const key = `${entry.key}|${leg.focalStopId}|${leg.destinationStopId}|${leg.fullEndReason}|${idx}`;
            const dedupe = `${entry.key}|${leg.focalStopId}|${leg.destinationStopId}|${leg.fullEndReason}`;
            if (seen.has(dedupe) && leg.focalStopId === focalId) return;
            seen.add(dedupe);
            out.push({ entry, leg });
        });
    }
    return out;
}

export function mergeClusters(stopIds, ctx, options = {}) {
    const ids = [...new Set((stopIds || []).filter(Boolean))];
    // A Place can hold several DIFFERENT stops (one per leg, one per pair of
    // platforms, a name the planner typed twice). With `sameName`, only stops
    // whose names agree after stripping parentheses share a node: a Place is a
    // neighbourhood, not one marking.
    const sameNameOnly = !!options.sameName;
    const nameOf = (id) => normalizeBaseName(displayName(ctx, id));
    const placeGroups = new Map();
    for (const id of ids) {
        const p = ctx && ctx.placeOfStop ? ctx.placeOfStop[id] : null;
        if (p) {
            if (!placeGroups.has(p)) placeGroups.set(p, []);
            placeGroups.get(p).push(id);
        }
    }
    const parent = new Map(ids.map((id) => [id, id]));
    const members = new Map(ids.map((id) => [id, [id]]));
    const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
    const coords = new Map(ids.map((id) => [id, latLon(ctx, id)]));
    const clusterDiameterKm = (list) => {
        let d = 0;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            const a = coords.get(list[i]), b = coords.get(list[j]);
            if (a && b) d = Math.max(d, getDistance(a.lat, a.lon, b.lat, b.lon));
        }
        return d;
    };
    const tryUnion = (a, b) => {
        if (a === b) return;
        if (sameNameOnly && nameOf(a) !== nameOf(b)) return;
        const ra = find(a), rb = find(b);
        if (ra === rb) return;
        const merged = [...members.get(ra), ...members.get(rb)];
        const samePlaceAll = merged.every((id) => {
            const p = ctx.placeOfStop ? ctx.placeOfStop[id] : null;
            return p && String(p) === String(ctx.placeOfStop[merged[0]]);
        });
        if (!samePlaceAll && clusterDiameterKm(merged) > MERGE_MAX_KM) return;
        parent.set(rb, ra);
        members.set(ra, merged);
        members.delete(rb);
    };
    for (const list of placeGroups.values()) for (let i = 1; i < list.length; i++) tryUnion(list[0], list[i]);
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        if (samePlacePair(ids[i], ids[j], ctx)) tryUnion(ids[i], ids[j]);
    }
    const keyOf = new Map();
    const nodes = new Map();
    for (const root of new Set(ids.map(find))) {
        const mem = (members.get(root) || [root]).slice().sort();
        const key = mem.length === 1 ? mem[0] : `place:${mem.join('|')}`;
        let lat = 0, lon = 0, cnt = 0;
        for (const id of mem) {
            const c = coords.get(id);
            if (c) { lat += c.lat; lon += c.lon; cnt++; }
            keyOf.set(id, key);
        }
        const names = mem.map((id) => String(displayName(ctx, id)).trim()).filter(Boolean);
        names.sort((a, b) => a.length - b.length);
        nodes.set(key, {
            key, memberIds: mem, label: names[0] || displayName(ctx, mem[0]),
            lat: cnt ? lat / cnt : null, lon: cnt ? lon / cnt : null,
            representativeId: mem[0],
        });
    }
    return { keyOf, nodes };
}

function baseOptions(options = {}) {
    const fs = clamp(Number(options.fontSize) || 13, 8, 40);
    return {
        title: options.title || '',
        fontFamily: String(options.fontFamily || 'PT Sans'),
        fontSize: fs,
        bold: !!options.bold,
        showBadges: { se: true, relief: true, ...(options.showBadges || {}) },
        showMarks: { ends: true, seams: true, ticks: true, interchange: true, ...(options.showMarks || {}) },
        showSegmentLabels: options.showSegmentLabels !== false,
        labelRotation: ((Number(options.labelRotation) || 0) % 360 + 360) % 360,
        labelAngle: options.labelAngle != null && Number.isFinite(Number(options.labelAngle))
            ? ((Number(options.labelAngle) % 360) + 360) % 360 : null,
        labelDx: Number(options.labelDx) || 0,
        labelDy: Number(options.labelDy) || 0,
        stripParen: !!options.stripParen,
        manual: options.manual || {},
        backgroundImage: options.backgroundImage || null,
        deLoop: !!options.deLoop,
        collapse: !!options.collapse,
        hubStopId: options.hubStopId || null,
        sheetSize: options.sheetSize || 'A2',
        sheetOrientation: options.sheetOrientation === 'portrait' ? 'portrait' : 'landscape',
        routeStyles: options.routeStyles && typeof options.routeStyles === 'object' ? options.routeStyles : {},
        perSegment: options.perSegment && typeof options.perSegment === 'object' ? options.perSegment : {},
        segmentStyles: options.segmentStyles && typeof options.segmentStyles === 'object' ? options.segmentStyles : {},
        ...sanitizeLineStyleOptions(options),
    };
}
function lineStyleStateOf(o) {
    return {
        routeStyles: o.routeStyles || {},
        perSegment: o.perSegment || {},
        segmentStyles: o.segmentStyles || {},
    };
}
function routeHexColor(value) {
    const s = String(value || '0d6efd').trim();
    return s.startsWith('#') ? s : '#' + s.replace(/^#/, '');
}
function styledRoutePath(d, color, width, style, o) {
    return lineLayers(style, color, width, o).map((layer) => {
        const dash = layer.dashArray ? ` stroke-dasharray="${esc(layer.dashArray)}"` : '';
        const opacity = layer.opacity != null ? ` stroke-opacity="${esc(String(layer.opacity))}"` : '';
        return `<path d="${d}" fill="none" stroke="${esc(layer.color)}" stroke-width="${num(layer.width)}"${dash}${opacity} stroke-linejoin="round" stroke-linecap="${layer.linecap || 'round'}"/>`;
    }).join('');
}
function fontAttrs(o) {
    return `font-family="${esc(o.fontFamily)}" font-size="${num(o.fontSize)}"${o.bold ? ' font-weight="700"' : ''}`;
}
function fontFamilyAttr(o) {
    return `font-family="${esc(o.fontFamily)}"`;
}
function overlaps(a, b) {
    return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
}
function overlapArea(a, b) {
    const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    return w > 0 && h > 0 ? w * h : 0;
}
function stripParenText(s) {
    return String(s ?? '').replace(/\s*\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
}
export function dropSameNameNearEnds(refs, ctx) {
    const out = (refs || []).map((r) => ({ ...r }));
    if (out.length < 2) return out;
    const base = (r) => normalizeBaseName(displayName(ctx, r && r.id));
    if (out[0] && out[0].isEndStop && base(out[1]) && base(out[1]) === base(out[0])) out[1].isWaypoint = true;
    const last = out.length - 1;
    if (out[last] && out[last].isEndStop && base(out[last - 1]) && base(out[last - 1]) === base(out[last])) out[last - 1].isWaypoint = true;
    return out;
}
export function placeLabels(nodes, options) {
    const o = options && options.fontSize ? options : baseOptions(options || {});
    const fs = o.fontSize;
    const list = nodes || [];
    const gated = !!o.labelLayout;
    const labelSegs = gated && Array.isArray(o.labelSegments) ? o.labelSegments : [];
    const labelObstacles = gated && Array.isArray(o.labelObstacles) ? o.labelObstacles : [];
    const placed = [];
    const points = list.map((n) => ({ x: n.x, y: n.y }));
    const glyphRects = list.map((n) => {
        const r = n.radius || 5;
        return { x1: n.x - r - 2, y1: n.y - r - 2, x2: n.x + r + 2, y2: n.y + r + 2 };
    });
    const order = list.map((n, i) => i);
    if (gated) {
        const prioOf = (n) => {
            const m = (o.manual && o.manual[n.key]) || {};
            if ((m.side && m.side !== 'auto') || m.rotation != null || m.labelRotation != null || m.hiddenLabel) return 0;
            if ((n.routeKeys || []).length >= 2) return 1;
            if (n.isEnd) return 2;
            return 3;
        };
        order.sort((ia, ib) => {
            const a = list[ia], b = list[ib];
            return prioOf(a) - prioOf(b)
                || ((b.routeKeys || []).length - (a.routeKeys || []).length)
                || ia - ib;
        });
    }
    const out = new Array(list.length);
    for (const idx of order) {
        const node = list[idx];
        const manual = (o.manual && o.manual[node.key]) || {};
        const label = o.stripParen ? stripParenText(node.label || '') : (node.label || '');
        const tag = manual.tag ? ` · ${manual.tag}` : '';
        const text = `${label}${tag}`;
        const w = Math.max(10, 0.62 * fs * text.length);
        const h = fs * 1.3;
        const r = node.radius || 5;
        const baseRotation = manual.rotation != null ? (((Number(manual.rotation) || 0) % 360) + 360) % 360 : (o.metroLabels ? 0 : (o.labelRotation || 0));
        const angleRaw = manual.labelRotation != null ? manual.labelRotation : o.labelAngle;
        const manualLabelAngle = angleRaw != null && Number.isFinite(Number(angleRaw))
            ? ((Number(angleRaw) % 360) + 360) % 360 : null;
        let rotation = baseRotation;
        const glyphRect = { x1: node.x - r - 2, y1: node.y - r - 2, x2: node.x + r + 2, y2: node.y + r + 2 };
        const aabbFor = (tx, ty, rect, cosR, sinR) => {
            const corners = [[rect.x1, rect.y1], [rect.x2, rect.y1], [rect.x1, rect.y2], [rect.x2, rect.y2]];
            let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
            for (const [cx, cy] of corners) {
                const dx = cx - tx, dy = cy - ty;
                const px = tx + dx * cosR - dy * sinR;
                const py = ty + dx * sinR + dy * cosR;
                x1 = Math.min(x1, px); x2 = Math.max(x2, px);
                y1 = Math.min(y1, py); y2 = Math.max(y2, py);
            }
            return { x1, y1, x2, y2 };
        };
        const forced = manual.side && manual.side !== 'auto' ? manual.side : null;
        const metroSides = !forced && o.metroLabels && Array.isArray(node.metroLabelSides) && node.metroLabelSides.length ? node.metroLabelSides : null;
        const sides = forced ? [forced] : (metroSides || ['right', 'left', 'above', 'below']);
        const evaluate = (rotDeg) => {
            const rad = rotDeg * Math.PI / 180;
            const cosR = Math.cos(rad), sinR = Math.sin(rad);
            let bestForRot = null;
            for (const side of [...new Set(sides)]) {
                let tx0, ty0, anchor, rect0;
                if (side === 'right') { tx0 = node.x + r + 4; ty0 = node.y + fs * 0.35; anchor = 'start'; rect0 = { x1: tx0, y1: node.y - h / 2, x2: tx0 + w, y2: node.y + h / 2 }; }
                else if (side === 'left') { tx0 = node.x - r - 4; ty0 = node.y + fs * 0.35; anchor = 'end'; rect0 = { x1: tx0 - w, y1: node.y - h / 2, x2: tx0, y2: node.y + h / 2 }; }
                else if (side === 'above') { tx0 = node.x; ty0 = node.y - r - 4; anchor = 'middle'; rect0 = { x1: node.x - w / 2, y1: ty0 - h, x2: node.x + w / 2, y2: ty0 }; }
                else { tx0 = node.x; ty0 = node.y + r + fs + 3; anchor = 'middle'; rect0 = { x1: node.x - w / 2, y1: ty0 - h, x2: node.x + w / 2, y2: ty0 }; }
                const dirX = side === 'right' ? 1 : side === 'left' ? -1 : 0;
                const dirY = side === 'above' ? -1 : side === 'below' ? 1 : 0;
                let sideBest = null;
                // Cap label distance tightly to the node (<= 14 px) — labels never float far away.
                // A rotated long label sweeps a wide box around its anchor, so 12 px may not
                // clear the glyph; add the exact shift that separates the box on this side's axis.
                const aabb0 = aabbFor(tx0, ty0, rect0, cosR, sinR);
                let clearShift = 0;
                if (overlapArea(aabb0, glyphRect) > 0) {
                    if (side === 'above') clearShift = aabb0.y2 - glyphRect.y1 + 1;
                    else if (side === 'below') clearShift = glyphRect.y2 - aabb0.y1 + 1;
                    else if (side === 'right') clearShift = glyphRect.x2 - aabb0.x1 + 1;
                    else clearShift = aabb0.x2 - glyphRect.x1 + 1;
                }
                const shifts = [0, 4, 8, 12];
                if (clearShift > 12) shifts.push(clearShift);
                for (const shift of shifts) {
                    const tx = tx0 + dirX * shift, ty = ty0 + dirY * shift;
                    const rect = { x1: rect0.x1 + dirX * shift, y1: rect0.y1 + dirY * shift, x2: rect0.x2 + dirX * shift, y2: rect0.y2 + dirY * shift };
                    const aabb = aabbFor(tx, ty, rect, cosR, sinR);
                    let score = shift * 0.01;
                    if (o.metroLabels && node.metroLabelHint && side === node.metroLabelHint) score -= 400;
                    for (const p of placed) score += (gated ? 10 : 1) * overlapArea(aabb, p);
                    for (const pt of points) if (pt.x > aabb.x1 && pt.x < aabb.x2 && pt.y > aabb.y1 && pt.y < aabb.y2) score += 400;
                    const glyphHit = overlapArea(aabb, glyphRect);
                    if (glyphHit > 0) score += 100000 + glyphHit * 10;
                    if (gated) {
                        for (let gi = 0; gi < glyphRects.length; gi++) {
                            if (gi === idx) continue;
                            score += 10 * overlapArea(aabb, glyphRects[gi]);
                        }
                        for (const ob of labelObstacles) {
                            if (ob.key === node.key) continue;
                            score += 10 * overlapArea(aabb, ob);
                        }
                        for (const s of labelSegs) {
                            if (s.k1 === node.key || s.k2 === node.key) continue;
                            if (segHitsRect(s.x1, s.y1, s.x2, s.y2, aabb)) score += 20000;
                        }
                    }
                    if (!sideBest || score < sideBest.score) sideBest = { side, tx, ty, anchor, rect: aabb, score };
                    if (!gated && glyphHit === 0) break;
                }
                if (sideBest && (!bestForRot || sideBest.score < bestForRot.score)) bestForRot = sideBest;
            }
            return bestForRot;
        };
        let best = null;
        if (manualLabelAngle != null) {
            // Label rotation around the marker: 0° right, 90° below, 180° left,
            // 270° above (clockwise in screen space). Text keeps its own rotation.
            const ur = manualLabelAngle * Math.PI / 180;
            const ux = Math.cos(ur), uy = Math.sin(ur);
            const dist = r + 8 + Math.max((w * Math.abs(ux)) / 2, (h * Math.abs(uy)) / 2);
            const cx = node.x + ux * dist;
            const cy = node.y + uy * dist;
            const tx = cx;
            const ty = cy + fs * 0.35;
            const rect0 = { x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 };
            const rr = rotation * Math.PI / 180;
            best = {
                side: 'auto', tx, ty, anchor: 'middle',
                rect: aabbFor(tx, ty, rect0, Math.cos(rr), Math.sin(rr)),
                score: 0,
            };
        } else {
            best = evaluate(baseRotation);
            if (o.metroLabels && gated && manual.rotation == null && !forced && best && best.score > 1000) {
                const incRaw = Number(node.metroLabelAngle);
                const inc = Number.isFinite(incRaw) ? ((Math.round(incRaw / 45) * 45) % 360 + 360) % 360 : 0;
                let fallback = null;
                if (inc === 0 || inc === 180) {
                    // Horizontal corridor: tilt the colliding label by 45 degrees.
                    fallback = node.metroLabelHint === 'above' ? -45 : 45;
                } else {
                    fallback = inc <= 180 ? inc : inc - 360;
                }
                if (fallback != null && ((fallback % 360) + 360) % 360 !== ((baseRotation % 360) + 360) % 360) {
                    const alt = evaluate(fallback);
                    if (alt && alt.score < best.score) { best = alt; rotation = fallback; }
                }
            }
        }
        if (best && !(gated && (!text || manual.hiddenLabel))) placed.push(best.rect);
        const nudgeX = Number(o.labelDx) || 0;
        const nudgeY = Number(o.labelDy) || 0;
        out[idx] = {
            key: node.key, stopId: node.stopId, stopIds: node.stopIds, text, label,
            tag: manual.tag || '', side: manual.side || 'auto',
            hiddenLabel: !!manual.hiddenLabel, highlight: !!manual.highlight,
            rotation,
            labelRotation: manualLabelAngle,
            x: (best ? best.tx : node.x) + nudgeX, y: (best ? best.ty : node.y) + nudgeY,
            anchor: best ? best.anchor : 'start', resolvedSide: best ? best.side : 'right',
            rect: best ? best.rect : null,
            nodeX: node.x, nodeY: node.y,
        };
    }
    return out;
}

function svgOpen(w, h, o, defs = '') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}" height="${num(h)}" viewBox="0 0 ${num(w)} ${num(h)}" ${fontAttrs(o)}><defs>${defs}</defs>`;
}
function backgroundImageTag(bg) {
    if (!bg || !bg.href) return '';
    return `<image href="${esc(bg.href)}" x="${num(bg.x)}" y="${num(bg.y)}" width="${num(bg.width)}" height="${num(bg.height)}" preserveAspectRatio="none" opacity="${bg.opacity == null ? 1 : num(bg.opacity)}"/>`;
}
function autoTitle(entries, ctx, suffix) {
    const names = (entries || []).map((e) => e.name || e.key).filter(Boolean);
    return names.length ? names.join(' · ') + (suffix ? ` — ${suffix}` : '') : 'Схема маршрута';
}
function legendItems(entries, ctx, stripParen = false) {
    return (entries || []).map((e) => {
        // The legend shows the route title only: number plus the route's new name,
        // with no destination or end-stop text.
        const title = e.title || (e.route ? routeTitle(e.route, e.name || e.key) : (e.name || e.key));
        return { routeKey: e.key, label: String(title || e.key || ''), color: e.color ? String(e.color) : '#0d6efd' };
    });
}
function legendSvg(items, o, topY, width) {
    if (!items.length) return { svg: '', height: 0 };
    const rowH = Math.max(18, o.fontSize + 7);
    const perRow = Math.max(1, Math.floor(Math.max(300, width) / 340));
    const rows = Math.ceil(items.length / perRow);
    let s = `<g id="legend">`;
    items.forEach((it, idx) => {
        const col = idx % perRow, row = Math.floor(idx / perRow);
        const x = 16 + col * 340, y = topY + row * rowH;
        const swatchColor = routeHexColor(it.color);
        let swatch = `<rect x="${num(x)}" y="${num(y)}" width="18" height="6" rx="3" fill="${esc(swatchColor)}"/>`;
        if (it.style && it.style !== 'full') {
            const layers = lineLayers(it.style, swatchColor, 5, o);
            swatch = layers.map((layer) => {
                const dash = layer.dashArray ? ` stroke-dasharray="${esc(layer.dashArray)}"` : '';
                const opacity = layer.opacity != null ? ` stroke-opacity="${esc(String(layer.opacity))}"` : '';
                return `<line x1="${num(x)}" y1="${num(y + 3)}" x2="${num(x + 18)}" y2="${num(y + 3)}" stroke="${esc(layer.color)}" stroke-width="${num(Math.min(6, layer.width))}"${dash}${opacity} stroke-linecap="${layer.linecap || 'round'}"/>`;
            }).join('');
        }
        s += `${swatch}<text x="${num(x + 24)}" y="${num(y + o.fontSize * 0.85)}" ${fontAttrs(o)}>${esc(it.label)}</text>`;
    });
    s += `</g>`;
    return { svg: s, height: rows * rowH + 8 };
}
function badge(x, y, text, fill, o) {
    return `<g class="scheme-badge"><rect x="${num(x - 8)}" y="${num(y - 9)}" width="16" height="18" rx="4" fill="${fill}"/><text x="${num(x)}" y="${num(y + o.fontSize * 0.38)}" text-anchor="middle" font-size="${num(Math.max(9, o.fontSize * 0.78))}" font-weight="700" fill="#fff" ${fontFamilyAttr(o)}>${esc(text)}</text></g>`;
}
function stopGroup(node, o, extra = '') {
    const manual = (o.manual && o.manual[node.key]) || {};
    const r = node.radius || 5;
    let s = `<g class="scheme-stop" data-node-key="${esc(node.key)}" data-stop-id="${esc(node.stopId || '')}" data-stop-name="${esc(node.label || '')}" data-end-routes="${esc(JSON.stringify(node.endRouteKeys || []))}" data-stop-ids="${esc((node.stopIds || [node.stopId || '']).join(','))}">`;
    if (manual.highlight || node.highlight) s += `<circle cx="${num(node.x)}" cy="${num(node.y)}" r="${num(r + 7)}" fill="none" stroke="#e03131" stroke-width="2.5"/>`;
    const fill = esc(node.fill || '#fff');
    if (node.bundleSpan && node.bundleSpan > 0 && !node.isEnd && !node.isHub && o.showMarks.interchange) {
        const len = node.bundleSpan;
        const th = Math.max(10, (node.radius || 5) * 2);
        const ang = ((Number(node.bundleAngleDeg) || 0) % 360 + 360) % 360;
        s += `<g transform="rotate(${num(ang)} ${num(node.x)} ${num(node.y)})"><rect class="shared-station-pill" x="${num(node.x - len / 2)}" y="${num(node.y - th / 2)}" width="${num(len)}" height="${num(th)}" rx="${num(th / 2)}" fill="#ffffff" stroke="#212529" stroke-width="1.8"/></g>`;
    }
    if (node.isEnd && o.showMarks.ends) {
        const h = r + 2.5;
        s += `<rect class="stop-end" x="${num(node.x - h)}" y="${num(node.y - h)}" width="${num(h * 2)}" height="${num(h * 2)}" rx="3" fill="${fill}" stroke="#212529" stroke-width="1.8"/>`;
    } else if (node.oneWay && o.showMarks.ticks && !node.isHub) {
        const a = node.travelAngle || 0;
        const R = r + 3;
        const pt = (ang) => `${num(node.x + Math.cos(ang) * R)},${num(node.y + Math.sin(ang) * R)}`;
        s += `<polygon class="stop-oneway" points="${pt(a)} ${pt(a + Math.PI / 3)} ${pt(a - Math.PI / 3)}" fill="${fill}" stroke="#212529" stroke-width="1.8" stroke-linejoin="round"/>`;
    } else {
        s += `<circle cx="${num(node.x)}" cy="${num(node.y)}" r="${num(r)}" fill="${fill}" stroke="#212529" stroke-width="1.8"/>`;
    }
    return s + `${extra}</g>`;
}
function labelTexts(placements, o) {
    let s = '';
    for (const p of placements) {
        if (!p.text || p.hiddenLabel) continue;
        const weight = (p.highlight && !o.bold) ? ' font-weight="700"' : '';
        const rot = Number(p.rotation) || 0;
        const rotate = rot % 360 !== 0 ? ` transform="rotate(${num(rot)} ${num(p.x)} ${num(p.y)})"` : '';
        s += `${p.pillSvg || ''}<text class="scheme-label" data-node-key="${esc(p.key)}" x="${num(p.x)}" y="${num(p.y)}" text-anchor="${p.anchor}" ${fontAttrs(o)}${weight}${rotate}>${esc(p.text)}</text>`;
    }
    return s;
}
function titleTag(o, title, width) {
    return `<g id="title"><text x="16" y="${num(24 + o.fontSize)}" ${fontFamilyAttr(o)} font-size="${num(o.fontSize * 1.35)}" font-weight="700">${esc(title)}</text></g>`;
}
function emptySvg(o, title) {
    const w = 900, h = 220;
    return {
        svg: `${svgOpen(w, h, o)}<g id="background"><rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff"/></g>${titleTag(o, title, w)}<g id="routes"></g><g id="stops"></g><g id="marks"></g><g id="labels"><text x="16" y="90" ${fontAttrs(o)}>Нет остановок для отображения.</text></g><g id="legend"></g></svg>`,
        nodes: [], bounds: { minX: 0, minY: 0, maxX: w, maxY: h, width: w, height: h },
        legend: [], segments: [],
    };
}
function linkFor(entry, fromId, toId) {
    const links = entry && Array.isArray(entry.links) ? entry.links : [];
    return links.find((l) => l.fromStopId === fromId && l.toStopId === toId)
        || links.find((l) => l.fromStopId === toId && l.toStopId === fromId) || null;
}
function segLabelText(link) {
    const mins = link && finite(link.minutes);
    const km = link && finite(link.km);
    const parts = [];
    if (mins != null) parts.push(`${Math.round(mins)}′`);
    if (km != null) parts.push(`${km.toFixed(1)} км`);
    return parts.join(' · ');
}
export function buildThermometer(entry, ctx, options = {}) {
    const o = baseOptions(options);
    const refs = entry && Array.isArray(entry.refs) ? dropSameNameNearEnds(entry.refs.filter((r) => r && r.id), ctx) : [];
    if (refs.length < 2) return emptySvg(o, o.title || (entry ? entry.name : 'Схема'));
    const links = [];
    for (let i = 1; i < refs.length; i++) links.push(linkFor(entry, refs[i - 1].id, refs[i].id) || {});
    let mode = 'minutes';
    if (links.every((l) => finite(l.minutes) == null)) mode = 'km';
    if (mode === 'km' && links.every((l) => finite(l.km) == null)) mode = 'index';
    const stepOf = (l) => mode === 'minutes' ? (finite(l.minutes) ?? 1) : mode === 'km' ? (finite(l.km) ?? 0.2) * 10 : 1;
    // Waypoints only shape spacing here: they get no node, and the minutes/km
    // across them accumulate into the interval between the real stops.
    const keptRefs = [];
    const cum = [];
    const intervalLinks = [];
    {
        let pending = 0, pendingMin = null, pendingKm = null, started = false;
        refs.forEach((ref, i) => {
            if (i > 0) {
                const l = links[i - 1];
                pending += Math.max(0.05, stepOf(l));
                if (finite(l.minutes) != null) pendingMin = (pendingMin || 0) + l.minutes;
                if (finite(l.km) != null) pendingKm = (pendingKm || 0) + l.km;
            }
            if (ref.isWaypoint && started) return;
            if (ref.isWaypoint && !started) return;
            if (!started) { keptRefs.push(ref); cum.push(0); started = true; return; }
            keptRefs.push(ref);
            cum.push(cum[cum.length - 1] + pending);
            intervalLinks.push({ minutes: pendingMin, km: pendingKm });
            pending = 0; pendingMin = null; pendingKm = null;
        });
    }
    if (keptRefs.length < 2) return emptySvg(o, o.title || (entry ? entry.name : 'Схема'));
    // Count places on the full kept route (before collapse crop), so a stop served again outside the cropped range is not a false one-way triangle.
    const fullPlaceCounts = new Map();
    for (const r of keptRefs) { const k = placeKeyOf(ctx, r.id); fullPlaceCounts.set(k, (fullPlaceCounts.get(k) || 0) + 1); }
    if (o.collapse) {
        const endIdx = keptRefs.map((r, i) => (r.isEndStop ? i : -1)).filter((i) => i >= 0);
        if (endIdx.length) {
            const lo = endIdx[0], hi = endIdx[endIdx.length - 1];
            const base = cum[lo] || 0;
            keptRefs.splice(hi + 1);
            keptRefs.splice(0, lo);
            for (let i = 0; i < cum.length; i++) cum[i] = Math.max(0, (cum[lo + i] || 0) - base);
            cum.length = keptRefs.length;
            intervalLinks.length = Math.max(0, keptRefs.length - 1);
        }
    }
    if (keptRefs.length < 2) return emptySvg(o, o.title || (entry ? entry.name : 'Схема'));
    const endRefs = keptRefs.filter((r) => r.isEndStop);
    const endName = (r) => { const n = displayName(ctx, r.id); return o.stripParen ? stripParenText(n) : n; };
    const title = o.title || (endRefs.length >= 2
        ? `${endName(endRefs[0])} - ${endName(endRefs[endRefs.length - 1])}`
        : autoTitle([entry], ctx, 'линейная схема'));
    const padL = 90, padT = 110;
    const idCounts = new Map();
    for (const r of keptRefs) idCounts.set(r.id, (idCounts.get(r.id) || 0) + 1);
    const nodeSpecs = [];
    if (o.collapse) {
        const merged = mergeClusters(keptRefs.map((r) => r.id), ctx);
        const seenCluster = new Set();
        keptRefs.forEach((ref, i) => {
            const k = merged.keyOf.get(ref.id) || ref.id;
            if (seenCluster.has(k)) return;
            seenCluster.add(k);
            const mn = merged.nodes.get(k);
            const members = keptRefs.filter((r) => (merged.keyOf.get(r.id) || r.id) === k);
            nodeSpecs.push({
                key: k, stopId: mn ? mn.representativeId : ref.id,
                stopIds: mn ? [...mn.memberIds] : [ref.id],
                label: mn ? mn.label : displayName(ctx, ref.id),
                cumPos: cum[i], isEnd: members.some((r) => r.isEndStop),
                oneWay: !members.some((r) => r.isEndStop) && members.every((r) => (fullPlaceCounts.get(placeKeyOf(ctx, r.id)) || 0) === 1),
                refIndex: i,
            });
        });
    } else {
        keptRefs.forEach((ref, i) => {
            nodeSpecs.push({
                key: idCounts.get(ref.id) > 1 ? `${ref.id}@${i}` : ref.id,
                stopId: ref.id, stopIds: [ref.id], label: displayName(ctx, ref.id),
                cumPos: cum[i], isEnd: !!ref.isEndStop,
                oneWay: !ref.isEndStop && fullPlaceCounts.get(placeKeyOf(ctx, ref.id)) === 1,
                refIndex: i,
            });
        });
    }
    // A thermometer is a diagram, not a distance chart: every interval gets the
    // same short step, whatever the real km or minutes between its stops. Equal
    // steps keep the line readable when the end-stop crop leaves one very short
    // hop next to one very long one.
    const stepPx = 80;
    const straightW = Math.max(360, (nodeSpecs.length - 1) * stepPx + 40);
    const legend = legendItems([entry], ctx, o.stripParen);
    const legendH = 44;
    const W = Math.round(straightW + padL * 2);
    const rotExtra = (o.labelRotation || 0) % 360 !== 0 ? 130 : 0;
    const H = Math.round(300 + rotExtra + padT + legendH + 40);
    const nodes = [];
    const segments = [];
    {
        nodeSpecs.forEach((spec, i) => {
            nodes.push({
                key: spec.key, stopId: spec.stopId, stopIds: spec.stopIds, label: spec.label, x: padL + 20 + i * stepPx, y: padT + 130,
                radius: 6, isEnd: spec.isEnd, refIndex: spec.refIndex,
                oneWay: spec.oneWay, travelAngle: 0,
            });
        });
        for (let i = 1; i < nodes.length; i++) segments.push({ routeKey: entry.key, x1: nodes[i - 1].x, y1: nodes[i - 1].y, x2: nodes[i].x, y2: nodes[i].y, linkIndex: i - 1 });
    }
    const linePts = nodes.map((n) => `${num(n.x)},${num(n.y)}`).join(' ');
    let routesSvg = `<polyline points="${linePts}" fill="none" stroke="${esc(entry.color && String(entry.color).startsWith('#') ? entry.color : '#' + String(entry.color || '0d6efd').replace(/^#/, ''))}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`;
    let marks = '';
    if (o.showSegmentLabels && !o.collapse) {
        intervalLinks.forEach((l, i) => {
            const txt = segLabelText(l);
            if (!txt || !nodes[i] || !nodes[i + 1]) return;
            const mx = (nodes[i].x + nodes[i + 1].x) / 2, my = (nodes[i].y + nodes[i + 1].y) / 2;
            marks += `<text class="segment-label" x="${num(mx)}" y="${num(my - 12)}" text-anchor="middle" font-size="${num(Math.max(9, o.fontSize * 0.8))}" fill="#495057" ${fontFamilyAttr(o)}>${esc(txt)}</text>`;
        });
    }
    nodes.forEach((n) => {
        if (n.isEnd && o.showMarks.ends) marks += `<text class="turnaround" x="${num(n.x)}" y="${num(n.y - 20)}" text-anchor="middle" font-size="16" fill="#212529">↻</text>`;
        if (o.showBadges.se) {
            let by = n.y - 34;
            if (hasAnyId(entry.startIds, n.stopIds)) marks += badge(n.x - 11, by, 'S', '#1971c2', o);
            if (hasAnyId(entry.endIds, n.stopIds)) marks += badge(n.x + 11, by, 'E', '#e03131', o);
        }
        if (o.showBadges.relief && hasAnyId(entry.reliefIds, n.stopIds)) marks += badge(n.x, n.y + 30, 'R', '#f08c00', o);
    });
    // Equal short steps put the stops close together, so the names alternate
    // above and below the line; two names on one row are then two steps apart.
    // End stops keep their name below, clear of the S/E badges.
    const thermManual = { ...(o.manual || {}) };
    nodes.forEach((n, i) => {
        const m = thermManual[n.key] || {};
        if ((m.side && m.side !== 'auto') || m.labelRotation != null) return;
        thermManual[n.key] = { ...m, side: n.isEnd || i % 2 === 0 ? 'below' : 'above' };
    });
    const placements = placeLabels(nodes, { ...o, manual: thermManual });
    for (const p of placements) {
        // The interval label sits just above the line; lift the name above it.
        if (p.resolvedSide !== 'above') continue;
        p.y -= 26;
        if (p.rect) { p.rect.y1 -= 26; p.rect.y2 -= 26; }
    }
    const leg = legendSvg(legend, o, H - legendH - 4, W);
    const svg = `${svgOpen(W, H, o)}<g id="background"><rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/></g>${titleTag(o, title, W)}<g id="routes">${routesSvg}</g><g id="stops">${nodes.map((n) => stopGroup(n, o)).join('')}</g><g id="marks">${marks}</g><g id="labels">${labelTexts(placements, o)}</g>${leg.svg}</svg>`;
    return { svg, nodes, bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H }, legend, segments };
}
export function geographicBoundsLatLon(entries, ctx) {
    let n = -Infinity, s = Infinity, w = Infinity, e = -Infinity;
    const eat = (ll) => { if (!ll) return; n = Math.max(n, ll.lat); s = Math.min(s, ll.lat); w = Math.min(w, ll.lon); e = Math.max(e, ll.lon); };
    for (const entry of entries || []) {
        const refs = entrySlicesRefs(entry);
        for (const r of refs) eat(latLon(ctx, r.id));
        for (const l of entry.links || []) for (const p of l.geom || []) if (Array.isArray(p)) eat({ lat: finite(p[0]), lon: finite(p[1]) });
    }
    if (!Number.isFinite(n)) return null;
    const padLat = Math.max(0.0005, (n - s) * 0.04), padLon = Math.max(0.0005, (e - w) * 0.04);
    return { north: n + padLat, south: s - padLat, west: w - padLon, east: e + padLon };
}
function entrySlicesRefs(entry) {
    if (entry && Array.isArray(entry.slices) && entry.slices.length) return entry.slices.flatMap((s) => s.refs || []);
    return entry && Array.isArray(entry.refs) ? entry.refs : [];
}
function entrySequences(entry, ctx) {
    if (entry && Array.isArray(entry.slices) && entry.slices.length) {
        return entry.slices.map((s) => ({ key: entry.key, refs: dropSameNameNearEnds((s.refs || []).filter((r) => r && r.id), ctx), slice: s }));
    }
    const refs = entry && Array.isArray(entry.refs) ? entry.refs.filter((r) => r && r.id) : [];
    return refs.length ? [{ key: entry.key, refs: dropSameNameNearEnds(refs, ctx), slice: null }] : [];
}
function placeKeyOf(ctx, id) { return ctx && ctx.placeOfStop && ctx.placeOfStop[id] ? String(ctx.placeOfStop[id]) : String(id); }

// Shared-corridor analysis over collapsed node-key sequences (one per slice).
// An undirected edge's route set is the routes traversing it in either
// direction. An edge is a CANDY (alternating-stripe) edge when at least two
// routes use it AND the same route set continues at BOTH ends — i.e. the
// routes share this segment and the previous and the next one. Edges at the
// ends of a shared run, and isolated shared edges, stay PARALLEL: each route
// keeps its own touching line until the diversion point.
function corridorEdgeKey(a, b) { return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`; }
function computeCorridors(seqs, routeOrder) {
    const edgeRoutes = new Map();
    for (const s of seqs || []) {
        const keys = s.nodeKeys || [];
        for (let i = 1; i < keys.length; i++) {
            if (keys[i - 1] === keys[i]) continue;
            const ek = corridorEdgeKey(String(keys[i - 1]), String(keys[i]));
            if (!edgeRoutes.has(ek)) edgeRoutes.set(ek, new Set());
            edgeRoutes.get(ek).add(s.routeKey);
        }
    }
    const ordered = (set) => (routeOrder || []).filter((k) => set.has(k));
    const sigOf = (set) => JSON.stringify(ordered(set));
    const degreeBySig = new Map(); // `${sig}\0${node}` -> incident edge count with that sig
    for (const [ek, set] of edgeRoutes) {
        if (set.size < 2) continue;
        const [a, b] = ek.split('\u0000');
        const sig = sigOf(set);
        for (const nd of [a, b]) {
            const dk = `${sig}\u0000${nd}`;
            degreeBySig.set(dk, (degreeBySig.get(dk) || 0) + 1);
        }
    }
    return { edgeRoutes, candy: new Set(), ordered, sigOf };
}
// The bearing a stop-to-stop glyph must point along: the direction of the NEXT
// stop on the line. A backward fallback (last stop, or a repeated point) uses
// the previous stop, so the glyph still lies on the line. Never the chord
// through the stop — at a bend that chord points off the line.
function travelAngleFrom(pts, i) {
    const cur = pts && pts[i];
    if (!cur) return { angle: 0, forward: false };
    for (let j = i + 1; j < pts.length; j++) {
        const p = pts[j];
        if (p && (Math.abs(p.x - cur.x) > 1e-6 || Math.abs(p.y - cur.y) > 1e-6)) {
            return { angle: Math.atan2(p.y - cur.y, p.x - cur.x), forward: true };
        }
    }
    for (let j = i - 1; j >= 0; j--) {
        const p = pts[j];
        if (p && (Math.abs(p.x - cur.x) > 1e-6 || Math.abs(p.y - cur.y) > 1e-6)) {
            return { angle: Math.atan2(cur.y - p.y, cur.x - p.x), forward: false };
        }
    }
    return { angle: 0, forward: false };
}
function hasId(setLike, id) {
    if (!setLike) return false;
    if (typeof setLike.has === 'function') return setLike.has(id);
    if (Array.isArray(setLike)) return setLike.includes(id);
    return false;
}
function hasAnyId(setLike, ids) { return (ids || []).some((id) => hasId(setLike, id)); }
function routePillsSvg(n, routeKeys, list, pillH, fontPx) {
    const entries = (routeKeys || []).map((rk) => list.find((x) => x.key === rk)).filter(Boolean);
    if (!entries.length) return '';
    const widths = entries.map((e) => Math.max(pillH + 2, 7 + String(e.name || '').length * 5.5));
    const gap = 3;
    const total = widths.reduce((a, b) => a + b, 0) + gap * (entries.length - 1);
    let x = n.x - total / 2;
    let s = `<g class="route-pills" data-node-key="${esc(n.key)}">`;
    entries.forEach((e, i) => {
        const w = widths[i];
        const text = String(e.name || '');
        const fill = e.color && String(e.color).startsWith('#') ? e.color : '#' + String(e.color || '0d6efd').replace(/^#/, '');
        s += `<g class="route-pill"><rect x="${num(x)}" y="${num(n.y + 14)}" width="${num(w)}" height="${num(pillH)}" rx="4" fill="${esc(fill)}"/><text x="${num(x + w / 2)}" y="${num(n.y + 14 + pillH * 0.72)}" text-anchor="middle" font-size="${num(fontPx)}" fill="${esc(readableTextColor(fill))}" font-weight="700">${esc(text)}</text></g>`;
        x += w + gap;
    });
    s += '</g>';
    return s;
}
// An end stop of a multi-route scheme names the routes that finish there. The
// number is a ROUTE PILL, not part of the stop name: the name stays the name.
function markEndRoutes(nodes, list) {
    for (const n of nodes) {
        if (!n.isEnd) continue;
        const entries = (list || []).filter((e) => (n.routeKeys || []).includes(e.key));
        if (!entries.length) continue;
        n.endRouteKeys = entries.map((e) => e.key);
        if ((list || []).length >= 2) n.endRoutes = entries;
    }
}
function pillWidth(name, pillH) { return Math.max(pillH + 2, 7 + String(name || '').length * 5.5); }
// Put the route pills just before the end-stop name and move the name clear of
// them. The name keeps its own anchor, so left, right and centred labels all
// read as "[pill] name".
function addEndPills(placements, nodes, list, o) {
    const byKey = new Map((nodes || []).map((n) => [n.key, n]));
    for (const p of placements || []) {
        const n = byKey.get(p.key);
        if (!n || !n.endRoutes || !n.endRoutes.length) continue;
        const pillH = Math.max(11, Math.round(o.fontSize * 0.95));
        const pillFs = Math.max(8, Math.round(o.fontSize * 0.72));
        const gap = 3;
        const widths = n.endRoutes.map((e) => pillWidth(e.name || e.key, pillH));
        const total = widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);
        const textW = 0.62 * o.fontSize * String(p.text || '').length;
        const left = p.anchor === 'start' ? p.x
            : p.anchor === 'end' ? p.x - textW - 5 - total
                : p.x - textW / 2 - 5 - total;
        let s = `<g class="route-pills" data-node-key="${esc(p.key)}">`;
        let x = left;
        n.endRoutes.forEach((e, i) => {
            const w = widths[i];
            const top = p.y - pillH + pillFs * 0.28;
            const fill = e.color && String(e.color).startsWith('#') ? e.color : '#' + String(e.color || '0d6efd').replace(/^#/, '');
            s += `<rect class="route-pill" x="${num(x)}" y="${num(top)}" width="${num(w)}" height="${num(pillH)}" rx="${num(pillH / 2)}" fill="${esc(fill)}"/>`
                + `<text x="${num(x + w / 2)}" y="${num(top + pillH * 0.74)}" text-anchor="middle" font-size="${num(pillFs)}" fill="${esc(readableTextColor(fill))}" font-weight="700" ${fontFamilyAttr(o)}>${esc(e.name || e.key)}</text>`;
            x += w + gap;
        });
        s += '</g>';
        p.pillSvg = s;
        p.pillRect = { x1: left, y1: p.y - pillH + pillFs * 0.28, x2: left + total, y2: p.y - pillH + pillFs * 0.28 + pillH };
        if (p.anchor === 'start') p.x += total + 5;
        if (p.rect) {
            if (p.anchor === 'start') p.rect.x2 += total + 5;
            else if (p.anchor === 'end') p.rect.x1 -= total + 5;
            else { p.rect.x1 -= (total + 5) / 2; p.rect.x2 += (total + 5) / 2; }
        }
    }
}

export function buildGeographic(entries, ctx, options = {}) {
    const o = baseOptions(options);
    const list = (entries || []).filter((e) => entrySequences(e, ctx).length);
    if (!list.length) return emptySvg(o, o.title || 'Географическая схема');
    const boundsLL = geographicBoundsLatLon(list, ctx);
    if (!boundsLL) return emptySvg(o, o.title || autoTitle(list, ctx, 'географическая схема'));
    const title = o.title || autoTitle(list, ctx, o.hubStopId ? `от ${displayName(ctx, o.hubStopId)}` : 'географическая схема');
    const legend = legendItems(list, ctx, o.stripParen);
    const geoStyleState = lineStyleStateOf(o);
    for (const it of legend) it.style = routeStyleFor(geoStyleState, it.routeKey);
    const SHEET_SCALE = { A0: 4, A1: 2, A2: 1, A3: 0.707, A4: 0.5 };
    const sheetScale = SHEET_SCALE[o.sheetSize] || 1;
    const portrait = o.sheetOrientation === 'portrait';
    const baseW = portrait ? 1240 / Math.SQRT2 : 1240;
    const W = Math.round(baseW * sheetScale);
    const padL = Math.round(36 * sheetScale);
    const padT = Math.round(64 * sheetScale);
    const plotW = W - padL * 2;
    const plotH = Math.round(plotW * (portrait ? Math.SQRT2 : 1 / Math.SQRT2));
    const legProbe = legendSvg(legend, o, 0, W);
    const H = Math.round(padT + plotH + 56 + legProbe.height + 16);
    const plot = { x: padL, y: padT, width: plotW, height: plotH };
    const lat0 = (boundsLL.north + boundsLL.south) / 2;
    const cosLat = Math.cos(lat0 * Math.PI / 180);
    const mercN = getMercatorY(boundsLL.north);
    const proj = (ll) => ({ x: (ll.lon - boundsLL.west) / 360, y: (mercN - getMercatorY(ll.lat)) / (2 * Math.PI) });
    const spanX = Math.max(1e-9, (boundsLL.east - boundsLL.west) / 360);
    const spanY = Math.max(1e-9, (mercN - getMercatorY(boundsLL.south)) / (2 * Math.PI));
    const scale = Math.min(plotW / spanX, plotH / spanY);
    const offX = plot.x + (plotW - spanX * scale) / 2;
    const offY = plot.y + (plotH - spanY * scale) / 2;
    const dataRect = { x: offX, y: offY, width: spanX * scale, height: spanY * scale };
    const toXY = (ll) => { const p = proj(ll); return { x: offX + p.x * scale, y: offY + p.y * scale }; };
    const routeOrder = list.map((e) => e.key);
    const seqsRaw = [];
    list.forEach((entry, ei) => {
        for (const seq of entrySequences(entry, ctx)) seqsRaw.push({ entry, ...seq, order: ei });
    });
    // Geographic collapses stops into the same Place clusters Metro uses:
    // paired platforms (one computed Place, or same base name within 300 m)
    // become ONE node at the cluster centroid.
    const allIds = [];
    for (const s of seqsRaw) for (const r of s.refs) if (!r.isWaypoint) allIds.push(r.id);
    const merged = mergeClusters(allIds, ctx, { sameName: true });
    const clusterKeyOf = (id) => merged.keyOf.get(id) || id;
    const centroidXY = (key, fallbackXY) => {
        const n = merged.nodes.get(key);
        if (n && n.lat != null && n.lon != null) return toXY({ lat: n.lat, lon: n.lon });
        return fallbackXY;
    };
    const collapsedKeysOf = (seq) => {
        const keys = [];
        for (const r of seq.refs) {
            if (r.isWaypoint) continue;
            const k = clusterKeyOf(r.id);
            if (!keys.length || keys[keys.length - 1] !== k) keys.push(k);
        }
        return keys;
    };
    const corridorSeqs = seqsRaw.map((s) => ({ routeKey: s.entry.key, nodeKeys: collapsedKeysOf(s) }));
    const corridors = computeCorridors(corridorSeqs, routeOrder);
    const offsetForEdge = (aKey, bKey, routeKey) => {
        if (!aKey || !bKey || aKey === bKey) return 0;
        const ek = corridorEdgeKey(String(aKey), String(bKey));
        const set = corridors.edgeRoutes.get(ek);
        if (!set || set.size < 2) return 0;
        const arr = corridors.ordered(set);
        const idx = arr.indexOf(routeKey);
        return idx < 0 ? 0 : (idx - (arr.length - 1) / 2) * GEO_BUNDLE_OFFSET_PX;
    };
    const nodeMap = new Map();
    const segments = [];
    let routesSvg = '';
    const addNode = (key, xy, entry, ref) => {
        if (!nodeMap.has(key)) {
            const mn = merged.nodes.get(key);
            nodeMap.set(key, {
                key, stopId: mn ? mn.representativeId : ref.id, stopIds: mn ? [...mn.memberIds] : [ref.id],
                label: mn ? mn.label : displayName(ctx, ref.id),
                x: xy.x, y: xy.y, radius: ref && ref.isEndStop ? 6 : 5,
                isEnd: !!(ref && ref.isEndStop), routeKeys: new Set(),
            });
        }
        const nd = nodeMap.get(key);
        nd.routeKeys.add(entry.key);
        if (ref && ref.isEndStop) nd.isEnd = true;
        return nd;
    };
    const nodeOcc = new Map(); // cluster key -> { oneWay: bool (AND over occurrences), angle, forward, oneWayByRoute }
    const noteOccurrence = (key, routeKey, oneWay, turn) => {
        const cur = nodeOcc.get(key);
        if (!cur) {
            nodeOcc.set(key, { oneWay, angle: turn.angle, forward: turn.forward, oneWayByRoute: { [routeKey]: oneWay } });
            return;
        }
        cur.oneWay = cur.oneWay && oneWay;
        cur.oneWayByRoute[routeKey] = cur.oneWayByRoute[routeKey] === undefined
            ? oneWay
            : (cur.oneWayByRoute[routeKey] && oneWay);
        if (turn.forward && !cur.forward) { cur.angle = turn.angle; cur.forward = true; }
    };
    for (const seq of seqsRaw) {
        const entry = seq.entry;
        const perSeg = !!(o.perSegment && o.perSegment[entry.key]);
        const pts = [];
        const pieces = [];
        let piece = { fromId: null, toId: null, pts: [] };
        const seqXys = seq.refs.map((r) => { const ll = latLon(ctx, r.id); return ll ? toXY(ll) : null; });
        const refCluster = seq.refs.map((r) => (r.isWaypoint ? null : clusterKeyOf(r.id)));
        const clusterAtOrBefore = [];
        const clusterAtOrAfter = [];
        { let last = null; seq.refs.forEach((r, i) => { if (!r.isWaypoint) last = refCluster[i]; clusterAtOrBefore[i] = last; }); }
        { let next = null; for (let i = seq.refs.length - 1; i >= 0; i--) { if (!seq.refs[i].isWaypoint) next = refCluster[i]; clusterAtOrAfter[i] = next; } }
        const seqClusterCounts = new Map();
        for (const k of collapsedKeysOf(seq)) seqClusterCounts.set(k, (seqClusterCounts.get(k) || 0) + 1);
        seq.refs.forEach((ref, i) => {
            const ll = latLon(ctx, ref.id);
            if (!ll) return;
            const xy = toXY(ll);
            const cKey = refCluster[i];
            const cXY = cKey ? centroidXY(cKey, xy) : xy;
            if (!ref.isWaypoint) {
                addNode(cKey, cXY, entry, ref);
                noteOccurrence(cKey, entry.key, !ref.isEndStop && seqClusterCounts.get(cKey) === 1, travelAngleFrom(seqXys, i));
            }
            if (i === 0) {
                pts.push(cXY);
                piece.pts.push(cXY);
                if (!ref.isWaypoint) piece.fromId = String(ref.id);
                return;
            }
            const fromId = seq.refs[i - 1].id;
            const link = linkFor(entry, fromId, ref.id);
            let raw = link && Array.isArray(link.geom) && link.geom.length >= 2
                ? link.geom.map((p) => toXY({ lat: finite(p[0]), lon: finite(p[1]) })).filter((p) => Number.isFinite(p.x))
                : null;
            if (!raw || !raw.length) raw = [toXY(latLon(ctx, fromId)) || xy, cXY];
            else if (!ref.isWaypoint) raw.push(cXY);
            const aKey = clusterAtOrBefore[i - 1], bKey = clusterAtOrAfter[i];
            const off = offsetForEdge(aKey, bKey, entry.key);
            const offsetPts = raw.map((p, pi) => {
                const q = raw[Math.min(raw.length - 1, pi + 1)], pr = raw[Math.max(0, pi - 1)];
                let dx = q.x - pr.x, dy = q.y - pr.y;
                const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
                return { x: p.x + (-dy) * off, y: p.y + dx * off };
            });
            if (pts.length) {
                const lp = pts[pts.length - 1];
                for (const p of offsetPts.slice(1)) pts.push(p);
            } else pts.push(...offsetPts);
            if (perSeg) {
                if (piece.pts.length) for (const p of offsetPts.slice(1)) piece.pts.push(p);
                else piece.pts.push(...offsetPts);
                if (!ref.isWaypoint) {
                    const lastPoint = piece.pts[piece.pts.length - 1];
                    piece.toId = String(ref.id);
                    if (piece.fromId || piece.pts.length >= 2) pieces.push(piece);
                    piece = { fromId: String(ref.id), toId: null, pts: lastPoint ? [lastPoint] : [] };
                }
            }
            if (offsetPts.length >= 2) {
                const ek = aKey && bKey && aKey !== bKey ? corridorEdgeKey(String(aKey), String(bKey)) : null;
                if (ek) {
                    const mid = offsetPts[Math.floor(offsetPts.length / 2)];
                    const p0 = offsetPts[0], p1 = offsetPts[offsetPts.length - 1];
                    const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
                    segments.push({ routeKey: entry.key, fromKey: aKey, toKey: bKey, x1: p0.x, y1: p0.y, x2: p1.x, y2: p1.y, midX: mid.x, midY: mid.y, midAngle: ang });
                }
            }
        });
        {
            const firstCluster = refCluster.find((c) => c);
            let lastCluster = null;
            for (let i = refCluster.length - 1; i >= 0; i--) if (refCluster[i]) { lastCluster = refCluster[i]; break; }
            if (firstCluster && firstCluster === lastCluster && pts.length >= 2) {
                pts[0] = { ...pts[pts.length - 1] };
                if (pieces.length) pieces[0].pts[0] = { ...pts[pts.length - 1] };
            }
        }
        if (perSeg && piece.pts.length >= 2) pieces.push(piece);
        if (pts.length >= 2) {
            const routeColor = routeHexColor(entry.color);
            if (perSeg && pieces.length) {
                for (const part of pieces) {
                    if (!part.pts || part.pts.length < 2) continue;
                    const d = part.pts.map((p, i) => `${i ? 'L' : 'M'}${num(p.x)},${num(p.y)}`).join(' ');
                    const key = part.fromId && part.toId ? segmentKey(part.fromId, part.toId) : null;
                    const style = lineStyleFor(geoStyleState, entry.key, key || null);
                    routesSvg += styledRoutePath(d, routeColor, 3.2, style, o);
                }
            } else {
                const d = pts.map((p, i) => `${i ? 'L' : 'M'}${num(p.x)},${num(p.y)}`).join(' ');
                const style = lineStyleFor(geoStyleState, entry.key, null);
                routesSvg += styledRoutePath(d, routeColor, 3.2, style, o);
            }
        }
    }
    {
        const colorOf = (rk) => { const c = (list.find((e) => e.key === rk) || {}).color; return c ? (String(c).startsWith('#') ? c : '#' + String(c).replace(/^#/, '')) : '#0d6efd'; };
    }
    const nodes = [...nodeMap.values()].map((n) => {
        const occ = nodeOcc.get(n.key) || {};
        return {
            ...n, routeKeys: [...n.routeKeys], oneWay: !!occ.oneWay,
            oneWayByRoute: { ...(occ.oneWayByRoute || {}) }, travelAngle: occ.angle || 0,
        };
    });
    markEndRoutes(nodes, list);
    const placements = placeLabels(nodes, o);
    addEndPills(placements, nodes, list, o);
    const kmPtA = toXY({ lat: lat0, lon: (boundsLL.west + boundsLL.east) / 2 });
    const kmPtB = toXY({ lat: lat0 + 1 / 111.32, lon: (boundsLL.west + boundsLL.east) / 2 });
    const pxPerKm = Math.max(0.001, Math.abs(kmPtB.y - kmPtA.y));
    const niceKm = [0.5, 1, 2, 5, 10].reduce((best, k) => Math.abs(k * pxPerKm - 130) < Math.abs(best * pxPerKm - 130) ? k : best, 1);
    const barW = niceKm * pxPerKm;
    const barY = padT + plotH + 26;
    const scaleSvg = `<g class="scale-bar"><rect x="${num(padL)}" y="${num(barY)}" width="${num(barW)}" height="6" fill="#212529"/><text x="${num(padL)}" y="${num(barY - 6)}" ${fontAttrs(o)}>${num(niceKm)} км</text></g>`
        + `<g class="north-arrow"><polygon points="${num(W - 56)},${num(padT + 8)} ${num(W - 46)},${num(padT + 34)} ${num(W - 66)},${num(padT + 34)}" fill="#212529"/><text x="${num(W - 56)}" y="${num(padT + 50)}" text-anchor="middle" ${fontFamilyAttr(o)} font-weight="700">С</text></g>`;
    const sharedIncident = new Set();
    for (const [ek, set] of corridors.edgeRoutes) {
        if (set.size < 2) continue;
        for (const nd of ek.split('\u0000')) sharedIncident.add(String(nd));
    }
    let marks = '';
    for (const n of nodes) {
        if (o.showBadges.se) {
            for (const entry of list) {
                if (!n.routeKeys.includes(entry.key)) continue;
                if (hasAnyId(entry.startIds, n.stopIds)) marks += badge(n.x - 11, n.y - 18, 'S', '#1971c2', o);
                if (hasAnyId(entry.endIds, n.stopIds)) marks += badge(n.x + 11, n.y - 18, 'E', '#e03131', o);
                if (o.showBadges.relief && hasAnyId(entry.reliefIds, n.stopIds)) marks += badge(n.x, n.y + 20, 'R', '#f08c00', o);
            }
        }
        if (o.showMarks.interchange && n.routeKeys.length >= 2) {
            if (!sharedIncident.has(String(n.key))) {
                marks += `<circle cx="${num(n.x)}" cy="${num(n.y)}" r="${num((n.radius || 5) + 5)}" fill="none" stroke="#212529" stroke-width="1.4"/>`;
            }
            // An end stop carries its pills beside its own name; a second row
            // under the glyph would say the same thing twice.
            if (!n.isEnd) marks += routePillsSvg(n, n.routeKeys, list, 13, 9);
        }
    }
    const bg = o.backgroundImage ? backgroundImageTag({ ...o.backgroundImage, x: dataRect.x, y: dataRect.y, width: dataRect.width, height: dataRect.height }) : '';
    const leg = legendSvg(legend, o, padT + plotH + 42, W);
    const footerText = `<text x="${num(W - 10)}" y="${num(H - 10)}" text-anchor="end" font-size="10" fill="#666" font-family="sans-serif">Generated by routeSchematic.js::buildGeographic</text>`;
    const svg = `${svgOpen(W, H, o)}<g id="background"><rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>${bg}</g>${titleTag(o, title, W)}<g id="routes">${routesSvg}</g><g id="stops">${nodes.map((n) => stopGroup(n, o)).join('')}</g><g id="marks">${marks}${scaleSvg}</g><g id="labels">${labelTexts(placements, o)}</g>${leg.svg}${footerText}</svg>`;
    const fingerprint = 'routeSchematic.js::buildGeographic:' + (svg.length % 1000000).toString(36);
    return {
        svg, nodes, bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
        legend, segments, plotRect: plot, dataRect, boundsLatLon: boundsLL, lat0, placements,
        candyEdges: [], fingerprint,
    };
}
export function osmTilePlan(bounds, targetW = 1024, targetH = 768) {
    if (!bounds) return null;
    const { north, south, west, east } = bounds;
    const tw = Math.max(256, Number(targetW) || 1024), th = Math.max(256, Number(targetH) || 768);
    const lonSpan = Math.max(1e-6, east - west);
    let zoom = clamp(Math.floor(Math.log2((tw * 360) / (256 * lonSpan))), 10, 18);
    const planAt = (z) => {
        const n = Math.pow(2, z);
        const pxX = (lon) => ((lon + 180) / 360) * n * 256;
        const pxY = (lat) => ((1 - getMercatorY(lat) / Math.PI) / 2) * n * 256;
        const x0 = Math.floor(pxX(west) / 256), x1 = Math.floor(pxX(east) / 256);
        const y0 = Math.floor(pxY(north) / 256), y1 = Math.floor(pxY(south) / 256);
        return { zoom: z, x0, x1, y0, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1), pxW: pxX(west), pxN: pxY(north), pxE: pxX(east), pxS: pxY(south) };
    };
    let plan = planAt(zoom);
    while (plan.count > 36 && zoom > 10) { zoom--; plan = planAt(zoom); }
    const canvasW = Math.max(1, Math.ceil(plan.pxE - plan.pxW));
    const canvasH = Math.max(1, Math.ceil(plan.pxS - plan.pxN));
    const tiles = [];
    for (let tx = plan.x0; tx <= plan.x1; tx++) for (let ty = plan.y0; ty <= plan.y1; ty++) {
        tiles.push({
            x: tx, y: ty, z: zoom, destX: Math.round(tx * 256 - plan.pxW), destY: Math.round(ty * 256 - plan.pxN),
            url: `https://${'abc'[(tx + ty) % 3]}.tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`,
        });
    }
    void th;
    return { zoom, tiles, canvasW, canvasH, bounds };
}
function quantizeAngle(a) {
    const step = Math.PI / 4;
    return Math.round(a / step) * step;
}
function angularDiff(a, b) {
    let d = (a - b) % (2 * Math.PI);
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    return d;
}
function persistentAngle(rawAngle, prevAngle) {
    if (prevAngle == null || !Number.isFinite(prevAngle)) return quantizeAngle(rawAngle);
    let best = null, bestScore = Infinity;
    for (let k = 0; k < 8; k++) {
        const cand = -Math.PI + k * Math.PI / 4;
        const score = Math.abs(angularDiff(rawAngle, cand)) + (Math.abs(angularDiff(cand, prevAngle)) > 1e-9 ? 0.14 : 0);
        if (score < bestScore) { bestScore = score; best = cand; }
    }
    return best;
}
function bearingXY(fromLL, toLL, cosLat, prevAngle = null) {
    const vx = (toLL.lon - fromLL.lon) * cosLat;
    const vy = -(toLL.lat - fromLL.lat);
    const raw = Math.atan2(vy, vx);
    return { vx, vy, angle: prevAngle == null ? quantizeAngle(raw) : persistentAngle(raw, prevAngle), distKm: Math.hypot(vx, vy) * 111.32 };
}
function roundedPath(pts) {
    if (pts.length < 2) return '';
    if (pts.length === 2) return `M${num(pts[0].x)},${num(pts[0].y)}L${num(pts[1].x)},${num(pts[1].y)}`;
    let d = `M${num(pts[0].x)},${num(pts[0].y)}`;
    for (let i = 1; i < pts.length - 1; i++) {
        const p = pts[i], prev = pts[i - 1], next = pts[i + 1];
        const dIn = Math.hypot(p.x - prev.x, p.y - prev.y) || 1;
        const dOut = Math.hypot(next.x - p.x, next.y - p.y) || 1;
        const r = Math.min(14, dIn * 0.45, dOut * 0.45);
        const ux = (p.x - prev.x) / dIn, uy = (p.y - prev.y) / dIn;
        const vx = (next.x - p.x) / dOut, vy = (next.y - p.y) / dOut;
        d += `L${num(p.x - ux * r)},${num(p.y - uy * r)}Q${num(p.x)},${num(p.y)} ${num(p.x + vx * r)},${num(p.y + vy * r)}`;
    }
    const last = pts[pts.length - 1];
    d += `L${num(last.x)},${num(last.y)}`;
    return d;
}
function snap6(v) { return Math.round(v / METRO_GRID_PX) * METRO_GRID_PX; }
function snappedStepPoint(from, dirx, diry, step) {
    let dx, dy;
    if (Math.abs(dirx) >= Math.abs(diry)) {
        dx = Math.round(step * dirx / METRO_GRID_PX) * METRO_GRID_PX;
        dy = dirx === 0 ? Math.round(step * diry / METRO_GRID_PX) * METRO_GRID_PX : Math.round(dx * diry / dirx / METRO_GRID_PX) * METRO_GRID_PX;
    } else {
        dy = Math.round(step * diry / METRO_GRID_PX) * METRO_GRID_PX;
        dx = diry === 0 ? Math.round(step * dirx / METRO_GRID_PX) * METRO_GRID_PX : Math.round(dy * dirx / diry / METRO_GRID_PX) * METRO_GRID_PX;
    }
    return { x: from.x + dx, y: from.y + dy };
}

function orient2(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
function segmentsProperlyCross(p1, p2, p3, p4) {
    const o1 = orient2(p3.x, p3.y, p4.x, p4.y, p1.x, p1.y);
    const o2 = orient2(p3.x, p3.y, p4.x, p4.y, p2.x, p2.y);
    const o3 = orient2(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    const o4 = orient2(p1.x, p1.y, p2.x, p2.y, p4.x, p4.y);
    return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}
function pointOnSegment(px, py, ax, ay, bx, by) {
    return orient2(ax, ay, bx, by, px, py) === 0
        && px >= Math.min(ax, bx) && px <= Math.max(ax, bx)
        && py >= Math.min(ay, by) && py <= Math.max(ay, by);
}
function segmentsIntersect(p1, p2, p3, p4) {
    if (segmentsProperlyCross(p1, p2, p3, p4)) return true;
    return pointOnSegment(p1.x, p1.y, p3.x, p3.y, p4.x, p4.y)
        || pointOnSegment(p2.x, p2.y, p3.x, p3.y, p4.x, p4.y)
        || pointOnSegment(p3.x, p3.y, p1.x, p1.y, p2.x, p2.y)
        || pointOnSegment(p4.x, p4.y, p1.x, p1.y, p2.x, p2.y);
}
function pointSegDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function segSegDist(p1, p2, p3, p4) {
    if (segmentsIntersect(p1, p2, p3, p4)) return 0;
    return Math.min(
        pointSegDist(p1.x, p1.y, p3.x, p3.y, p4.x, p4.y),
        pointSegDist(p2.x, p2.y, p3.x, p3.y, p4.x, p4.y),
        pointSegDist(p3.x, p3.y, p1.x, p1.y, p2.x, p2.y),
        pointSegDist(p4.x, p4.y, p1.x, p1.y, p2.x, p2.y));
}
function segHitsRect(x1, y1, x2, y2, rect) {
    const dx = x2 - x1, dy = y2 - y1;
    let t0 = 0, t1 = 1;
    const clip = (p, q) => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
        else { if (r < t0) return false; if (r < t1) t1 = r; }
        return true;
    };
    return clip(-dx, x1 - rect.x1) && clip(dx, rect.x2 - x1) && clip(-dy, y1 - rect.y1) && clip(dy, rect.y2 - y1);
}


/* stubbed buildMetro ────────────────────────────────────────── */
export function buildMetro(entries, ctx, options = {}) {
    // stub: return empty scheme so UI does not crash; the tab shows the Metro
    // loading state or the backend/client layout in place of this SVG.
    const W = 400, H = 300;
    const svg = `\<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
\<rect x="0" y="0" width="${W}" height="${H}" fill="#fff"/>\</svg>`;
    return {
        svg, nodes: [], bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
        legend: { svg: "", height: 0 }, segments: [], candyEdges: [],
        hub: null, hubRaw: null, placements: [],
    };
}
/* ──────────────────────────────────────────────────────────────── */



