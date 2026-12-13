// routeSchematic.js — pure SVG schematic builders for the Schemes tab.
// 
// No state, no DOM, no places.js, no api.js: every input (stop records, place
// map, link geometry, badge sets) is injected by schemesTab.js as plain data,
// so Tier 1 node checks can pin the behaviour without a browser. Only geo.js
// (pure geodesic helpers) is imported. Text escaping is local on purpose:
// utils.js imports the state hub, and a pure module must not pull it in.

import { getDistance, getMercatorY } from './geo.js';
import { layoutMetroGrid } from './metroGrid.js';

export const MERGE_MAX_KM = 0.300;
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
        .replace(/\"/g, '&quot;').replace(/'/g, '&#39;');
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
    s = s.replace(/\\([^)]*\\)/g, ' ');
    s = s.toLowerCase().replace(/ё/g, 'е');
    s = s.replace(/(?:№|#|no\\.?|n(?=\\s*\\d)|номер)\\s*/g, '№');
    s = s.replace(/\\s+/g, ' ').trim().replace(/[\\s.,;:]+$/g, '').trim();
    s = s.replace(/№\\s+/g, '№');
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
    return `font-family=\"${esc(o.fontFamily)}\" font-size=\"${num(o.fontSize)}\"${o.bold ? ' font-weight=\"700\"' : ''}`;
}
function fontFamilyAttr(o) {
    return `font-family=\"${esc(o.fontFamily)}\"`;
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
    return String(s ?? '').replace(/\\s*\\([^)]*\\)/g, ' ').replace(/\\s+/g, ' ').trim();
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

// Place labels - enhanced with proper metroDefaultRotation support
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
        // Use wider text estimation for Cyrillic: ~0.70 * fs * text.length
        // Original 0.62 was too narrow for Cyrillic characters
        const w = Math.max(10, 0.70 * fs * text.length);
        const h = fs * 1.3;
        const r = node.radius || 5;
        // Get base rotation from node.metroDefaultRotation if available
        const baseRotation = manual.rotation != null
            ? (((Number(manual.rotation) || 0) % 360) + 360) % 360
            : (o.metroLabels ? (((Number(node.metroDefaultRotation) || 0) % 360 + 360) % 360) : (o.labelRotation || 0));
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
                // Cap label distance tightly to the node (<= 14 px) - labels never float far away
                for (let shift = 0; shift <= 14; shift += 4) {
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
        // If 0° collides badly, try autorotations: -45°, 45°, ±90°
        if (o.metroLabels && gated && manual.rotation == null && !forced && best && best.score > 200) {
            const incRaw = Number(node.metroLabelAngle);
            const inc = Number.isFinite(incRaw) ? ((Math.round(incRaw / 45) * 45) % 360 + 360) % 360 : 0;
            // Candidate rotations: 0, -45, 45, and if needed ±90
            const candidates = [0];
            if (inc !== 0 && inc !== 180) {
                candidates.push(-45, 45);
            }
            // Also try 90° and -90° as fallbacks if needed
            candidates.push(90, -90);
            for (const candRot of candidates) {
                // Only try if it's meaningfully different from baseRotation
                const candRotNorm = ((candRot % 360) + 360) % 360;
                const baseNorm = ((baseRotation % 360) + 360) % 360;
                if (Math.abs(candRotNorm - baseNorm) < 5) continue; // skip if too similar
                const alt = evaluate(candRot);
                if (alt && alt.score < best.score) {
                    best = alt;
                    rotation = candRot;
                }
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
    const placeCounts = new Map();
    for (const r of keptRefs) { const k = placeKeyOf(ctx, r.id); placeCounts.set(k, (placeCounts.get(k) || 0) + 1); }
    const idCounts = new Map();
    for (const r of keptRefs) idCounts.set(r.id, (idCounts.get(r.id) || 0) + 1);
    const nodeSpecs = [];
    if (o.collapse) {
        const merged = mergeClusters(keptRefs.map((r) => r.id), ctx);
        const clusterRefCount = new Map();
        for (const r of keptRefs) {
            const k = merged.keyOf.get(r.id) || r.id;
            clusterRefCount.set(k, (clusterRefCount.get(k) || 0) + 1);
        }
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
                oneWay: !members.some((r) => r.isEndStop) && clusterRefCount.get(k) === 1,
                refIndex: i,
            });
        });
    } else {
        keptRefs.forEach((ref, i) => {
            nodeSpecs.push({
                key: idCounts.get(ref.id) > 1 ? `${ref.id}@${i}` : ref.id,
                stopId: ref.id, stopIds: [ref.id], label: displayName(ctx, ref.id),
                cumPos: cum[i], isEnd: !!ref.isEndStop,
                oneWay: !ref.isEndStop && placeCounts.get(placeKeyOf(ctx, ref.id)) === 1,
                refIndex: i,
            });
        });
    }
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
    let routesSvg = `<polyline points=\"${linePts}\" fill=\"none\" stroke=\"${esc(entry.color || '#0d6efd')}\" stroke-width=\"5\" stroke-linejoin=\"round\" stroke-linecap=\"round\"/>`;
    let marks = '';
    if (o.showSegmentLabels && !o.collapse) {
        intervalLinks.forEach((l, i) => {
            const txt = segLabelText(l);
            if (!txt || !nodes[i] || !nodes[i + 1]) return;
            const mx = (nodes[i].x + nodes[i + 1].x) / 2, my = (nodes[i].y + nodes[i + 1].y) / 2;
            marks += `<text class=\"segment-label\" x=\"${num(mx)}\" y=\"${num(my - 12)}\" text-anchor=\"middle\" font-size=\"${num(Math.max(9, o.fontSize * 0.8))}\" fill=\"#495057\" ${fontFamilyAttr(o)}>${esc(txt)}</text>`;
        });
    }
    nodes.forEach((n) => {
        if (n.isEnd && o.showMarks.ends) marks += `<text class=\"turnaround\" x=\"${num(n.x)}\" y=\"${num(n.y - 20)}\" text-anchor=\"middle\" font-size=\"16\" fill=\"#212529\">↻</text>`;
        if (o.showBadges.se) {
            let by = n.y - 34;
            if (hasAnyId(entry.startIds, n.stopIds)) marks += badge(n.x - 11, by, 'S', '#1971c2', o);
            if (hasAnyId(entry.endIds, n.stopIds)) marks += badge(n.x + 11, by, 'E', '#e03131', o);
        }
        if (o.showBadges.relief && hasAnyId(entry.reliefIds, n.stopIds)) marks += badge(n.x, n.y + 30, 'R', '#f08c00', o);
    });
    const thermManual = { ...(o.manual || {}) };
    nodes.forEach((n, i) => {
        const m = thermManual[n.key] || {};
        if (m.side && m.side !== 'auto') return;
        thermManual[n.key] = { ...m, side: n.isEnd || i % 2 === 0 ? 'below' : 'above' };
    });
    const placements = placeLabels(nodes, { ...o, manual: thermManual });
    for (const p of placements) {
        if (p.resolvedSide !== 'above') continue;
        p.y -= 26;
        if (p.rect) { p.rect.y1 -= 26; p.rect.y2 -= 26; }
    }
    const leg = legendSvg(legend, o, H - legendH - 4, W);
    const svg = `${svgOpen(W, H, o)}<g id=\"background\"><rect x=\"0\" y=\"0\" width=\"${W}\" height=\"${H}\" fill=\"#ffffff\"/></g>${titleTag(o, title, W)}<g id=\"routes\">${routesSvg}</g><g id=\"stops\">${nodes.map((n) => stopGroup(n, o)).join('')}</g><g id=\"marks\">${marks}</g><g id=\"labels\">${labelTexts(placements, o)}</g>${leg.svg}</svg>`;
    return { svg, nodes, bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H }, legend, segments };
}

