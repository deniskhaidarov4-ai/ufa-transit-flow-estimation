// redundancy.js — pure comparison arithmetic for Stats › Redundancy analysis.
//
// No state, DOM or solver imports: every figure arrives as stop lists, place sets or a
// route OD object (allocation.js's own shape), so the same functions the panel calls can be
// checked without a browser.
//
// The ridership bar has four parts, from left to right:
//   exclusive Route 1 | contested, allocated to Route 1 | contested, allocated to Route 2 | exclusive Route 2
// "Contested" means the same origin-place -> destination-place pair is served by both routes
// (od.servedPlacePairs), so the model's allocation between them is a choice rather than a monopoly.
// The network distance uses the same weighted share: (contested total) / (Route 1 + Route 2 total).

const EARTH_RADIUS_KM = 6371;

function clamp01(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, n));
}

function sortIds(ids) {
    return ids.slice().sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
}

/** Great-circle distance in km. Same formula the old catchment comparison used. */
export function haversineKm(lat1, lon1, lat2, lon2) {
    const rad = (deg) => (Number(deg) * Math.PI) / 180;
    const dLat = rad(Number(lat2) - Number(lat1));
    const dLon = rad(Number(lon2) - Number(lon1));
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
        + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

/**
 * Compare the 400 m catchments of two routes' stops.
 * Each stop of route A matches the first stop of route B within `radiusKm` (the old modal's rule).
 * `shareB` counts every distinct stop of B that matched at least one stop of A.
 */
export function catchmentOverlap(stopsA, stopsB, radiusKm = 0.4) {
    const aList = Array.isArray(stopsA) ? stopsA : [];
    const bList = Array.isArray(stopsB) ? stopsB : [];
    const radius = Number.isFinite(Number(radiusKm)) && Number(radiusKm) >= 0 ? Number(radiusKm) : 0.4;
    const overlaps = [];
    const matchedB = new Set();
    for (const a of aList) {
        for (let j = 0; j < bList.length; j++) {
            const b = bList[j];
            const distKm = haversineKm(a.lat, a.lon, b.lat, b.lon);
            if (distKm <= radius + 1e-12) {
                overlaps.push({
                    aId: a.id, aName: a.name || a.id || '?',
                    bId: b.id, bName: b.name || b.id || '?',
                    distKm
                });
                matchedB.add(j);
                break;
            }
        }
    }
    return {
        radiusKm: radius,
        totalA: aList.length,
        totalB: bList.length,
        overlaps,
        matchedA: overlaps.length,
        matchedB: matchedB.size,
        shareA: aList.length ? overlaps.length / aList.length : null,
        shareB: bList.length ? matchedB.size / bList.length : null
    };
}

/**
 * Split every distinct stop of two routes into five disjoint categories:
 *   both     — the same stop is used by both routes (0 m);
 *   near400  — another stop on the other route is within `radiusKm` (0–400 m);
 *   share800 — another stop on the other route is within 2 × `radiusKm` (400–800 m);
 *   uniqueA  — no stop of route B is within 800 m;
 *   uniqueB  — no stop of route A is within 800 m.
 * A stop that is not shared is classified by its nearest stop on the other route.
 * Counts sum to the union of distinct stops; route totals count distinct stops per route.
 * `rows` has one entry per distinct stop; `pairs` has one table row with both routes' stop names.
 */
export function catchmentCategories(stopsA, stopsB, radiusKm = 0.4) {
    const radius = Number.isFinite(Number(radiusKm)) && Number(radiusKm) >= 0 ? Number(radiusKm) : 0.4;
    const wide = radius * 2;
    const dedupe = (list, prefix) => {
        const seen = new Set();
        const out = [];
        const arr = Array.isArray(list) ? list : [];
        for (let i = 0; i < arr.length; i++) {
            const stop = arr[i];
            if (!stop) continue;
            const rawId = stop.id != null ? String(stop.id) : '';
            const id = rawId || `${prefix}${i}`;
            if (seen.has(id)) continue;
            seen.add(id);
            out.push({ id, name: stop.name || rawId || '?', lat: stop.lat, lon: stop.lon });
        }
        return out;
    };
    const aStops = dedupe(stopsA, 'a');
    const bStops = dedupe(stopsB, 'b');
    const aIds = new Set(aStops.map((s) => s.id));
    const bIds = new Set(bStops.map((s) => s.id));

    const nearestOn = (stop, others) => {
        let best = null;
        for (const other of others) {
            const distKm = haversineKm(stop.lat, stop.lon, other.lat, other.lon);
            if (!best || distKm < best.distKm) best = { stop: other, distKm };
        }
        return best;
    };

    const rows = [];
    const addStop = (stop, inA, inB) => {
        if (inA && inB) {
            rows.push({
                id: stop.id, name: stop.name, inA: true, inB: true, route: 'both',
                category: 'both', nearestId: stop.id, nearestName: stop.name, distanceKm: 0
            });
            return;
        }
        const nearest = nearestOn(stop, inA ? bStops : aStops);
        let category;
        if (nearest && nearest.distKm <= radius + 1e-12) category = 'near400';
        else if (nearest && nearest.distKm <= wide + 1e-12) category = 'share800';
        else category = inA ? 'uniqueA' : 'uniqueB';
        rows.push({
            id: stop.id, name: stop.name, inA, inB, route: inA ? 'a' : 'b', category,
            nearestId: nearest ? nearest.stop.id : null,
            nearestName: nearest ? nearest.stop.name : '',
            distanceKm: nearest ? nearest.distKm : null
        });
    };
    for (const stop of aStops) addStop(stop, true, bIds.has(stop.id));
    for (const stop of bStops) if (!aIds.has(stop.id)) addStop(stop, false, true);

    const rank = { both: 0, near400: 1, share800: 2, uniqueA: 3, uniqueB: 4 };
    rows.sort((x, y) => rank[x.category] - rank[y.category]
        || (x.distanceKm == null ? Infinity : x.distanceKm) - (y.distanceKm == null ? Infinity : y.distanceKm)
        || x.name.localeCompare(y.name, undefined, { numeric: true }));

    const counts = { uniqueA: 0, near400: 0, share800: 0, both: 0, uniqueB: 0 };
    for (const row of rows) counts[row.category] += 1;
    const near400A = counts.both + rows.filter((r) => r.inA && r.category === 'near400').length;
    const near400B = counts.both + rows.filter((r) => r.inB && r.category === 'near400').length;
    const within400A = near400A;
    const within400B = near400B;
    const within800A = near400A + rows.filter((r) => r.inA && r.category === 'share800').length;
    const within800B = near400B + rows.filter((r) => r.inB && r.category === 'share800').length;

    // Table rows pair a Route A stop with a Route B stop. A shared stop is one row with the
    // same name in both columns. When two stops are each other's nearest stop in the same
    // category (near400 or share800), show that pair once instead of once from each side.
    const byId = new Map(rows.map((row) => [row.id, row]));
    const used = new Set();
    const pairs = [];
    for (const row of rows) {
        if (used.has(row.id)) continue;
        if (row.route === 'both') {
            pairs.push({
                stopA: row.name, stopB: row.name,
                category: row.category, distanceKm: row.distanceKm
            });
            used.add(row.id);
            continue;
        }
        const reciprocal = (row.category === 'near400' || row.category === 'share800')
            ? byId.get(row.nearestId)
            : null;
        if (reciprocal && !used.has(reciprocal.id)
            && reciprocal.route !== 'both' && reciprocal.route !== row.route
            && reciprocal.nearestId === row.id
            && reciprocal.category === row.category) {
            const aRow = row.route === 'a' ? row : reciprocal;
            const bRow = row.route === 'b' ? row : reciprocal;
            pairs.push({
                stopA: aRow.name, stopB: bRow.name,
                category: row.category, distanceKm: row.distanceKm
            });
            used.add(row.id);
            used.add(reciprocal.id);
            continue;
        }
        const isA = row.route === 'a';
        pairs.push({
            stopA: isA ? row.name : row.nearestName,
            stopB: isA ? row.nearestName : row.name,
            category: row.category, distanceKm: row.distanceKm
        });
        used.add(row.id);
    }

    return {
        radiusKm: radius,
        totalA: aStops.length,
        totalB: bStops.length,
        union: rows.length,
        counts,
        ...counts,
        within400A,
        within400B,
        within800A,
        within800B,
        share400A: aStops.length ? within400A / aStops.length : null,
        share400B: bStops.length ? within400B / bStops.length : null,
        share800A: aStops.length ? within800A / aStops.length : null,
        share800B: bStops.length ? within800B / bStops.length : null,
        rows,
        pairs
    };
}

/** Places a route calls at: its stop ids mapped through the model's place clusters. */
export function placesServedByRoute(stopIds, placeOfStop) {
    const out = new Set();
    const lookup = placeOfStop instanceof Map ? placeOfStop : null;
    for (const id of stopIds || []) {
        if (!id) continue;
        const placeId = lookup ? lookup.get(id) : (placeOfStop ? placeOfStop[id] : undefined);
        if (placeId) out.add(placeId);
    }
    return out;
}

/** Compare two sets of place ids (served by route A and route B). */
export function comparePlaceSets(placesA, placesB) {
    const setA = placesA instanceof Set ? placesA : new Set(placesA || []);
    const setB = placesB instanceof Set ? placesB : new Set(placesB || []);
    const shared = [];
    const onlyA = [];
    const onlyB = [];
    for (const id of setA) {
        if (setB.has(id)) shared.push(id);
        else onlyA.push(id);
    }
    for (const id of setB) {
        if (!setA.has(id)) onlyB.push(id);
    }
    const union = shared.length + onlyA.length + onlyB.length;
    return {
        shared: sortIds(shared),
        onlyA: sortIds(onlyA),
        onlyB: sortIds(onlyB),
        totalA: setA.size,
        totalB: setB.size,
        union,
        shareA: setA.size ? shared.length / setA.size : null,
        shareB: setB.size ? shared.length / setB.size : null,
        shareUnion: union ? shared.length / union : null
    };
}

/**
 * Turn a route's allocated stop-to-stop floats into allocated place-pair floats.
 * The solver skips same-place cells; any such cell is still included in `total` so a
 * displayed total never loses a rider.
 */
export function routeAllocatedFlows(od) {
    const alloc = od && od.allocFloat && typeof od.allocFloat === 'object' ? od.allocFloat : {};
    const placeOfStop = od && od.placeOfStop && typeof od.placeOfStop === 'object' ? od.placeOfStop : {};
    const pairFlows = new Map();
    let total = 0;
    for (const so in alloc) {
        const row = alloc[so];
        if (!row || typeof row !== 'object') continue;
        const oPlace = placeOfStop[so];
        for (const sd in row) {
            const flow = Number(row[sd]) || 0;
            if (!(flow > 0)) continue;
            total += flow;
            const dPlace = placeOfStop[sd];
            if (!oPlace || !dPlace || oPlace === dPlace) continue;
            const pk = `${oPlace}||${dPlace}`;
            pairFlows.set(pk, (pairFlows.get(pk) || 0) + flow);
        }
    }
    return { total, pairFlows };
}

function servedPairSet(od) {
    if (od && od.servedPlacePairs instanceof Set) return od.servedPlacePairs;
    return new Set((od && od.servedPlacePairs) || []);
}

function placeNameOf(placeNames, id) {
    if (placeNames instanceof Map) return placeNames.get(id) || id;
    if (placeNames && typeof placeNames === 'object' && placeNames[id]) return placeNames[id];
    return id;
}

/**
 * Shared-ridership comparison of two route OD objects.
 *
 * commonPlaceIds is the list of Places both routes serve (by stop membership). Each common
 * place's row counts trips whose ORIGIN place is that place: the first half of an OD pair.
 * `places` rows are sorted by combined ridership, highest first.
 */
export function sharedRidershipComparison(odA, odB, commonPlaceIds = [], placeNames = {}) {
    const flowsA = routeAllocatedFlows(odA);
    const flowsB = routeAllocatedFlows(odB);
    const servedA = servedPairSet(odA);
    const servedB = servedPairSet(odB);

    const placeRows = new Map();
    for (const id of commonPlaceIds || []) {
        if (!id || placeRows.has(id)) continue;
        placeRows.set(id, {
            placeId: id,
            name: placeNameOf(placeNames, id),
            exclusiveA: 0, contestedA: 0, contestedB: 0, exclusiveB: 0
        });
    }

    let exclusiveA = 0;
    let contestedA = 0;
    let exclusiveB = 0;
    let contestedB = 0;

    for (const [pk, flow] of flowsA.pairFlows) {
        const at = pk.indexOf('||');
        const origin = at >= 0 ? pk.slice(0, at) : '';
        const row = placeRows.get(origin);
        if (servedB.has(pk)) {
            contestedA += flow;
            if (row) row.contestedA += flow;
        } else {
            exclusiveA += flow;
            if (row) row.exclusiveA += flow;
        }
    }
    for (const [pk, flow] of flowsB.pairFlows) {
        const at = pk.indexOf('||');
        const origin = at >= 0 ? pk.slice(0, at) : '';
        const row = placeRows.get(origin);
        if (servedA.has(pk)) {
            contestedB += flow;
            if (row) row.contestedB += flow;
        } else {
            exclusiveB += flow;
            if (row) row.exclusiveB += flow;
        }
    }

    const totalA = exclusiveA + contestedA;
    const totalB = exclusiveB + contestedB;
    const combinedTotal = totalA + totalB;
    const contestedTotal = contestedA + contestedB;

    const places = [...placeRows.values()].map((row) => {
        const rowTotalA = row.exclusiveA + row.contestedA;
        const rowTotalB = row.exclusiveB + row.contestedB;
        const combined = rowTotalA + rowTotalB;
        const contested = row.contestedA + row.contestedB;
        return {
            ...row,
            totalA: rowTotalA,
            totalB: rowTotalB,
            combined,
            contestedTotal: contested,
            contestedShare: combined > 0 ? contested / combined : 0
        };
    }).sort((a, b) => (b.combined - a.combined)
        || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));

    return {
        routeA: {
            total: totalA,
            exclusive: exclusiveA,
            contested: contestedA,
            contestedShare: totalA > 0 ? contestedA / totalA : 0,
            contestedPoolShare: contestedTotal > 0 ? contestedA / contestedTotal : 0
        },
        routeB: {
            total: totalB,
            exclusive: exclusiveB,
            contested: contestedB,
            contestedShare: totalB > 0 ? contestedB / totalB : 0,
            contestedPoolShare: contestedTotal > 0 ? contestedB / contestedTotal : 0
        },
        exclusiveA,
        contestedA,
        contestedB,
        exclusiveB,
        totalA,
        totalB,
        combinedTotal,
        contestedTotal,
        contestedShare: combinedTotal > 0 ? contestedTotal / combinedTotal : 0,
        places
    };
}

