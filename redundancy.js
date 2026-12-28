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
 * Deterministic layout for the network graph, fitted to the given width x height.
 *
 * Distance follows contested share in three smooth bands:
 *   * share over 10% (strong competition): target distance falls linearly from the closest
 *     spacing to the strong ceiling; an ordering hinge also asks every bigger share to be
 *     closer than a smaller share, weighted by how far apart the two shares are;
 *   * share from 1% to 10%: target distance eases smoothly out to the widest spacing and the
 *     weight fades smoothly to zero at 1%, with no cliff at either end;
 *   * share under 1%: no distance target at all; those pairs only keep the spacing floor so
 *     routes stay readable and cannot pull strong links out of order.
 * The ring start is spread by a short force relaxation, then refined by gradient descent
 * on the target distances, the ordering hinge and the minimum node gap. The result is
 * fitted into the box with a uniform scale. The order is as strong as geometry allows: a
 * route close to two routes that are far apart still has to compromise.
 */
export const NETWORK_STRONG_SHARE = 0.10;
export const NETWORK_WEAK_SHARE = 0.01;

function smoothStep01(t) {
    const x = clamp01(t);
    return x * x * (3 - 2 * x);
}

// Distance a pair wants: straight down through the strong band, then a smooth ease out to
// the widest spacing across 10% -> 1%; under 1% is the widest spacing and does not matter.
function networkShareDistance(share, minDist, strongMaxDist, maxDist) {
    if (share >= NETWORK_STRONG_SHARE) {
        return minDist + (strongMaxDist - minDist) * ((1 - share) / (1 - NETWORK_STRONG_SHARE));
    }
    if (share >= NETWORK_WEAK_SHARE) {
        const eased = smoothStep01((share - NETWORK_WEAK_SHARE) / (NETWORK_STRONG_SHARE - NETWORK_WEAK_SHARE));
        return strongMaxDist + (maxDist - strongMaxDist) * (1 - eased);
    }
    return maxDist;
}

