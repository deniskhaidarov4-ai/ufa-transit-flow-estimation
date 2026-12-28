// redundancyTab.js — Stats › Redundancy analysis: four comparison modes over one canvas.
//
// This module is the impure adapter (state, DOM, ECharts) around redundancy.js. It reads the
// solver's own route OD (computeRouteOD) and places.js's own clusters; it never runs a second
// allocation or re-clusters stops. Route selectors are explicit for both routes, so the old
// active-route-only catchment comparison is now a two-route comparison in this sub-tab.

import { state } from './state.js';
import { t, tp } from './i18n.js';
import { escapeHtml, skeletonHtml } from './utils.js';
import { routeTitle } from './routeIdentity.js';
import { normalizeMode, modeLabel } from './transitModes.js';
import { bindRouteSelectModePill } from './routeModePill.js';
import {
    catchmentCategories,
    comparePlaceSets,
    placesServedByRoute,
    sharedRidershipComparison,
    sharedRidershipByStop,
    buildRouteNetwork,
    layoutNetworkGraph,
    networkLineWidth
} from './redundancy.js';

const MODES = ['catchments', 'places', 'ridership', 'network'];
const BAR_COLORS = ['#1864ab', '#74c0fc', '#ffa94d', '#d9480f'];

let _mode = 'catchments';
let _detailMode = 'places';
let _chart = null;
let _seq = 0;
let _mounted = false;
let _resizeWired = false;
// Route keys ticked in the network graph's route list; null until the first render fills it.
let _networkSelected = null;
let _networkKnownKeys = new Set();

function fmtInt(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n).toLocaleString() : '—';
}

function pctText(value, digits = 1) {
    const n = Number(value);
    return Number.isFinite(n) ? `${(n * 100).toFixed(digits)}%` : '—';
}

function routeColor(route) {
    const raw = String((route && route.color) || '0d6efd').replace(/^#/, '');
    return /^[0-9a-fA-F]{3,8}$/.test(raw) ? `#${raw}` : '#0d6efd';
}

function listRoutes() {
    const routes = [];
    const titleModeCounts = new Map();
    for (const opKey in (state.operators || {})) {
        const routesOfOperator = state.operators[opKey]?.routes || {};
        for (const routeKey in routesOfOperator) {
            const route = routesOfOperator[routeKey] || {};
            const title = String(routeTitle(route, routeKey) || routeKey);
            const mode = normalizeMode(route.mode);
            routes.push({
                opKey, routeKey, key: `${opKey}||${routeKey}`, route,
                title, mode, color: routeColor(route),
                category: route.category === 'proposed' ? 'proposed' : 'current'
            });
            const pairKey = `${title}\u0000${mode}`;
            titleModeCounts.set(pairKey, (titleModeCounts.get(pairKey) || 0) + 1);
        }
    }
    // Same route number may exist in two modes, so every label names its mode. The operator
    // suffix stays only when the number and the mode still repeat.
    for (const item of routes) {
        const pairKey = `${item.title}\u0000${item.mode}`;
        item.label = `${item.title} · ${modeLabel(item.mode)}`;
        if (titleModeCounts.get(pairKey) > 1) item.label += ` · ${item.opKey}`;
    }
    routes.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })
        || a.mode.localeCompare(b.mode)
        || a.opKey.localeCompare(b.opKey));
    return routes;
}

function stopIdsForRoute(route) {
    const refs = Array.isArray(route?.stopRefs) ? route.stopRefs : [];
    const out = [];
    for (const ref of refs) {
        if (ref && ref.id) out.push(ref.id);
    }
    return out;
}

// Routes the network graph may draw: proposed routes carry no ridership by definition.
function networkRoutes(routes) {
    return (Array.isArray(routes) ? routes : []).filter((route) => route.category !== 'proposed');
}

function networkSelection(routes) {
    const keys = routes.map((route) => route.key);
    const keySet = new Set(keys);
    if (_networkSelected === null) {
        _networkSelected = new Set(keys);
        _networkKnownKeys = keySet;
        return _networkSelected;
    }
    for (const key of [..._networkSelected]) {
        if (!keySet.has(key)) _networkSelected.delete(key);
    }
    // A route added since the last render joins the graph, unless the list was never built yet.
    if (_networkKnownKeys.size > 0) {
        for (const key of keys) if (!_networkKnownKeys.has(key)) _networkSelected.add(key);
    }
    _networkKnownKeys = keySet;
    return _networkSelected;
}