// Per origin STOP allocated flows, keeping the place-pair key so the same contested rule applies.
function allocatedOriginsByStop(od) {
    const alloc = od && od.allocFloat && typeof od.allocFloat === 'object' ? od.allocFloat : {};
    const placeOfStop = od && od.placeOfStop && typeof od.placeOfStop === 'object' ? od.placeOfStop : {};
    const byStop = new Map();
    for (const so in alloc) {
        const row = alloc[so];
        if (!row || typeof row !== 'object') continue;
        const originId = String(so);
        const oPlace = placeOfStop[originId];
        for (const sd in row) {
            const flow = Number(row[sd]) || 0;
            if (!(flow > 0)) continue;
            const dPlace = placeOfStop[sd];
            if (!oPlace || !dPlace || oPlace === dPlace) continue;
            const pk = `${oPlace}||${dPlace}`;
            if (!byStop.has(originId)) byStop.set(originId, new Map());
            const pairs = byStop.get(originId);
            pairs.set(pk, (pairs.get(pk) || 0) + flow);
        }
    }
    return byStop;
}

/**
 * Shared-ridership comparison at the STOP level: rows are the stops both routes call at, and a
 * row counts trips that START at that stop. The contested rule is the same place-pair rule the
 * total bar uses, so the parts add up to the Place-level figures.
 */
