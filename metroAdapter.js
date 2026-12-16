// metroAdapter.js — workspace <-> canonical Metro GeoJSON.
//
// Pure functions, no DOM. The GeoJSON seam is [lon, lat]; the workspace now
// stores segment paths in that same [lon, lat] order (v29 coordinate fix),
// so no flip happens at this seam. Canonical stop IDs are derived from the
// sorted member stop IDs so they stay stable across reloads, reorderings
// and array layouts.

export const AUTO_CLUSTER_MAX_DIST_M = 200;
export const AUTO_CLUSTER_MAX_DIAMETER_M = 250;
export const SEGMENT_SPLIT_THRESHOLD_M = 30;
// Same-name stops within this distance are the same place even without route links.
const SAME_PLACE_RADIUS_M = 250;

import { normalizeService, serviceStats } from './serviceSchedule.js';

// Headway/frequency for LOOM layout weighting (Task 5). Reuses the one service
// expansion: headway modes use their (band-aware) mean headway, timetables and
// duties use the mean gap between departures. fleet/basic need a cycle time
// this adapter does not have, so they stay null rather than a fabricated value.
function loomServiceStats(service) {
  const raw = service && service.base ? service.base : service;
  if (!raw || typeof raw !== 'object') return { headwayMin: null, frequency: null };
  const svc = normalizeService(raw);
  if (svc.mode === 'fleet' || svc.mode === 'basic') return { headwayMin: null, frequency: null };
  const stats = serviceStats(svc);
  const headwayMin = Number.isFinite(stats.meanHeadway) && stats.meanHeadway > 0 ? stats.meanHeadway : null;
  return { headwayMin, frequency: headwayMin !== null ? 60 / headwayMin : null };
}


const DIRECTIONAL_SUFFIX_RE = /\s*\((нечётная|нечетная|чётная|четная|в город|из города|в центр|из центра|обратно|туда|оттуда)\)\s*$/iu;

const PAREN_TEXT_RE = /\([^)]*\)/g;

