// places.js — v2.3.0: Network Demand.
// Owns place clustering, raw OD computation, place naming, and the
// Network Demand modal. Route's O-D Matrix (matrix.js) is untouched:
// places are a network-wide concept and surface only here.
//
// Clustering is greedy and deterministic. Raw OD uses the same gravity
// formula as computeRouteOD, applied to place centroids and place-
// aggregated pop/poi (max over members). Caches are lazily invalidated
// via signature comparison on read — no explicit cross-module wiring.

import { state } from './state.js';
import { getDistance } from './geo.js';
import { tripLengthMultiplier } from './math.js';
import { saveState } from './firebase.js';

// ─────────────────────────────────────────────────────────────
// Stop ID comparator — numeric when possible, lexicographic otherwise.
// ─────────────────────────────────────────────────────────────
function compareStopIds(a, b) {
    const na = parseInt(a.replace(/^stop_/, ''), 10);
    const nb = parseInt(b.replace(/^stop_/, ''), 10);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
    if (!isNaN(na) && isNaN(nb)) return -1;
    if (isNaN(na) && !isNaN(nb)) return 1;
    return a.localeCompare(b);
}

// ─────────────────────────────────────────────────────────────
// Cache signatures — lazy invalidation on read.
//   placeCache: minKm + stop coordinates + waypoint status + dataVersion.
//   rawODCache: placeCache signature + b0/b1/b2 + fullKm + weights.
// Bumping any of these bumps the corresponding signature; the next read
// misses and recomputes. No cross-module invalidate() wiring needed.
// ─────────────────────────────────────────────────────────────
function computePlaceSignature() {
    const minKm = state.tripPenalty?.minKm ?? 0.4;
    const ids = Object.keys(state.stopDatabase).sort(compareStopIds);
    let hash = '';
    for (const id of ids) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        const lat = parseFloat(s.lat);
        const lon = parseFloat(s.lon);
        if (isNaN(lat) || isNaN(lon)) continue;
        hash += `${id}:${lat.toFixed(6)}:${lon.toFixed(6)}:${s.dataVersion || 0}|`;
    }
    return `minKm=${minKm}|${hash}`;
}

function computeRawODSignature() {
    const placeSig = computePlaceSignature();
    const b0 = state.sliders?.b0 ?? 1.5;
    const b1 = state.sliders?.b1 ?? 1.0;
    const b2 = state.sliders?.b2 ?? 1.3;
    const fullKm = state.tripPenalty?.fullKm ?? 1.0;
    const w = state.weights || {};
    const weightsHash = `${w.edu ?? 4},${w.health ?? 3},${w.retail ?? 2},${w.food ?? 1},${w.office ?? 3.5},${w.massive ?? 10}`;
    return `${placeSig}|b0=${b0}|b1=${b1}|b2=${b2}|fullKm=${fullKm}|w=${weightsHash}`;
}

// ─────────────────────────────────────────────────────────────
// Place clustering
//   - Pairwise graph: edge where distance(A, B) <= minKm. Waypoints excluded.
//   - Sort stops by ID.
//   - For each stop in order: add to an existing cluster where
//     (a) it connects to at least one member via a pairwise edge,
//     (b) the resulting cluster diameter <= 2 * minKm.
//     If multiple candidates, pick the one with the smallest resulting
//     diameter. Otherwise, start a new cluster.
// Order-dependent but deterministic.
// ─────────────────────────────────────────────────────────────
function computeCentroid(memberIds) {
    let lat = 0, lon = 0, count = 0;
    for (const id of memberIds) {
        const s = state.stopDatabase[id];
        if (!s) continue;
        lat += parseFloat(s.lat);
        lon += parseFloat(s.lon);
        count++;
    }
    if (count === 0) return { lat: 0, lon: 0 };
    return { lat: lat / count, lon: lon / count };
}

function computeDiameter(members) {
    let diameter = 0;
    for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
            const d = getDistance(members[i].lat, members[i].lon, members[j].lat, members[j].lon);
            if (d > diameter) diameter = d;
        }
    }
    return diameter;
}