export function sharedRidershipByStop(odA, odB, commonStopIds = [], stopNames = {}) {
    const originsA = allocatedOriginsByStop(odA);
    const originsB = allocatedOriginsByStop(odB);
    const servedA = servedPairSet(odA);
    const servedB = servedPairSet(odB);
    const rowsByStop = new Map();
    for (const raw of commonStopIds || []) {
        const id = String(raw == null ? '' : raw);
        if (!id || rowsByStop.has(id)) continue;
        rowsByStop.set(id, {
            stopId: id,
            name: placeNameOf(stopNames, id),
            exclusiveA: 0, contestedA: 0, contestedB: 0, exclusiveB: 0
        });
    }
    let exclusiveA = 0;
    let contestedA = 0;
    let exclusiveB = 0;
    let contestedB = 0;
    for (const [stopId, pairs] of originsA) {
        const row = rowsByStop.get(stopId);
        for (const [pk, flow] of pairs) {
            if (servedB.has(pk)) {
                contestedA += flow;
                if (row) row.contestedA += flow;
            } else {
                exclusiveA += flow;
                if (row) row.exclusiveA += flow;
            }
        }
    }
    for (const [stopId, pairs] of originsB) {
        const row = rowsByStop.get(stopId);
        for (const [pk, flow] of pairs) {
            if (servedA.has(pk)) {
                contestedB += flow;
                if (row) row.contestedB += flow;
            } else {
                exclusiveB += flow;
                if (row) row.exclusiveB += flow;
            }
        }
    }
    const totalA = exclusiveA + contestedA;
    const totalB = exclusiveB + contestedB;
    const combinedTotal = totalA + totalB;
    const contestedTotal = contestedA + contestedB;
    const rows = [...rowsByStop.values()].map((row) => {
        const rowTotalA = row.exclusiveA + row.contestedA;
        const rowTotalB = row.exclusiveB + row.contestedB;
        const combined = rowTotalA + rowTotalB;
        const contested = row.contestedA + row.contestedB;
        return {
            ...row,
            totalA: rowTotalA,
            totalB: rowTotalB,
            combined,
            contestedTotal: contested,
            contestedShare: combined > 0 ? contested / combined : 0
        };
    }).sort((a, b) => (b.combined - a.combined)
        || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
    return {
        routeA: {
            total: totalA,
            exclusive: exclusiveA,
            contested: contestedA,
            contestedShare: totalA > 0 ? contestedA / totalA : 0,
            contestedPoolShare: contestedTotal > 0 ? contestedA / contestedTotal : 0
        },
        routeB: {
            total: totalB,
            exclusive: exclusiveB,
            contested: contestedB,
            contestedShare: totalB > 0 ? contestedB / totalB : 0,
            contestedPoolShare: contestedTotal > 0 ? contestedB / contestedTotal : 0
        },
        exclusiveA,
        contestedA,
        contestedB,
        exclusiveB,
        totalA,
        totalB,
        combinedTotal,
        contestedTotal,
        contestedShare: combinedTotal > 0 ? contestedTotal / combinedTotal : 0,
        rows
    };
}

/**
 * Graph data for every route: circle weight = total ridership; an edge exists when two
 * routes share at least one served Place; edge weight = contested share of their combined
 * ridership (same definition as the total bar in sharedRidershipComparison).
 */
export function buildRouteNetwork(entries = []) {
    const list = (Array.isArray(entries) ? entries : []).map((entry) => {
        const flows = routeAllocatedFlows(entry.od);
        const total = Number.isFinite(Number(entry.total)) ? Number(entry.total) : flows.total;
        return {
            ...entry,
            total,
            flows,
            servedPairs: servedPairSet(entry.od),
            servedPlaces: entry.servedPlaces instanceof Set
                ? entry.servedPlaces
                : new Set(entry.servedPlaces || [])
        };
    });

    const nodes = list.map((entry) => ({
        id: entry.id,
        label: entry.label || entry.id,
        color: entry.color || '#0d6efd',
        total: entry.total,
        servedPlacesCount: entry.servedPlaces.size
    }));

    const edges = [];
    for (let i = 0; i < list.length; i++) {
        const a = list[i];
        for (let j = i + 1; j < list.length; j++) {
            const b = list[j];
            const common = [];
            for (const placeId of a.servedPlaces) {
                if (b.servedPlaces.has(placeId)) common.push(placeId);
            }
            if (!common.length) continue;

            let contestedA = 0;
            for (const [pk, flow] of a.flows.pairFlows) {
                if (b.servedPairs.has(pk)) contestedA += flow;
            }
            let contestedB = 0;
            for (const [pk, flow] of b.flows.pairFlows) {
                if (a.servedPairs.has(pk)) contestedB += flow;
            }
            const totalA = a.total;
            const totalB = b.total;
            const combinedTotal = totalA + totalB;
            const contestedTotal = contestedA + contestedB;
            edges.push({
                source: a.id,
                target: b.id,
                sharedPlaces: common.length,
                commonPlaceIds: sortIds(common),
                contestedA,
                contestedB,
                contestedTotal,
                totalA,
                totalB,
                combinedTotal,
                contestedShare: combinedTotal > 0 ? contestedTotal / combinedTotal : 0
            });
        }
    }
    return { nodes, edges };
}

export const NETWORK_LINE_WIDTH_MIN = 1.2;
export const NETWORK_LINE_WIDTH_MAX = 7.5;

/**
 * Line width for one network edge from its contested ridership.
 *
 * The square root keeps small links visible while still letting busy links stand out.
 * The thickest link in the current graph gets NETWORK_LINE_WIDTH_MAX; a link with zero
 * contested ridership gets NETWORK_LINE_WIDTH_MIN so the graph stays readable.
 */
export function networkLineWidth(contestedTotal, maxContestedTotal) {
    const value = Math.max(0, Number(contestedTotal) || 0);
    const top = Math.max(0, Number(maxContestedTotal) || 0);
    if (value <= 0 || top <= 0) return NETWORK_LINE_WIDTH_MIN;
    const ratio = Math.sqrt(Math.min(1, value / top));
    return NETWORK_LINE_WIDTH_MIN + (NETWORK_LINE_WIDTH_MAX - NETWORK_LINE_WIDTH_MIN) * ratio;
}

/**
 * Deterministic stress layout for the network graph, fitted to the given width x height.
 *
 * Every pair of routes has a target distance from its contested share. A higher share
 * means a shorter target, with (1 - share)^2.75, so near-identical routes cluster closely.
 * Pair weights (0.1 + 30 * share^1.5) let a strong link win over a weak one when targets
 * conflict; the base weight still spreads unrelated routes apart.
 * Positions start on a fixed ring and move by stress majorization (SMACOF): each step sets
 * every route to the weighted average of the target distance toward every other route.
 * The drawing is then fitted into the box with a uniform scale. The order is strong, not
 * exact: a route close to two routes that are far from each other still must compromise.
 */
export function layoutNetworkGraph(nodes = [], edges = [], options = {}) {
    const list = Array.isArray(nodes) ? nodes : [];
    const out = new Map();
    if (!list.length) return out;

    const width = Math.max(160, Number(options.width) || 900);
    const height = Math.max(160, Number(options.height) || 540);
    const padding = Math.max(8, Number(options.padding) || 36);
    const paddingX = Math.max(8, Number(options.paddingX) || padding);
    const paddingY = Math.max(8, Number(options.paddingY) || padding);
    if (list.length === 1) {
        out.set(list[0].id, { x: width / 2, y: height / 2 });
        return out;
    }

    const n = list.length;
    const ring = Math.min(width, height) * 0.28;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    list.forEach((node, i) => {
        const angle = (2 * Math.PI * i) / n - Math.PI / 2;
        const wobble = 0.78 + 0.22 * ((i % 7) / 6);
        xs[i] = width / 2 + Math.cos(angle) * ring * wobble;
        ys[i] = height / 2 + Math.sin(angle) * ring * wobble;
    });

    const shareByPair = new Map();
    for (const edge of edges || []) {
        if (!edge || edge.source == null || edge.target == null) continue;
        const share = clamp01(edge.contestedShare);
        shareByPair.set(`${edge.source}\u0000${edge.target}`, share);
        shareByPair.set(`${edge.target}\u0000${edge.source}`, share);
    }

    const minDist = Math.min(width, height) * 0.16;
    const maxDist = Math.min(width, height) * 0.62;
    const SHARE_DISTANCE_POWER = 2.75;
    const BASE_PAIR_WEIGHT = 0.1;
    const SHARE_WEIGHT_SCALE = 30;
    const SHARE_WEIGHT_POWER = 1.5;
    const steps = n > 140 ? 240 : 400;

    const pairI = [];
    const pairJ = [];
    const pairTarget = [];
    const pairWeight = [];
    const neighbours = Array.from({ length: n }, () => []);
    const sumWeight = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const a = list[i];
        for (let j = i + 1; j < n; j++) {
            const b = list[j];
            const share = shareByPair.get(`${a.id}\u0000${b.id}`) || 0;
            const target = minDist + (maxDist - minDist) * Math.pow(1 - share, SHARE_DISTANCE_POWER);
            const weight = BASE_PAIR_WEIGHT + SHARE_WEIGHT_SCALE * Math.pow(share, SHARE_WEIGHT_POWER);
            const k = pairI.length;
            pairI.push(i);
            pairJ.push(j);
            pairTarget.push(target);
            pairWeight.push(weight);
            neighbours[i].push(k);
            neighbours[j].push(k);
            sumWeight[i] += weight;
            sumWeight[j] += weight;
        }
    }

    const nextX = new Float64Array(n);
    const nextY = new Float64Array(n);
    for (let iter = 0; iter < steps; iter++) {
        for (let i = 0; i < n; i++) {
            let ax = 0;
            let ay = 0;
            for (const k of neighbours[i]) {
                const j = pairI[k] === i ? pairJ[k] : pairI[k];
                let dx = xs[i] - xs[j];
                let dy = ys[i] - ys[j];
                let d = Math.hypot(dx, dy);
                if (d < 1e-6) {
                    dx = 1e-3 + Math.cos(iter + i + j) * 1e-3;
                    dy = 1e-3 + Math.sin(iter + i + j) * 1e-3;
                    d = Math.hypot(dx, dy);
                }
                const target = pairTarget[k];
                ax += pairWeight[k] * (xs[j] + (target * dx) / d);
                ay += pairWeight[k] * (ys[j] + (target * dy) / d);
            }
            nextX[i] = ax / sumWeight[i];
            nextY[i] = ay / sumWeight[i];
        }
        xs.set(nextX);
        ys.set(nextY);
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
        if (xs[i] < minX) minX = xs[i];
        if (xs[i] > maxX) maxX = xs[i];
        if (ys[i] < minY) minY = ys[i];
        if (ys[i] > maxY) maxY = ys[i];
    }
    const spanX = Math.max(maxX - minX, 1e-6);
    const spanY = Math.max(maxY - minY, 1e-6);
    const availW = Math.max(10, width - paddingX * 2);
    const availH = Math.max(10, height - paddingY * 2);
    const scale = Math.min(availW / spanX, availH / spanY);
    const offsetX = paddingX + (availW - spanX * scale) / 2 - minX * scale;
    const offsetY = paddingY + (availH - spanY * scale) / 2 - minY * scale;
    for (let i = 0; i < n; i++) {
        out.set(list[i].id, { x: xs[i] * scale + offsetX, y: ys[i] * scale + offsetY });
    }
    return out;
}