export function normalizeStopName(name) {
  if (name === undefined || name === null) return '';
  // Drop every parenthesised part (directional or not), then fold case, ё and spaces.
  let s = String(name).replace(PAREN_TEXT_RE, ' ');
  s = s.replace(/ё/gi, 'е');
  s = s.toLowerCase();
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

// Label for an automatic group: the base name without parenthesised text.
function autoClusterLabel(name) {
  const raw = String(name ?? '').trim();
  const base = raw.replace(PAREN_TEXT_RE, ' ').replace(/\s+/g, ' ').trim();
  return base || stripDirectionalSuffix(raw) || raw;
}

export function stripDirectionalSuffix(name) {
  if (name === undefined || name === null) return '';
  let s = String(name);
  let prev;
  do {
    prev = s;
    s = s.replace(DIRECTIONAL_SUFFIX_RE, '');
  } while (s !== prev);
  return s.replace(/\s+/g, ' ').trim();
}

export function hasDirectionalSuffix(name) {
  return DIRECTIONAL_SUFFIX_RE.test(String(name || ''));
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371008.8;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function fnv1a(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function stableCanonicalId(stopIds) {
  const sorted = [...new Set(stopIds.map(String))].sort();
  const joined = sorted.join('|');
  const a = fnv1a(joined).toString(16).padStart(8, '0');
  const b = fnv1a(joined, 0x9e3779b9).toString(16).padStart(8, '0');
  return `cs_${a}${b}`;
}

export function hashString(str) {
  const a = fnv1a(str).toString(16).padStart(8, '0');
  const b = fnv1a(str, 0x9e3779b9).toString(16).padStart(8, '0');
  return `${a}${b}`;
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function toIdSet(value) {
  if (!value) return new Set();
  if (Array.isArray(value)) return new Set(value.map(String));
  if (typeof value === 'object') return new Set(Object.keys(value).map(String));
  return new Set();
}

function normalizeStationGroups(stationGroups) {
  const out = [];
  if (!stationGroups) return out;
  // stationGroups are now always an array of { id, label, stopIds } objects.
  // Old object-format groups are handled by the v29→v30 migration.
  if (Array.isArray(stationGroups)) {
    for (const g of stationGroups) {
      if (!g || typeof g !== 'object') continue;
      const ids = g.stopIds || g.members || g.stops || [];
      if (Array.isArray(ids) && ids.length) {
        out.push({ id: g.id ? String(g.id) : '', label: g.label !== undefined ? String(g.label) : '', stopIds: ids.map(String) });
      }
    }
  }
  return out;
}

export function getVisibleRoutes(workspace) {
  const routes = [];
  const operators = (workspace && workspace.operators) || {};
  for (const opKey of Object.keys(operators).sort()) {
    const op = operators[opKey];
    if (!op || op.visible === false) continue;
    const opRoutes = op.routes || {};
    for (const routeKey of Object.keys(opRoutes).sort()) {
      const route = opRoutes[routeKey];
      if (!route || route.visible === false) continue;
      const refs = Array.isArray(route.stopRefs) ? route.stopRefs : [];
      const refList = refs
        .map((r) => (typeof r === 'string' ? { id: r, isEndStop: false } : (r && r.id !== undefined && r.id !== null ? { id: String(r.id), isEndStop: !!r.isEndStop } : null)))
        .filter(Boolean);
      const stopIds = refList.map((r) => r.id);
      routes.push({
        opKey,
        routeKey,
        id: `${opKey}||${routeKey}`,
        label: routeKey,
        color: route.color || '0d6efd',
        stopIds,
        refs: refList,
        route,
      });
    }
  }
  return routes;
}

function canonicalStopFromMembers(id, members, { label, waypoint = false, explicitGroup = false, explicitLabel = '' } = {}) {
  const lat = members.reduce((s, m) => s + m.lat, 0) / members.length;
  const lon = members.reduce((s, m) => s + m.lon, 0) / members.length;
  const fallbackLabel = stripDirectionalSuffix(members[0].name || '') || `Stop ${members[0].id}`;
  return {
    id,
    label: waypoint ? '' : (explicitLabel || label || fallbackLabel),
    lat,
    lon,
    waypoint,
    members: members.map((m) => m.id).sort(),
    explicitGroup,
    stopType: members.some((m) => (m.stopType || 'bus') === 'tram')
      ? (members.every((m) => (m.stopType || 'bus') === 'tram') ? 'tram' : 'mixed')
      : 'bus',
    groupId: explicitGroup ? (id) : null,
    memberDetails: members.map((m) => ({
      id: m.id,
      name: m.name || '',
      lat: m.lat,
      lon: m.lon,
      isWaypoint: !!m.isWaypoint,
      stopType: m.stopType || 'bus',
    })),
  };
}

/**
 * Build canonical stops without mutating the workspace.
 * Returns { stops, byId, stopToCanonical, routeRefs, stats }.
 */
export function buildCanonicalStops(workspace, options = {}) {
  // Same normalized names now group at any distance; the old distance options
  // are accepted for callers but no longer split a name bucket.
  const stopDatabase = (workspace && workspace.stopDatabase) || {};
  const unmerged = toIdSet(workspace && workspace.unmergedStops);
  const groups = normalizeStationGroups(workspace && workspace.stationGroups);

  const rawStops = [];
  for (const id of Object.keys(stopDatabase).sort()) {
    const s = stopDatabase[id];
    if (!s) continue;
    // Waypoints are not stops and do not belong in the topological scheme.
    if (s.isWaypoint) continue;
    const lat = Number(s.lat);
    const lon = Number(s.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    rawStops.push({
      id: String(id),
      name: s.name || '',
      lat,
      lon,
      isWaypoint: !!s.isWaypoint,
      stopType: s.stopType || 'bus',
      raw: s,
    });
  }
  const rawById = new Map(rawStops.map((s) => [s.id, s]));
  const assigned = new Set();
  const clusters = [];

  // 1. Explicit stationGroups first. Waypoints stay individual by rule.
  for (const g of groups) {
    const memberStops = [];
    for (const id of g.stopIds) {
      if (assigned.has(id)) continue;
      const raw = rawById.get(id);
      if (!raw || raw.isWaypoint) continue;
      memberStops.push(raw);
      assigned.add(id);
    }
    if (!memberStops.length) continue;
    memberStops.sort((a, b) => a.id.localeCompare(b.id));
    const canonicalId = stableCanonicalId(memberStops.map((m) => m.id));
    clusters.push(canonicalStopFromMembers(canonicalId, memberStops, {
      explicitGroup: true,
      explicitLabel: g.label || '',
      label: g.label || '',
    }));
  }

  // 2. Unmerged stops are individual nodes.
  for (const raw of rawStops) {
    if (assigned.has(raw.id)) continue;
    if (unmerged.has(raw.id)) {
      assigned.add(raw.id);
      const canonicalId = stableCanonicalId([raw.id]);
      clusters.push(canonicalStopFromMembers(canonicalId, [raw], {
        label: raw.name || '',
      }));
    }
  }

  // 3. Auto-cluster the rest by normalized name, at any distance. Two members
  // join the same cluster only when their topology agrees:
  //  - same-name stops consecutive on one route stay apart (merging would drop a link);
  //  - farther apart than SAME_PLACE_RADIUS_M, they need a shared normalized
  //    neighbour name, so paired platforms join but same-name stops in
  //    different places stay separate.
  const pairKey = (a, b) => (a < b ? `${a}||${b}` : `${b}||${a}`);
  const forbiddenPairs = new Set();
  const neighborsById = new Map();
  for (const route of getVisibleRoutes(workspace)) {
    const ids = (route.stopIds || []).map(String);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!id) continue;
      if (!neighborsById.has(id)) neighborsById.set(id, new Set());
      const near = neighborsById.get(id);
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= ids.length) continue;
        const nid = ids[j];
        if (!nid || nid === id) continue;
        const nr = rawById.get(nid);
        const nname = nr ? normalizeStopName(nr.name) : '';
        if (nname) near.add(nname);
        if (j === i + 1) {
          const a = rawById.get(id);
          const b = nr;
          if (!a || !b) continue;
          const na = normalizeStopName(a.name);
          if (!na || na !== normalizeStopName(b.name)) continue;
          forbiddenPairs.add(pairKey(id, nid));
        }
      }
    }
  }
  const samePlace = (a, b) => haversineMeters(a.lat, a.lon, b.lat, b.lon) <= SAME_PLACE_RADIUS_M;
  const shareNeighbor = (a, b) => {
    const na = neighborsById.get(a.id);
    const nb = neighborsById.get(b.id);
    if (!na || !nb || !na.size || !nb.size) return false;
    for (const n of na) if (nb.has(n)) return true;
    return false;
  };
  const canJoin = (a, b) => {
    if (forbiddenPairs.has(pairKey(a.id, b.id))) return false;
    return samePlace(a, b) || shareNeighbor(a, b);
  };
  const buckets = new Map();
  for (const raw of rawStops) {
    if (assigned.has(raw.id)) continue;
    const norm = normalizeStopName(raw.name);
    if (!norm) {
      assigned.add(raw.id);
      clusters.push(canonicalStopFromMembers(stableCanonicalId([raw.id]), [raw], { label: raw.name || '' }));
      continue;
    }
    if (!buckets.has(norm)) buckets.set(norm, []);
    buckets.get(norm).push(raw);
  }
  for (const norm of [...buckets.keys()].sort()) {
    const bucket = buckets.get(norm).sort((a, b) => a.id.localeCompare(b.id));
    const localClusters = [];
    for (const raw of bucket) {
      let placed = false;
      for (const cluster of localClusters) {
        if (cluster.some((m) => !canJoin(raw, m))) continue;
        cluster.push(raw);
        placed = true;
        break;
      }
      if (!placed) localClusters.push([raw]);
    }
    for (const members of localClusters) {
      for (const m of members) assigned.add(m.id);
      members.sort((a, b) => a.id.localeCompare(b.id));
      const canonicalId = stableCanonicalId(members.map((m) => m.id));
      const label = members.length > 1
        ? autoClusterLabel(members[0].name || '')
        : stripDirectionalSuffix(members[0].name || '');
      clusters.push(canonicalStopFromMembers(canonicalId, members, { label }));
    }
  }

  clusters.sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map();
  const stopToCanonical = {};
  for (const c of clusters) {
    byId.set(c.id, c);
    for (const memberId of c.members) stopToCanonical[memberId] = c.id;
  }

  // 4. Directional metadata from visible routes.
  const routes = getVisibleRoutes(workspace);
  const routeRefs = new Map(); // canonicalId -> occurrences
  for (const c of clusters) routeRefs.set(c.id, []);
  for (const route of routes) {
    const rawRefs = Array.isArray(route.refs) && route.refs.length
      ? route.refs
      : route.stopIds.map((id) => ({ id, isEndStop: false }));
    const seq = [];
    for (const rawRef of rawRefs) {
      const cid = stopToCanonical[rawRef.id];
      if (!cid) continue;
      const rawId = String(rawRef.id);
      // Skip consecutive duplicates created by merged stops (keep an end flag if one carries it).
      if (seq.length && seq[seq.length - 1].cid === cid) {
        if (rawRef.isEndStop) seq[seq.length - 1].isEndStop = true;
        seq[seq.length - 1].rawIds.add(rawId);
        continue;
      }
      seq.push({ cid, isEndStop: !!rawRef.isEndStop, rawIds: new Set([rawId]) });
    }
    for (let i = 0; i < seq.length; i++) {
      const cid = seq[i].cid;
      let next = null;
      for (let j = i + 1; j < seq.length; j++) { if (seq[j].cid !== cid) { next = seq[j].cid; break; } }
      let prev = null;
      for (let j = i - 1; j >= 0; j--) { if (seq[j].cid !== cid) { prev = seq[j].cid; break; } }
      routeRefs.get(cid).push({
        routeId: route.id, opKey: route.opKey, routeKey: route.routeKey,
        rawIds: [...seq[i].rawIds], index: i, prev, next, isEndStop: seq[i].isEndStop,
      });
    }
  }

  for (const c of clusters) {
    const refs = routeRefs.get(c.id) || [];
    const routeIds = [...new Set(refs.map((r) => r.routeId))].sort();
    const sigs = new Set(refs.map((r) => `${r.prev || ''}>${r.next || ''}`));
    let reverseSeen = false;
    for (const r of refs) {
      const rev = `${r.next || ''}>${r.prev || ''}`;
      if ((r.prev || r.next) && sigs.has(rev) && rev !== `${r.prev || ''}>${r.next || ''}`) reverseSeen = true;
      if ((r.prev && r.prev !== '' && r.next && r.next !== '') && sigs.has(rev)) {
        // interior traversal whose reverse also exists
        if (r.prev !== r.next) reverseSeen = true;
      }
    }
    // One-way is a property of a route at a stop, not of the stop alone.
    // A route serves the stop both ways when it visits it in reverse order or
    // uses more than one platform of the merged stop (odd/even sides etc.).
    const oneWayByRoute = {};
    const nextStopByRoute = {};
    const endByRoute = {};
    const refsByRoute = new Map();
    for (const r of refs) {
      if (!refsByRoute.has(r.routeId)) refsByRoute.set(r.routeId, []);
      refsByRoute.get(r.routeId).push(r);
    }
    for (const [rid, rs] of refsByRoute) {
      // Per route: explicit end flag, or any occurrence at the start/end of
      // the route sequence (even if the stop also appears inside the route).
      const routeAtEnd = rs.some((r) => !r.prev || !r.next);
      endByRoute[rid] = rs.some((r) => r.isEndStop) || routeAtEnd;
      const routeSigs = new Set(rs.map((r) => `${r.prev || ''}>${r.next || ''}`));
      let routeReverse = false;
      for (const r of rs) {
        const rev = `${r.next || ''}>${r.prev || ''}`;
        if ((r.prev || r.next) && routeSigs.has(rev) && rev !== `${r.prev || ''}>${r.next || ''}`) routeReverse = true;
        if (r.prev && r.next && routeSigs.has(rev) && r.prev !== r.next) routeReverse = true;
      }
      const rawIds = new Set();
      for (const r of rs) for (const rawId of r.rawIds || []) rawIds.add(String(rawId));
      const isOneWay = !(routeReverse || rawIds.size > 1);
      oneWayByRoute[rid] = isOneWay;
      nextStopByRoute[rid] = isOneWay && rs.length ? (rs[0].next || null) : null;
    }
    // Opposite-direction member names merged together also mean bidirectional.
    const hasOddEven = c.memberDetails.some((m) => /неч[её]тн/i.test(m.name)) && c.memberDetails.some((m) => /(?<!не)ч[её]тн/i.test(m.name));
    const hasInOut = c.memberDetails.some((m) => /в город|в центр/i.test(m.name)) && c.memberDetails.some((m) => /из города|из центра/i.test(m.name));
    const through = refs.some((r) => r.prev && r.next);
    const anyRouteBidirectional = Object.values(oneWayByRoute).some((v) => !v);
    const bidirectional = reverseSeen || anyRouteBidirectional || hasOddEven || hasInOut;
    c.bidirectional = bidirectional;
    c.oneWay = !bidirectional && routeIds.length > 0;
    c.oneWayByRoute = oneWayByRoute;
    c.nextStopByRoute = nextStopByRoute;
    c.endByRoute = endByRoute;
    c.throughService = through;
    // Explicit stopRefs.isEndStop marks a terminal, and a route endpoint is a
    // terminal too, even when another stop on the same route carries the flag.
    c.terminal = Object.values(endByRoute).some(Boolean);
    c.routeIds = routeIds;
    c.directionRefs = refs;
    c.referenceCount = refs.length;
  }

  return {
    stops: clusters,
    byId,
    stopToCanonical,
    routeRefs,
    routes,
    stats: {
      inputStops: rawStops.length,
      canonicalStops: clusters.length,
      mergedGroups: clusters.filter((c) => c.members.length > 1).length,
      waypoints: clusters.filter((c) => c.waypoint).length,
      explicitGroups: clusters.filter((c) => c.explicitGroup).length,
    },
  };
}

export function inspectCanonicalStops(workspace, options = {}) {
  const c = buildCanonicalStops(workspace, options);
  return {
    stats: c.stats,
    groups: c.stops
      .filter((s) => s.members.length > 1 || s.explicitGroup || s.waypoint)
      .map((s) => ({
        id: s.id,
        label: s.label,
        lat: s.lat,
        lon: s.lon,
        waypoint: s.waypoint,
        explicitGroup: s.explicitGroup,
        members: s.members,
        bidirectional: s.bidirectional,
        routeIds: s.routeIds,
      })),
    stopToCanonical: { ...c.stopToCanonical },
  };
}

function isOverrideEntry(entry) {
  return entry && !Array.isArray(entry) && Array.isArray(entry.path);
}

function candidatePaths(workspace, stopA, stopB) {
  // stopA/stopB are now canonical IDs (cs_...), used directly as cache/override keys.
  const overrides = (workspace && workspace.segmentOverrides) || {};
  const cache = (workspace && workspace.segmentCache) || {};
  const keys = [`${stopA}||${stopB}`, `${stopB}||${stopA}`];
  const overridePaths = [];
  const cachePaths = [];
  for (const k of keys) {
    const o = overrides[k];
    if (Array.isArray(o)) overridePaths.push(o);
    else if (isOverrideEntry(o)) overridePaths.push(o.path);
    const c = cache[k];
    if (Array.isArray(c)) cachePaths.push(c);
  }
  const valid = (arr) => Array.isArray(arr) && arr.length >= 2 && arr.every((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])));
  const pickLongest = (list) => {
    const paths = list.filter(valid);
    if (!paths.length) return null;
    return paths.sort((a, b) => b.length - a.length)[0];
  };
  // Priority: overrides > cache. Conflicts resolve to the longest polyline.
  return pickLongest(overridePaths) || pickLongest(cachePaths);
}