// Weight of the distance target: 1 for strong pairs, a smooth fade from 1 at 10% down to 0
// at 1%, and 0 under 1% (those pairs only get the spacing floor, never the order target).
function networkShareWeight(share) {
    if (share >= NETWORK_STRONG_SHARE) return 1;
    if (share < NETWORK_WEAK_SHARE) return 0;
    return Math.pow(smoothStep01((share - NETWORK_WEAK_SHARE) / (NETWORK_STRONG_SHARE - NETWORK_WEAK_SHARE)), 2);
}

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
    // Strong links live in the closest 65% of the distance range, leaving the rest for the
    // smooth 1-10% fade and the ignored under-1% pairs.
    const strongMaxDist = minDist + (maxDist - minDist) * 0.65;
    const steps = n > 120 ? 1500 : 2500;
    const K_ORDER = 2;
    const K_GAP = 6;
    const ORDER_MARGIN = 0.3;
    const ORDER_DIFF_SCALE = 40;

    const edgeList = [];
    for (let i = 0; i < n; i++) {
        const a = list[i];
        for (let j = i + 1; j < n; j++) {
            const b = list[j];
            const share = shareByPair.get(`${a.id}\u0000${b.id}`) || 0;
            edgeList.push({
                i, j, share,
                target: networkShareDistance(share, minDist, strongMaxDist, maxDist),
                weight: networkShareWeight(share)
            });
        }
    }

    // Short force relaxation spreads the ring before the gradient refinement below.
    for (let iter = 0; iter < 400; iter++) {
        for (const edge of edgeList) {
            if (edge.share >= NETWORK_WEAK_SHARE) continue;
            const dx = xs[edge.i] - xs[edge.j];
            const dy = ys[edge.i] - ys[edge.j];
            const d = Math.hypot(dx, dy) || 1e-6;
            const push = 0.02 * (d - edge.target) / d * 0.1;
            xs[edge.i] -= dx * push;
            ys[edge.i] -= dy * push;
            xs[edge.j] += dx * push;
            ys[edge.j] += dy * push;
        }
        for (const edge of edgeList) {
            if (edge.weight <= 0) continue;
            const dx = xs[edge.i] - xs[edge.j];
            const dy = ys[edge.i] - ys[edge.j];
            const d = Math.hypot(dx, dy) || 1e-6;
            const mag = edge.weight * (d - edge.target) / d * 0.5;
            xs[edge.i] -= dx * mag;
            ys[edge.i] -= dy * mag;
            xs[edge.j] += dx * mag;
            ys[edge.j] += dy * mag;
        }
    }

    // Edges at or above 1% carry a target. Strong pairs also get an ordering term so a
    // larger share is not farther than a smaller one; the term fades with the same 1-10%
    // weight, and pairs whose share differs more get a stronger say.
    const activeEdges = edgeList.filter((edge) => edge.share >= NETWORK_WEAK_SHARE).sort((a, b) => b.share - a.share);
    activeEdges.forEach((edge, index) => { edge.index = index; });
    const orderedEdges = activeEdges.length > 90 ? activeEdges.slice(0, 90) : activeEdges;
    const orderPairs = [];
    for (let a = 0; a < orderedEdges.length; a++) {
        for (let b = a + 1; b < orderedEdges.length; b++) {
            if (orderedEdges[a].share <= orderedEdges[b].share + 1e-6) continue;
            const weight = Math.min(orderedEdges[a].weight, orderedEdges[b].weight)
                * (1 + ORDER_DIFF_SCALE * (orderedEdges[a].share - orderedEdges[b].share));
            if (weight > 1e-6) orderPairs.push({ hi: orderedEdges[a], lo: orderedEdges[b], weight });
        }
    }

    // Adam gradient descent over the orders: stress targets, ordering hinge and spacing floor.
    const gx = new Float64Array(n), gy = new Float64Array(n);
    const mx = new Float64Array(n), my = new Float64Array(n);
    const vx = new Float64Array(n), vy = new Float64Array(n);
    const LR = 0.35, B1 = 0.9, B2 = 0.999, EPS = 1e-8;
    for (let iter = 1; iter <= steps; iter++) {
        gx.fill(0);
        gy.fill(0);
        const edgeVector = (edge) => {
            let dx = xs[edge.i] - xs[edge.j];
            let dy = ys[edge.i] - ys[edge.j];
            let d = Math.hypot(dx, dy);
            if (d < 1e-6) { dx = 1e-3; dy = 1e-3; d = Math.hypot(dx, dy); }
            return { x: dx / d, y: dy / d, d };
        };
        const vectors = activeEdges.map(edgeVector);
        for (const edge of activeEdges) {
            if (edge.weight <= 0) continue;
            const vector = vectors[edge.index];
            const mag = 2 * edge.weight * (vector.d - edge.target);
            gx[edge.i] += mag * vector.x;
            gy[edge.i] += mag * vector.y;
            gx[edge.j] -= mag * vector.x;
            gy[edge.j] -= mag * vector.y;
        }
        for (const pair of orderPairs) {
            const hi = vectors[pair.hi.index];
            const lo = vectors[pair.lo.index];
            const violation = hi.d - lo.d + ORDER_MARGIN;
            if (violation <= 0) continue;
            const mag = 2 * K_ORDER * pair.weight * violation;
            gx[pair.hi.i] += mag * hi.x;
            gy[pair.hi.i] += mag * hi.y;
            gx[pair.hi.j] -= mag * hi.x;
            gy[pair.hi.j] -= mag * hi.y;
            gx[pair.lo.i] -= mag * lo.x;
            gy[pair.lo.i] -= mag * lo.y;
            gx[pair.lo.j] += mag * lo.x;
            gy[pair.lo.j] += mag * lo.y;
        }
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                let dx = xs[i] - xs[j];
                let dy = ys[i] - ys[j];
                let d = Math.hypot(dx, dy);
                if (d >= minDist) continue;
                if (d < 1e-6) { dx = 1e-3; dy = 1e-3; d = Math.hypot(dx, dy); }
                const mag = -2 * K_GAP * (minDist - d);
                gx[i] += mag * dx / d;
                gy[i] += mag * dy / d;
                gx[j] -= mag * dx / d;
                gy[j] -= mag * dy / d;
            }
        }
        const bias1 = 1 - Math.pow(B1, iter);
        const bias2 = 1 - Math.pow(B2, iter);
        for (let i = 0; i < n; i++) {
            mx[i] = B1 * mx[i] + (1 - B1) * gx[i];
            my[i] = B1 * my[i] + (1 - B1) * gy[i];
            vx[i] = B2 * vx[i] + (1 - B2) * gx[i] * gx[i];
            vy[i] = B2 * vy[i] + (1 - B2) * gy[i] * gy[i];
            xs[i] -= LR * (mx[i] / bias1) / (Math.sqrt(vx[i] / bias2) + EPS);
            ys[i] -= LR * (my[i] / bias1) / (Math.sqrt(vy[i] / bias2) + EPS);
        }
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