export function computePlaces() {
    const sig = computePlaceSignature();
    if (state.placeCache?.result && state.placeCache.sig === sig) {
        return state.placeCache.result;
    }

    const eligible = [];
    for (const id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (!s || s.isWaypoint) continue;
        const lat = parseFloat(s.lat);
        const lon = parseFloat(s.lon);
        if (isNaN(lat) || isNaN(lon)) continue;
        eligible.push({ id, lat, lon });
    }
    eligible.sort((a, b) => compareStopIds(a.id, b.id));

    const minKm = Math.max(0, state.tripPenalty?.minKm ?? 0.4);
    const maxDiameter = 2 * minKm;

    const clusters = []; // { memberIds: [id], members: [{lat, lon}] }
    for (const stop of eligible) {
        let bestCluster = null;
        let bestDiameter = Infinity;
        for (const cluster of clusters) {
            let connects = false;
            for (const m of cluster.members) {
                if (getDistance(stop.lat, stop.lon, m.lat, m.lon) <= minKm) { connects = true; break; }
            }
            if (!connects) continue;
            const candidateMembers = [...cluster.members, { lat: stop.lat, lon: stop.lon }];
            const d = computeDiameter(candidateMembers);
            if (d > maxDiameter) continue;
            if (d < bestDiameter) { bestDiameter = d; bestCluster = cluster; }
        }
        if (bestCluster) {
            bestCluster.memberIds.push(stop.id);
            bestCluster.members.push({ lat: stop.lat, lon: stop.lon });
        } else {
            clusters.push({ memberIds: [stop.id], members: [{ lat: stop.lat, lon: stop.lon }] });
        }
    }

    const places = clusters.map((cluster, idx) => {
        const memberStopIds = cluster.memberIds.slice().sort(compareStopIds);
        const centroid = computeCentroid(memberStopIds);

        let population = 0, pois = 0, hasEstimatedData = false;
        let highestPopMember = null, highestPop = -1;
        for (const id of memberStopIds) {
            const s = state.stopDatabase[id];
            if (!s) continue;
            const p = s.population || 0;
            const pi = s.pois || 0;
            if (p > population) population = p;
            if (pi > pois) pois = pi;
            if (s.poisSource === 'estimate') hasEstimatedData = true;
            if (p > highestPop) { highestPop = p; highestPopMember = s; }
        }

        let autoName = highestPopMember?.name || `Place ${idx + 1}`;
        if (memberStopIds.length > 1) autoName += ` (+${memberStopIds.length - 1})`;

        return {
            id: `place_${idx}`,
            memberStopIds,
            centroid,
            population,
            pois,
            hasEstimatedData,
            name: autoName
        };
    });

    state.placeCache = { result: places, sig };
    return places;
}

// ─────────────────────────────────────────────────────────────
// Display name — override-first, live auto-name fallback.
// Override key: sorted(memberStopIds).join('|').
// Auto-name is recomputed from current stop data so renames reflect
// immediately, without requiring cache invalidation.
// ─────────────────────────────────────────────────────────────
export function getPlaceName(place) {
    if (!place) return 'Unnamed Place';
    const key = place.memberStopIds.slice().sort(compareStopIds).join('|');
    const override = state.placeNameOverrides?.[key];
    if (override) return override;

    let highestPop = -1, highestPopMember = null;
    for (const id of place.memberStopIds) {
        const s = state.stopDatabase[id];
        if (!s) continue;
        const p = s.population || 0;
        if (p > highestPop) { highestPop = p; highestPopMember = s; }
    }
    if (!highestPopMember) highestPopMember = state.stopDatabase[place.memberStopIds[0]];
    let autoName = highestPopMember?.name || 'Unnamed Place';
    if (place.memberStopIds.length > 1) autoName += ` (+${place.memberStopIds.length - 1})`;
    return autoName;
}

// ─────────────────────────────────────────────────────────────
// Raw OD. Same gravity formula as computeRouteOD, over place centroids.
// ─────────────────────────────────────────────────────────────
export function computeRawOD() {
    const sig = computeRawODSignature();
    if (state.rawODCache?.result && state.rawODCache.sig === sig) {
        return state.rawODCache.result;
    }

    const places = computePlaces();
    const n = places.length;
    const matrix = {};
    let totalTrips = 0;

    const b0 = state.sliders?.b0 ?? 1.5;
    const b1 = state.sliders?.b1 ?? 1.0;
    const b2 = state.sliders?.b2 ?? 1.3;

    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            if (i === j) continue;
            const A = places[i];
            const B = places[j];

            const massFactor = Math.pow((A.population * B.pois) + (B.population * A.pois), b1);
            const straightDist = getDistance(A.centroid.lat, A.centroid.lon, B.centroid.lat, B.centroid.lon);
            const time = (straightDist / 18.0) * 60.0 + 1.5;
            const timePenalty = Math.pow(time, b2);
            if (timePenalty <= 0) continue;

            const rawFlow = Math.max(0, (massFactor / timePenalty) * b0 * 0.01);
            const multiplier = tripLengthMultiplier(straightDist);
            const flow = Math.floor(rawFlow * multiplier);

            if (flow > 0) {
                if (!matrix[A.id]) matrix[A.id] = {};
                matrix[A.id][B.id] = flow;
                totalTrips += flow;
            }
        }
    }

    const result = { matrix, places, totalTrips };
    state.rawODCache = { result, sig };
    return result;
}