function toLonLatPolyline(path, start, end) {
  // path is already [lon, lat] (GeoJSON order) from cache/overrides;
  // no flip needed. Pin endpoints to canonical station coordinates.
  const first = [start.lon, start.lat];
  const last = [end.lon, end.lat];
  if (path.length < 2) return [first, last];
  const coords = [...path];
  coords[0] = first;
  coords[coords.length - 1] = last;
  return coords;
}

function nearestCanonicalStop(lon, lat, stops, excludeIds, thresholdM) {
  let best = null;
  let bestDist = thresholdM;
  for (const s of stops) {
    if (excludeIds.has(s.id)) continue;
    const d = haversineMeters(lat, lon, s.lat, s.lon);
    if (d <= bestDist) {
      best = s;
      bestDist = d;
    }
  }
  return best;
}

function pointToSegmentMeters(plat, plon, alat, alon, blat, blon) {
  const latRad = ((alat + blat) / 2) * Math.PI / 180;
  const kx = Math.cos(latRad) * 111195;
  const ky = 111195;
  const ax = alon * kx, ay = alat * ky;
  const bx = blon * kx, by = blat * ky;
  const px = plon * kx, py = plat * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return { dist: Math.hypot(px - ax, py - ay), t: 0 };
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return { dist: Math.hypot(px - cx, py - cy), t };
}

