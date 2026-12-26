// schemeLibrary.js — pure scheme library and route uid helpers.
//
// No state import, no DOM. The library lives in the workspace payload as
// `schemes`: one derived master entry plus selection items. See item 2 in
// Phase 3 refinement.md for the stored shape.

import { hashString } from './hash.js';
import { sanitizeEditorWorkEdits } from './schemeEditor.js';
import { DEFAULT_LINE_STYLE_OPTIONS } from './schemeStyles.js';

export const SCHEME_LIBRARY_VERSION = 1;
export const SCHEME_MODES = ['metro', 'geographic', 'thermometer'];

const ROUTE_UID_RE = /^rt_[A-Za-z0-9_-]+$/;
let routeUidCounter = 0;

function cleanUid(value) {
    if (typeof value !== 'string') return '';
    const uid = value.trim();
    return ROUTE_UID_RE.test(uid) ? uid : '';
}

function cleanText(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function isSchemeMode(value) {
    return SCHEME_MODES.includes(value);
}

export function routeUidOf(opKey, routeKey) {
    return `rt_${hashString(`${opKey}||${routeKey}`)}`;
}

function randomRouteHex() {
    const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
        const bytes = new Uint8Array(6);
        cryptoObj.getRandomValues(bytes);
        let out = '';
        for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
        return out;
    }
    routeUidCounter += 1;
    return hashString(`route-uid:${Date.now()}:${routeUidCounter}`).slice(0, 12);
}

export function newRouteUid() {
    return `rt_${randomRouteHex()}`;
}

// Repair pass for `operators[op].routes[route].uid` in place.
// A valid uid stays. A missing or junk uid gets routeUidOf(op, route).
// Later duplicates get a _2, _3 suffix.
export function normalizeRouteUids(operators) {
    if (!operators || typeof operators !== 'object' || Array.isArray(operators)) return operators;
    const used = new Set();
    for (const opKey of Object.keys(operators)) {
        const op = operators[opKey];
        if (!op || typeof op !== 'object' || Array.isArray(op)) continue;
        const routes = op.routes;
        if (!routes || typeof routes !== 'object' || Array.isArray(routes)) continue;
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || typeof route !== 'object' || Array.isArray(route)) continue;
            const base = cleanUid(route.uid) || routeUidOf(opKey, routeKey);
            let uid = base;
            let suffix = 2;
            while (used.has(uid)) {
                uid = `${base}_${suffix}`;
                suffix += 1;
            }
            used.add(uid);
            route.uid = uid;
        }
    }
    return operators;
}

function cleanJsonValue(value, depth = 0, seen = new WeakSet()) {
    if (value === null) return null;
    const type = typeof value;
    if (type === 'string' || type === 'boolean') return value;
    if (type === 'number') return Number.isFinite(value) ? value : undefined;
    if (type !== 'object') return undefined;
    if (depth >= 6 || seen.has(value)) return undefined;
    seen.add(value);
    if (Array.isArray(value)) {
        const arr = [];
        for (const item of value) {
            const clean = cleanJsonValue(item, depth + 1, seen);
            if (clean !== undefined) arr.push(clean);
        }
        seen.delete(value);
        return arr;
    }
    const out = {};
    for (const key of Object.keys(value)) {
        if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        const clean = cleanJsonValue(value[key], depth + 1, seen);
        if (clean !== undefined) out[key] = clean;
    }
    seen.delete(value);
    return out;
}

function sanitizeSettings(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const clean = cleanJsonValue(raw, 0, new WeakSet());
    return clean && typeof clean === 'object' && !Array.isArray(clean) ? clean : {};
}

function copyMeta(target, source, keys) {
    for (const key of keys) {
        const value = cleanText(source[key]);
        if (value) target[key] = value;
    }
}

function normalizeMaster(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!isSchemeMode(raw.mode)) return null;
    const out = {
        mode: raw.mode,
        settings: sanitizeSettings(raw.settings),
    };
    copyMeta(out, raw, ['updatedAt', 'updatedBy']);
    out.edits = sanitizeEditorWorkEdits(raw.edits);
    return out;
}

