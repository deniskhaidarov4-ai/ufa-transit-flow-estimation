// routeSchematic.js — pure SVG schematic builders for the Schemes tab.
//
// No state, no DOM, no places.js, no api.js: every input (stop records, place
// map, link geometry, badge sets) is injected by schemesTab.js as plain data,
// so Tier 1 node checks can pin the behaviour without a browser. Only geo.js
// (pure geodesic helpers) is imported. Text escaping is local on purpose:
// utils.js imports the state hub, and a pure module must not pull it in.

import { getDistance, getMercatorY } from './geo.js';

export const MERGE_MAX_KM = 0.300;
export const BUNDLE_OFFSET_PX = 7;
export const METRO_MIN_STEP_PX = 36;
export const METRO_GRID_PX = 6;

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
    s = s.toLowerCase().replace(/ё/g, 'е');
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
    for (let k = i + 1; k < refs.length; k++) {
        const ref = refs[k];
        if (!ref || !ref.id) continue;
        if (ref.isEndStop === true) { end = k; endReason = 'endStop'; break; }
        if (samePlacePair(ref.id, focalId, ctx)) { end = k; endReason = 'returnPlace'; break; }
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

export function mergeClusters(stopIds, ctx) {
    const ids = [...new Set((stopIds || []).filter(Boolean))];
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
        const names = mem.map((id) => String(displayName(ctx, id)).replace(/\([^)]*\)/g, '').trim()).filter(Boolean);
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
export function placeLabels(nodes, options) {
    const o = options && options.fontSize ? options : baseOptions(options || {});
    const fs = o.fontSize;
    const placed = [];
    const points = (nodes || []).map((n) => ({ x: n.x, y: n.y }));
    const out = [];
    for (const node of nodes || []) {
        const manual = (o.manual && o.manual[node.key]) || {};
        const label = o.stripParen ? stripParenText(node.label || '') : (node.label || '');
        const tag = manual.tag ? ` · ${manual.tag}` : '';
        const text = `${label}${tag}`;
        const w = Math.max(10, 0.62 * fs * text.length);
        const h = fs * 1.3;
        const r = node.radius || 5;
        const sides = manual.side && manual.side !== 'auto'
            ? [manual.side, 'right', 'left', 'above', 'below']
            : ['right', 'left', 'above', 'below'];
        let best = null;
        for (const side of [...new Set(sides)]) {
            let tx, ty, anchor, rect;
            if (side === 'right') { tx = node.x + r + 4; ty = node.y + fs * 0.35; anchor = 'start'; rect = { x1: tx, y1: node.y - h / 2, x2: tx + w, y2: node.y + h / 2 }; }
            else if (side === 'left') { tx = node.x - r - 4; ty = node.y + fs * 0.35; anchor = 'end'; rect = { x1: tx - w, y1: node.y - h / 2, x2: tx, y2: node.y + h / 2 }; }
            else if (side === 'above') { tx = node.x; ty = node.y - r - 4; anchor = 'middle'; rect = { x1: node.x - w / 2, y1: ty - h, x2: node.x + w / 2, y2: ty }; }
            else { tx = node.x; ty = node.y + r + fs + 3; anchor = 'middle'; rect = { x1: node.x - w / 2, y1: ty - h, x2: node.x + w / 2, y2: ty }; }
            let score = 0;
            for (const p of placed) score += overlapArea(rect, p);
            for (const pt of points) if (pt.x > rect.x1 && pt.x < rect.x2 && pt.y > rect.y1 && pt.y < rect.y2) score += 400;
            if (!best || score < best.score) best = { side, tx, ty, anchor, rect, score };
        }
        if (best) placed.push(best.rect);
        out.push({
            key: node.key, stopId: node.stopId, stopIds: node.stopIds, text, label,
            tag: manual.tag || '', side: manual.side || 'auto',
            hiddenLabel: !!manual.hiddenLabel, highlight: !!manual.highlight,
            rotation: manual.rotation != null ? (((Number(manual.rotation) || 0) % 360) + 360) % 360 : (o.labelRotation || 0),
            x: best ? best.tx : node.x, y: best ? best.ty : node.y,
            anchor: best ? best.anchor : 'start', resolvedSide: best ? best.side : 'right',
            nodeX: node.x, nodeY: node.y,
        });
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
        s += `<text class="scheme-label" data-node-key="${esc(p.key)}" x="${num(p.x)}" y="${num(p.y)}" text-anchor="${p.anchor}" ${fontAttrs(o)}${weight}${rotate}>${esc(p.text)}</text>`;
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
    const refs = entry && Array.isArray(entry.refs) ? entry.refs.filter((r) => r && r.id) : [];
    if (refs.length < 2) return emptySvg(o, o.title || (entry ? entry.name : 'Схема'));
    const title = o.title || autoTitle([entry], ctx, 'линейная схема');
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
    const total = cum[cum.length - 1] || 1;
    const padL = 90, padT = 110;
    const straightW = Math.min(2600, Math.max(760, keptRefs.length * 92));
    const legend = legendItems([entry], ctx, o.stripParen);
    const legendH = 44;
    const W = Math.round(straightW + padL * 2);
    const rotExtra = (o.labelRotation || 0) % 360 !== 0 ? 130 : 0;
    const H = Math.round(300 + rotExtra + padT + legendH + 40);
    const placeCounts = new Map();
    for (const r of keptRefs) { const k = placeKeyOf(ctx, r.id); placeCounts.set(k, (placeCounts.get(k) || 0) + 1); }
    const idCounts = new Map();
    for (const r of keptRefs) idCounts.set(r.id, (idCounts.get(r.id) || 0) + 1);
    const nodes = [];
    const segments = [];
    {
        const scale = (straightW - 40) / total;
        let lastX = -Infinity;
        keptRefs.forEach((ref, i) => {
            let x = padL + 20 + cum[i] * scale;
            x = Math.max(x, lastX + 56);
            lastX = x;
            nodes.push({
                key: idCounts.get(ref.id) > 1 ? `${ref.id}@${i}` : ref.id,
                stopId: ref.id, stopIds: [ref.id], label: displayName(ctx, ref.id), x, y: padT + 130,
                radius: 6, isEnd: !!ref.isEndStop, refIndex: i,
                oneWay: !ref.isEndStop && placeCounts.get(placeKeyOf(ctx, ref.id)) === 1,
                travelAngle: 0,
            });
        });
        for (let i = 1; i < nodes.length; i++) segments.push({ routeKey: entry.key, x1: nodes[i - 1].x, y1: nodes[i - 1].y, x2: nodes[i].x, y2: nodes[i].y, linkIndex: i - 1 });
    }
    const linePts = nodes.map((n) => `${num(n.x)},${num(n.y)}`).join(' ');
    let routesSvg = `<polyline points="${linePts}" fill="none" stroke="${esc(entry.color || '#0d6efd')}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`;
    let marks = '';
    if (o.showSegmentLabels) {
        intervalLinks.forEach((l, i) => {
            const txt = segLabelText(l);
            if (!txt || !nodes[i] || !nodes[i + 1]) return;
            const mx = (nodes[i].x + nodes[i + 1].x) / 2, my = (nodes[i].y + nodes[i + 1].y) / 2;
            marks += `<text class="segment-label" x="${num(mx)}" y="${num(my - 12)}" text-anchor="middle" font-size="${num(Math.max(9, o.fontSize * 0.8))}" fill="#495057" ${fontFamilyAttr(o)}>${esc(txt)}</text>`;
        });
    }
    nodes.forEach((n, i) => {
        const ref = keptRefs[i];
        if (ref && ref.isEndStop && o.showMarks.ends) marks += `<text class="turnaround" x="${num(n.x)}" y="${num(n.y - 20)}" text-anchor="middle" font-size="16" fill="#212529">↻</text>`;
        if (o.showBadges.se) {
            let by = n.y - 34;
            if (entry.startIds && entry.startIds.has && entry.startIds.has(ref.id)) marks += badge(n.x - 11, by, 'S', '#1971c2', o);
            if (entry.endIds && entry.endIds.has && entry.endIds.has(ref.id)) marks += badge(n.x + 11, by, 'E', '#e03131', o);
        }
        if (o.showBadges.relief && entry.reliefIds && entry.reliefIds.has && entry.reliefIds.has(ref.id)) marks += badge(n.x, n.y + 30, 'R', '#f08c00', o);
    });
    const placements = placeLabels(nodes, o);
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
function entrySequences(entry) {
    if (entry && Array.isArray(entry.slices) && entry.slices.length) {
        return entry.slices.map((s) => ({ key: entry.key, refs: (s.refs || []).filter((r) => r && r.id), slice: s }));
    }
    const refs = entry && Array.isArray(entry.refs) ? entry.refs.filter((r) => r && r.id) : [];
    return refs.length ? [{ key: entry.key, refs, slice: null }] : [];
}
function placeKeyOf(ctx, id) { return ctx && ctx.placeOfStop && ctx.placeOfStop[id] ? String(ctx.placeOfStop[id]) : String(id); }

export function buildGeographic(entries, ctx, options = {}) {
    const o = baseOptions(options);
    const list = (entries || []).filter((e) => entrySequences(e).length);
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
    const proj = (ll) => ({ x: (ll.lon - boundsLL.west) * cosLat, y: (boundsLL.north - ll.lat) });
    const spanX = Math.max(1e-9, (boundsLL.east - boundsLL.west) * cosLat);
    const spanY = Math.max(1e-9, boundsLL.north - boundsLL.south);
    const scale = Math.min(plotW / spanX, plotH / spanY);
    const offX = plot.x + (plotW - spanX * scale) / 2;
    const offY = plot.y + (plotH - spanY * scale) / 2;
    const toXY = (ll) => { const p = proj(ll); return { x: offX + p.x * scale, y: offY + p.y * scale }; };
    const bundle = new Map();
    const seqs = [];
    list.forEach((entry, ei) => {
        for (const seq of entrySequences(entry)) {
            seqs.push({ entry, ...seq, order: ei });
            for (let i = 1; i < seq.refs.length; i++) {
                const a = placeKeyOf(ctx, seq.refs[i - 1].id), b = placeKeyOf(ctx, seq.refs[i].id);
                const bk = [a, b].sort().join('||');
                if (!bundle.has(bk)) bundle.set(bk, []);
                const arr = bundle.get(bk);
                if (!arr.includes(entry.key)) arr.push(entry.key);
            }
        }
    });
    const offsetFor = (bk, routeKey) => {
        const arr = bundle.get(bk) || [];
        const idx = arr.indexOf(routeKey);
        return idx < 0 || arr.length < 2 ? 0 : (idx - (arr.length - 1) / 2) * BUNDLE_OFFSET_PX;
    };
    const nodeMap = new Map();
    const segments = [];
    let routesSvg = '';
    const addNode = (id, xy, entry, ref) => {
        if (!nodeMap.has(id)) nodeMap.set(id, {
            key: id, stopId: id, stopIds: [id], label: displayName(ctx, id),
            x: xy.x, y: xy.y, radius: ref && ref.isEndStop ? 6 : 5,
            isEnd: !!(ref && ref.isEndStop), routeKeys: new Set(),
        });
        const nd = nodeMap.get(id);
        nd.routeKeys.add(entry.key);
        if (ref && ref.isEndStop) nd.isEnd = true;
        return nd;
    };
    const nodeOcc = new Map(); // stopId -> { oneWay: bool (AND over occurrences), angle }
    const noteOccurrence = (id, oneWay, angle) => {
        const cur = nodeOcc.get(id);
        if (!cur) nodeOcc.set(id, { oneWay, angle });
        else cur.oneWay = cur.oneWay && oneWay;
    };
    for (const seq of seqs) {
        const entry = seq.entry;
        let d = '';
        let prevXY = null;
        const pts = [];
        const seqXys = seq.refs.map((r) => { const ll = latLon(ctx, r.id); return ll ? toXY(ll) : null; });
        const seqPlaceCounts = new Map();
        for (const r of seq.refs) { if (r.isWaypoint) continue; const k = placeKeyOf(ctx, r.id); seqPlaceCounts.set(k, (seqPlaceCounts.get(k) || 0) + 1); }
        seq.refs.forEach((ref, i) => {
            const ll = latLon(ctx, ref.id);
            if (!ll) return;
            const xy = toXY(ll);
            if (!ref.isWaypoint) {
                addNode(ref.id, xy, entry, ref);
                const pA = seqXys[Math.max(0, i - 1)], pB = seqXys[Math.min(seqXys.length - 1, i + 1)];
                const ang = (pA && pB && (pA.x !== pB.x || pA.y !== pB.y)) ? Math.atan2(pB.y - pA.y, pB.x - pA.x) : 0;
                noteOccurrence(ref.id, !ref.isEndStop && seqPlaceCounts.get(placeKeyOf(ctx, ref.id)) === 1, ang);
            }
            if (i === 0) { pts.push(xy); return; }
            const fromId = seq.refs[i - 1].id;
            const link = linkFor(entry, fromId, ref.id);
            const raw = link && Array.isArray(link.geom) && link.geom.length >= 2
                ? link.geom.map((p) => toXY({ lat: finite(p[0]), lon: finite(p[1]) })).filter((p) => Number.isFinite(p.x))
                : [toXY(latLon(ctx, fromId)), xy];
            const a = placeKeyOf(ctx, fromId), b = placeKeyOf(ctx, ref.id);
            const off = offsetFor([a, b].sort().join('||'), entry.key);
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
                const mid = offsetPts[Math.floor(offsetPts.length / 2)];
                const p0 = offsetPts[0], p1 = offsetPts[offsetPts.length - 1];
                const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
                segments.push({ routeKey: entry.key, x1: p0.x, y1: p0.y, x2: p1.x, y2: p1.y, midX: mid.x, midY: mid.y, midAngle: ang });
            }
        });
        if (pts.length >= 2) {
            d = pts.map((p, i) => `${i ? 'L' : 'M'}${num(p.x)},${num(p.y)}`).join(' ');
            routesSvg += `<path d="${d}" fill="none" stroke="${esc(entry.color || '#0d6efd')}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round"/>`;
        }
        void prevXY;
    }
    let arrows = '';
    for (const sg of segments) {
        const a = sg.midAngle, s = 8;
        const tip = { x: sg.midX + Math.cos(a) * s, y: sg.midY + Math.sin(a) * s };
        const l = { x: sg.midX + Math.cos(a + 2.7) * s * 0.75, y: sg.midY + Math.sin(a + 2.7) * s * 0.75 };
        const r = { x: sg.midX + Math.cos(a - 2.7) * s * 0.75, y: sg.midY + Math.sin(a - 2.7) * s * 0.75 };
        const col = (list.find((e) => e.key === sg.routeKey) || {}).color || '#0d6efd';
        arrows += `<polygon points="${num(tip.x)},${num(tip.y)} ${num(l.x)},${num(l.y)} ${num(r.x)},${num(r.y)}" fill="${esc(col)}"/>`;
    }
    const nodes = [...nodeMap.values()].map((n) => {
        const occ = nodeOcc.get(n.stopId) || {};
        return { ...n, routeKeys: [...n.routeKeys], oneWay: !!occ.oneWay, travelAngle: occ.angle || 0 };
    });
    const placements = placeLabels(nodes, o);
    const pxPerKm = scale / 111.32;
    const niceKm = [0.5, 1, 2, 5, 10].reduce((best, k) => Math.abs(k * pxPerKm - 130) < Math.abs(best * pxPerKm - 130) ? k : best, 1);
    const barW = niceKm * pxPerKm;
    const barY = padT + plotH + 26;
    const scaleSvg = `<g class="scale-bar"><rect x="${num(padL)}" y="${num(barY)}" width="${num(barW)}" height="6" fill="#212529"/><text x="${num(padL)}" y="${num(barY - 6)}" ${fontAttrs(o)}>${num(niceKm)} км</text></g>`
        + `<g class="north-arrow"><polygon points="${num(W - 56)},${num(padT + 8)} ${num(W - 46)},${num(padT + 34)} ${num(W - 66)},${num(padT + 34)}" fill="#212529"/><text x="${num(W - 56)}" y="${num(padT + 50)}" text-anchor="middle" ${fontFamilyAttr(o)} font-weight="700">С</text></g>`;
    let marks = '';
    for (const n of nodes) {
        if (o.showBadges.se) {
            for (const entry of list) {
                if (!n.routeKeys.includes(entry.key)) continue;
                if (entry.startIds && entry.startIds.has && entry.startIds.has(n.stopId)) marks += badge(n.x - 11, n.y - 18, 'S', '#1971c2', o);
                if (entry.endIds && entry.endIds.has && entry.endIds.has(n.stopId)) marks += badge(n.x + 11, n.y - 18, 'E', '#e03131', o);
                if (o.showBadges.relief && entry.reliefIds && entry.reliefIds.has && entry.reliefIds.has(n.stopId)) marks += badge(n.x, n.y + 20, 'R', '#f08c00', o);
            }
        }
        if (o.showMarks.interchange && n.routeKeys.length >= 2) {
            marks += `<circle cx="${num(n.x)}" cy="${num(n.y)}" r="${num((n.radius || 5) + 5)}" fill="none" stroke="#212529" stroke-width="1.4"/>`;
            n.routeKeys.forEach((rk, i) => {
                const e = list.find((x) => x.key === rk);
                if (e) marks += `<g class="route-pill"><rect x="${num(n.x - 14 + i * 20)}" y="${num(n.y + 14)}" width="17" height="13" rx="4" fill="${esc(e.color || '#0d6efd')}"/><text x="${num(n.x - 5.5 + i * 20)}" y="${num(n.y + 24)}" text-anchor="middle" font-size="9" fill="#fff" font-weight="700">${esc(String(e.name || '').slice(0, 3))}</text></g>`;
            });
        }
    }
    const bg = o.backgroundImage ? backgroundImageTag({ ...o.backgroundImage, x: plot.x, y: plot.y, width: plot.width, height: plot.height }) : '';
    const leg = legendSvg(legend, o, padT + plotH + 42, W);
    const svg = `${svgOpen(W, H, o)}<g id="background"><rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>${bg}</g>${titleTag(o, title, W)}<g id="routes">${routesSvg}${arrows}</g><g id="stops">${nodes.map((n) => stopGroup(n, o)).join('')}</g><g id="marks">${marks}${scaleSvg}</g><g id="labels">${labelTexts(placements, o)}</g>${leg.svg}</svg>`;
    return {
        svg, nodes, bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
        legend, segments, plotRect: plot, boundsLatLon: boundsLL, lat0, placements,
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
function bearingXY(fromLL, toLL, cosLat) {
    const vx = (toLL.lon - fromLL.lon) * cosLat;
    const vy = -(toLL.lat - fromLL.lat);
    return { vx, vy, angle: quantizeAngle(Math.atan2(vy, vx)), distKm: Math.hypot(vx, vy) * 111.32 };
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

export function buildMetro(entries, ctx, options = {}) {
    const o = baseOptions(options);
    const seqsOf = (e) => entrySequences(e)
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

    const walkFrom = (startPos, seqStops, getLL, laneOffset) => {
        const pts = [{ ...startPos }];
        let prev = { ...startPos };
        let prevLL = getLL(0);
        for (let i = 1; i < seqStops.length; i++) {
            const ll = getLL(i);
            let cand;
            if (ll && prevLL) {
                const b = bearingXY(prevLL, ll, cosLat);
                const dirx = Math.cos(b.angle), diry = Math.sin(b.angle);
                let step = clamp(b.distKm * pxPerKm, METRO_MIN_STEP_PX + 6, 96);
                cand = { x: snap6(prev.x + dirx * step), y: snap6(prev.y + diry * step) };
                let guard = 0;
                while (Math.hypot(cand.x - prev.x, cand.y - prev.y) < METRO_MIN_STEP_PX && guard++ < 20) {
                    step += METRO_GRID_PX;
                    cand = { x: snap6(prev.x + dirx * step), y: snap6(prev.y + diry * step) };
                }
                prevLL = ll;
            } else {
                cand = { x: snap6(prev.x + METRO_MIN_STEP_PX + 6), y: prev.y };
            }
            if (laneOffset) {
                const first = pts[1] || cand;
                let dx = first.x - pts[0].x, dy = first.y - pts[0].y;
                const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
                cand = { x: cand.x + (-dy) * laneOffset, y: cand.y + dx * laneOffset };
            }
            pts.push(cand);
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
        rawBranches.forEach((rb, bi) => {
            const lane = (bi - (rawBranches.length - 1) / 2) * BUNDLE_OFFSET_PX;
            const stops = rb.seq.refs.map((r) => r.id);
            const pts = walkFrom(hubRaw, stops, (i) => latLon(ctx, stops[i]) || hubLL, rb.seq.refs.length > 1 && rawBranches.length > 1 ? lane : 0);
            branches.push({ entry: rb.entry, seq: rb.seq, pts, stops });
        });
    } else {
        const allIds = [];
        for (const e of list) for (const s of seqsOf(e)) for (const r of s.refs) allIds.push(r.id);
        const merged = o.deLoop ? mergeClusters(allIds, ctx) : null;
        const keyOfId = merged ? (id) => merged.keyOf.get(id) || id : (id) => id;
        const nodeLL = (key, repId) => {
            if (merged && merged.nodes.has(key)) { const n = merged.nodes.get(key); if (n.lat != null) return { lat: n.lat, lon: n.lon }; }
            return latLon(ctx, repId);
        };
        for (const entry of list) {
            for (const seq of seqsOf(entry)) {
                const keys = [];
                for (const r of seq.refs) {
                    const k = keyOfId(r.id);
                    if (!keys.length || keys[keys.length - 1] !== k) keys.push(k);
                }
                if (keys.length < 2 && !(keys.length === 1)) continue;
                const pts = [];
                let prevKey = null;
                keys.forEach((k, i) => {
                    if (nodePos.has(k) && i > 0) { pts.push({ ...nodePos.get(k) }); prevKey = k; return; }
                    if (i === 0 && nodePos.has(k)) { pts.push({ ...nodePos.get(k) }); prevKey = k; return; }
                    const repId = merged && merged.nodes.has(k) ? merged.nodes.get(k).representativeId : seq.refs.find((r) => keyOfId(r.id) === k)?.id;
                    const ll = nodeLL(k, repId);
                    let p;
                    if (i === 0 || !prevKey) {
                        p = { x: snap6((ll ? (ll.lon - centerLL.lon) * cosLat * 111.32 * pxPerKm : 0)), y: snap6(ll ? -(ll.lat - centerLL.lat) * 111.32 * pxPerKm : 0) };
                    } else {
                        const prevLL = nodeLL(prevKey, seq.refs.find((r) => keyOfId(r.id) === prevKey)?.id);
                        const prevP = pts[pts.length - 1];
                        if (ll && prevLL) {
                            const b = bearingXY(prevLL, ll, cosLat);
                            const dirx = Math.cos(b.angle), diry = Math.sin(b.angle);
                            let step = clamp(b.distKm * pxPerKm, METRO_MIN_STEP_PX + 6, 96);
                            p = { x: snap6(prevP.x + dirx * step), y: snap6(prevP.y + diry * step) };
                            let guard = 0;
                            while (Math.hypot(p.x - prevP.x, p.y - prevP.y) < METRO_MIN_STEP_PX && guard++ < 20) {
                                step += METRO_GRID_PX;
                                p = { x: snap6(prevP.x + dirx * step), y: snap6(prevP.y + diry * step) };
                            }
                        } else p = { x: snap6(prevP.x + METRO_MIN_STEP_PX + 6), y: prevP.y };
                    }
                    nodePos.set(k, p);
                    pts.push({ ...p });
                    prevKey = k;
                });
                const stops = keys.map((k) => (merged && merged.nodes.has(k) ? merged.nodes.get(k).representativeId : k));
                branches.push({ entry, seq, pts, stops, nodeKeys: keys, endKeys: new Set(seq.refs.filter((r) => r.isEndStop).map((r) => keyOfId(r.id))) });
            }
        }
        void nodePos;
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

    const bundleGroups = new Map();
    const nodeRouteKeys = new Map();
    const nodeInfo = new Map();
    branches.forEach((b) => {
        b.stops.forEach((sid, i) => {
            const nk = hubMode ? `${b.entry.key}|${sid}|${i}` : (b.nodeKeys ? b.nodeKeys[i] : sid);
            if (!nodeRouteKeys.has(nk)) nodeRouteKeys.set(nk, new Set());
            nodeRouteKeys.get(nk).add(b.entry.key);
        });
        for (let i = 1; i < b.stops.length; i++) {
            const ka = hubMode ? b.stops[i - 1] : b.nodeKeys[i - 1];
            const kb = hubMode ? b.stops[i] : b.nodeKeys[i];
            const bk = [ka, kb].sort().join('||');
            if (!bundleGroups.has(bk)) bundleGroups.set(bk, []);
            const arr = bundleGroups.get(bk);
            if (!arr.includes(b.entry.key)) arr.push(b.entry.key);
        }
    });
    const segments = [];
    let routesSvg = '';
    for (const b of branches) {
        const pts = b.pts.map((p, i) => {
            if (i === 0 || i === b.pts.length - 1) {
                const j = i === 0 ? 1 : i - 1;
                const a = b.stops[j - 1] !== undefined ? (hubMode ? b.stops[j - 1] : b.nodeKeys[j - 1]) : null;
                const c = hubMode ? b.stops[j] : b.nodeKeys[j];
                const bk = a && c ? [a, c].sort().join('||') : '';
                const arr = bundleGroups.get(bk) || [];
                const idx = arr.indexOf(b.entry.key);
                if (idx < 0 || arr.length < 2) return p;
                const off = (idx - (arr.length - 1) / 2) * BUNDLE_OFFSET_PX;
                const q = b.pts[j], pr = b.pts[i === 0 ? 1 : i - 2] || q;
                let dx = q.x - pr.x, dy = q.y - pr.y; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
                return { x: p.x + (-dy) * off, y: p.y + dx * off };
            }
            return p;
        });
        const d = roundedPath(pts);
        if (d) routesSvg += `<path d="${d}" fill="none" stroke="${esc(b.entry.color || '#0d6efd')}" stroke-width="4.5" stroke-linejoin="round" stroke-linecap="round"/>`;
        for (let i = 1; i < pts.length; i++) {
            segments.push({ routeKey: b.entry.key, x1: pts[i - 1].x, y1: pts[i - 1].y, x2: pts[i].x, y2: pts[i].y });
        }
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
            if (!angMap.has(nk)) {
                const pA = b.pts[Math.max(0, i - 1)], pB = b.pts[Math.min(b.pts.length - 1, i + 1)];
                angMap.set(nk, (pA && pB && (pA.x !== pB.x || pA.y !== pB.y)) ? Math.atan2(pB.y - pA.y, pB.x - pA.x) : 0);
            }
        });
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
            nodes.push({
                key: nk, stopId: sid, stopIds: [sid], label,
                x: p.x, y: p.y, radius: isEndNode ? 6.5 : 5.5,
                isEnd: isEndNode,
                oneWay: !!owMap.get(nk),
                travelAngle: angMap.get(nk) || 0,
                routeKeys: [...(nodeRouteKeys.get(nk) || [])],
                isHub: hubMode && i === 0 && sid === o.hubStopId,
                slice: b.seq.slice || null,
            });
        });
    }
    function mergedLabel(key, c) {
        const ids = String(key).includes('|') ? String(key).slice(6).split('|') : [key];
        const names = ids.map((id) => String(displayName(c, id)).replace(/\([^)]*\)/g, '').trim()).filter(Boolean)
            .sort((a, b2) => a.length - b2.length);
        return names[0] || displayName(c, ids[0]);
    }
    let marks = '';
    if (o.showMarks.interchange && !hubMode) {
        for (const n of nodes) {
            if (n.routeKeys.length < 2) continue;
            marks += `<circle cx="${num(n.x)}" cy="${num(n.y)}" r="${num((n.radius || 5.5) + 5)}" fill="none" stroke="#212529" stroke-width="1.5"/>`;
            n.routeKeys.forEach((rk, i) => {
                const e = list.find((x) => x.key === rk);
                if (e) marks += `<g class="route-pill"><rect x="${num(n.x - 16 + i * 22)}" y="${num(n.y + 13)}" width="19" height="14" rx="5" fill="${esc(e.color || '#0d6efd')}"/><text x="${num(n.x - 6.5 + i * 22)}" y="${num(n.y + 23.5)}" text-anchor="middle" font-size="9.5" fill="#fff" font-weight="700">${esc(String(e.name || '').slice(0, 3))}</text></g>`;
            });
        }
    }
    const placements = placeLabels(nodes, o);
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
    const W = Math.round(plotRight);
    const H = Math.round(plotBottom + legProbe.height + 20);
    const leg = legendSvg(legend, o, plotBottom + 12, W);
    const stopsSvg = nodes.map((n) => {
        const extra = n.isHub ? `<circle cx="${num(n.x)}" cy="${num(n.y)}" r="${num((n.radius || 6) + 9)}" fill="none" stroke="#e03131" stroke-width="3"/>` : '';
        return stopGroup({ ...n, radius: n.isHub ? 8 : n.radius }, o, extra);
    }).join('');
    const svg = `${svgOpen(W, H, o)}<g id="background"><rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>${backgroundImageTag(o.backgroundImage)}</g>${titleTag(o, title, W)}<g id="routes">${routesSvg}</g><g id="stops">${stopsSvg}</g><g id="marks">${marks}</g><g id="labels">${labelsSvg}</g>${leg.svg}</svg>`;
    return {
        svg, nodes, bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
        legend, segments, hub: hub || null, hubRaw: hubMode ? { x: 0, y: 0 } : null, placements,
    };
}