function splitPolylineAtStops(coords, fromStop, toStop, stops, thresholdM) {
  const exclude = new Set([fromStop.id, toStop.id]);
  // Build a vertex list with possible snaps: existing interior vertices near a
  // canonical stop, plus stops whose perpendicular projection falls on a segment
  // and within the threshold. This lets a straight segment split at a nearby stop.
  const marked = [{ coord: [fromStop.lon, fromStop.lat], stopId: fromStop.id }];
  const candidates = stops.filter((s) => !exclude.has(s.id));

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const hits = [];
    for (const s of candidates) {
      if (exclude.has(s.id)) continue;
      if (i === 0 && s.id === fromStop.id) continue;
      if (i === coords.length - 2 && s.id === toStop.id) continue;
      const { dist, t } = pointToSegmentMeters(s.lat, s.lon, a[1], a[0], b[1], b[0]);
      if (dist <= thresholdM && t > 0.001 && t < 0.999) {
        hits.push({ t, s });
      }
    }
    hits.sort((h1, h2) => h1.t - h2.t);
    for (const h of hits) {
      if (h.s.id === fromStop.id || h.s.id === toStop.id) continue;
      if (marked.some((m) => m.stopId === h.s.id)) continue;
      exclude.add(h.s.id);
      marked.push({ coord: [h.s.lon, h.s.lat], stopId: h.s.id });
    }
    if (i < coords.length - 2) marked.push({ coord: coords[i + 1], stopId: null });
  }
  marked.push({ coord: [toStop.lon, toStop.lat], stopId: toStop.id });

  const result = [];
  let startIdx = 0;
  for (let i = 1; i < marked.length; i++) {
    if (marked[i].stopId) {
      const seg = marked.slice(startIdx, i + 1).map((m) => m.coord);
      if (seg.length >= 2) {
        result.push({ from: marked[startIdx].stopId, to: marked[i].stopId, coords: seg });
      }
      startIdx = i;
    }
  }
  return result;
}