function sanitizeRouteRefs(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const uid = cleanUid(item.uid);
        if (!uid || seen.has(uid)) continue;
        seen.add(uid);
        out.push({
            uid,
            key: typeof item.key === 'string' ? item.key : '',
            op: typeof item.op === 'string' ? item.op : '',
            name: typeof item.name === 'string' ? item.name : '',
        });
    }
    return out;
}

// Build the stored ref for a live workspace route.
export function routeRefFor(opKey, routeKey, route) {
    const op = String(opKey == null ? '' : opKey);
    const keyPart = String(routeKey == null ? '' : routeKey);
    const uid = (route && cleanUid(route.uid)) || routeUidOf(op, keyPart);
    const name = route && (route.name || route.number)
        ? String(route.name || route.number)
        : keyPart;
    return { uid, key: `${op}||${keyPart}`, op, name };
}

// Add one route ref. A duplicate uid leaves the list unchanged.
export function addSchemeRouteRef(refs, ref) {
    const base = sanitizeRouteRefs(refs);
    const next = sanitizeRouteRefs([ref])[0];
    if (!next && !ref) return base;
    if (!next) return base;
    if (base.some((item) => item.uid === next.uid)) return base;
    return [...base, next];
}

// Refresh the op and name snapshot from live routes. A missing route keeps
// its stored ref as it was, so the selection can still mark it as removed.
export function refreshSchemeRouteRefs(refs, liveRoutes) {
    const base = sanitizeRouteRefs(refs);
    const byUid = new Map();
    for (const live of Array.isArray(liveRoutes) ? liveRoutes : []) {
        if (!live || typeof live !== 'object' || Array.isArray(live)) continue;
        const uid = cleanUid(live.uid);
        if (!uid) continue;
        byUid.set(uid, {
            uid,
            key: typeof live.key === 'string' ? live.key : '',
            op: typeof live.op === 'string' ? live.op : '',
            name: typeof live.name === 'string' ? live.name : '',
        });
    }
    return base.map((ref) => {
        const live = byUid.get(ref.uid);
        return live ? { ...live } : ref;
    });
}

function sanitizeView(raw) {
    const view = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const focal = cleanText(view.focalStopId);
    const firstNNum = Number(view.firstN);
    const firstN = Number.isFinite(firstNNum) && firstNNum >= 1
        ? Math.min(1000, Math.round(firstNNum))
        : 8;
    return {
        selMode: view.selMode === 'stop' ? 'stop' : 'routes',
        focalStopId: focal || null,
        includeOpposite: view.includeOpposite === true,
        firstNEnabled: view.firstNEnabled === true,
        firstN,
        collapse: view.collapse === false ? false : true,
        settings: sanitizeSettings(view.settings),
    };
}

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

// Layout anchor for a selection with an added route: stop and junction
// positions plus connecting ends. Only string ids and finite coordinate pairs
// are kept; empty or junk anchors become null.
function sanitizeAnchor(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const nodes = {};
    if (raw.nodes && typeof raw.nodes === 'object' && !Array.isArray(raw.nodes)) {
        for (const [id, pair] of Object.entries(raw.nodes)) {
            const nodeId = cleanText(id);
            if (!nodeId) continue;
            if (!Array.isArray(pair) || pair.length !== 2) continue;
            if (!isFiniteNumber(pair[0]) || !isFiniteNumber(pair[1])) continue;
            nodes[nodeId] = [pair[0], pair[1]];
        }
    }
    const edges = [];
    if (Array.isArray(raw.edges)) {
        for (const edge of raw.edges) {
            if (!edge || typeof edge !== 'object' || Array.isArray(edge)) continue;
            const id = cleanText(edge.id);
            const from = cleanText(edge.from);
            const to = cleanText(edge.to);
            if (!id || !from || !to) continue;
            const routes = [];
            if (Array.isArray(edge.routes)) {
                for (const route of edge.routes) {
                    const uid = cleanText(route);
                    if (uid && !routes.includes(uid)) routes.push(uid);
                }
            }
            edges.push({ id, from, to, routes });
        }
    }
    if (!Object.keys(nodes).length && !edges.length) return null;
    return { nodes, edges };
}