// ─────────────────────────────────────────────────────────────
// Modal render. Row/col set = places with at least one non-zero
// raw OD entry. Self-place cells unpopulated. No leg toggle.
// Click a column header to override the place's display name.
// ─────────────────────────────────────────────────────────────
function renderNetworkDemand() {
    const container = document.getElementById('networkDemandContainer');
    const summaryEl = document.getElementById('networkDemandSummary');
    const footerEl = document.getElementById('networkDemandFooter');
    if (!container) return;

    const { matrix, places, totalTrips } = computeRawOD();

    const usedIds = new Set();
    for (const oId in matrix) {
        for (const dId in matrix[oId]) {
            if (matrix[oId][dId] > 0) { usedIds.add(oId); usedIds.add(dId); }
        }
    }
    const rowPlaces = places.filter(p => usedIds.has(p.id));

    if (rowPlaces.length === 0) {
        container.innerHTML = '<div class="hint">No non-zero place pairs to display. Add stops or adjust parameters.</div>';
        if (summaryEl) summaryEl.innerHTML = `<b>Total raw demand:</b> 0 trips across 0 places.`;
        if (footerEl) footerEl.innerHTML = '';
        return;
    }

    const nameCache = {};
    for (const p of rowPlaces) nameCache[p.id] = getPlaceName(p);

    const parts = ['<table class="matrix-table"><thead><tr><th>O \\ D</th>'];
    for (const p of rowPlaces) {
        const starred = p.hasEstimatedData ? ' *' : '';
        parts.push(`<th data-place-id="${p.id}" style="cursor:pointer;" title="Click to rename">${nameCache[p.id]}${starred}</th>`);
    }
    parts.push('</tr></thead><tbody>');

    for (const oP of rowPlaces) {
        const oStarred = oP.hasEstimatedData ? ' *' : '';
        parts.push(`<tr><td>${nameCache[oP.id]}${oStarred}</td>`);
        for (const dP of rowPlaces) {
            if (oP.id === dP.id) {
                parts.push('<td class="matrix-cell-zero">—</td>');
            } else {
                const cell = matrix[oP.id]?.[dP.id];
                if (cell === undefined || cell === 0) {
                    parts.push('<td class="matrix-cell-zero">0</td>');
                } else {
                    parts.push(`<td class="matrix-cell-val">${cell.toLocaleString()}</td>`);
                }
            }
        }
        parts.push('</tr>');
    }
    parts.push('</tbody></table>');
    container.innerHTML = parts.join('');

    if (summaryEl) {
        summaryEl.innerHTML = `<b>Total raw demand:</b> ${totalTrips.toLocaleString()} trips across ${rowPlaces.length} place${rowPlaces.length === 1 ? '' : 's'}.`;
    }
    if (footerEl) {
        footerEl.innerHTML = '* includes stops with estimated data (Overpass unavailable or pending).';
    }

    container.querySelectorAll('th[data-place-id]').forEach(th => {
        th.addEventListener('click', () => {
            const placeId = th.dataset.placeId;
            const place = places.find(p => p.id === placeId);
            if (!place) return;
            const currentName = getPlaceName(place);
            const userInput = prompt(`Rename place "${currentName}":`, currentName);
            if (userInput === null) return;
            const trimmed = userInput.trim();
            if (!trimmed) return;
            const key = place.memberStopIds.slice().sort(compareStopIds).join('|');
            state.placeNameOverrides[key] = trimmed;
            saveState();
            renderNetworkDemand();
        });
    });
}

export function openNetworkDemandModal() {
    renderNetworkDemand();
    document.getElementById('networkDemandModal').classList.add('show');
}
window.openNetworkDemandModal = openNetworkDemandModal;
window.computePlaces = computePlaces;
window.computeRawOD = computeRawOD;