// Route colours are stored without '#'. Strip a leading '#' here as well, so
// an old workspace that still holds '#0d6efd' is sent as '0d6efd' to LOOM.
export function normalizeLoomColor(color) {
  return String(color || '0d6efd').trim().replace(/^#/, '');
}

/**
 * Convert a workspace into the canonical GeoJSON sent to the backend.
 * Features: Point per canonical stop, LineString per deduplicated undirected pair.
 */
export function workspaceToLoomGeoJSON(workspace, options = {}) {
  const canonical = buildCanonicalStops(workspace, options);
  const splitThreshold = options.segmentSplitThresholdM ?? SEGMENT_SPLIT_THRESHOLD_M;
  const stops = canonical.stops;
  const features = [];

  for (const s of stops) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      properties: {
        id: s.id,
        station_id: s.id,
        station_label: s.waypoint ? '' : s.label,
        label: s.waypoint ? '' : s.label,
        waypoint: !!s.waypoint,
        explicitGroup: !!s.explicitGroup,
        members: [...s.members],
        bidirectional: !!s.bidirectional,
        oneWay: !!s.oneWay,
        terminal: !!s.terminal,
        isEnd: !!s.terminal,
        throughService: !!s.throughService,
        routeIds: [...(s.routeIds || [])],
        oneWayByRoute: { ...(s.oneWayByRoute || {}) },
        nextStopByRoute: { ...(s.nextStopByRoute || {}) },
        endByRoute: { ...(s.endByRoute || {}) },
        stopType: s.stopType || 'bus',
      },
    });
  }

  const edgeMap = new Map();
  const addEdge = (fromId, toId, coords, line) => {
    if (fromId === toId) return;
    const [a, b] = fromId < toId ? [fromId, toId] : [toId, fromId];
    // Keep coordinates oriented a -> b; flip if this call came reversed.
    let oriented = coords;
    if (fromId !== a) oriented = [...coords].reverse();
    const key = `${a}||${b}`;
    let edge = edgeMap.get(key);
    if (!edge) {
      edge = {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: oriented },
        properties: { id: `seg_${a}__${b}`, from: a, to: b, lines: [] },
      };
      edgeMap.set(key, edge);
    } else if (oriented.length > edge.geometry.coordinates.length) {
      // Another route uses the same pair with a longer polyline: keep the longer one.
      edge.geometry.coordinates = oriented;
    }
    if (line && !edge.properties.lines.some((l) => l.id === line.id)) {
      edge.properties.lines.push({ ...line });
    }
  };

  const routes = canonical.routes || getVisibleRoutes(workspace);
  for (const route of routes) {
    const { headwayMin, frequency: freq } = loomServiceStats(route.route?.service);
    const line = {
      id: route.id,
      label: route.label,
      color: normalizeLoomColor(route.color),
      headwayMin,
      frequency: freq,
    };
    const seq = [];
    for (const rawId of route.stopIds) {
      const cid = canonical.stopToCanonical[rawId];
      if (!cid) continue;
      if (seq.length && seq[seq.length - 1] === cid) continue;
      seq.push(cid);
    }
    for (let i = 0; i < seq.length - 1; i++) {
      const fromStop = canonical.byId.get(seq[i]);
      const toStop = canonical.byId.get(seq[i + 1]);
      if (!fromStop || !toStop) continue;
      // Segment cache keys are canonical IDs; lookup directly, no fragile mapping.
      const path = candidatePaths(workspace, fromStop.id, toStop.id);
      const coords = path ? toLonLatPolyline(path, fromStop, toStop) : [[fromStop.lon, fromStop.lat], [toStop.lon, toStop.lat]];
      if (splitThreshold > 0) {
        const parts = splitPolylineAtStops(coords, fromStop, toStop, stops, splitThreshold);
        for (const part of parts) addEdge(part.from, part.to, part.coords, line);
      } else {
        addEdge(fromStop.id, toStop.id, coords, line);
      }
    }
  }
  for (const edge of edgeMap.values()) {
    edge.properties.lines.sort((a, b) => a.id.localeCompare(b.id));
    features.push(edge);
  }
  const cleanOptions = {};
  if (options && typeof options.gridSize === 'string') cleanOptions.gridSize = options.gridSize;
  if (options && typeof options.baseGraph === 'string') cleanOptions.baseGraph = options.baseGraph;
  if (options && Number.isFinite(Number(options.maxGridDist))) cleanOptions.maxGridDist = Number(options.maxGridDist);
  // layout option — from nested options.options.layout or top-level options.layout
  const nestedOptions = (options && typeof options.options === 'object' && options.options) ? options.options : {};
  const layout = nestedOptions.layout || (options && options.layout);
  if (layout) cleanOptions.layout = layout;
  for (const key of ['maxAggrDist', 'geoPen']) {
    const nestedValue = nestedOptions[key];
    const topValue = options ? options[key] : undefined;
    const value = nestedValue !== undefined && nestedValue !== null && nestedValue !== ''
      ? nestedValue : topValue;
    if (value === undefined || value === null || value === '') continue;
    const num = Number(value);
    if (Number.isFinite(num)) cleanOptions[key] = num;
  }
  return {
    type: 'FeatureCollection',
    properties: Object.keys(cleanOptions).length ? { options: cleanOptions } : {},
    features,
  };
}