function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const id = cleanText(raw.id);
    const name = cleanText(raw.name);
    if (!id || !name || !isSchemeMode(raw.mode)) return null;
    const out = {
        id,
        name,
        mode: raw.mode,
        routeRefs: sanitizeRouteRefs(raw.routeRefs),
        view: sanitizeView(raw.view),
        anchor: sanitizeAnchor(raw.anchor),
    };
    copyMeta(out, raw, ['createdAt', 'updatedAt', 'updatedBy']);
    out.edits = sanitizeEditorWorkEdits(raw.edits);
    return out;
}

// One stable id per selection item. A rename keeps the id.
export function newSchemeId(items = []) {
    const used = new Set((Array.isArray(items) ? items : []).map((x) => String((x && x.id) || '')));
    let max = 0;
    for (const id of used) {
        const m = /^sch_(\d+)$/.exec(id);
        if (m) max = Math.max(max, Number(m[1]) || 0);
    }
    let n = max + 1;
    while (used.has(`sch_${n}`)) n += 1;
    return `sch_${n}`;
}

function stableJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function sameEditValue(a, b) {
    return stableJson(a) === stableJson(b);
}

function diffEditMap(full, base) {
    const out = {};
    for (const [key, value] of Object.entries(full || {})) {
        if (!Object.prototype.hasOwnProperty.call(base || {}, key) || !sameEditValue(value, base[key])) out[key] = value;
    }
    return out;
}

function mergeSegmentStyles(base, over) {
    const out = {};
    for (const [routeKey, segments] of Object.entries(base.segmentStyles || {})) out[routeKey] = { ...segments };
    for (const [routeKey, segments] of Object.entries(over.segmentStyles || {})) {
        out[routeKey] = { ...(out[routeKey] || {}), ...segments };
    }
    return out;
}

function mergeByItemId(baseList, overList) {
    const out = new Map();
    for (const item of baseList || []) if (item && item.id) out.set(String(item.id), item);
    for (const item of overList || []) if (item && item.id) out.set(String(item.id), item);
    return [...out.values()];
}

function diffByItemId(fullList, baseList) {
    const base = new Map();
    for (const item of baseList || []) if (item && item.id) base.set(String(item.id), item);
    return (fullList || []).filter((item) => {
        if (!item || !item.id) return false;
        const old = base.get(String(item.id));
        return !old || !sameEditValue(item, old);
    });
}

// One edit rule (41.3): master edits load first, then the selection edits
// override them per key. A selection stores only its own overrides.
export function mergeEditorWorkEdits(masterRaw, overrideRaw) {
    const base = sanitizeEditorWorkEdits(masterRaw);
    const over = sanitizeEditorWorkEdits(overrideRaw);
    const lineOptions = { ...base.lineStyles.options };
    for (const key of Object.keys(DEFAULT_LINE_STYLE_OPTIONS)) {
        if (over.lineStyles.options[key] !== DEFAULT_LINE_STYLE_OPTIONS[key]) {
            lineOptions[key] = over.lineStyles.options[key];
        }
    }
    return sanitizeEditorWorkEdits({
        markers: { ...base.markers, ...over.markers },
        anchorStopId: over.anchorStopId || base.anchorStopId,
        geometryEdits: {
            edges: { ...base.geometryEdits.edges, ...over.geometryEdits.edges },
            removedWaypoints: [...new Set([
                ...base.geometryEdits.removedWaypoints,
                ...over.geometryEdits.removedWaypoints,
            ])],
        },
        nodeOrders: { ...base.nodeOrders, ...over.nodeOrders },
        chainBorders: over.chainBorders || base.chainBorders,
        manual: { ...base.manual, ...over.manual },
        lineStyles: {
            routeStyles: { ...base.lineStyles.routeStyles, ...over.lineStyles.routeStyles },
            perSegment: { ...base.lineStyles.perSegment, ...over.lineStyles.perSegment },
            segmentStyles: mergeSegmentStyles(base.lineStyles, over.lineStyles),
            options: lineOptions,
        },
        transferLinks: mergeByItemId(base.transferLinks, over.transferLinks),
        directionArrows: mergeByItemId(base.directionArrows, over.directionArrows),
        routePills: mergeByItemId(base.routePills, over.routePills),
        endStopPills: { ...base.endStopPills, ...over.endStopPills },
        endStopLists: mergeByItemId(base.endStopLists, over.endStopLists),
        sheetExtras: { ...base.sheetExtras, ...over.sheetExtras },
    });
}