function populateNetworkControls(routes) {
    const wrap = document.getElementById('redundancyNetworkControls');
    if (!wrap) return;
    const list = document.getElementById('redundancyNetworkList');
    const summary = document.getElementById('redundancyNetworkSummary');
    const netRoutes = networkRoutes(routes);
    const selected = networkSelection(netRoutes);
    if (list) {
        const sig = netRoutes.map((route) => `${route.key}|${route.label}`).join('~');
        if (list.dataset.sig !== sig) {
            list.dataset.sig = sig;
            list.innerHTML = netRoutes.length
                ? netRoutes.map((route) => `<label class="red-network-route">`
                    + `<input type="checkbox" data-red-net-route value="${escapeHtml(route.key)}"${selected.has(route.key) ? ' checked' : ''}>`
                    + `<span class="red-swatch" style="background:${route.color}"></span>${escapeHtml(route.label)}</label>`).join('')
                : `<div class="hint small">${escapeHtml(t('ui.red.noRoutes'))}</div>`;
        } else {
            list.querySelectorAll('[data-red-net-route]').forEach((box) => {
                box.checked = selected.has(box.value);
            });
        }
    }
    if (summary) {
        summary.textContent = t('ui.red.networkRoutesSummary', { selected: selected.size, total: netRoutes.length });
    }
}

function routeValidStops(route) {
    const refs = Array.isArray(route?.stopRefs) ? route.stopRefs : [];
    const out = [];
    for (const ref of refs) {
        const stop = ref && ref.id ? state.stopDatabase?.[ref.id] : null;
        if (!stop || stop.isWaypoint) continue;
        const lat = parseFloat(stop.lat);
        const lon = parseFloat(stop.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        out.push({ id: ref.id, name: stop.name || ref.id, lat, lon });
    }
    return out;
}

async function loadPlaces() {
    const mod = await import('./places.js');
    const places = mod.computePlaces() || [];
    const placeOfStop = new Map();
    const names = {};
    const byId = new Map();
    for (const place of places) {
        names[place.id] = mod.getPlaceName(place);
        byId.set(place.id, place);
        for (const id of place.memberStopIds || []) placeOfStop.set(id, place.id);
    }
    return { places, byId, placeOfStop, names };
}

async function loadAllocation() {
    const mod = await import('./allocation.js');
    if (typeof mod.allocationIsFresh === 'function' && !mod.allocationIsFresh()
        && typeof window !== 'undefined' && typeof window.ensureAllocationFresh === 'function') {
        await window.ensureAllocationFresh();
    }
    return mod;
}

function syncModeButtons() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-redundancy-mode]').forEach((btn) => {
        const on = btn.dataset.redundancyMode === _mode;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
}

function populateRouteSelectors(routes) {
    const selA = document.getElementById('redundancyRouteA');
    const selB = document.getElementById('redundancyRouteB');
    if (!selA || !selB) return;
    const pillA = document.getElementById('redundancyRouteAMode');
    const pillB = document.getElementById('redundancyRouteBMode');
    const sig = routes.map((route) => `${route.key}|${route.label}`).join('~');
    if (selA.dataset.sig !== sig || selB.dataset.sig !== sig) {
        const options = routes
            .map((route) => `<option value="${escapeHtml(route.key)}" data-mode="${escapeHtml(route.mode)}">${escapeHtml(route.label)}</option>`)
            .join('');
        const prevA = selA.value;
        const prevB = selB.value;
        selA.innerHTML = options || '<option value="">—</option>';
        selB.innerHTML = options || '<option value="">—</option>';
        selA.dataset.sig = sig;
        selB.dataset.sig = sig;
        const has = (key) => routes.some((route) => route.key === key);
        let wantA = prevA && has(prevA) ? prevA : '';
        if (!wantA && state.activeOperatorName && state.activeRouteName) {
            const activeKey = `${state.activeOperatorName}||${state.activeRouteName}`;
            if (has(activeKey)) wantA = activeKey;
        }
        if (!wantA) wantA = routes[0]?.key || '';
        let wantB = prevB && prevB !== wantA && has(prevB) ? prevB : '';
        if (!wantB) wantB = routes.find((route) => route.key !== wantA)?.key || wantA;
        selA.value = wantA;
        selB.value = wantB;
    }
    bindRouteSelectModePill(selA, pillA);
    bindRouteSelectModePill(selB, pillB);
}

function setStatus(text) {
    const el = document.getElementById('redundancyStatus');
    if (el) el.textContent = text || '';
}

function setDetail(html) {
    const el = document.getElementById('redundancyDetail');
    if (el) el.innerHTML = html || '';
}

// HTML legend so long route names wrap onto new lines instead of being clipped or paginated.
function setLegend(items) {
    const el = document.getElementById('redundancyLegend');
    if (!el) return;
    const list = Array.isArray(items) ? items : [];
    el.innerHTML = list.map((item) => `<span class="red-legend-item" role="listitem">`
        + `<i class="red-swatch" style="background:${item.color}"></i>${escapeHtml(item.name)}</span>`).join('');
    el.classList.toggle('is-hidden', !list.length);
}

function legendFromData(data) {
    return data.map((item) => ({ name: item.name, color: item.itemStyle.color }));
}

function disposeChart() {
    if (_chart) {
        try { _chart.dispose(); } catch (_) { /* already gone */ }
        _chart = null;
    }
    const host = document.getElementById('redundancyCanvas');
    if (host) host.innerHTML = '';
}