/**
 * Defensive metadata reattachment for LOOM output (the backend does this too).
 * Points are matched by station_id and get their input properties back; edge
 * endpoints are remapped from unstable LOOM pointer ids to canonical ids.
 */
export function reattachLoomOutput(input, output) {
  if (!output || !Array.isArray(output.features)) return output;
  const inputById = new Map();
  for (const f of (input && input.features) || []) {
    if (f && f.geometry && f.geometry.type === 'Point') {
      const p = f.properties || {};
      const id = String(p.station_id || p.id || '');
      if (id) inputById.set(id, p);
    }
  }
  const pointerToCanonical = new Map();
  const features = [];
  for (const f of output.features) {
    if (!f || !f.geometry) continue;
    if (f.geometry.type === 'Point') {
      const p = f.properties || {};
      const cid = String(p.station_id || '');
      if (p.id !== undefined) pointerToCanonical.set(String(p.id), cid);
      const original = inputById.get(cid) || {};
      features.push({
        ...f,
        properties: {
          ...original,
          ...p,
          id: cid || String(original.id || p.id || ''),
          station_id: cid || String(original.station_id || original.id || ''),
          station_label: original.station_label !== undefined ? original.station_label : (p.station_label || ''),
        },
      });
    } else if (f.geometry.type === 'LineString') {
      const p = f.properties || {};
      features.push({
        ...f,
        properties: {
          ...p,
          from: pointerToCanonical.get(String(p.from)) || p.from,
          to: pointerToCanonical.get(String(p.to)) || p.to,
          lines: Array.isArray(p.lines) ? p.lines : [],
        },
      });
    } else {
      features.push(f);
    }
  }
  return { ...output, features };
}