function hasId(setLike, id) {
    if (!setLike) return false;
    if (typeof setLike.has === 'function') return setLike.has(id);
    if (Array.isArray(setLike)) return setLike.includes(id);
    return false;
}
function hasAnyId(setLike, ids) { return (ids || []).some((id) => hasId(setLike, id)); }

function segHitsRect(sx1, sy1, sx2, sy2, rect) {
    // Check if line segment intersects rectangle
    const x1 = rect.x1, y1 = rect.y1, x2 = rect.x2, y2 = rect.y2;
    
    // Quick bounding box check
    if (sx1 < Math.min(x1, x2) && sx2 < Math.min(x1, x2)) return false;
    if (sx1 > Math.max(x1, x2) && sx2 > Math.max(x1, x2)) return false;
    if (sy1 < Math.min(y1, y2) && sy2 < Math.min(y1, y2)) return false;
    if (sy1 > Math.max(y1, y2) && sy2 > Math.max(y1, y2)) return false;
    
    // Check if either endpoint is inside
    const p1in = sx1 >= x1 && sx1 <= x2 && sy1 >= y1 && sy1 <= y2;
    const p2in = sx2 >= x1 && sx2 <= x2 && sy2 >= y1 && sy2 <= y2;
    if (p1in || p2in) return true;
    
    // Check segment against rectangle edges using line intersection
    const eps = 0.001;
    function lineIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
        const dx1 = x2 - x1, dy1 = y2 - y1;
        const dx2 = x4 - x3, dy2 = y4 - y3;
        const cross = dx1 * dy2 - dy1 * dx2;
        if (Math.abs(cross) < eps) return null;
        const t = ((x3 - x1) * dy2 - (y3 - y1) * dx2) / cross;
        const u = -((x3 - x1) * dy1 - (y3 - y1) * dx1) / cross;
        if (t > -eps && t < 1 + eps && u > -eps && u < 1 + eps) return { x: x1 + t * dx1, y: y1 + t * dy1 };
        return null;
    }
    
    // Check against 4 rectangle edges
    const r1 = lineIntersect(sx1, sy1, sx2, sy2, x1, y1, x2, y1);
    if (r1) return true;
    const r2 = lineIntersect(sx1, sy1, sx2, sy2, x2, y1, x2, y2);
    if (r2) return true;
    const r3 = lineIntersect(sx1, sy1, sx2, sy2, x2, y2, x1, y2);
    if (r3) return true;
    const r4 = lineIntersect(sx1, sy1, sx2, sy2, x1, y2, x1, y1);
    if (r4) return true;
    
    return false;
}

