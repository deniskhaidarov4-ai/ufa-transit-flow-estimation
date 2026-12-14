// routeSchematic.js — pure SVG schematic builders for the Schemes tab.
//
// No state, no DOM, no places.js, no api.js: every input (stop records, place
// map, link geometry, badge sets) is injected by schemesTab.js as plain data,
// so Tier 1 node checks can pin the behaviour without a browser. Only geo.js
// (pure geodesic helpers) is imported. Text escaping is local on purpose:
// utils.js imports the state hub, and a pure module must not pull it in.

import { getDistance, getMercatorY } from './geo.js';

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
        stripParen: !!options.stripParen,
        manual: options.manual || {},
        backgroundImage: options.backgroundImage || null,
        deLoop: !!options.deLoop,
        collapse: !!options.collapse,
        hubStopId: options.hubStopId || null,
    };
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
            if ((m.side && m.side !== 'auto') || m.rotation != null || m.hiddenLabel) return 0;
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
        let best = evaluate(baseRotation);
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
        if (best && !(gated && (!text || manual.hiddenLabel))) placed.push(best.rect);
        out[idx] = {
            key: node.key, stopId: node.stopId, stopIds: node.stopIds, text, label,
            tag: manual.tag || '', side: manual.side || 'auto',
            hiddenLabel: !!manual.hiddenLabel, highlight: !!manual.highlight,
            rotation,
            x: best ? best.tx : node.x, y: best ? best.ty : node.y,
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
    const nm = (id) => { const v = displayName(ctx, id); return stripParen ? stripParenText(v) : v; };
    return (entries || []).map((e) => {
        let dest = '';
        if (Array.isArray(e.slices) && e.slices.length) {
            const names = [...new Set(e.slices.map((s) => s.destinationName ? (stripParen ? stripParenText(s.destinationName) : s.destinationName) : nm(s.destinationStopId)))];
            dest = names.length ? ` → ${names.join(', ')}` : '';
        } else if (Array.isArray(e.refs) && e.refs.length > 1) {
            dest = ` → ${nm(e.refs[e.refs.length - 1].id)}`;
        }
        return { routeKey: e.key, label: `${e.name || e.key}${dest}`, color: e.color || '#0d6efd', destination: dest.replace(/^ → /, '') };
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
        s += `<rect x="${num(x)}" y="${num(y)}" width="18" height="6" rx="3" fill="${esc(it.color)}"/><text x="${num(x + 24)}" y="${num(y + o.fontSize * 0.85)}" ${fontAttrs(o)}>${esc(it.label)}</text>`;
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
    let s = `<g class="scheme-stop" data-node-key="${esc(node.key)}" data-stop-id="${esc(node.stopId || '')}" data-stop-ids="${esc((node.stopIds || [node.stopId || '']).join(','))}">`;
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
        s += `<polygon class="stop-oneway" points="${pt(a)} ${pt(a + 2 * Math.PI / 3)} ${pt(a - 2 * Math.PI / 3)}" fill="${fill}" stroke="#212529" stroke-width="1.8" stroke-linejoin="round"/>`;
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
    let routesSvg = `<polyline points="${linePts}" fill="none" stroke="${esc(entry.color || '#0d6efd')}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`;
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
        if (m.side && m.side !== 'auto') return;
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
    const candy = new Set();
    for (const [ek, set] of edgeRoutes) {
        if (set.size < 2) continue;
        const [a, b] = ek.split('\u0000');
        const sig = sigOf(set);
        if ((degreeBySig.get(`${sig}\u0000${a}`) || 0) >= 2 && (degreeBySig.get(`${sig}\u0000${b}`) || 0) >= 2) candy.add(ek);
    }
    return { edgeRoutes, candy, ordered, sigOf };
}
function candyRunsForSeq(seq, corridors) {
    // Consecutive candy edges with an identical route set, as point-index runs
    // into seq.nodeKeys/pts: [{ from, to, routes }] with to exclusive-ish
    // (node indexes from..to inclusive).
    const keys = seq.nodeKeys || [];
    const runs = [];
    let start = -1, sig = null, routes = null;
    const flush = (endIdx) => {
        if (start >= 0 && endIdx > start) runs.push({ from: start, to: endIdx, routes, sig });
        start = -1; sig = null; routes = null;
    };
    for (let i = 1; i < keys.length; i++) {
        const ek = corridorEdgeKey(String(keys[i - 1]), String(keys[i]));
        if (!corridors.candy.has(ek)) { flush(i - 1); continue; }
        const set = corridors.edgeRoutes.get(ek);
        const s = corridors.sigOf(set);
        if (start < 0) { start = i - 1; sig = s; routes = corridors.ordered(set); }
        else if (s !== sig) { flush(i - 1); start = i - 1; sig = s; routes = corridors.ordered(set); }
    }
    flush(keys.length - 1);
    return runs;
}
function candySvgForRuns(runsWithPts, colorOf, width, dashPx) {
    let s = '';
    for (const run of runsWithPts) {
        const pts = run.pts;
        if (!pts || pts.length < 2 || !run.routes || run.routes.length < 2) continue;
        const d = `M${pts.map((p) => `${num(p.x)},${num(p.y)}`).join('L')}`;
        const n = run.routes.length;
        run.routes.forEach((rk, idx) => {
            const col = colorOf(rk);
            if (idx === 0) {
                s += `<path class="candy-segment" d="${d}" fill="none" stroke="${esc(col)}" stroke-width="${num(width)}" stroke-linejoin="round" stroke-linecap="round"/>`;
            } else {
                s += `<path class="candy-segment" d="${d}" fill="none" stroke="${esc(col)}" stroke-width="${num(width)}" stroke-linejoin="round" stroke-linecap="butt" stroke-dasharray="${num(dashPx)} ${num(dashPx * (n - 1))}" stroke-dashoffset="${num(-idx * dashPx)}"/>`;
            }
        });
    }
    return s;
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
    let s = '';
    entries.forEach((e, i) => {
        const w = widths[i];
        const text = String(e.name || '');
        s += `<g class="route-pill"><rect x="${num(x)}" y="${num(n.y + 14)}" width="${num(w)}" height="${num(pillH)}" rx="4" fill="${esc(e.color || '#0d6efd')}"/><text x="${num(x + w / 2)}" y="${num(n.y + 14 + pillH * 0.72)}" text-anchor="middle" font-size="${num(fontPx)}" fill="#fff" font-weight="700">${esc(text)}</text></g>`;
        x += w + gap;
    });
    return s;
}
// An end stop of a multi-route scheme names the routes that finish there. The
// number is a ROUTE PILL, not part of the stop name: the name stays the name.
function markEndRoutes(nodes, list) {
    if (!list || list.length < 2) return;
    for (const n of nodes) {
        if (!n.isEnd) continue;
        const entries = list.filter((e) => (n.routeKeys || []).includes(e.key));
        if (entries.length) n.endRoutes = entries;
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
        let s = '<g class="route-pills">';
        let x = left;
        n.endRoutes.forEach((e, i) => {
            const w = widths[i];
            const top = p.y - pillH + pillFs * 0.28;
            s += `<rect class="route-pill" x="${num(x)}" y="${num(top)}" width="${num(w)}" height="${num(pillH)}" rx="${num(pillH / 2)}" fill="${esc(e.color || '#0d6efd')}"/>`
                + `<text x="${num(x + w / 2)}" y="${num(top + pillH * 0.74)}" text-anchor="middle" font-size="${num(pillFs)}" fill="#fff" font-weight="700" ${fontFamilyAttr(o)}>${esc(e.name || e.key)}</text>`;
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
    const W = 1240, padL = 36, padT = 64, plotW = W - padL * 2, plotH = 660;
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
        if (corridors.candy.has(ek)) return 0;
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
    const nodeOcc = new Map(); // cluster key -> { oneWay: bool (AND over occurrences), angle, forward }
    const noteOccurrence = (key, oneWay, turn) => {
        const cur = nodeOcc.get(key);
        if (!cur) { nodeOcc.set(key, { oneWay, angle: turn.angle, forward: turn.forward }); return; }
        cur.oneWay = cur.oneWay && oneWay;
        if (turn.forward && !cur.forward) { cur.angle = turn.angle; cur.forward = true; }
    };
    for (const seq of seqsRaw) {
        const entry = seq.entry;
        const pts = [];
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
                noteOccurrence(cKey, !ref.isEndStop && seqClusterCounts.get(cKey) === 1, travelAngleFrom(seqXys, i));
            }
            if (i === 0) { pts.push(cXY); return; }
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
            if (offsetPts.length >= 2) {
                const ek = aKey && bKey && aKey !== bKey ? corridorEdgeKey(String(aKey), String(bKey)) : null;
                if (!(ek && corridors.candy.has(ek))) {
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
            if (firstCluster && firstCluster === lastCluster && pts.length >= 2) pts[0] = { ...pts[pts.length - 1] };
        }
        if (pts.length >= 2) {
            const d = pts.map((p, i) => `${i ? 'L' : 'M'}${num(p.x)},${num(p.y)}`).join(' ');
            routesSvg += `<path d="${d}" fill="none" stroke="${esc(entry.color || '#0d6efd')}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round"/>`;
        }
    }
    {
        const colorOf = (rk) => (list.find((e) => e.key === rk) || {}).color || '#0d6efd';
        const seenRuns = new Set();
        const runsWithPts = [];
        for (const s of seqsRaw) {
            const keys = collapsedKeysOf(s);
            for (const run of candyRunsForSeq({ routeKey: s.entry.key, nodeKeys: keys }, corridors)) {
                const runKeys = keys.slice(run.from, run.to + 1);
                const dk = `${run.sig}|${runKeys.join('|')}`;
                if (seenRuns.has(dk)) continue;
                seenRuns.add(dk);
                const rpts = runKeys.map((k) => {
                    const nd = nodeMap.get(k);
                    return nd ? { x: nd.x, y: nd.y } : centroidXY(k, { x: 0, y: 0 });
                });
                runsWithPts.push({ routes: run.routes, pts: rpts });
            }
        }
        routesSvg += candySvgForRuns(runsWithPts, colorOf, 5.5, 11);
    }
    let arrows = '';
    for (const sg of segments) {
        const fromOcc = sg.fromKey ? nodeOcc.get(String(sg.fromKey)) : null;
        const toOcc = sg.toKey ? nodeOcc.get(String(sg.toKey)) : null;
        if (!fromOcc || !toOcc || !fromOcc.oneWay || !toOcc.oneWay) continue;
        const a = sg.midAngle, s = 8;
        const tip = { x: sg.midX + Math.cos(a) * s, y: sg.midY + Math.sin(a) * s };
        const l = { x: sg.midX + Math.cos(a + 2.7) * s * 0.75, y: sg.midY + Math.sin(a + 2.7) * s * 0.75 };
        const r = { x: sg.midX + Math.cos(a - 2.7) * s * 0.75, y: sg.midY + Math.sin(a - 2.7) * s * 0.75 };
        const col = (list.find((e) => e.key === sg.routeKey) || {}).color || '#0d6efd';
        arrows += `<polygon points="${num(tip.x)},${num(tip.y)} ${num(l.x)},${num(l.y)} ${num(r.x)},${num(r.y)}" fill="${esc(col)}"/>`;
    }
    const nodes = [...nodeMap.values()].map((n) => {
        const occ = nodeOcc.get(n.key) || {};
        return { ...n, routeKeys: [...n.routeKeys], oneWay: !!occ.oneWay, travelAngle: occ.angle || 0 };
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
    const svg = `${svgOpen(W, H, o)}<g id="background"><rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>${bg}</g>${titleTag(o, title, W)}<g id="routes">${routesSvg}${arrows}</g><g id="stops">${nodes.map((n) => stopGroup(n, o)).join('')}</g><g id="marks">${marks}${scaleSvg}</g><g id="labels">${labelTexts(placements, o)}</g>${leg.svg}</svg>`;
    return {
        svg, nodes, bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
        legend, segments, plotRect: plot, dataRect, boundsLatLon: boundsLL, lat0, placements,
        candyEdges: [...corridors.candy],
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

export function buildMetro(entries, ctx, options = {}) {
    const o = baseOptions(options);
    const seqsOf = (e) => entrySequences(e, ctx)
        .map((s) => ({ ...s, refs: s.refs.filter((r) => !r.isWaypoint) }))
        .filter((s) => s.refs.length > 0);
    const list = (entries || []).filter((e) => seqsOf(e).length);
    if (!list.length) return emptySvg(o, o.title || 'Топологическая схема');
    const hubMode = !!o.hubStopId;
    const title = o.title || autoTitle(list, ctx, hubMode ? `от ${displayName(ctx, o.hubStopId)}` : 'топологическая схема');
    const boundsLL = geographicBoundsLatLon(list, ctx);
    const centerLL = boundsLL ? { lat: (boundsLL.north + boundsLL.south) / 2, lon: (boundsLL.west + boundsLL.east) / 2 } : { lat: 54.7, lon: 56 };
    const cosLat = Math.cos(centerLL.lat * Math.PI / 180);
    const diagKm = boundsLL
        ? Math.hypot((boundsLL.east - boundsLL.west) * cosLat, boundsLL.north - boundsLL.south) * 111.32
        : 10;
    const pxPerKm = clamp(950 / Math.max(1, diagKm), 6, 260);
    const legend = legendItems(list, ctx, o.stripParen);

    const nodePos = new Map();
    const branches = [];
    let hubRaw = null;
    let metroCorridorsPre = null;

    const walkFrom = (startPos, seqStops, getLL, laneOffset, placed = null) => {
        const pts = [{ ...startPos }];
        let prev = { ...startPos };
        let prevLL = getLL(0);
        let prevAngle = null;
        const tooCloseToPlaced = (cand, selfPts) => {
            const pools = [selfPts || []];
            if (placed) pools.push(placed);
            for (const pool of pools) {
                for (const q of pool) {
                    if (q === prev || (q.x === prev.x && q.y === prev.y)) continue;
                    if (Math.hypot(cand.x - q.x, cand.y - q.y) < METRO_MIN_STEP_PX) return true;
                }
            }
            return false;
        };
        for (let i = 1; i < seqStops.length; i++) {
            const ll = getLL(i);
            let cand;
            if (ll && prevLL) {
                const b = bearingXY(prevLL, ll, cosLat, prevAngle);
                prevAngle = b.angle;
                const dirx = Math.cos(b.angle), diry = Math.sin(b.angle);
                const decay = Math.max(0.55, 1 - i * 0.04);
                let step = clamp(b.distKm * pxPerKm * decay, METRO_MIN_STEP_PX + 6, 96);
                cand = snappedStepPoint(prev, dirx, diry, step);
                let guard = 0;
                while ((Math.hypot(cand.x - prev.x, cand.y - prev.y) < METRO_MIN_STEP_PX || tooCloseToPlaced(cand, pts)) && guard++ < 24) {
                    step += METRO_GRID_PX;
                    cand = snappedStepPoint(prev, dirx, diry, step);
                }
                prevLL = ll;
            } else {
                cand = { x: snap6(prev.x + METRO_MIN_STEP_PX + 6), y: prev.y };
            }
            pts.push(cand);
            if (placed) placed.push(cand);
            prev = cand;
        }
        return pts;
    };

    if (hubMode) {
        hubRaw = { x: 0, y: 0 };
        const hubLL = latLon(ctx, o.hubStopId) || centerLL;
        const rawBranches = [];
        for (const entry of list) {
            for (const seq of seqsOf(entry)) {
                if (seq.refs.length < 2) continue;
                const second = latLon(ctx, seq.refs[1].id);
                const ang = second ? bearingXY(hubLL, second, cosLat).angle : 0;
                rawBranches.push({ entry, seq, ang });
            }
        }
        rawBranches.sort((a, b) => a.ang - b.ang || String(a.entry.key).localeCompare(String(b.entry.key)));
        const hubPlaced = [{ ...hubRaw }];
        rawBranches.forEach((rb, bi) => {
            const lane = (bi - (rawBranches.length - 1) / 2) * BUNDLE_OFFSET_PX;
            const stops = rb.seq.refs.map((r) => r.id);
            const pts = walkFrom(hubRaw, stops, (i) => latLon(ctx, stops[i]) || hubLL, rb.seq.refs.length > 1 && rawBranches.length > 1 ? lane : 0, hubPlaced);
            branches.push({ entry: rb.entry, seq: rb.seq, pts, stops });
        });
    } else {
        const allIds = [];
        for (const e of list) for (const s of seqsOf(e)) for (const r of s.refs) allIds.push(r.id);
        const merged = o.deLoop ? mergeClusters(allIds, ctx, { sameName: true }) : null;
        const keyOfId = merged ? (id) => merged.keyOf.get(id) || id : (id) => id;
        const nodeLL = (key, repId) => {
            if (merged && merged.nodes.has(key)) { const n = merged.nodes.get(key); if (n.lat != null) return { lat: n.lat, lon: n.lon }; }
            return latLon(ctx, repId);
        };
        const descriptors = [];
        for (const entry of list) {
            for (const seq of seqsOf(entry)) {
                const keys = [];
                for (const r of seq.refs) {
                    const k = keyOfId(r.id);
                    if (!keys.length || keys[keys.length - 1] !== k) keys.push(k);
                }
                if (keys.length < 2 && !(keys.length === 1)) continue;
                descriptors.push({ entry, seq, keys, order: descriptors.length });
            }
        }
        // Canonical descriptor rank (by route key, construction order within a
        // route): placement priority must not depend on the order the caller
        // listed the routes in.
        [...descriptors].sort((x, y) =>
            String(x.entry.key) < String(y.entry.key) ? -1
            : String(x.entry.key) > String(y.entry.key) ? 1 : x.order - y.order)
            .forEach((d, i) => { d.rank = i; });
        metroCorridorsPre = computeCorridors(
            descriptors.map((d) => ({ routeKey: d.entry.key, nodeKeys: d.keys })),
            list.map((e) => e.key),
        );
        // Global orthogonal placement (see the heading/position passes below):
        // nodes are seeded geographically, each segment takes the cardinal
        // heading nearest its true bearing, and positions lock outward along
        // route order.
        const repById = new Map();
        for (const d of descriptors) {
            for (const r of d.seq.refs) {
                const k = keyOfId(r.id);
                if (!repById.has(k)) repById.set(k, r.id);
            }
        }
        const repOf = (k) => (merged && merged.nodes.has(k) ? merged.nodes.get(k).representativeId : (repById.get(k) || k));
        const edgeInfo = new Map();
        for (const d of descriptors) {
            for (let i = 1; i < d.keys.length; i++) {
                const a = d.keys[i - 1], b = d.keys[i];
                if (!a || !b || a === b) continue;
                const ek = corridorEdgeKey(String(a), String(b));
                let rec = edgeInfo.get(ek);
                if (!rec) {
                    const aLL = nodeLL(a, repOf(a)), bLL = nodeLL(b, repOf(b));
                    rec = {
                        key: ek, a, b,
                        km: (aLL && bLL) ? getDistance(aLL.lat, aLL.lon, bLL.lat, bLL.lon) : 1,
                        routes: new Set(),
                        firstDesc: d.rank, idxA: i - 1, idxB: i, heading: 0,
                    };
                    edgeInfo.set(ek, rec);
                }
                rec.routes.add(d.entry.key);
            }
        }
        // Canonical first-descriptor info: lock order must not depend on the
        // caller's route order, so firstDesc/idxA/idxB come from the
        // lowest-rank descriptor carrying the edge, not the first one met
        // while iterating the caller's list.
        for (const rec of edgeInfo.values()) rec.firstDesc = Infinity;
        for (const d of [...descriptors].sort((x, y) => x.rank - y.rank)) {
            for (let i = 1; i < d.keys.length; i++) {
                const rec = edgeInfo.get(corridorEdgeKey(String(d.keys[i - 1]), String(d.keys[i])));
                if (rec && rec.firstDesc === Infinity) { rec.firstDesc = d.rank; rec.idxA = i - 1; rec.idxB = i; }
            }
        }
        // Headings: straight runs take one cardinal benchmark heading (see
        // the run pass below); singleton edges snap per edge to the nearest
        // cardinal heading. Either way headings are then resolved per node
        // so no two segments leave a stop in the same direction. Positions
        // are locked outward from each component's root along route order,
        // reusing already-locked nodes, so shared corridors are placed once;
        // a repair pass afterwards fixes cycle-closing edges whose drawn
        // angle drifted off their assigned heading.
        const OCT = Math.PI / 2;
        const octIdxOf = (ang) => ((Math.round((ang + Math.PI) / OCT) % 4) + 4) % 4;
        const octAngOf = (idx) => -Math.PI + idx * OCT;
        const geoCache = new Map();
        const geoOf = (k) => {
            if (!geoCache.has(k)) geoCache.set(k, nodeLL(k, repOf(k)));
            return geoCache.get(k);
        };
        const seedOf = (k) => {
            const ll = geoOf(k);
            return ll ? {
                x: snap6((ll.lon - centerLL.lon) * cosLat * 111.32 * pxPerKm),
                y: snap6(-(ll.lat - centerLL.lat) * 111.32 * pxPerKm),
            } : null;
        };
        const takenAt = new Map();
        const takenFor = (k) => {
            if (!takenAt.has(k)) takenAt.set(k, new Set());
            return takenAt.get(k);
        };
        const rawBearingOf = (rec) => {
            const aLL = geoOf(rec.a), bLL = geoOf(rec.b);
            if (!aLL || !bLL) return null;
            return Math.atan2(-(bLL.lat - aLL.lat), (bLL.lon - aLL.lon) * cosLat);
        };
        const axisOf = (ang) => { let a = ang % Math.PI; if (a < 0) a += Math.PI; return a; };
        const axisDiff = (x, y) => { const d = Math.abs(axisOf(x) - axisOf(y)); return Math.min(d, Math.PI - d); };
        const dominantAxis = (items) => {
            let sx = 0, sy = 0;
            for (const it of items) { sx += it.w * Math.cos(2 * it.ang); sy += it.w * Math.sin(2 * it.ang); }
            return axisOf(0.5 * Math.atan2(sy, sx));
        };
        const edgeWeight = (rec) => Math.max(0.05, rec.km || 0) * Math.max(1, rec.routes.size);
        const claimHeading = (rec, desired, raw) => {
            const takenA = takenFor(rec.a), takenB = takenFor(rec.b);
            let bestIdx = desired, bestCost = Infinity;
            for (let cand = 0; cand < 4; cand++) {
                if (takenA.has(cand) || takenB.has((cand + 2) % 4)) continue;
                // Score against the true geographic bearing when known, so a
                // tie between the two perpendicular cardinals breaks toward
                // the side the stop actually lies on (half-plane preserved).
                let cost = raw != null
                    ? Math.abs(angularDiff(octAngOf(cand), raw))
                    : Math.abs(angularDiff(octAngOf(cand), octAngOf(desired)));
                if (cand === (desired + 2) % 4) cost += 2;
                if (cost < bestCost) { bestCost = cost; bestIdx = cand; }
            }
            rec.heading = octAngOf(bestIdx);
            takenA.add(bestIdx);
            takenB.add((bestIdx + 2) % 4);
        };
        // Straight runs: consecutive edges of one descriptor whose bearings
        // stay within half an octant of the run's dominant azimuth take ONE
        // benchmark heading — horizontal/vertical only, no diagonal 45°.
        // Runs sharing an edge with compatible azimuths merge, so a shared
        // corridor is headed once; singleton edges keep the per-edge choice.
        const descRuns = [];
        for (const d of descriptors) {
            let run = [];
            let items = [];
            let cumulativeTurn = 0;
            let prevAng = null;
            const flush = () => { if (run.length) descRuns.push({ edges: run.slice(), items: items.slice() }); run = []; items = []; cumulativeTurn = 0; prevAng = null; };
            for (let i = 1; i < d.keys.length; i++) {
                const a = d.keys[i - 1], b = d.keys[i];
                if (!a || !b || a === b) { flush(); continue; }
                const rec = edgeInfo.get(corridorEdgeKey(String(a), String(b)));
                if (!rec) { flush(); continue; }
                const ang = rawBearingOf(rec);
                if (ang == null) { flush(); descRuns.push({ edges: [rec], items: [] }); continue; }
                // Step 4: check cumulative turn / Douglas-Peucker deviation > 35°
                if (prevAng != null) cumulativeTurn += Math.abs(angularDiff(ang, prevAng));
                if (cumulativeTurn > SKELETON_BEND_DEG * Math.PI / 180) {
                    flush();
                    // Re-process this edge after flush
                    i--; continue;
                }
                if (run.length && axisDiff(ang, dominantAxis(items)) > SKELETON_BEND_DEG * Math.PI / 180) flush();
                if (!run.includes(rec)) run.push(rec);
                items.push({ ang, w: edgeWeight(rec) });
                prevAng = ang;
                if (cumulativeTurn > SKELETON_BEND_DEG * Math.PI / 180) cumulativeTurn = 0;
            }
            flush();
        }
        const runParent = descRuns.map((_, i) => i);
        const findRun = (x) => { while (runParent[x] !== x) { runParent[x] = runParent[runParent[x]]; x = runParent[x]; } return x; };
        const descAxis = descRuns.map((r) => (r.items.length ? dominantAxis(r.items) : null));
        const runsByEdge = new Map();
        descRuns.forEach((r, i) => { for (const rec of r.edges) { if (!runsByEdge.has(rec.key)) runsByEdge.set(rec.key, []); runsByEdge.get(rec.key).push(i); } });
        for (const idxs of runsByEdge.values()) {
            for (let i = 1; i < idxs.length; i++) {
                const a = idxs[0], b = idxs[i];
                if (descAxis[a] != null && descAxis[b] != null && axisDiff(descAxis[a], descAxis[b]) <= OCT / 2) {
                    const ra = findRun(a), rb = findRun(b);
                    if (ra !== rb) runParent[Math.max(ra, rb)] = Math.min(ra, rb);
                }
            }
        }
        const runGroups = new Map();
        descRuns.forEach((r, i) => {
            const root = findRun(i);
            if (!runGroups.has(root)) runGroups.set(root, new Map());
            const g = runGroups.get(root);
            for (const rec of r.edges) g.set(rec.key, rec);
        });
        const assigned = new Set();
        const multiRuns = [...runGroups.values()]
            .map((g) => {
                const edges = [...g.values()].sort((x, y) =>
                    y.routes.size - x.routes.size || y.km - x.km || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
                const items = [];
                for (const rec of edges) { const ang = rawBearingOf(rec); if (ang != null) items.push({ ang, w: edgeWeight(rec) }); }
                return { edges, axis: items.length ? dominantAxis(items) : null, weight: edges.reduce((s, rec) => s + edgeWeight(rec), 0), key: edges.map((e) => e.key).sort()[0] || '' };
            })
            .filter((g) => g.edges.length >= 2 && g.axis != null)
            .sort((x, y) => y.weight - x.weight || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
        for (const g of multiRuns) {
            const distH = Math.min(g.axis, Math.PI - g.axis);
            const distV = Math.abs(g.axis - Math.PI / 2);
            // Strict 90 degrees: snap to nearest cardinal axis, never diagonal
            const snappedAxis = distH <= distV ? 0 : Math.PI / 2;
            for (const rec of g.edges) {
                if (assigned.has(rec.key)) continue;
                const raw = rawBearingOf(rec);
                if (raw == null) continue;
                const chosen = Math.abs(angularDiff(raw, snappedAxis)) <= Math.abs(angularDiff(raw, snappedAxis + Math.PI)) ? snappedAxis : snappedAxis + Math.PI;
                claimHeading(rec, octIdxOf(chosen), raw);
                assigned.add(rec.key);
            }
        }
        const edgesByPriority = [...edgeInfo.values()].sort((x, y) =>
            y.routes.size - x.routes.size || y.km - x.km || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
        for (const rec of edgesByPriority) {
            if (assigned.has(rec.key)) continue;
            const raw = rawBearingOf(rec);
            claimHeading(rec, raw != null ? octIdxOf(raw) : 0, raw);
            assigned.add(rec.key);
        }
        const adjacency = new Map();
        const addAdj = (k, rec, other) => {
            if (!adjacency.has(k)) adjacency.set(k, []);
            adjacency.get(k).push({ rec, other });
        };
        for (const rec of edgeInfo.values()) {
            addAdj(rec.a, rec, rec.b);
            addAdj(rec.b, rec, rec.a);
        }
        const allKeys = new Set();
        for (const d of descriptors) for (const k of d.keys) allKeys.add(k);
        const seenComp = new Set();
        const components = [];
        for (const k of [...allKeys].sort()) {
            if (seenComp.has(k)) continue;
            const comp = [];
            const stack = [k];
            seenComp.add(k);
            while (stack.length) {
                const n = stack.pop();
                comp.push(n);
                for (const e of adjacency.get(n) || []) {
                    if (!seenComp.has(e.other)) { seenComp.add(e.other); stack.push(e.other); }
                }
            }
            components.push(comp);
        }
        components.sort((x, y) => y.length - x.length);
        const incidentRoutesOf = (k) => (adjacency.get(k) || []).reduce((s, e) => s + e.rec.routes.size, 0);
        const lockParent = new Map();
        const lockEdge = new Map();
        const lockChildren = new Map();
        const lockIndex = new Map();
        let lockSeq = 0;
        const placedSegments = [];
        const stepFor = (rec) => {
            const ec = entries.length;
            const stepScale = ec >= 3 ? 1.35 : ec === 2 ? 1.15 : 0.85;
            const intermediates = Math.max(0, rec.idxB - rec.idxA - 1);
            const minLen = (intermediates + 1) * 36;
            return Math.max(minLen, Math.min(130, rec.km * pxPerKm * stepScale));
        };
        const placeStep = (fromKey, toKey, rec) => {
            const from = nodePos.get(fromKey);
            const heading = fromKey === rec.a ? rec.heading : rec.heading + Math.PI;
            const dirx = Math.cos(heading), diry = Math.sin(heading);
            let step = stepFor(rec);
            let p = snappedStepPoint(from, dirx, diry, step);
            let guard = 0;
            while (guard++ < 32) {
                const tooShort = Math.hypot(p.x - from.x, p.y - from.y) < METRO_MIN_STEP_PX;
                const tooClose = [...nodePos.entries()].some(([kk, q]) =>
                    kk !== fromKey && kk !== toKey && Math.hypot(p.x - q.x, p.y - q.y) < METRO_MIN_STEP_PX);
                const segBlocked = placedSegments.some((s) => {
                    if (s.a === fromKey || s.b === fromKey) return false;
                    if (segmentsProperlyCross(from, p, s.p1, s.p2)) return true;
                    if (pointSegDist(p.x, p.y, s.p1.x, s.p1.y, s.p2.x, s.p2.y) < SEGMENT_CLEARANCE_PX) return true;
                    return segSegDist(from, p, s.p1, s.p2) < SEGMENT_CLEARANCE_PX;
                });
                const nodeBlocked = [...nodePos.entries()].some(([kk, q]) =>
                    kk !== fromKey && kk !== toKey && pointSegDist(q.x, q.y, from.x, from.y, p.x, p.y) < SEGMENT_CLEARANCE_PX);
                if (!tooShort && !tooClose && !segBlocked && !nodeBlocked) break;
                step += METRO_GRID_PX;
                p = snappedStepPoint(from, dirx, diry, step);
            }
            return p;
        };
        const lockNode = (key, parentKey, rec) => {
            nodePos.set(key, parentKey == null
                ? (seedOf(key) || { x: snap6(METRO_MIN_STEP_PX * nodePos.size), y: 0 })
                : placeStep(parentKey, key, rec));
            lockParent.set(key, parentKey);
            lockEdge.set(key, rec || null);
            lockIndex.set(key, lockSeq++);
            if (parentKey != null) {
                if (!lockChildren.has(parentKey)) lockChildren.set(parentKey, []);
                lockChildren.get(parentKey).push(key);
                placedSegments.push({ a: parentKey, b: key, p1: nodePos.get(parentKey), p2: nodePos.get(key) });
            }
        };
        for (const comp of components) {
            if (!comp.length) continue;
            let root = comp[0];
            for (const k of comp) {
                const degK = (adjacency.get(k) || []).length;
                const degR = (adjacency.get(root) || []).length;
                const irK = incidentRoutesOf(k), irR = incidentRoutesOf(root);
                if (degK > degR || (degK === degR && irK > irR)
                    || (degK === degR && irK === irR && String(k) < String(root))) root = k;
            }
            lockNode(root, null, null);
            const lockedHere = new Set([root]);
            while (lockedHere.size < comp.length) {
                let bestKey = null, bestParent = null, bestRec = null, bestOrder = Infinity, bestIdx = Infinity;
                for (const k of comp) {
                    if (lockedHere.has(k)) continue;
                    for (const e of adjacency.get(k) || []) {
                        if (!lockedHere.has(e.other)) continue;
                        const childIdx = k === e.rec.a ? e.rec.idxA : e.rec.idxB;
                        if (e.rec.firstDesc < bestOrder || (e.rec.firstDesc === bestOrder && childIdx < bestIdx)) {
                            bestOrder = e.rec.firstDesc; bestIdx = childIdx;
                            bestKey = k; bestParent = e.other; bestRec = e.rec;
                        }
                    }
                }
                if (bestKey == null) break;
                lockNode(bestKey, bestParent, bestRec);
                lockedHere.add(bestKey);
            }
            for (const k of comp) {
                if (!nodePos.has(k)) lockNode(k, null, null);
            }
        }
        // Relaxation: nodes still closer than the minimum step (typically
        // component roots seeded geographically) are nudged along their
        // incoming heading, carrying their lock subtree with them so every
        // segment stays octilinear.
        const subtreeOf = (k) => {
            const out = [];
            const stack = [k];
            while (stack.length) {
                const n = stack.pop();
                out.push(n);
                for (const c of lockChildren.get(n) || []) stack.push(c);
            }
            return out;
        };
        // Repair pass: an edge that closes a cycle was drawn between two
        // locked points, so its angle is whatever the lock tree implied —
        // the triangular cells in dense schemes. Edges drawn more than
        // 11.25° off their assigned heading are repaired by translating the
        // smaller endpoint subtree onto the heading ray (or, failing that,
        // re-locking the endpoint through this edge), subject to the same
        // spacing, crossing and clearance rules as placement.
        const allEdges = [...edgeInfo.values()];
        const posAfter = (k, subSet, dx, dy) => { const p = nodePos.get(k); return subSet && subSet.has(k) ? { x: p.x + dx, y: p.y + dy } : p; };
        const moveClear = (subSet, dx, dy) => {
            for (const mk of subSet) {
                const mp = posAfter(mk, subSet, dx, dy);
                for (const [qk, q] of nodePos) {
                    if (subSet.has(qk)) continue;
                    if (Math.hypot(mp.x - q.x, mp.y - q.y) < METRO_MIN_STEP_PX) return false;
                }
            }
            const movedEdges = [];
            const outsideEdges = [];
            for (const rec of allEdges) (subSet.has(rec.a) || subSet.has(rec.b) ? movedEdges : outsideEdges).push(rec);
            const segAfter = (rec) => [posAfter(rec.a, subSet, dx, dy), posAfter(rec.b, subSet, dx, dy)];
            for (const mr of movedEdges) {
                const [m1, m2] = segAfter(mr);
                for (const orec of outsideEdges) {
                    if (mr.a === orec.a || mr.a === orec.b || mr.b === orec.a || mr.b === orec.b) continue;
                    const [o1, o2] = segAfter(orec);
                    if (segmentsProperlyCross(m1, m2, o1, o2)) return false;
                    if (segSegDist(m1, m2, o1, o2) < SEGMENT_CLEARANCE_PX) return false;
                }
                for (const [qk, q] of nodePos) {
                    if (subSet.has(qk) || qk === mr.a || qk === mr.b) continue;
                    if (pointSegDist(q.x, q.y, m1.x, m1.y, m2.x, m2.y) < SEGMENT_CLEARANCE_PX) return false;
                }
            }
            return true;
        };
        const applyMove = (subSet, dx, dy) => {
            for (const k of subSet) { const p = nodePos.get(k); nodePos.set(k, { x: p.x + dx, y: p.y + dy }); }
        };
        const headingErr = (rec) => {
            const a = nodePos.get(rec.a), b = nodePos.get(rec.b);
            if (!a || !b) return 0;
            return Math.abs(angularDiff(Math.atan2(b.y - a.y, b.x - a.x), rec.heading));
        };
        const tryRepair = (rec) => {
            const sa = subtreeOf(rec.a).length, sb = subtreeOf(rec.b).length;
            const order = sa <= sb ? [[rec.a, rec.b], [rec.b, rec.a]] : [[rec.b, rec.a], [rec.a, rec.b]];
            for (const [ep, other] of order) {
                const subSet = new Set(subtreeOf(ep));
                if (subSet.has(other)) continue;
                const from = nodePos.get(other);
                const heading = other === rec.a ? rec.heading : rec.heading + Math.PI;
                const target = snappedStepPoint(from, Math.cos(heading), Math.sin(heading), stepFor(rec));
                const cur = nodePos.get(ep);
                const dx = target.x - cur.x, dy = target.y - cur.y;
                if (!dx && !dy) return true;
                if (!moveClear(subSet, dx, dy)) continue;
                applyMove(subSet, dx, dy);
                return true;
            }
            for (const [ep, other] of order) {
                const subSet = new Set(subtreeOf(ep));
                if (subSet.has(other)) continue;
                const from = nodePos.get(other);
                const heading = other === rec.a ? rec.heading : rec.heading + Math.PI;
                const dirx = Math.cos(heading), diry = Math.sin(heading);
                let step = stepFor(rec);
                let cand = snappedStepPoint(from, dirx, diry, step);
                let guard = 0;
                while (guard++ < 32) {
                    const blocked = [...nodePos.entries()].some(([kk, q]) =>
                        kk !== other && kk !== ep && Math.hypot(cand.x - q.x, cand.y - q.y) < METRO_MIN_STEP_PX);
                    if (!blocked) break;
                    step += METRO_GRID_PX;
                    cand = snappedStepPoint(from, dirx, diry, step);
                }
                const cur = nodePos.get(ep);
                const dx = cand.x - cur.x, dy = cand.y - cur.y;
                if ((!dx && !dy) || !moveClear(subSet, dx, dy)) continue;
                applyMove(subSet, dx, dy);
                const oldParent = lockParent.get(ep);
                if (oldParent != null && lockChildren.has(oldParent)) {
                    lockChildren.set(oldParent, (lockChildren.get(oldParent) || []).filter((k) => k !== ep));
                }
                lockParent.set(ep, other);
                lockEdge.set(ep, rec);
                if (!lockChildren.has(other)) lockChildren.set(other, []);
                lockChildren.get(other).push(ep);
                return true;
            }
            return false;
        };
        for (let pass = 0; pass < 3; pass++) {
            const offenders = allEdges
                .filter((rec) => headingErr(rec) > Math.PI / 16)
                .sort((x, y) => (y.routes.size * y.km - x.routes.size * x.km) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
            if (!offenders.length) break;
            let fixed = 0;
            for (const rec of offenders) {
                if (headingErr(rec) <= Math.PI / 16) continue;
                if (tryRepair(rec)) fixed += 1;
            }
            if (!fixed) break;
        }
        // Loop closure by tree-path length adjustment. A closing edge joins two
        // points locked independently, so its drawn length is an accident of
        // the lock tree. Shortening or lengthening the tree segments between
        // its ends (each move carries the B-side component across that segment,
        // so no other tree segment changes length) puts the closing edge on
        // its assigned heading at its step length. A closed loop then keeps
        // the north/south and east/west order of the real map, on a single
        // route and in multi-route schemes alike.
        {
            const treePath = (src, dst) => {
                const up = (k) => {
                    const out = [];
                    let c = k;
                    while (c != null && out.length <= nodePos.size + 1) { out.push(c); c = lockParent.get(c); }
                    return out;
                };
                const ancA = up(src), ancB = up(dst);
                const inB = new Set(ancB);
                const lca = ancA.find((k) => inB.has(k));
                if (lca == null) return null;
                const down = [];
                for (const k of ancB) { if (k === lca) break; down.push(k); }
                return [...ancA.slice(0, ancA.indexOf(lca) + 1), ...down.reverse()];
            };
            const compOf = new Map();
            for (const comp of components) for (const k of comp) compOf.set(k, comp);
            const closers = allEdges
                .filter((rec) => !(lockParent.get(rec.a) === rec.b && lockEdge.get(rec.a) === rec)
                    && !(lockParent.get(rec.b) === rec.a && lockEdge.get(rec.b) === rec))
                .sort((x, y) => (y.routes.size * y.km - x.routes.size * x.km) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
            for (let pass = 0; pass < 3; pass++) {
                let changed = 0;
                for (const rec of closers) {
                    const path = treePath(rec.a, rec.b);
                    if (!path || path.length < 2) continue;
                    for (let i = 1; i < path.length; i++) {
                        const aPos = nodePos.get(rec.a), bPos = nodePos.get(rec.b);
                        if (!aPos || !bPos) break;
                        const target = snappedStepPoint(aPos, Math.cos(rec.heading), Math.sin(rec.heading), stepFor(rec));
                        const remX = (target.x - aPos.x) - (bPos.x - aPos.x);
                        const remY = (target.y - aPos.y) - (bPos.y - aPos.y);
                        if (!remX && !remY) break;
                        const u = path[i - 1], v = path[i];
                        const child = lockParent.get(v) === u ? v : (lockParent.get(u) === v ? u : null);
                        if (child == null) continue;
                        const parent = child === v ? u : v;
                        const edgeRec = lockEdge.get(child);
                        if (!edgeRec) continue;
                        const pHeading = parent === edgeRec.a ? edgeRec.heading : edgeRec.heading + Math.PI;
                        const dirAng = u === parent ? pHeading : pHeading + Math.PI;
                        const dirx = Math.round(Math.cos(dirAng)), diry = Math.round(Math.sin(dirAng));
                        let t = remX * dirx + remY * diry;
                        if (!t) continue;
                        const pu = nodePos.get(u), pv = nodePos.get(v);
                        if (!pu || !pv) continue;
                        const curLen = Math.abs(pv.x - pu.x) + Math.abs(pv.y - pu.y);
                        if (t < 0) t = Math.max(t, -(curLen - METRO_MIN_STEP_PX));
                        t = Math.sign(t) * Math.floor(Math.abs(t) / METRO_GRID_PX) * METRO_GRID_PX;
                        if (!t) continue;
                        const sub = new Set(subtreeOf(child));
                        const comp = compOf.get(child) || [...sub];
                        const rest = new Set(comp.filter((k) => !sub.has(k)));
                        const vSide = child === v ? sub : rest;
                        const uSide = child === v ? rest : sub;
                        const candidates = [
                            { set: vSide, dx: dirx * t, dy: diry * t },
                            { set: uSide, dx: -dirx * t, dy: -diry * t },
                        ].sort((x, y) => x.set.size - y.set.size);
                        for (const cand of candidates) {
                            if (!cand.set.size || !moveClear(cand.set, cand.dx, cand.dy)) continue;
                            applyMove(cand.set, cand.dx, cand.dy);
                            changed += 1;
                            break;
                        }
                    }
                }
                if (!changed) break;
            }
        }
        {
            const keys = [...nodePos.keys()];
            for (const a of keys) {
                for (const b of keys) {
                    if (a === b) continue;
                    const pa = nodePos.get(a), pb = nodePos.get(b);
                    if (!pa || !pb) continue;
                    if (Math.hypot(pa.x - pb.x, pa.y - pb.y) >= METRO_MIN_STEP_PX) continue;
                    const mover = (lockIndex.get(a) || 0) > (lockIndex.get(b) || 0) ? a : b;
                    const rec = lockEdge.get(mover);
                    if (!rec) continue;
                    const parentKey = lockParent.get(mover);
                    const heading = parentKey === rec.a ? rec.heading : rec.heading + Math.PI;
                    const dirx = Math.cos(heading), diry = Math.sin(heading);
                    const sub = subtreeOf(mover);
                    const subSet = new Set(sub);
                    const base = nodePos.get(mover);
                    for (let t = 1; t <= 24; t++) {
                        const off = snappedStepPoint({ x: 0, y: 0 }, dirx, diry, METRO_GRID_PX * t);
                        const cand = { x: base.x + off.x, y: base.y + off.y };
                        let clear = true;
                        for (const [kk, q] of nodePos.entries()) {
                            if (subSet.has(kk)) continue;
                            if (Math.hypot(cand.x - q.x, cand.y - q.y) < METRO_MIN_STEP_PX) { clear = false; break; }
                        }
                        if (!clear) continue;
                        for (const sk of sub) {
                            const sp = nodePos.get(sk);
                            nodePos.set(sk, { x: sp.x + off.x, y: sp.y + off.y });
                        }
                        break;
                    }
                }
            }
        }
        // Node-to-segment clearance: a node left within
        // SEGMENT_CLEARANCE_PX of a segment it does not touch is nudged
        // along its incoming heading, subtree included, under the same
        // spacing/crossing/clearance rules as the repair pass.
        {
            for (const nk of [...nodePos.keys()]) {
                const rec0 = lockEdge.get(nk);
                if (!rec0) continue;
                const parentKey = lockParent.get(nk);
                const heading = parentKey === rec0.a ? rec0.heading : rec0.heading + Math.PI;
                const dirx = Math.cos(heading), diry = Math.sin(heading);
                const subSet = new Set(subtreeOf(nk));
                for (const rec of allEdges) {
                    if (rec.a === nk || rec.b === nk || subSet.has(rec.a) || subSet.has(rec.b)) continue;
                    const pa = nodePos.get(rec.a), pb = nodePos.get(rec.b), pn = nodePos.get(nk);
                    if (!pa || !pb || !pn) continue;
                    if (pointSegDist(pn.x, pn.y, pa.x, pa.y, pb.x, pb.y) >= SEGMENT_CLEARANCE_PX) continue;
                    for (let t = 1; t <= 24; t++) {
                        const off = snappedStepPoint({ x: 0, y: 0 }, dirx, diry, METRO_GRID_PX * t);
                        const cand = { x: pn.x + off.x, y: pn.y + off.y };
                        if (pointSegDist(cand.x, cand.y, pa.x, pa.y, pb.x, pb.y) < SEGMENT_CLEARANCE_PX) continue;
                        if (!moveClear(subSet, off.x, off.y)) continue;
                        applyMove(subSet, off.x, off.y);
                        break;
                    }
                    break;
                }
            }
        }
        for (const { entry, seq, keys } of descriptors) {
            const pts = keys.map((k) => {
                if (!nodePos.has(k)) nodePos.set(k, { x: snap6(METRO_MIN_STEP_PX * nodePos.size), y: 0 });
                return { ...nodePos.get(k) };
            });
            const stops = keys.map((k) => repOf(k));
            branches.push({
                entry, seq, pts, stops, nodeKeys: keys,
                endKeys: new Set(seq.refs.filter((r) => r.isEndStop).map((r) => keyOfId(r.id))),
            });
        }
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const eat = (p) => { if (!p) return; minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); };
    for (const b of branches) b.pts.forEach(eat);
    if (hubMode) eat(hubRaw);
    if (!Number.isFinite(minX)) return emptySvg(o, title);
    const pad = 90, titleH = 64;
    const shiftX = pad - minX, shiftY = pad + titleH - minY;
    const move = (p) => ({ x: p.x + shiftX, y: p.y + shiftY });
    for (const b of branches) b.pts = b.pts.map(move);
    const hub = hubMode ? move(hubRaw) : null;

    const nodeRouteKeys = new Map();
    branches.forEach((b) => {
        b.stops.forEach((sid, i) => {
            const nk = hubMode ? `${b.entry.key}|${sid}|${i}` : (b.nodeKeys ? b.nodeKeys[i] : sid);
            if (!nodeRouteKeys.has(nk)) nodeRouteKeys.set(nk, new Set());
            nodeRouteKeys.get(nk).add(b.entry.key);
        });
    });
    let metroCorridors = hubMode ? null : (metroCorridorsPre || computeCorridors(
        branches.filter((b) => b.nodeKeys).map((b) => ({ routeKey: b.entry.key, nodeKeys: b.nodeKeys })),
        list.map((e) => e.key),
    ));
    if (metroCorridors) {
        // A segment two routes share is drawn once, striped, from node to node.
        // The corridor drawing rule stops at the nodes where the routes part,
        // which is where a metro scheme puts the fork.
        const sharedEdges = new Set();
        for (const [ek, set] of metroCorridors.edgeRoutes) if (set.size >= 2) sharedEdges.add(ek);
        metroCorridors = { ...metroCorridors, candy: sharedEdges };
    }
    const segments = [];
    let routesSvg = '';
    for (const b of branches) {
        const d = roundedPath(b.pts);
        if (d) routesSvg += `<path d="${d}" fill="none" stroke="${esc(b.entry.color || '#0d6efd')}" stroke-width="4.5" stroke-linejoin="round" stroke-linecap="round"/>`;
        for (let i = 1; i < b.pts.length; i++) {
            const p0 = b.pts[i - 1], p1 = b.pts[i];
            const ek = !hubMode && b.nodeKeys && b.nodeKeys[i - 1] !== b.nodeKeys[i]
                ? corridorEdgeKey(String(b.nodeKeys[i - 1]), String(b.nodeKeys[i])) : null;
            if (ek && metroCorridors.candy.has(ek)) continue;
            segments.push({ routeKey: b.entry.key, x1: p0.x, y1: p0.y, x2: p1.x, y2: p1.y });
        }
    }
    if (metroCorridors) {
        const colorOf = (rk) => (list.find((e) => e.key === rk) || {}).color || '#0d6efd';
        const seenRuns = new Set();
        const runsWithPts = [];
        for (const b of branches) {
            if (!b.nodeKeys) continue;
            for (const run of candyRunsForSeq({ routeKey: b.entry.key, nodeKeys: b.nodeKeys }, metroCorridors)) {
                const runKeys = b.nodeKeys.slice(run.from, run.to + 1);
                const dk = `${run.sig}|${runKeys.join('|')}`;
                if (seenRuns.has(dk)) continue;
                seenRuns.add(dk);
                runsWithPts.push({ routes: run.routes, pts: b.pts.slice(run.from, run.to + 1) });
            }
        }
        routesSvg += candySvgForRuns(runsWithPts, colorOf, 7, 14);
    }
    // Direction-only ("one-way") stops: served once in the branch sequence, so
    // the route passes them in a single direction. AND-ed across branches.
    const owMap = new Map();
    const angMap = new Map();
    for (const b of branches) {
        const keys = b.stops;
        const counts = new Map();
        for (const k of keys) counts.set(k, (counts.get(k) || 0) + 1);
        keys.forEach((sid, i) => {
            const nk = hubMode ? `${b.entry.key}|${sid}|${i}` : b.nodeKeys[i];
            const ow = counts.get(sid) === 1;
            owMap.set(nk, (owMap.has(nk) ? owMap.get(nk) : true) && ow);
            const t = travelAngleFrom(b.pts, i);
            const cur = angMap.get(nk);
            if (!cur || (t.forward && !cur.forward)) angMap.set(nk, t);
        });
    }
    const metroSharedCount = new Map();
    if (metroCorridors) {
        for (const [ek, set] of metroCorridors.edgeRoutes) {
            if (set.size < 2) continue;
            for (const nd of ek.split('\u0000')) {
                metroSharedCount.set(String(nd), (metroSharedCount.get(String(nd)) || 0) + 1);
            }
        }
    }
    const nodes = [];
    const seenNode = new Set();
    for (const b of branches) {
        b.stops.forEach((sid, i) => {
            const nk = hubMode ? `${b.entry.key}|${sid}|${i}` : b.nodeKeys[i];
            const p = b.pts[i];
            if (!p || seenNode.has(nk)) return;
            seenNode.add(nk);
            const ref = b.seq.refs[i];
            const isEndNode = hubMode ? !!(ref && ref.isEndStop) : !!(b.endKeys && b.endKeys.has(nk));
            let label = displayName(ctx, sid);
            if (!hubMode && b.nodeKeys && mergedLabel(b.nodeKeys[i], ctx)) label = mergedLabel(b.nodeKeys[i], ctx);
            // Set bundleSpan=7 at shared corridor stops (white capsules); pills
            // only at terminals/forks (gated below). Label tilt hints: the
            // incident segment bearing drives +/-45 degree fallback for
            // colliding horizontal labels (placeLabels gate).
            const sharedCount = metroSharedCount.get(String(nk)) || 0;
            // White capsules only at interior stops of a shared run (2+ shared
            // edges). Corridor endpoints (1 shared edge), forks and terminals
            // keep route pills; end stops use addEndPills instead.
            const isShared = !hubMode && sharedCount >= 2;
            const segPt = b.pts[i + 1] || b.pts[i - 1] || p;
            const segAngDeg = Math.atan2(segPt.y - p.y, segPt.x - p.x) * 180 / Math.PI;
            const isHorizSeg = Math.abs(segAngDeg % 180) < 1 || Math.abs(Math.abs(segAngDeg % 180) - 180) < 1;
            nodes.push({
                key: nk, stopId: sid, stopIds: [sid], label,
                x: p.x, y: p.y, radius: isEndNode ? 6.5 : 5.5,
                isEnd: isEndNode,
                oneWay: !!owMap.get(nk),
                travelAngle: (angMap.get(nk) || {}).angle || 0,
                routeKeys: [...(nodeRouteKeys.get(nk) || [])],
                isHub: hubMode && i === 0 && sid === o.hubStopId,
                slice: b.seq.slice || null,
                bundleSpan: isShared ? 7 : 0,
                isSharedStop: Boolean(isShared),
                bundleAngleDeg: isShared && b.pts[i - 1] && b.pts[i + 1]
                    ? Math.atan2(b.pts[i + 1].y - b.pts[i - 1].y, b.pts[i + 1].x - b.pts[i - 1].x) * 180 / Math.PI
                    : 0,
                metroLabelAngle: segAngDeg,
                metroLabelHint: isHorizSeg ? (segPt.y < p.y ? 'above' : 'below') : null,
            });
        });
    }
    function mergedLabel(key, c) {
        const ids = String(key).includes('|') ? String(key).slice(6).split('|') : [key];
        const names = ids.map((id) => String(displayName(c, id)).replace(/\([^)]*\)/g, '').trim()).filter(Boolean)
            .sort((a, b2) => a.length - b2.length);
        return names[0] || displayName(c, ids[0]);
    }
    markEndRoutes(nodes, list);
    let marks = '';
    if (o.showMarks.interchange && !hubMode) {
        for (const n of nodes) {
            if (n.routeKeys.length < 2) continue;
            if (((metroSharedCount.get(String(n.key)) || 0) === 0) && !n.isEnd) {
                // Interchange ring only when the shared node has no shared segment.
                marks += `<circle cx="${num(n.x)}" cy="${num(n.y)}" r="${num((n.radius || 5.5) + 5)}" fill="none" stroke="#212529" stroke-width="1.4"/>`;
            }
            // Pills only at corridor endpoints / forks / terminals: interior
            // shared stops (2+ shared edges) already carry the white capsule.
            if (!n.isSharedStop && !n.isEnd) marks += routePillsSvg(n, n.routeKeys, list, 14, 9.5);
        }
    }
    let placements;
    if (!hubMode) {
        const labelSegments = [];
        const segSeen = new Set();
        const pushSeg = (x1, y1, x2, y2, k1, k2) => {
            const a = `${Math.round(x1 * 10)},${Math.round(y1 * 10)}`;
            const b = `${Math.round(x2 * 10)},${Math.round(y2 * 10)}`;
            const gk = a < b ? `${a}|${b}` : `${b}|${a}`;
            if (segSeen.has(gk)) return;
            segSeen.add(gk);
            labelSegments.push({ x1, y1, x2, y2, k1: k1 != null ? String(k1) : null, k2: k2 != null ? String(k2) : null });
        };
        for (const b of branches) {
            if (!b.nodeKeys) continue;
            for (let i = 1; i < b.pts.length; i++) {
                pushSeg(b.pts[i - 1].x, b.pts[i - 1].y, b.pts[i].x, b.pts[i].y, b.nodeKeys[i - 1], b.nodeKeys[i]);
            }
            if (metroCorridors) {
                for (const run of candyRunsForSeq({ routeKey: b.entry.key, nodeKeys: b.nodeKeys }, metroCorridors)) {
                    const runKeys = b.nodeKeys.slice(run.from, run.to + 1);
                    const pts = b.pts.slice(run.from, run.to + 1);
                    for (let i = 1; i < pts.length; i++) {
                        pushSeg(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, runKeys[i - 1], runKeys[i]);
                    }
                }
            }
        }
        const labelObstacles = [];
        if (o.showMarks.interchange) {
            for (const n of nodes) {
                if (n.isEnd || n.isSharedStop || (n.routeKeys || []).length < 2) continue;
                const pillEntries = (n.routeKeys || []).map((rk) => list.find((x) => x.key === rk)).filter(Boolean);
                if (!pillEntries.length) continue;
                const widths = pillEntries.map((e) => pillWidth(e.name || e.key, 14));
                const total = widths.reduce((sum, w) => sum + w, 0) + 3 * (widths.length - 1);
                labelObstacles.push({ key: String(n.key), x1: n.x - total / 2, y1: n.y + 14, x2: n.x + total / 2, y2: n.y + 28 });
            }
        }
        placements = placeLabels(nodes, { ...o, labelLayout: true, labelSegments, labelObstacles, metroLabels: true });
    } else {
        placements = placeLabels(nodes, { ...o, metroLabels: true });
    }
    addEndPills(placements, nodes, list, o);
    let labelsSvg = labelTexts(placements, o);
    if (hubMode) {
        for (const b of branches) {
            const sl = b.seq.slice;
            const last = nodes.find((n) => n.key === `${b.entry.key}|${b.stops[b.stops.length - 1]}|${b.stops.length - 1}`);
            if (sl && sl.clipped && last) {
                labelsSvg += `<text class="clipped-dest" x="${num(last.x)}" y="${num(last.y + o.fontSize + 16)}" text-anchor="middle" ${fontAttrs(o)} fill="#495057">→ ${esc(sl.destinationName)}</text>`;
            }
        }
    }
    const plotRight = maxX + shiftX + pad;
    const plotBottom = maxY + shiftY + pad;
    const legProbe = legendSvg(legend, o, 0, Math.max(700, plotRight));
    const titleY = 24 + (o.fontSize || 13);
    const titleAscent = (o.fontSize || 13);
    const W = Math.round(plotRight);
    const H = Math.round(plotBottom + legProbe.height + 20 + titleY + titleAscent);
    const leg = legendSvg(legend, o, plotBottom + 12, W);
    const stopsSvg = nodes.map((n) => {
        const extra = n.isHub ? `<circle cx="${num(n.x)}" cy="${num(n.y)}" r="${num((n.radius || 6) + 9)}" fill="none" stroke="#e03131" stroke-width="3"/>` : '';
        return stopGroup({ ...n, radius: n.isHub ? 8 : n.radius }, o, extra);
    }).join('');
    const svg = `${svgOpen(W, H, o)}<g id="background"><rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>${backgroundImageTag(o.backgroundImage)}</g>${titleTag(o, title, W)}<g id="routes">${routesSvg}</g><g id="stops">${stopsSvg}</g><g id="marks">${marks}</g><g id="labels">${labelsSvg}</g>${leg.svg}</svg>`;
    return {
        svg, nodes, bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
        legend, segments, hub: hub || null, hubRaw: hubMode ? { x: 0, y: 0 } : null, placements,
        candyEdges: metroCorridors ? [...metroCorridors.candy] : [],
    };
}