function resetAndInitChart(height) {
    disposeChart();
    const echarts = (typeof window !== 'undefined' && window.echarts) ? window.echarts : null;
    const host = document.getElementById('redundancyCanvas');
    if (!echarts || !host) return null;
    host.style.height = `${Number(height) || 320}px`;
    _chart = echarts.init(host);
    return _chart;
}

function chartOrNote(summary, inst) {
    setStatus(inst ? summary : `${t('ui.echartsMissing')} ${summary}`);
}

function clearPanel(message) {
    disposeChart();
    setLegend([]);
    setDetail('');
    setStatus(message);
}

function handleRenderError(e) {
    console.error('Redundancy analysis failed:', e);
    clearPanel(t('ui.red.couldNotBuild', { reason: e?.message || e }));
}

function renderPie(data) {
    const inst = resetAndInitChart(340);
    if (!inst) return null;
    inst.setOption({
        tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
        series: [{
            type: 'pie',
            radius: ['46%', '72%'],
            center: ['50%', '50%'],
            avoidLabelOverlap: true,
            label: { formatter: '{d}%', fontSize: 12 },
            labelLine: { length: 10, length2: 10 },
            data
        }]
    });
    return inst;
}

function renderCatchments(a, b) {
    const stopsA = routeValidStops(a.route);
    const stopsB = routeValidStops(b.route);
    if (!stopsA.length || !stopsB.length) {
        clearPanel(t('ui.overlap.noValidStops'));
        return;
    }
    const cmp = catchmentCategories(stopsA, stopsB, 0.4);
    const pct = (share) => (share != null ? (share * 100).toFixed(1) : '0.0');
    const summary = t('ui.red.catchSummary', {
        both: cmp.both, near: cmp.near400, share800: cmp.share800,
        uniqueA: cmp.uniqueA, routeA: a.label,
        uniqueB: cmp.uniqueB, routeB: b.label,
        pctA400: pct(cmp.share400A), near400A: cmp.within400A, totalA: cmp.totalA,
        pctB400: pct(cmp.share400B), near400B: cmp.within400B, totalB: cmp.totalB,
        pctA800: pct(cmp.share800A), near800A: cmp.within800A,
        pctB800: pct(cmp.share800B), near800B: cmp.within800B
    });

    const data = [
        { name: t('ui.red.catchUnique', { route: a.label }), value: cmp.uniqueA, itemStyle: { color: '#0d6efd' } },
        { name: t('ui.red.catchNear400'), value: cmp.near400, itemStyle: { color: '#2b8a3e' } },
        { name: t('ui.red.catchShare800'), value: cmp.share800, itemStyle: { color: '#f59f00' } },
        { name: t('ui.red.catchBoth'), value: cmp.both, itemStyle: { color: '#7048e8' } },
        { name: t('ui.red.catchUnique', { route: b.label }), value: cmp.uniqueB, itemStyle: { color: '#fd7e14' } }
    ];
    const inst = renderPie(data);
    setLegend(legendFromData(data));
    chartOrNote(summary, inst);

    if (!cmp.pairs.length) {
        setDetail(`<div class="hint small">${escapeHtml(t('ui.overlap.noValidStops'))}</div>`);
        return;
    }
    const categoryLabel = (row) => {
        if (row.category === 'uniqueA') return t('ui.red.catchUnique', { route: a.label });
        if (row.category === 'uniqueB') return t('ui.red.catchUnique', { route: b.label });
        if (row.category === 'near400') return t('ui.red.catchNear400');
        if (row.category === 'share800') return t('ui.red.catchShare800');
        return t('ui.red.catchBoth');
    };
    const stopCell = (name) => (name ? `<b>${escapeHtml(name)}</b>` : '—');
    const rows = cmp.pairs.map((row) => {
        const dist = row.distanceKm == null ? '—' : `${Math.round(row.distanceKm * 1000)} ${t('ui.metreShort')}`;
        return `<tr><td>${stopCell(row.stopA)}</td>`
            + `<td>${stopCell(row.stopB)}</td>`
            + `<td class="num">${escapeHtml(dist)}</td>`
            + `<td>${escapeHtml(categoryLabel(row))}</td></tr>`;
    }).join('');
    setDetail(`<div class="hint small">${escapeHtml(t('ui.red.catchTableNote'))}</div>`
        + `<div class="redundancy-table-scroll"><table class="answers-table redundancy-table">`
        + `<thead><tr><th>${escapeHtml(t('ui.red.catchTableStopsOf', { route: a.label }))}</th>`
        + `<th>${escapeHtml(t('ui.red.catchTableStopsOf', { route: b.label }))}</th>`
        + `<th class="num">${escapeHtml(t('ui.duty.distanceHead'))}</th>`
        + `<th>${escapeHtml(t('ui.red.catchTableCategory'))}</th></tr></thead>`
        + `<tbody>${rows}</tbody></table></div>`);
}