// Store only the selection's own override relative to the master edits.
export function editorWorkOverride(fullRaw, masterRaw) {
    const full = sanitizeEditorWorkEdits(fullRaw);
    const base = sanitizeEditorWorkEdits(masterRaw);
    const removed = full.geometryEdits.removedWaypoints
        .filter((id) => !base.geometryEdits.removedWaypoints.includes(id));
    return sanitizeEditorWorkEdits({
        markers: diffEditMap(full.markers, base.markers),
        anchorStopId: full.anchorStopId === base.anchorStopId ? null : full.anchorStopId,
        geometryEdits: {
            edges: diffEditMap(full.geometryEdits.edges, base.geometryEdits.edges),
            removedWaypoints: removed,
        },
        nodeOrders: diffEditMap(full.nodeOrders, base.nodeOrders),
        chainBorders: sameEditValue(full.chainBorders, base.chainBorders) ? null : full.chainBorders,
        manual: diffEditMap(full.manual, base.manual),
        lineStyles: {
            routeStyles: diffEditMap(full.lineStyles.routeStyles, base.lineStyles.routeStyles),
            perSegment: diffEditMap(full.lineStyles.perSegment, base.lineStyles.perSegment),
            segmentStyles: diffEditMap(full.lineStyles.segmentStyles, base.lineStyles.segmentStyles),
            options: sameEditValue(full.lineStyles.options, base.lineStyles.options) ? {} : full.lineStyles.options,
        },
        transferLinks: diffByItemId(full.transferLinks, base.transferLinks),
        directionArrows: diffByItemId(full.directionArrows, base.directionArrows),
        routePills: diffByItemId(full.routePills, base.routePills),
        endStopPills: diffEditMap(full.endStopPills, base.endStopPills),
        endStopLists: diffByItemId(full.endStopLists, base.endStopLists),
        sheetExtras: diffEditMap(full.sheetExtras, base.sheetExtras),
    });
}