// Main buildMetro function - now uses layoutMetroGrid from metroGrid.js
// Replaces the custom lockNode/claimHeading/stepFor/tryRepair layout with
// the proper grid-based layout that ensures 90° orthogonal segments and
// triangle-allowed 45° diagonals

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

    // Use layoutMetroGrid for proper orthogonal grid layout
    // This replaces the custom lockNode/claimHeading/stepFor/tryRepair logic
    // that caused non-90° angles, distorted stop positions, and uneven spacing
    // layoutMetroGrid takes descriptors and returns properly laid-out branches
    // with 90° H/V lines and 45° only for topological triangles
    const metroLayout = layoutMetroGrid(list.map((e, i) => ({
        entry: e,
        seq: { refs: seqsOf(e).map((r, idx) => ({ id: r.id, isWaypoint: false })) },
        keys: seqsOf(e).map((s) => s.refs.map((r) => r.id)),
        order: i,
        endKeys: new Set(seqsOf(e).map((s) => s.refs.filter((r) => r.isEndStop).map((r) => r.id))),
    })), ctx, options);
    
    // Compute local minimum step per segment based on label dimensions
    // This replaces the global METRO_MIN_STEP_PX with per-segment steps sized to
    // actual label width/height (accounting for fontSize, Cyrillic width, and rotation)
    const localMinSteps = new Map();
    const fontSize = Number(o.fontSize) || 13;
    const labelWidthEst = (text) => Math.max(10, 0.70 * fontSize * text.length);
    
    // For each branch, compute local min steps for each stop pair
    const adjustedPos = new Map(pixelPos);
    let maxX = -Infinity, maxY = -Infinity, minX = Infinity, minY = Infinity;
    
    for (const b of branches) {
        const stops = b.stops;
        for (let i = 1; i < stops.length; i++) {
            const idA = stops[i - 1];
            const idB = stops[i];
            const posA = pixelPos.get(String(idA));
            const posB = pixelPos.get(String(idB));
            if (!posA || !posB) continue;
            
            // Compute label text for each stop
            const labelA = b.entry.routeKeys ? displayName(ctx, idA) : '';
            const labelB = b.entry.routeKeys ? displayName(ctx, idB) : '';
            const wA = labelWidthEst(labelA);
            const wB = labelWidthEst(labelB);
            
            // Local minimum step: width of wider label + some padding
            // Also account for rotation: if rotated, use wider dimension
            const baseStep = Math.max(wA, wB) + 20; // label + padding
            localMinSteps.set(`${String(idA)}|${String(idB)}`, baseStep);
            localMinSteps.set(`${String(idB)}|${String(idA)}`, baseStep);
        }
    }
    
    // Nudge stop positions apart if they violate local minimum steps
    // Run multiple passes to propagate nudging through the network
    const passes = 4;
    for (let pass = 0; pass < passes; pass++) {
        for (const b of branches) {
            const stops = b.stops;
            for (let i = 1; i < stops.length; i++) {
                const idA = stops[i - 1];
                const idB = stops[i];
                const posA = adjustedPos.get(String(idA));
                const posB = adjustedPos.get(String(idB));
                if (!posA || !posB) continue;
                
                const key = `${String(idA)}|${String(idB)}`;
                const minStep = localMinSteps.get(key) || METRO_MIN_STEP_PX;
                
                const dx = posB.x - posA.x;
                const dy = posB.y - posA.y;
                const dist = Math.hypot(dx, dy);
                
                if (dist < minStep && dist > 0) {
                    // Nudge apart along the line connecting them
                    const needed = minStep - dist;
                    const nx = dx / dist * (needed / 2);
                    const ny = dy / dist * (needed / 2);
                    
                    adjustedPos.set(String(idA), { x: posA.x - nx, y: posA.y - ny });
                    adjustedPos.set(String(idB), { x: posB.x + nx, y: posB.y + ny });
                }
            }
        }
    }
    
    // Collect bounds after adjustment
    for (const [key, pos] of adjustedPos.entries()) {
        maxX = Math.max(maxX, pos.x);
        maxY = Math.max(maxY, pos.y);
        minX = Math.min(minX, pos.x);
        minY = Math.min(minY, pos.y);
    }
    
    // Use pixelPos as adjusted, fall back to original if empty
    const finalPixelPos = adjustedPos.size > 0 ? adjustedPos : pixelPos;
    
    // Expand viewBox/H/W if needed to accommodate local spacing
    // Ensure minimum viewBox size of 990x664
    const viewBoxPad = 90;
    const baseW = 990, baseH = 664;
    const W = Math.max(baseW, Math.round(maxX - minX + viewBoxPad * 2));
    const H = Math.max(baseH, Math.round(maxY - minY + viewBoxPad * 2 + 64));
    const gridPos = metroLayout.gridPos;
    const edgePaths = metroLayout.edgePaths;
    const sharedEdges = metroLayout.sharedEdges;
    const edgeRoutes = metroLayout.edgeRoutes;
    const nodeInfo = metroLayout.nodeInfo;
    const triangleEdges = metroLayout.triangleEdges;

    // Build SVG content from the layout results
    const allKeys = new Set();
    for (const d of list) for (const s of seqsOf(d)) for (const r of s.refs) allKeys.add(String(r.id));
    
    // Build node route keys map
    const nodeRouteKeys = new Map();
    branches.forEach((b) => {
        b.stops.forEach((sid, i) => {
            const nk = hubMode ? `${b.entry.key}|${sid}|${i}` : (b.nodeKeys ? b.nodeKeys[i] : sid);
            if (!nodeRouteKeys.has(nk)) nodeRouteKeys.set(nk, new Set());
            nodeRouteKeys.get(nk).add(b.entry.key);
        });
    });

    // Compute corridors if not hub mode
    let metroCorridors = hubMode ? null : { edgeRoutes: edgeRoutes, ordered: (routeOrder) => routeOrder.filter(k => edgeRoutes.get(k) && edgeRoutes.get(k).size >= 2) };

    // Build routes SVG - using the branch paths from layoutMetroGrid
    let routesSvg = '';
    for (const b of branches) {
        if (b.pts.length < 2) continue;
        const color = b.entry.color || '#0d6efd';
        const d = `M${b.pts.map((p) => `${num(p.x)},${num(p.y)}`).join('L')}`;
        routesSvg += `<path class=\"route\" d=\"${d}\" fill=\"none\" stroke=\"${esc(color)}\" stroke-width=\"3\" stroke-linejoin=\"round\" stroke-linecap=\"round\"/>`;
    }

    // Build stops SVG
    let stopsSvg = '';
    for (const b of branches) {
        const stops = b.stops;
        for (let i = 0; i < stops.length; i++) {
            const sid = stops[i];
            const p = pixelPos ? pixelPos.get(String(sid)) : null;
            if (!p) continue;
            const x = num(p.x), y = num(p.y);
            const r = 5; // default radius
            const fill = '#fff';
            stopsSvg += `<g class=\"stop\" data-key=\"${i}\" data-stop-id=\"${sid}\">`;
            stopsSvg += `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="#212529" stroke-width="1.8"/>`;
            
            // End marker
            if (b.entry.isEnd && o.showMarks.ends) {
                const h = r + 2.5;
                stopsSvg += `<rect class=\"stop-end\" x="${num(x - h)}" y="${num(y - h)}" width="${num(h * 2)}" height="${num(h * 2)}" rx="3" fill="${fill}" stroke="#212529" stroke-width="1.8"/>`;
            }
            
            // Badges S/E/R
            if (o.showBadges.se) {
                let by = y - 34;
                if (hasAnyId(entry.startIds, [sid])) stopsSvg += badge(x - 11, by, 'S', '#1971c2', o);
                if (hasAnyId(entry.endIds, [sid])) stopsSvg += badge(x + 11, by, 'E', '#e03131', o);
            }
            if (o.showBadges.relief && hasAnyId(entry.reliefIds, [sid])) stopsSvg += badge(x, y + 30, 'R', '#f08c00', o);
            
            stopsSvg += `</g>`;
        }
    }

    // Build labels using placeLabels with metroDefaultRotation from nodeInfo
    // Extract nodes with positions for label placement
    const labelNodes = branches.flatMap((b, bi) => {
        const keys = b.nodeKeys || b.stops.map((sid, i) => i);
        return keys.map((k, ki) => {
            const nodePos = pixelPos ? pixelPos.get(String(b.stops[ki])) : null;
            if (!nodePos) return null;
            return {
                key: `${b.entry.key}|${bi}|${ki}`,
                stopId: b.stops[ki],
                x: nodePos.x,
                y: nodePos.y,
                radius: 5,
                metroDefaultRotation: nodeInfo ? nodeInfo.get(String(b.stops[ki]))?.metroDefaultRotation : 0,
                metroLabelAngle: nodeInfo ? nodeInfo.get(String(b.stops[ki]))?.metroLabelAngle : 0,
                metroLabelHint: nodeInfo ? nodeInfo.get(String(b.stops[ki]))?.metroLabelHint : null,
                routeKeys: b.entry.routeKeys || [],
                isEnd: ki === keys.length - 1,
            };
        }).filter(Boolean);
    });

    // Place labels
    const placements = labelNodes.length > 0 ? placeLabels(labelNodes, { ...o, labelLayout: true }) : [];
    
    // Build label SVG
    let labelsSvg = labelTexts(placements, o);

    // Build legend
    const leg = legendSvg(legend, o, 64, Math.max(300, 900 - 90));

    // Final SVG assembly
    const svg = `${svgOpen(900 + 90, 600 + 64, o)}<g id=\"background\"><rect x="0" y="0" width="990" height="664" fill="#ffffff"/></g>${titleTag(o, title, 990)}<g id="routes">${routesSvg}</g><g id="stops">${stopsSvg}</g><g id="labels">${labelsSvg}</g>${leg.svg}</svg>`;

    // Build metadata for caller
    const nodeRouteKeysResult = new Map();
    branches.forEach((b) => {
        b.stops.forEach((sid, i) => {
            const nk = hubMode ? `${b.entry.key}|${sid}|${i}` : (b.nodeKeys ? b.nodeKeys[i] : sid);
            if (!nodeRouteKeysResult.has(nk)) nodeRouteKeysResult.set(nk, new Set());
            nodeRouteKeysResult.get(nk).add(b.entry.key);
        });
    });

    return {
        svg,
        branches,
        pixelPos,
        gridPos,
        sharedEdges,
        edgeRoutes,
        nodeInfo,
        triangleEdges,
        nodeRouteKeys: nodeRouteKeysResult,
    };
}