async function renderPlaces(a, b, seq) {
    let mod;
    try {
        mod = await loadPlaces();
    } catch (e) {
        if (seq !== _seq) return;
        clearPanel(t('ui.red.couldNotBuild', { reason: e?.message || e }));
        return;
    }
    if (seq !== _seq) return;
    if (!mod.places.length) {
        clearPanel(t('ui.red.noPlaces'));
        return;
    }

    const stopIdsA = stopIdsForRoute(a.route);
    const stopIdsB = stopIdsForRoute(b.route);
    const setA = placesServedByRoute(stopIdsA, mod.placeOfStop);
    const setB = placesServedByRoute(stopIdsB, mod.placeOfStop);
    const cmp = comparePlaceSets(setA, setB);
    const pctA = cmp.shareA != null ? (cmp.shareA * 100).toFixed(1) : '0.0';
    const pctB = cmp.shareB != null ? (cmp.shareB * 100).toFixed(1) : '0.0';
    const summary = t('ui.red.placesSummary', {
        shared: cmp.shared.length,
        pctA, routeA: a.label, a: cmp.shared.length, totalA: cmp.totalA,
        pctB, routeB: b.label, b: cmp.shared.length, totalB: cmp.totalB
    });

    const data = [
        { name: t('ui.red.placeSharedLegend'), value: cmp.shared.length, itemStyle: { color: '#2b8a3e' } },
        { name: t('ui.red.placeOnlyLegend', { route: a.label }), value: cmp.onlyA.length, itemStyle: { color: '#0d6efd' } },
        { name: t('ui.red.placeOnlyLegend', { route: b.label }), value: cmp.onlyB.length, itemStyle: { color: '#fd7e14' } }
    ];
    const inst = renderPie(data);
    setLegend(legendFromData(data));
    chartOrNote(summary, inst);

    if (!cmp.shared.length) {
        setDetail(`<div class="hint small">${escapeHtml(t('ui.red.noSharedPlaces'))}</div>`);
        return;
    }
    const stopsA = new Set(stopIdsA);
    const stopsB = new Set(stopIdsB);
    const rows = cmp.shared
        .map((placeId) => {
            const place = mod.byId.get(placeId);
            const name = mod.names[placeId] || placeId;
            const memberIds = Array.isArray(place?.memberStopIds) ? place.memberStopIds : [];
            const namesA = memberIds.filter((id) => stopsA.has(id)).map((id) => state.stopDatabase?.[id]?.name || id);
            const namesB = memberIds.filter((id) => stopsB.has(id)).map((id) => state.stopDatabase?.[id]?.name || id);
            return { name, namesA, namesB };
        })
        .sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }))
        .map((row) => `<tr><td><b>${escapeHtml(row.name)}</b></td>`
            + `<td>${escapeHtml(row.namesA.join(', '))}</td>`
            + `<td>${escapeHtml(row.namesB.join(', '))}</td></tr>`)
        .join('');
    setDetail(`<div class="redundancy-table-scroll"><table class="answers-table redundancy-table">`
        + `<thead><tr><th>${escapeHtml(t('ui.placeWord'))}</th><th>${escapeHtml(a.label)}</th><th>${escapeHtml(b.label)}</th></tr></thead>`
        + `<tbody>${rows}</tbody></table></div>`);
}

const BAR_SEGMENTS = ['exclusiveA', 'contestedA', 'contestedB', 'exclusiveB'];

function miniBar(row, total, titles = {}) {
    const segments = [
        [row.exclusiveA, BAR_COLORS[0], BAR_SEGMENTS[0]],
        [row.contestedA, BAR_COLORS[1], BAR_SEGMENTS[1]],
        [row.contestedB, BAR_COLORS[2], BAR_SEGMENTS[2]],
        [row.exclusiveB, BAR_COLORS[3], BAR_SEGMENTS[3]]
    ];
    const spans = segments
        .filter(([value]) => value > 0)
        .map(([value, color, key]) => `<span class="red-seg" data-red-seg="${key}" `
            + `title="${escapeHtml(titles[key] || '')}" `
            + `style="width:${((value / total) * 100).toFixed(3)}%;background:${color}"></span>`)
        .join('');
    return `<div class="red-mini-bar">${spans}</div>`;
}

function syncRedBarFocus() {
    const wrap = document.getElementById('redundancyDetail');
    if (!wrap) return;
    const focus = wrap.dataset.redFocus || '';
    wrap.querySelectorAll('[data-red-seg]').forEach((el) => {
        el.classList.toggle('is-active', Boolean(focus) && el.dataset.redSeg === focus);
    });
}