// Clean a stored `schemes` block. Unknown keys are dropped, edits go through
// the editor-work sanitiser, bad items are dropped, and the result is null
// when the block has no valid master.
export function normalizeSchemeLibrary(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const master = normalizeMaster(raw.master);
    if (!master) return null;
    const items = [];
    const seenIds = new Set();
    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    for (const rawItem of rawItems) {
        const item = normalizeItem(rawItem);
        if (!item || seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        items.push(item);
    }
    return { version: SCHEME_LIBRARY_VERSION, master, items };
}

// D3: layout anchor for a metro selection.
//
// The anchor is a compact snapshot of the scheme canvas: node positions and
// edge ends only, never road polylines. Nodes are canonical stop ids and
// layout junction points; edges carry the route uids that use them.

function anchorNodePoint(pair) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const x = Number(pair[0]);
    const y = Number(pair[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return [x, y];
}

// Build an anchor from the current metro layout GeoJSON. Point features become
// nodes. LineString features become edges between node ids; interior bend
// vertices become junction nodes so the shape is kept without storing a road
// polyline. Route line ids are mapped to route uids through routeUidByKey.
export function anchorFromMetroGeojson(geojson, routeUidByKey = {}) {
    const features = Array.isArray(geojson && geojson.features) ? geojson.features : [];
    const nodes = {};
    const edges = [];
    const byKey = new Map();
    const uidFor = (rawId) => {
        const key = String(rawId == null ? '' : rawId);
        if (!key) return '';
        if (routeUidByKey && typeof routeUidByKey === 'object') {
            const hit = routeUidByKey[key];
            const uid = cleanUid(hit);
            if (uid) return uid;
        }
        if (typeof routeUidByKey === 'function') {
            const uid = cleanUid(routeUidByKey(key));
            if (uid) return uid;
        }
        const sep = key.indexOf('||');
        if (sep > 0) return routeUidOf(key.slice(0, sep), key.slice(sep + 2));
        return '';
    };
    const nodeIdOfPoint = (f) => {
        const p = (f && f.properties) || {};
        return String(p.station_id || p.id || '');
    };
    const setNode = (id, point) => {
        const nodeId = cleanText(id);
        const p = anchorNodePoint(point);
        if (!nodeId || !p) return false;
        if (!nodes[nodeId]) nodes[nodeId] = p;
        return true;
    };
    for (const f of features) {
        if (!f || !f.geometry || f.geometry.type !== 'Point') continue;
        const id = nodeIdOfPoint(f);
        const c = f.geometry.coordinates;
        if (id && Array.isArray(c) && c.length >= 2) setNode(id, [c[0], c[1]]);
    }
    const addEdge = (id, fromId, toId, uids) => {
        const from = cleanText(fromId);
        const to = cleanText(toId);
        if (!from || !to || from === to) return;
        const a = from < to ? from : to;
        const b = from < to ? to : from;
        const key = `${a}||${b}`;
        let edge = byKey.get(key);
        if (!edge) {
            edge = {
                id: cleanText(id) || `seg_${a}__${b}`,
                from: a,
                to: b,
                routes: [],
            };
            byKey.set(key, edge);
            edges.push(edge);
        }
        for (const raw of Array.isArray(uids) ? uids : []) {
            const uid = cleanUid(raw);
            if (uid && !edge.routes.includes(uid)) edge.routes.push(uid);
        }
    };
    for (const f of features) {
        if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
        const p = f.properties || {};
        const from = String(p.from || '');
        const to = String(p.to || '');
        const coords = Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : [];
        if (!from || !to || coords.length < 2) continue;
        setNode(from, coords[0]);
        setNode(to, coords[coords.length - 1]);
        const uids = (Array.isArray(p.lines) ? p.lines : [])
            .map((line) => uidFor(line && line.id))
            .filter(Boolean);
        const baseId = cleanText(p.id) || `seg_${from}__${to}`;
        if (coords.length === 2) {
            addEdge(baseId, from, to, uids);
            continue;
        }
        let prev = from;
        for (let i = 1; i < coords.length; i++) {
            const isLast = i === coords.length - 1;
            let nodeId = to;
            if (!isLast) {
                nodeId = `jn:${baseId}:${i}`;
                setNode(nodeId, coords[i]);
            }
            if (prev) addEdge(i === 1 ? baseId : `${baseId}:e${i - 1}`, prev, nodeId, uids);
            prev = nodeId;
        }
    }
    return sanitizeAnchor({ nodes, edges });
}

// Add one route to an anchor: routeStops is the ordered canonical stop id
// sequence; placedNodes holds [lon, lat] for stops missing from the anchor.
// An existing edge between the same stop pair takes the same edge and gets
// the route uid, so a shared pair keeps one line with several lanes.
export function anchorAddRoute(rawAnchor, { routeStops, uid, placedNodes, keepAnchor } = {}) {
    const base = sanitizeAnchor(rawAnchor) || { nodes: {}, edges: [] };
    const routeUid = cleanUid(uid);
    const nodes = {};
    for (const [id, pair] of Object.entries(base.nodes)) nodes[id] = [pair[0], pair[1]];
    const kept = sanitizeAnchor(keepAnchor);
    if (kept) {
        for (const [id, pair] of Object.entries(kept.nodes)) if (!nodes[id]) nodes[id] = [pair[0], pair[1]];
    }
    for (const [rawId, pair] of Object.entries(placedNodes && typeof placedNodes === 'object' ? placedNodes : {})) {
        const id = cleanText(rawId);
        const p = anchorNodePoint(pair);
        if (id && p && !nodes[id]) nodes[id] = p;
    }
    const edges = base.edges.map((edge) => ({ ...edge, routes: [...edge.routes] }));
    const byKey = new Map();
    for (const edge of edges) {
        const a = edge.from < edge.to ? edge.from : edge.to;
        const b = edge.from < edge.to ? edge.to : edge.from;
        byKey.set(`${a}||${b}`, edge);
    }
    const ids = [];
    let last = '';
    for (const entry of Array.isArray(routeStops) ? routeStops : []) {
        const id = cleanText(entry && typeof entry === 'object' ? entry.id : entry);
        if (!id || id === last) continue;
        last = id;
        ids.push(id);
    }
    for (let i = 1; i < ids.length; i++) {
        const aId = ids[i - 1];
        const bId = ids[i];
        if (!aId || !bId || aId === bId) continue;
        if (!nodes[aId] || !nodes[bId]) continue;
        const a = aId < bId ? aId : bId;
        const b = aId < bId ? bId : aId;
        const key = `${a}||${b}`;
        let edge = byKey.get(key);
        if (!edge) {
            edge = { id: `seg_${a}__${b}`, from: a, to: b, routes: [] };
            byKey.set(key, edge);
            edges.push(edge);
        }
        if (routeUid && !edge.routes.includes(routeUid)) edge.routes.push(routeUid);
    }
    return sanitizeAnchor({ nodes, edges });
}

// Remove one route uid from an anchor. Edges with no other route are dropped.
// Node positions stay, so adding the route back keeps every stop in place.
export function anchorRemoveRoute(rawAnchor, uid) {
    const anchor = sanitizeAnchor(rawAnchor);
    const routeUid = cleanUid(uid);
    if (!anchor || !routeUid) return anchor;
    const edges = [];
    for (const edge of anchor.edges) {
        const routes = edge.routes.filter((entry) => entry !== routeUid);
        if (!routes.length) continue;
        edges.push({ ...edge, routes });
    }
    return sanitizeAnchor({ nodes: anchor.nodes, edges });
}

// D5: place one missing stop in an anchor. routes lists each route that
// passes the stop with its nearest placed previous and next stop ids. An
// existing edge between those neighbours loses only this route uid; the
// stop links to each placed neighbour. With no placed neighbour the stop is
// an isolated node at the drop position.
export function anchorPlaceStop(rawAnchor, { stopId, point, routes } = {}) {
    const anchor = sanitizeAnchor(rawAnchor);
    const id = cleanText(stopId);
    const nodePoint = anchorNodePoint(point);
    if (!anchor || !id || !nodePoint) return anchor;
    const nodes = {};
    for (const [nid, pair] of Object.entries(anchor.nodes)) nodes[nid] = [pair[0], pair[1]];
    if (!nodes[id]) nodes[id] = nodePoint;
    const edges = anchor.edges.map((edge) => ({ ...edge, routes: [...edge.routes] }));
    const byKey = new Map();
    const reindex = () => {
        byKey.clear();
        for (const edge of edges) {
            const a = edge.from < edge.to ? edge.from : edge.to;
            const b = edge.from < edge.to ? edge.to : edge.from;
            byKey.set(`${a}||${b}`, edge);
        }
    };
    reindex();
    const removeUid = (aId, bId, uid) => {
        if (!nodes[aId] || !nodes[bId] || aId === bId) return;
        const a = aId < bId ? aId : bId;
        const b = aId < bId ? bId : aId;
        const edge = byKey.get(`${a}||${b}`);
        if (!edge) return;
        edge.routes = edge.routes.filter((entry) => entry !== uid);
        if (edge.routes.length) return;
        const at = edges.indexOf(edge);
        if (at >= 0) edges.splice(at, 1);
        reindex();
    };
    const addUid = (aId, bId, uid) => {
        if (!nodes[aId] || !nodes[bId] || aId === bId) return;
        const a = aId < bId ? aId : bId;
        const b = aId < bId ? bId : aId;
        const key = `${a}||${b}`;
        let edge = byKey.get(key);
        if (!edge) {
            edge = { id: `seg_${a}__${b}`, from: a, to: b, routes: [] };
            byKey.set(key, edge);
            edges.push(edge);
        }
        if (!edge.routes.includes(uid)) edge.routes.push(uid);
    };
    for (const entry of Array.isArray(routes) ? routes : []) {
        if (!entry || typeof entry !== 'object') continue;
        const uid = cleanUid(entry.uid);
        if (!uid) continue;
        const prev = cleanText(entry.prevId);
        const next = cleanText(entry.nextId);
        if (prev && next && nodes[prev] && nodes[next]) removeUid(prev, next, uid);
        if (prev && nodes[prev]) addUid(prev, id, uid);
        if (next && nodes[next]) addUid(id, next, uid);
    }
    return sanitizeAnchor({ nodes, edges });
}

// Rebuild a metro layout GeoJSON from a stored anchor. canonicalById maps a
// canonical stop id to its stop record (label, members, direction metadata);
// routesByUid maps a route uid to { key, label, color }. Edges with no live
// route are dropped; an edge keeps its straight node-to-node shape.
export function metroGeojsonFromAnchor(rawAnchor, context = {}) {
    const anchor = sanitizeAnchor(rawAnchor);
    if (!anchor) return null;
    const canonicalById = context && context.canonicalById ? context.canonicalById : {};
    const routesByUid = context && context.routesByUid ? context.routesByUid : {};
    const lookupStop = (id) => {
        if (!canonicalById || typeof canonicalById !== 'object') return null;
        if (typeof canonicalById.get === 'function') return canonicalById.get(id) || null;
        return canonicalById[id] || null;
    };
    const lines = [];
    const incident = {};
    for (const edge of anchor.edges) {
        const a = anchor.nodes[edge.from];
        const b = anchor.nodes[edge.to];
        if (!a || !b) continue;
        const edgeLines = [];
        const seen = new Set();
        for (const uid of edge.routes) {
            const info = routesByUid && typeof routesByUid === 'object' ? routesByUid[uid] : null;
            if (!info || !info.key) continue;
            const id = String(info.key);
            if (seen.has(id)) continue;
            seen.add(id);
            edgeLines.push({
                id,
                label: String(info.label || id),
                color: String(info.color || '0d6efd').replace(/^#/, ''),
            });
        }
        if (!edgeLines.length) continue;
        edgeLines.sort((x, y) => x.id.localeCompare(y.id));
        for (const nodeId of [edge.from, edge.to]) {
            if (!incident[nodeId]) incident[nodeId] = new Set();
            for (const line of edgeLines) incident[nodeId].add(line.id);
        }
        lines.push({
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: [a, b] },
            properties: {
                id: edge.id || `seg_${edge.from}__${edge.to}`,
                from: edge.from,
                to: edge.to,
                lines: edgeLines,
            },
        });
    }
    const points = [];
    for (const [id, pair] of Object.entries(anchor.nodes)) {
        const stop = lookupStop(id);
        if (!stop) continue;
        const routes = incident[id] ? [...incident[id]] : (Array.isArray(stop.routeIds) ? stop.routeIds.map(String) : []);
        if (!routes.length && !stop) continue;
        points.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [pair[0], pair[1]] },
            properties: {
                id,
                station_id: id,
                station_label: stop.label || id,
                label: stop.label || id,
                waypoint: false,
                explicitGroup: !!stop.explicitGroup,
                members: Array.isArray(stop.members) ? [...stop.members] : [],
                bidirectional: !!stop.bidirectional,
                oneWay: !!stop.oneWay,
                terminal: !!stop.terminal,
                isEnd: !!stop.terminal,
                throughService: !!stop.throughService,
                routeIds: routes,
                oneWayByRoute: { ...(stop.oneWayByRoute || {}) },
                nextStopByRoute: { ...(stop.nextStopByRoute || {}) },
                endByRoute: { ...(stop.endByRoute || {}) },
                stopType: stop.stopType || 'bus',
            },
        });
    }
    if (!points.length) return null;
    return { type: 'FeatureCollection', properties: {}, features: [...points, ...lines] };
}