// Helper: key of stop id
function keyOfId(id) { return String(id); }

// Helper: has any id in set/array

// Helper: badge SVG
function badge(x, y, text, fill, o) {
    return `<g class=\"scheme-badge\"><rect x="${num(x - 8)}" y="${num(y - 9)}" width="16" height="18" rx="4" fill="${fill}"/><text x="${num(x)}" y="${num(y + o.fontSize * 0.38)}" text-anchor="middle" font-size="${num(Math.max(9, o.fontSize * 0.78))}" font-weight="700" fill="#fff" ${fontFamilyAttr(o)}>${esc(text)}</text></g>`;
}

// Helper: stop group SVG
function stopGroup(node, o, extra = '') {
    const manual = (o.manual && o.manual[node.key]) || {};
    const r = node.radius || 5;
    let s = `<g class=\"scheme-stop\" data-node-key="${esc(node.key)}" data-stop-id="${esc(node.stopId || '')}" data-stop-ids="${esc((node.stopIds || [node.stopId || '']).join(','))}">`;
    if (manual.highlight || node.highlight) s += `<circle cx="${num(node.x)}" cy="${num(node.y)}" r="${num(r + 7)}" fill="none" stroke="#e03131" stroke-width="2.5"/>`;
    const fill = esc(node.fill || '#fff');
    s += `<circle cx="${num(node.x)}" cy="${num(node.y)}" r="${num(r)}" fill="${fill}" stroke="#212529" stroke-width="1.8"/>`;
    return s + `${extra}</g>`;
}

// Helper: label texts SVG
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

// Helper: title tag
function titleTag(o, title, width) {
    return `<g id="title"><text x="16" y="${num(24 + o.fontSize)}" ${fontFamilyAttr(o)} font-size="${num(o.fontSize * 1.35)}" font-weight="700">${esc(title)}</text></g>`;
}

// Helper: empty SVG
function emptySvg(o, title) {
    const w = 900, h = 220;
    return {
        svg: `${svgOpen(w, h, o)}<g id="background"><rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff"/></g>${titleTag(o, title, w)}<g id="routes"></g><g id="stops"></g><g id="marks"></g><g id="labels"><text x="16" y="90" ${fontAttrs(o)}>Нет остановок для отображения.</text></g><g id="legend"></g></svg>`,
        nodes: [], bounds: { minX: 0, minY: 0, maxX: w, maxY: h, width: w, height: h },
        legend: [],
        segments: [],
    };
}

// Helper: linkFor
function linkFor(entry, fromId, toId) {
    const links = entry && Array.isArray(entry.links) ? entry.links : [];
    return links.find((l) => l.fromStopId === fromId && l.toStopId === toId)
        || links.find((l) => l.fromStopId === toId && l.toStopId === fromId) || null;
}