async function renderRidership(a, b, seq) {
    let allocMod;
    let placesMod;
    let odA;
    let odB;
    try {
        allocMod = await loadAllocation();
        placesMod = await loadPlaces();
        if (seq !== _seq) return;
        odA = allocMod.computeRouteOD(a.opKey, a.routeKey);
        odB = allocMod.computeRouteOD(b.opKey, b.routeKey);
    } catch (e) {
        if (seq !== _seq) return;
        clearPanel(t('ui.red.couldNotBuild', { reason: e?.message || e }));
        return;
    }
    if (seq !== _seq) return;

    const setA = placesServedByRoute(stopIdsForRoute(a.route), placesMod.placeOfStop);
    const setB = placesServedByRoute(stopIdsForRoute(b.route), placesMod.placeOfStop);
    const placeCmp = comparePlaceSets(setA, setB);
    const cmp = sharedRidershipComparison(odA, odB, placeCmp.shared, placesMod.names);
    const poolA = cmp.routeA.contestedPoolShare;
    const poolB = cmp.routeB.contestedPoolShare;
    const summary = t('ui.red.ridershipSummary', {
        combined: fmtInt(cmp.combinedTotal),
        contested: fmtInt(cmp.contestedTotal),
        share: (cmp.contestedShare * 100).toFixed(1),
        routeA: a.label,
        shareA: (cmp.routeA.contestedShare * 100).toFixed(1),
        poolA: (poolA * 100).toFixed(1),
        routeB: b.label,
        shareB: (cmp.routeB.contestedShare * 100).toFixed(1),
        poolB: (poolB * 100).toFixed(1)
    });

    const seriesNames = [
        t('ui.red.seriesExclusive', { route: a.label }),
        t('ui.red.seriesContested', { route: a.label }),
        t('ui.red.seriesContested', { route: b.label }),
        t('ui.red.seriesExclusive', { route: b.label })
    ];
    const legendItems = [
        { name: seriesNames[0], color: BAR_COLORS[0] },
        { name: t('ui.red.contestedLegend', { name: seriesNames[1], pct: (cmp.routeA.contestedShare * 100).toFixed(1), pool: (poolA * 100).toFixed(1) }), color: BAR_COLORS[1] },
        { name: t('ui.red.contestedLegend', { name: seriesNames[2], pct: (cmp.routeB.contestedShare * 100).toFixed(1), pool: (poolB * 100).toFixed(1) }), color: BAR_COLORS[2] },
        { name: seriesNames[3], color: BAR_COLORS[3] }
    ];
    const contestedRoutes = [
        null,
        { label: a.label, share: cmp.routeA.contestedShare, pool: poolA },
        { label: b.label, share: cmp.routeB.contestedShare, pool: poolB },
        null
    ];
    const inst = resetAndInitChart(230);
    if (inst) {
        const total = cmp.combinedTotal;
        const barSeries = (name, value, color) => ({
            name, type: 'bar', stack: 'ridership', barWidth: 38,
            data: [value], itemStyle: { color },
            emphasis: { focus: 'series' }
        });
        inst.setOption({
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
                formatter: (params) => {
                    const rows = Array.isArray(params) ? params : [params];
                    return rows.map((p) => {
                        const value = Number(p.value) || 0;
                        const share = total > 0 ? ((value / total) * 100).toFixed(1) : null;
                        const amount = share != null
                            ? t('ui.red.tipTotalShare', { value: fmtInt(value), pct: share })
                            : fmtInt(value);
                        let line = `${p.marker || ''}${escapeHtml(p.seriesName || '')}: ${amount}`;
                        const route = contestedRoutes[Number(p.seriesIndex)];
                        if (route) {
                            line += ` · ${escapeHtml(t('ui.red.tipContestedRoute', {
                                pct: (route.share * 100).toFixed(1), route: route.label, pool: (route.pool * 100).toFixed(1)
                            }))}`;
                        }
                        return line;
                    }).join('<br>');
                }
            },
            grid: { left: 20, right: 20, top: 20, bottom: 26, containLabel: false },
            xAxis: {
                type: 'value',
                max: total > 0 ? total : null,
                axisLabel: { formatter: (v) => fmtInt(v) },
                splitLine: { show: true }
            },
            yAxis: {
                type: 'category', data: [''],
                axisTick: { show: false }, axisLine: { show: false }, axisLabel: { show: false }
            },
            series: [
                barSeries(seriesNames[0], cmp.exclusiveA, BAR_COLORS[0]),
                barSeries(seriesNames[1], cmp.contestedA, BAR_COLORS[1]),
                barSeries(seriesNames[2], cmp.contestedB, BAR_COLORS[2]),
                barSeries(seriesNames[3], cmp.exclusiveB, BAR_COLORS[3])
            ]
        });
    }
    setLegend(legendItems);
    chartOrNote(summary, inst);

    const tableRows = [
        [t('ui.red.totalRidership'), fmtInt(cmp.totalA), fmtInt(cmp.totalB)],
        [t('ui.red.exclusiveRidership'), fmtInt(cmp.exclusiveA), fmtInt(cmp.exclusiveB)],
        [t('ui.red.contestedAllocated'), fmtInt(cmp.contestedA), fmtInt(cmp.contestedB)],
        [t('ui.red.contestedShare'), pctText(cmp.routeA.contestedShare), pctText(cmp.routeB.contestedShare)],
        [t('ui.red.contestedPoolShare'), pctText(poolA), pctText(poolB)]
    ];
    let html = `<div class="redundancy-table-scroll"><table class="answers-table redundancy-table redundancy-compare-table">`
        + `<thead><tr><th>${escapeHtml(t('ui.red.metric'))}</th>`
        + `<th class="num">${escapeHtml(a.label)}</th><th class="num">${escapeHtml(b.label)}</th></tr></thead><tbody>`
        + tableRows.map(([metric, left, right]) => `<tr><td>${escapeHtml(metric)}</td><td class="num">${escapeHtml(left)}</td><td class="num">${escapeHtml(right)}</td></tr>`).join('')
        + `</tbody></table></div>`;

    const detailMode = _detailMode === 'stops' ? 'stops' : 'places';
    let detailRows = cmp.places;
    if (detailMode === 'stops') {
        const idsA = stopIdsForRoute(a.route);
        const idsB = new Set(stopIdsForRoute(b.route));
        const commonStopIds = [];
        const seenStop = new Set();
        for (const id of idsA) {
            if (!id || seenStop.has(id) || !idsB.has(id)) continue;
            const stop = state.stopDatabase ? state.stopDatabase[id] : null;
            if (stop && stop.isWaypoint) continue;
            seenStop.add(id);
            commonStopIds.push(id);
        }
        const stopNames = {};
        for (const id of commonStopIds) {
            stopNames[id] = (state.stopDatabase && state.stopDatabase[id] && state.stopDatabase[id].name) || id;
        }
        detailRows = sharedRidershipByStop(odA, odB, commonStopIds, stopNames).rows;
    }
    html += `<div class="redundancy-detail-head">`
        + `<h4 class="redundancy-section-title">${escapeHtml(t(detailMode === 'stops' ? 'ui.red.commonStopsHeading' : 'ui.red.commonPlacesHeading'))}</h4>`
        + `<div class="redundancy-detail-modes" role="group" aria-label="${escapeHtml(t('ui.red.detailModeAria'))}">`
        + `<button type="button" class="mini-btn ${detailMode === 'places' ? 'active' : ''}" data-red-detail-mode="places" aria-pressed="${detailMode === 'places'}">${escapeHtml(t('ui.red.detailPlaces'))}</button>`
        + `<button type="button" class="mini-btn ${detailMode === 'stops' ? 'active' : ''}" data-red-detail-mode="stops" aria-pressed="${detailMode === 'stops'}">${escapeHtml(t('ui.red.detailStops'))}</button>`
        + `</div></div>`;
    if (!detailRows.length) {
        html += `<div class="hint small">${escapeHtml(t(detailMode === 'stops' ? 'ui.red.noCommonStopsRidership' : 'ui.red.noCommonPlacesRidership'))}</div>`;
    } else {
        html += `<div class="hint small">${escapeHtml(t(detailMode === 'stops' ? 'ui.red.commonStopsNote' : 'ui.red.commonPlacesNote'))} ${escapeHtml(t('ui.red.barInteractiveHint'))}</div>`;
        const barTitles = {
            exclusiveA: seriesNames[0], contestedA: seriesNames[1],
            contestedB: seriesNames[2], exclusiveB: seriesNames[3]
        };
        const rows = detailRows.map((row) => {
            const total = row.combined;
            const bar = total > 0 ? miniBar(row, total, barTitles) : `<span class="hint small">—</span>`;
            const title = t('ui.red.placeBarTitle', {
                routeA: a.label, exA: fmtInt(row.exclusiveA), cA: fmtInt(row.contestedA),
                routeB: b.label, exB: fmtInt(row.exclusiveB), cB: fmtInt(row.contestedB)
            });
            return `<tr><td>${escapeHtml(row.name)}</td>`
                + `<td class="num">${fmtInt(row.totalA)}</td><td class="num">${fmtInt(row.totalB)}</td>`
                + `<td class="red-bar-cell" title="${escapeHtml(title)}">${bar}</td>`
                + `<td class="num">${total > 0 ? pctText(row.contestedShare) : '—'}</td></tr>`;
        }).join('');
        html += `<div class="redundancy-table-scroll"><table class="answers-table redundancy-table">`
            + `<thead><tr><th>${escapeHtml(t(detailMode === 'stops' ? 'ui.stopWord' : 'ui.placeWord'))}</th>`
            + `<th class="num">${escapeHtml(a.label)}</th><th class="num">${escapeHtml(b.label)}</th>`
            + `<th>${escapeHtml(t('ui.red.barColumn'))}</th>`
            + `<th class="num">${escapeHtml(t('ui.red.shareColumn'))}</th></tr></thead>`
            + `<tbody>${rows}</tbody></table></div>`;
    }
    setDetail(html);
    syncRedBarFocus();
}

