import { state, POI_CATEGORIES } from './state.js';
import { getDistance } from './geo.js';
import { tripLengthMultiplier } from './utils.js';
import { saveState } from './firebase.js';
import { getWeightedPoiMass } from './api.js';

function compareStopIds(a, b) {
    const na = parseInt(a.replace(/^stop_/, ''), 10);
    const nb = parseInt(b.replace(/^stop_/, ''), 10);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
    if (!isNaN(na) && isNaN(nb)) return -1;
    if (isNaN(na) && !isNaN(nb)) return 1;
    return a.localeCompare(b);
}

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
        const mass = getWeightedPoiMass(s);
        hash += `${id}:${lat.toFixed(6)}:${lon.toFixed(6)}:${s.dataVersion || 0}:${mass.toFixed(2)}|`;
    }
    return `minKm=${minKm}|${hash}`;
}

// v2.3.5b: single source of truth for cache-invalidating model parameters.
// Every parameter that affects computeRawOD() OR computeRouteOD() must be
// encoded here. When v2.4.0 adds state.period (or any period-specific
// weight asymmetry), it goes here and nowhere else.
//
// History: this replaces three separate ad-hoc hashes that drifted apart
// in v2.3.4 (missed factory/park/culture/transport). The invariant is now:
// if it's not in this string, it doesn't invalidate the cache — and if it
// changes the model, it MUST be in this string.
export function modelParamsFingerprint() {
    const w = state.weights || {};
    const c = state.modelConstants || { speedKmH: 18, waitTimeMin: 1.5, gravityScale: 0.01 };
    const s = state.sliders || { b0: 1.5, b1: 1.0, b2: 1.3 };
    const tp = state.tripPenalty || { minKm: 0.4, fullKm: 1.0 };
    const period = state.period || 'daily';

    const weightParts = [];
    for (const cat of POI_CATEGORIES) weightParts.push(w[cat] ?? 0);

    return `period=${period}`
         + `|b0=${s.b0}|b1=${s.b1}|b2=${s.b2}`
         + `|minKm=${tp.minKm}|fullKm=${tp.fullKm}`
         + `|w=${weightParts.join(',')}`
         + `|c=${c.speedKmH},${c.waitTimeMin},${c.gravityScale}`;
}

export function computeRawODSignature() {
    return `${computePlaceSignature()}|${modelParamsFingerprint()}`;
}

function computeCentroid(memberIds) {
    let lat = 0, lon = 0, count = 0;
    for (const id of memberIds) {
        const s = state.stopDatabase[id];
        if (!s) continue;
        lat += parseFloat(s.lat); lon += parseFloat(s.lon); count++;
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
    if (state.placeCache?.result && state.placeCache.sig === sig) return state.placeCache.result;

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

    const clusters = [];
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
        if (bestCluster) { bestCluster.memberIds.push(stop.id); bestCluster.members.push({ lat: stop.lat, lon: stop.lon }); }
        else { clusters.push({ memberIds: [stop.id], members: [{ lat: stop.lat, lon: stop.lon }] }); }
    }

    const places = clusters.map((cluster, idx) => {
        const memberStopIds = cluster.memberIds.slice().sort(compareStopIds);
        const centroid = computeCentroid(memberStopIds);

        let anyExclusiveMissing = false;
        let sumExclusive = 0;
        let maxNaivePop = 0;
        let maxPoisMass = 0;
        let hasEstimatedData = false;
        let highestPopMember = null, highestPop = -1;

        for (const id of memberStopIds) {
            const s = state.stopDatabase[id];
            if (!s) continue;
            const naivePop = s.population || 0;
            if (s.exclusivePopulation !== undefined) {
                sumExclusive += s.exclusivePopulation;
            } else {
                anyExclusiveMissing = true;
            }
            if (naivePop > maxNaivePop) maxNaivePop = naivePop;
            
            const mass = getWeightedPoiMass(s);
            if (mass > maxPoisMass) maxPoisMass = mass;
            
            if (s.poisSource === 'estimate' || s.poisSource === 'baseline' || s.poisSource === 'migrated' || s.exclusivePopulation === undefined) hasEstimatedData = true;
            if (naivePop > highestPop) { highestPop = naivePop; highestPopMember = s; }
        }

        const population = anyExclusiveMissing ? maxNaivePop : sumExclusive;

        let autoName = highestPopMember?.name || `Place ${idx + 1}`;
        if (memberStopIds.length > 1) autoName += ` (+${memberStopIds.length - 1})`;
        return { id: `place_${idx}`, memberStopIds, centroid, population, pois: maxPoisMass, hasEstimatedData, name: autoName };
    });

    state.placeCache = { result: places, sig };
    return places;
}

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

export function computeRawOD() {
    const sig = computeRawODSignature();
    if (state.rawODCache?.result && state.rawODCache.sig === sig) return state.rawODCache.result;

    const places = computePlaces();
    const n = places.length;
    const matrix = {};
    let totalTrips = 0;

    const b0 = state.sliders?.b0 ?? 1.5;
    const b1 = state.sliders?.b1 ?? 1.0;
    const b2 = state.sliders?.b2 ?? 1.3;
    
    const speed = state.modelConstants?.speedKmH ?? 18.0;
    const wait = state.modelConstants?.waitTimeMin ?? 1.5;
    const scale = state.modelConstants?.gravityScale ?? 0.01;

    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            if (i === j) continue;
            const A = places[i]; const B = places[j];
            const massFactor = Math.pow((A.population * B.pois) + (B.population * A.pois), b1);
            const straightDist = getDistance(A.centroid.lat, A.centroid.lon, B.centroid.lat, B.centroid.lon);
            const time = (straightDist / speed) * 60.0 + wait;
            const timePenalty = Math.pow(time, b2);
            if (timePenalty <= 0) continue;
            const rawFlow = (massFactor / timePenalty) * b0 * scale;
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
        container.innerHTML = '<div class="hint">No non-zero place pairs to display.</div>';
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
                if (cell === undefined || cell === 0) parts.push('<td class="matrix-cell-zero">0</td>');
                else parts.push(`<td class="matrix-cell-val">${cell.toLocaleString()}</td>`);
            }
        }
        parts.push('</tr>');
    }
    parts.push('</tbody></table>');
    container.innerHTML = parts.join('');

    if (summaryEl) {
        let extra = '';
        if (window._getNetworkSummary) {
            try {
                const sum = window._getNetworkSummary();
                if (sum) {
                    const servedPct = sum.totalRawAll > 0 ? Math.round(sum.totalServed / sum.totalRawAll * 100) : 0;
                    extra = `<div style="margin-top: 6px; font-size: 12px; color: #495057;">Of ${sum.totalRawAll.toLocaleString()} total demand across ${sum.servedPairs} served place pairs: ${sum.totalServed.toLocaleString()} served by current routes (${servedPct}%), ${sum.totalUnserved.toLocaleString()} unserved.</div>`;
                }
            } catch (e) { /* ignore */ }
        }
        summaryEl.innerHTML = `<b>Total raw demand:</b> ${totalTrips.toLocaleString()} trips across ${rowPlaces.length} place${rowPlaces.length === 1 ? '' : 's'}.${extra}`;
    }
    if (footerEl) footerEl.innerHTML = '* includes stops with estimated, baseline, or migrated place data.';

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