export function canonicalHash(geojsonOrWorkspace, extra = '') {
  let geojson = geojsonOrWorkspace;
  if (!geojson || geojson.type !== 'FeatureCollection') {
    geojson = workspaceToLoomGeoJSON(geojsonOrWorkspace || {});
  }
  const points = [];
  const edges = [];
  for (const f of geojson.features || []) {
    if (!f || !f.geometry) continue;
    if (f.geometry.type === 'Point') {
      const p = f.properties || {};
      points.push({
        id: String(p.station_id || p.id || ''),
        lon: Math.round(Number(f.geometry.coordinates[0]) * 1e6) / 1e6,
        lat: Math.round(Number(f.geometry.coordinates[1]) * 1e6) / 1e6,
        label: p.station_label || '',
      });
    } else if (f.geometry.type === 'LineString') {
      const p = f.properties || {};
      edges.push({
        from: String(p.from || ''),
        to: String(p.to || ''),
        coords: (f.geometry.coordinates || []).map((c) => [Math.round(Number(c[0]) * 1e6) / 1e6, Math.round(Number(c[1]) * 1e6) / 1e6]),
        lines: (p.lines || []).map((l) => ({ id: l.id, label: l.label, color: l.color })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
      });
    }
  }
  points.sort((a, b) => a.id.localeCompare(b.id));
  edges.sort((a, b) => (a.from + '|' + a.to).localeCompare(b.from + '|' + b.to));
  return hashString(stableStringify({ points, edges, extra }));
}