async function renderNetwork(routes, seq) {
    const available = networkRoutes(routes);
    if (!available.length) {
        clearPanel(t('ui.red.noRoutes'));
        return;
    }
    const selected = networkSelection(available);
    const chosen = available.filter((r) => selected.has(r.key));
    if (!chosen.length) {
        clearPanel(t('ui.red.networkNoRoutesSelected'));
        return;
    }
    let allocMod;
    let placesMod;
    try {
        allocMod = await loadAllocation();
        placesMod = await loadPlaces();
    } catch (e) {
        if (seq !== _seq) return;
        clearPanel(t('ui.red.couldNotBuild', { reason: e?.message || e }));
        return;
    }
    if (seq !== _seq) return;

    const entries = chosen.map((r) => ({
        id: r.key, label: r.label, color: r.color,
        servedPlaces: placesServedByRoute(stopIdsForRoute(r.route), placesMod.placeOfStop),
        od: allocMod.computeRouteOD(r.opKey, r.routeKey)
    }));
    const net = buildRouteNetwork(entries);
    const host = document.getElementById('redundancyCanvas');
    const width = Math.max(160, host?.clientWidth || 900);
    const height = 540;
    const layout = layoutNetworkGraph(net.nodes, net.edges, {
        width, height, paddingX: 96, paddingY: 64
    });
    const maxTotal = net.nodes.reduce((max, node) => Math.max(max, Number(node.total) || 0), 0);
    const nodes = net.nodes.map((node) => {
        const position = layout.get(node.id) || { x: width / 2, y: height / 2 };
        const ratio = maxTotal > 0 ? Math.sqrt(Math.max(0, Number(node.total) || 0) / maxTotal) : 0;
        return {
            id: node.id,
            name: node.id,
            x: position.x,
            y: position.y,
            symbolSize: 10 + 46 * ratio,
            itemStyle: { color: node.color, borderColor: '#ffffff', borderWidth: 1.5, opacity: 0.92 },
            meta: node
        };
    });
    const maxContestedTotal = net.edges.reduce(
        (max, edge) => Math.max(max, Number(edge.contestedTotal) || 0), 0
    );
    const links = net.edges.map((edge) => ({
        source: edge.source,
        target: edge.target,
        lineStyle: {
            width: networkLineWidth(edge.contestedTotal, maxContestedTotal),
            opacity: 0.55,
            color: edge.contestedShare > 0 ? '#495057' : '#adb5bd'
        },
        meta: edge
    }));
    // ECharts fits the node-centre bounding box (not circles or labels) to the viewport.
    // Invisible corner anchors make that box the whole canvas, so the layout's own padding
    // survives and extreme circles and labels are never clipped.
    const anchors = [
        { id: '__red_pad_tl', x: 0, y: 0 },
        { id: '__red_pad_tr', x: width, y: 0 },
        { id: '__red_pad_bl', x: 0, y: height },
        { id: '__red_pad_br', x: width, y: height }
    ].map((a) => ({
        ...a, name: a.id, symbolSize: 0, silent: true, meta: null,
        itemStyle: { opacity: 0 }, label: { show: false }, tooltip: { show: false }
    }));
    const byId = new Map(net.nodes.map((node) => [node.id, node]));
    const inst = resetAndInitChart(height);
    if (inst) {
        inst.setOption({
            tooltip: {
                trigger: 'item',
                formatter: (params) => {
                    const meta = params.data && params.data.meta;
                    if (!meta) return '';
                    const isEdge = params.dataType === 'edge' || Object.prototype.hasOwnProperty.call(meta, 'source');
                    if (isEdge) {
                        const from = byId.get(meta.source);
                        const to = byId.get(meta.target);
                        return t('ui.red.networkTipEdge', {
                            routeA: escapeHtml(from?.label || meta.source),
                            routeB: escapeHtml(to?.label || meta.target),
                            places: meta.sharedPlaces,
                            contested: fmtInt(meta.contestedTotal),
                            share: (meta.contestedShare * 100).toFixed(1)
                        });
                    }
                    return t('ui.red.networkTipNode', {
                        route: escapeHtml(meta.label),
                        ridership: fmtInt(meta.total),
                        places: meta.servedPlacesCount
                    });
                }
            },
            series: [{
                type: 'graph',
                layout: 'none',
                left: 0, right: 0, top: 0, bottom: 0,
                roam: true,
                scaleLimit: { min: 0.5, max: 8 },
                data: [...nodes, ...anchors],
                links,
                label: {
                    show: net.nodes.length <= 70,
                    position: 'bottom',
                    distance: 4,
                    fontSize: 10,
                    color: '#212529',
                    width: 150,
                    overflow: 'truncate',
                    formatter: (p) => (p.data && p.data.meta ? p.data.meta.label : '')
                },
                labelLayout: { hideOverlap: true },
                emphasis: { focus: 'adjacency', label: { show: true } },
                edgeLabel: {
                    show: net.edges.length <= 40,
                    fontSize: 9,
                    color: '#495057',
                    formatter: (p) => (p.data && p.data.meta ? pctText(p.data.meta.contestedShare) : '')
                },
                lineStyle: { color: '#adb5bd', curveness: 0.08 },
                autoCurveness: true
            }]
        });
    }
    const routeWord = tp('ui.routesCountWord', net.nodes.length);
    const summary = net.edges.length
        ? t('ui.red.networkSummary', {
            routes: net.nodes.length, routeWord,
            links: net.edges.length, linkWord: tp('ui.linksCountWord', net.edges.length)
        })
        : t('ui.red.networkNoLinks', { routes: net.nodes.length, routeWord });
    setLegend([]);
    chartOrNote(summary, inst);
    setDetail(`<p class="hint small">${escapeHtml(t('ui.red.networkNote'))}</p>`);
}

async function renderRedundancy() {
    const seq = ++_seq;
    if (typeof document === 'undefined') return;
    const host = document.getElementById('redundancyCanvas');
    if (!host) return;
    host.style.height = '';
    host.innerHTML = skeletonHtml({ label: 'Calculating redundancy…', chart: true });
    setLegend([]);
    setDetail('');
    setStatus('Calculating redundancy…');
    syncModeButtons();
    const routes = listRoutes();
    populateRouteSelectors(routes);
    const controls = document.getElementById('redundancyRouteControls');
    if (controls) controls.classList.toggle('is-hidden', _mode === 'network');
    const netControls = document.getElementById('redundancyNetworkControls');
    if (netControls) netControls.classList.toggle('is-hidden', _mode !== 'network');

    if (_mode === 'network') {
        populateNetworkControls(routes);
        return renderNetwork(routes, seq);
    }
    if (routes.length < 2) {
        clearPanel(t('ui.red.noRoutes'));
        return;
    }
    const selA = document.getElementById('redundancyRouteA');
    const selB = document.getElementById('redundancyRouteB');
    const a = routes.find((route) => route.key === selA?.value) || null;
    const b = routes.find((route) => route.key === selB?.value) || null;
    if (!a || !b || a.key === b.key) {
        clearPanel(t('ui.red.sameRoute'));
        return;
    }
    if (_mode === 'catchments') return renderCatchments(a, b);
    if (_mode === 'places') return renderPlaces(a, b, seq);
    return renderRidership(a, b, seq);
}

function queueRender() {
    renderRedundancy().catch(handleRenderError);
}

export function mountRedundancyTab() {
    if (typeof document === 'undefined' || _mounted) return;
    const panel = document.querySelector('#tabPanel-stats .subview-panel[data-subview="redundancy"]');
    if (!panel) return;
    _mounted = true;
    panel.querySelectorAll('[data-redundancy-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const mode = btn.dataset.redundancyMode;
            if (!MODES.includes(mode)) return;
            _mode = mode;
            syncModeButtons();
            queueRender();
        });
    });
    document.getElementById('redundancyRouteA')?.addEventListener('change', queueRender);
    document.getElementById('redundancyRouteB')?.addEventListener('change', queueRender);
    const networkHost = document.getElementById('redundancyNetworkControls');
    networkHost?.addEventListener('change', (event) => {
        const box = event.target.closest && event.target.closest('[data-red-net-route]');
        if (!box) return;
        if (_networkSelected === null) _networkSelected = new Set();
        if (box.checked) _networkSelected.add(box.value);
        else _networkSelected.delete(box.value);
        queueRender();
    });
    networkHost?.addEventListener('click', (event) => {
        const btn = event.target.closest && event.target.closest('[data-red-net]');
        if (!btn) return;
        if (_networkSelected === null) _networkSelected = new Set();
        if (btn.dataset.redNet === 'all') {
            for (const route of networkRoutes(listRoutes())) _networkSelected.add(route.key);
        } else {
            _networkSelected.clear();
        }
        queueRender();
    });
    const detailHost = document.getElementById('redundancyDetail');
    detailHost?.addEventListener('click', (event) => {
        const modeBtn = event.target.closest && event.target.closest('[data-red-detail-mode]');
        if (modeBtn) {
            _detailMode = modeBtn.dataset.redDetailMode === 'stops' ? 'stops' : 'places';
            queueRender();
            return;
        }
        const seg = event.target.closest && event.target.closest('[data-red-seg]');
        if (!seg) return;
        const key = seg.dataset.redSeg || '';
        const next = detailHost.dataset.redFocus === key ? '' : key;
        if (next) detailHost.dataset.redFocus = next;
        else delete detailHost.dataset.redFocus;
        syncRedBarFocus();
    });
    if (!_resizeWired && typeof window !== 'undefined') {
        _resizeWired = true;
        window.addEventListener('resize', () => {
            try { _chart?.resize(); } catch (_) { /* hidden or disposed */ }
        });
    }
    if (panel.classList.contains('is-active')) queueRender();
}

export function refreshRedundancyTab() {
    mountRedundancyTab();
    return renderRedundancy().catch(handleRenderError);
}
