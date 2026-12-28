// mapLayers.js — Leaflet rendering layer (C1).
// Layer groups, grid/zone overlays, markers, catchments and route polylines.
// Interaction lives in mapInteraction.js; inspector popups in mapInspector.js.

import { state, POI_CATEGORIES, stopPoiCount, getAttractionMass, copyPoiFields, zeroPoiFields } from './state.js';
import { escapeHtml } from './utils.js';
import { map } from './leaflet.js';
import { computeRouteGeometry, allocationIsFresh, cachedRouteOD, bumpStopVersion, invalidateSegmentsForStop, recalculateModel, bumpSegmentCacheVersion } from './math.js';
import { isCustomGeometryMode } from './transitModes.js';
import { fetchStopData } from './api.js';
import { getDistance, getDataRowForCanvasRow, getCanvasRowForDataRow, getMercatorY, getLatFromMercatorY } from './geo.js';
import { populationGrid } from './grid.js';
import { baselineGrid, rawPoiGrid, attractionPoiGrid } from './baseline.js';
import { computeDemandZones } from './demandzones.js';
import { getDemandRate, peekDemandPlaceOD, ensureDemandPlaceODAsync, isDemandModelEnabled, getDemandWiringSettings } from './demandwiring.js';
import { TRIP_COLORS, demandBinThresholds, tripBin } from './demandBins.js';
import { partnerZoneFlows, partnerCellColour } from './desireLines.js';
import { computePlaces, getPlaceName, placeKey } from './places.js';
import { buildPlacePartition, placeRole, placeTileColour, placePopupHtml, placeRoleCounts, placeTradeFlows, PLACE_ROLE_RGB, SKEW_TOLERANCE } from './placesLayer.js';
import { routeLayerKey, isDemandLayer, isPlacesLayer } from './layerKeys.js';
import { getInteractionMode } from './interactionMode.js';
import { routeCapacityReport } from './routeCapacity.js';
import { busColourForLevel } from './busStyle.js';
import { findWaypointPathTargets } from './waypointPaths.js';
import { stopFitsRoute, normalizeMode } from './transitModes.js';
import { normalizeCurveRules, defaultCurveRules } from './trackModel.js';
import { buildTrackGeometry, lineTrackPolylines, lineEndConnectorPolylines, lineCrossoverPolylines } from './trackCurves.js';

export { map };

export const globalMarkerLayer = L.layerGroup().addTo(map);
export const catchmentLayer = L.layerGroup().addTo(map);
export const popupCatchmentLayer = L.layerGroup().addTo(map);

// Saved custom track lines stay visible while the geometry editor is closed. They use the
// same pale dashed look as the other lines shown inside the editor.
const TRACK_GEOMETRY_PANE = 'trackGeometryPane';
const TRACK_MODE_COLORS = { tram: '#dc3545', railroad: '#6f42c1', subway: '#0d6efd', ferry: '#0ca678' };
if (map && typeof map.getPane === 'function' && !map.getPane(TRACK_GEOMETRY_PANE)) {
    const pane = map.createPane(TRACK_GEOMETRY_PANE);
    if (pane) pane.style.zIndex = '440';
}
export const trackGeometryLayer = L.layerGroup().addTo(map);

// Bulk inventory markers and catchments draw on ONE canvas instead of one DOM
// node each. A divIcon marker is an element with inline SVG plus drag and
// popup machinery; at the 2,400-stop scale that is thousands of layout nodes
// and every pan reflows them, which is where the map's lag came from. Canvas
// shapes are repaint-only, so panning stays smooth. Route stops and waypoints
// keep their draggable divIcons regardless of count.
const CANVAS_MARKER_LIMIT = 300;
const inventoryRenderer = L.canvas({ padding: 0.5 });
const inventoryMarkerLayer = L.layerGroup().addTo(map);

let drawingLayer = L.layerGroup().addTo(map);
let drawingMarkers = [];
let previewPolyline = null;
let _stopDragActive = false;
let _moveStopViewportTimer = null;

// Incremental render caches. Each entry keeps what was last painted and the signature it was
// painted from, so a repaint rebuilds only the marker, catchment or route line that changed.
const _renderedMarkers = new Map();     // stopId -> { marker, layer, sig }
const _renderedCatchments = new Map();  // stopId -> { circle, sig }
const _renderedRoutes = new Map();      // routeKey -> { sig, group, layerCount }

// A short, stable fingerprint for a long cache signature (the allocation signature is tens of
// kilobytes on a large workspace; repeating it in every route's render signature is wasteful).
function signatureHash(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `${text.length}:${(hash >>> 0).toString(36)}`;
}

let activeGridLayerInstance = null;
let activeGridDataUrl = null;
let currentRenderedLayer = null;
let currentRenderedVersion = -1;   // v2.3.11.1 — invalidates on state.gridsVersion bump

// ─────────────────────────────────────────────────────────────
// Log-scale helper (v2.3.11.1, A6).
// Maps unbounded values into [0, 1] via log compression so low-
// density cells remain distinguishable from high-density cells.
// `refMax` is the value that reaches norm=1.0; values above are
// clamped. For bounded [0,1] inputs (residential share), callers
// pre-multiply by 100 to reuse this helper.
// ─────────────────────────────────────────────────────────────
function logNormalize(val, refMax) {
    if (val <= 0) return 0;
    const den = Math.log1p(refMax);
    return Math.min(1, Math.log1p(val) / den);
}

// ── Demand zone heatmaps (derived block layer) ──
// Three views of the same zone demand: production (origins), attraction
// (destinations), and their sum. Zones are non-overlapping, so each active
// base cell receives exactly one value. Unlike the other grid overlays (which
// use log1p compression), these layers use five quantile bins so the map shows
// real differences instead of a nearly uniform wash.
const DEMAND_LAYER_META = Object.freeze({
    demand_trip_origin: {
        metric: 'origin',
        title: 'Trip origins',
        subtitle: 'one-way trips produced/km²/day'
    },
    demand_trip_destination: {
        metric: 'destination',
        title: 'Trip destinations',
        subtitle: 'one-way trips attracted/km²/day'
    },
    demand_trip_density: {
        metric: 'total',
        title: 'Trip density — total',
        subtitle: 'one-way trip ends/km²/day · origin + destination'
    },
    demand_partners: {
        metric: 'total',
        title: 'Tour partners',
        subtitle: 'click a zone: where its residents go, and whose residents come here'
    }
});

function demandLayerMeta(layerType) {
    return DEMAND_LAYER_META[layerType] || DEMAND_LAYER_META.demand_trip_density;
}

function demandZoneAmounts(zone, index, wiring) {
    const productionOneWay = (Number(zone.population) || 0) * getDemandRate();
    // A tour has an outbound and a return leg. Zone attraction is stored in
    // tours, so each attracted tour contributes two one-way trip ends at the
    // destination zone (outbound arrival + return departure).
    const attractionTours = wiring?.zoneAttractionToursAll
        ?? wiring?.zoneAttractionTours;
    const attractionOneWay = wiring?.ready
        ? 2 * (Number(attractionTours?.[index]) || 0)
        : 0;
    return {
        productionOneWay,
        attractionOneWay,
        totalOneWay: productionOneWay + attractionOneWay
    };
}

function demandTripDensity(zone, index, wiring, metric = 'total') {
    if (!(zone.areaKm2 > 0)) return 0;
    const amounts = demandZoneAmounts(zone, index, wiring);
    const amount = metric === 'origin'
        ? amounts.productionOneWay
        : metric === 'destination'
            ? amounts.attractionOneWay
            : amounts.totalOneWay;
    return amount / zone.areaKm2;
}

let demandLegendControl = null;

function hideDemandLegend() {
    if (demandLegendControl) {
        map.removeControl(demandLegendControl);
        demandLegendControl = null;
    }
}

function showDemandLegend(thresholds, layerType) {
    hideDemandLegend();
    const meta = demandLayerMeta(layerType);
    const fmt = v => Math.round(v).toLocaleString();
    const labels = [];
    // A degenerate sample can yield fewer edges than colours - 1, so index defensively:
    // an out-of-range read would print "NaN" in the legend of an otherwise fine layer.
    const edge = (k) => thresholds[Math.max(0, Math.min(k, thresholds.length - 1))] ?? 0;
    for (let i = 0; i < TRIP_COLORS.length; i++) {
        let range;
        if (i === 0) range = `≤ ${fmt(edge(0))}`;
        else if (i === TRIP_COLORS.length - 1) range = `> ${fmt(edge(thresholds.length - 1))}`;
        else range = `${fmt(edge(i - 1))}–${fmt(edge(i))}`;
        const c = TRIP_COLORS[i];
        labels.push(`<div style="display:flex;align-items:center;gap:6px;margin-top:3px;">
            <span style="display:inline-block;width:14px;height:10px;background:rgb(${c[0]},${c[1]},${c[2]});border:1px solid rgba(0,0,0,.2);"></span>
            <span>${range}</span>
        </div>`);
    }
    const div = L.DomUtil.create('div', 'demand-trip-legend');
    div.style.cssText = 'background:rgba(255,255,255,.94);padding:8px 10px;border-radius:6px;box-shadow:0 1px 6px rgba(0,0,0,.25);font:11px/1.35 -apple-system,Segoe UI,sans-serif;color:#212529;';
    div.innerHTML = `<b style="font-size:11px;">${meta.title}</b>
        <div style="color:#6c757d;margin-bottom:3px;">${meta.subtitle}</div>
        ${labels.join('')}`;
    demandLegendControl = L.control({ position: 'bottomleft' });
    demandLegendControl.onAdd = () => div;
    demandLegendControl.addTo(map);
}

// ── Partnership focus ────────────────────────────────────────────────────────────────
//
// Which zone the partners layer is describing. null = nothing selected, and the layer says so
// instead of pretending to be a heatmap: every zone is painted a flat neutral, which is honest
// ("pick one") rather than a colour that would have to mean something.
let partnerFocusZoneId = null;

export function getPartnerFocusZoneId() {
    return partnerFocusZoneId;
}

/** Point the partners layer at one zone (or at nothing) and repaint it. */
export function applyPartnerFocus(zoneId) {
    const next = zoneId == null ? null : String(zoneId);
    const changed = next !== partnerFocusZoneId;
    partnerFocusZoneId = next;
    if (changed && state.activeGridLayer === 'demand_partners') drawActiveGridLayer();
    return partnerFocusZoneId;
}

// A colour that means "this zone is not part of the answer": light, unobtrusive, still there, so
// the city keeps its shape while the partners stand out.
const PARTNER_IDLE = [205, 205, 205, 38];
const PARTNER_FOCUS = [73, 80, 87, 210];

function showPartnerLegend({ focused, partners, total, strongest, kind }) {
    hideDemandLegend();
    const unit = kind === 'legs' ? 'trips in this window' : 'tours/day';
    // `strongest` is a SHARE of the total, not a count. Printing it as a count is how the legend came
    // to say "largest 0": a 0.04 share rounds to zero next to a total of 31,878. Both numbers are
    // printed now, in their own units, and the count is derived from the share so the two agree.
    const largestTours = strongest > 0 ? strongest * total : 0;
    const largestPct = strongest * 100;
    const swatch = (rgb, label) => `<div style="display:flex;align-items:center;gap:6px;margin-top:3px;">
        <span style="display:inline-block;width:14px;height:10px;background:rgb(${rgb[0]},${rgb[1]},${rgb[2]});border:1px solid rgba(0,0,0,.2);"></span>
        <span>${label}</span></div>`;
    const div = L.DomUtil.create('div', 'demand-trip-legend');
    div.style.cssText = 'background:rgba(255,255,255,.95);padding:8px 10px;border-radius:6px;box-shadow:0 1px 6px rgba(0,0,0,.25);font:11px/1.35 -apple-system,Segoe UI,sans-serif;color:#212529;max-width:215px;';
    div.innerHTML = focused
        ? `<b style="font-size:11px;">Partnership with ${escapeHtml(focused)}</b>
           <div style="color:#6c757d;margin-bottom:3px;">${unit} between the two zones</div>
           ${swatch([30,64,175], 'blue — this zone sends its residents there')}
           ${swatch([224,49,49], 'red — their residents come here')}
           ${swatch([123,45,142], 'purple — both, in comparable numbers')}
           <div style="color:#6c757d;margin-top:4px;"><b>${Math.round(total).toLocaleString()}</b> ${unit} moved involving this zone, over ${partners} partner zone${partners === 1 ? '' : 's'}<br>busiest partner <b>${Math.round(largestTours).toLocaleString()}</b> ${unit} (${largestPct < 0.1 ? '<0.1' : largestPct.toFixed(1)}%)<br>strong colour = larger share of that total</div>
           <div style="color:#8a8f94;margin-top:2px;">the zone's popup prints this same figure under "Moved by the model" - potential demand is larger, because attraction with no stop in reach is never carried</div>
           <div style="color:#8a8f94;margin-top:2px;">click the zone again, or ✕ in its popup, to clear</div>`
        : `<b style="font-size:11px;">Tour partners</b>
           <div style="color:#6c757d;">click a zone to colour every other zone by how it trades with it</div>`;
    demandLegendControl = L.control({ position: 'bottomleft' });
    demandLegendControl.onAdd = () => div;
    demandLegendControl.addTo(map);
}

// ── Places as the destination set ───────────────────────────────────────────────────────
//
// The layer that makes approach (2) inspectable: instead of ~3,600 demand cells, the city is
// partitioned into the ~150 places the network serves, and every cell is painted by the place
// nearest to it. The tiles are the alternative decision set; the markers carry the numbers.
let placesLayerGroup = null;
let placesPartitionCache = { sig: null, value: null };

/** The partition last painted, so the inspector can name the place serving a clicked cell. */
export function getPlacesPartition() {
    return placesPartitionCache.value;
}

function placeAttractionSum(place) {
    let sum = 0;
    for (const id of (place?.memberStopIds || [])) {
        const s = state.stopDatabase[id];
        if (s) sum += getAttractionMass(s) || 0;
    }
    return sum;
}

function placeRows(places, partition, trade) {
    const tradeMode = trade instanceof Map && trade.size > 0;
    return places.map((place, index) => {
        const attraction = placeAttractionSum(place);
        const population = Number(place.population) || 0;
        const row = partition?.rows?.[index] || null;
        const flows = tradeMode ? trade.get(place.id) : null;
        const out = flows ? flows.out : null;
        const inbound = flows ? flows.inbound : null;
        // With the model ready, a place the model sends nothing through is grey rather than being
        // quietly described by raw magnitudes: that is a fact about the model, not a missing value.
        const role = tradeMode
            ? ((out || 0) + (inbound || 0) > 0
                ? placeRole({ out, inbound, tolerance: SKEW_TOLERANCE })
                : 'neither')
            : placeRole({ population, attraction });
        return {
            index,
            place,
            population,
            attraction,
            out,
            inbound,
            role,
            row
        };
    });
}

let placesBoundaryLayer = null;

function clearPlacesLayer() {
    if (placesLayerGroup && map.hasLayer(placesLayerGroup)) map.removeLayer(placesLayerGroup);
    if (placesLayerGroup) placesLayerGroup.clearLayers();
    placesLayerGroup = null;
    if (placesBoundaryLayer && map.hasLayer(placesBoundaryLayer)) map.removeLayer(placesBoundaryLayer);
    placesBoundaryLayer = null;
}

/**
 * Vector boundary of the place partition: every edge where the owning place changes, merged into
 * runs, projected to lat/lon and handed to Leaflet as ONE multi-polyline.
 *
 * `owner` is the canvas-resolution ownership map the fill was painted from, so the line cannot drift
 * from the colour. Canvas y maps to latitude through the mercator span the image overlay uses, and x
 * maps linearly to longitude - the same conversion the inspector's cell outline uses, which is why
 * the two agree pixel for pixel.
 */
function placeBoundaryPolyline(owner, meta, offX, offY) {
    if (!owner || !owner.length) return null;
    const width = meta.width;
    const height = meta.height;
    const yTop = getMercatorY(meta.north + (offY || 0));
    const yBot = getMercatorY(meta.south + (offY || 0));
    const span = yTop - yBot;
    const latAt = (y) => getLatFromMercatorY(yTop - (y / height) * span);
    const lonAt = (x) => meta.west + (offX || 0) + (x / width) * (meta.east - meta.west);
    const at = (row, col) => (row < 0 || col < 0 || row >= height || col >= width) ? -1 : owner[row * width + col];
    const segments = [];

    // Horizontal edges: the boundary between row-1 and row for a whole run of columns.
    for (let row = 0; row <= height; row++) {
        let runStart = -1;
        for (let col = 0; col <= width; col++) {
            const differs = col < width && at(row - 1, col) !== at(row, col)
                && (at(row - 1, col) >= 0 || at(row, col) >= 0);
            if (differs && runStart < 0) runStart = col;
            if (!differs && runStart >= 0) {
                const y = latAt(row);
                segments.push([[y, lonAt(runStart)], [y, lonAt(col)]]);
                runStart = -1;
            }
        }
    }
    // Vertical edges: the boundary between col-1 and col for a whole run of rows.
    for (let col = 0; col <= width; col++) {
        let runStart = -1;
        for (let row = 0; row <= height; row++) {
            const differs = row < height && at(row, col - 1) !== at(row, col)
                && (at(row, col - 1) >= 0 || at(row, col) >= 0);
            if (differs && runStart < 0) runStart = row;
            if (!differs && runStart >= 0) {
                const x = lonAt(col);
                segments.push([[latAt(runStart), x], [latAt(row), x]]);
                runStart = -1;
            }
        }
    }
    if (!segments.length) return null;
    return L.polyline(segments, {
        color: '#37474f',
        weight: 1,
        opacity: 0.55,
        interactive: false,
        className: 'place-boundary'
    });
}

function showPlacesLegend(rows, partition, tradeMode) {
    hideDemandLegend();
    const counts = placeRoleCounts(rows);
    const swatch = (rgb, label) => `<div style="display:flex;align-items:center;gap:6px;margin-top:3px;">
        <span style="display:inline-block;width:14px;height:10px;background:rgb(${rgb[0]},${rgb[1]},${rgb[2]});border:1px solid rgba(0,0,0,.2);"></span>
        <span>${label}</span></div>`;
    const totals = partition?.totals || { places: rows.length, assignedZones: 0 };
    const div = L.DomUtil.create('div', 'demand-trip-legend');
    div.style.cssText = 'background:rgba(255,255,255,.95);padding:8px 10px;border-radius:6px;box-shadow:0 1px 6px rgba(0,0,0,.25);font:11px/1.35 -apple-system,Segoe UI,sans-serif;color:#212529;max-width:240px;';
    const basis = tradeMode
        ? 'colour = the model\'s own trade: tours out against tours in, ±15 points'
        : 'colour = raw residents and attraction, because the model is not running: on real data that makes almost every place "both"';
    div.innerHTML = `<b style="font-size:11px;">Places as destinations</b>
        <div style="color:#6c757d;margin-bottom:3px;">one tile per place · ${totals.places.toLocaleString()} places cover ${totals.assignedZones.toLocaleString()} demand cells</div>
        ${swatch(PLACE_ROLE_RGB.produces, `blue — ${counts.produces} send their residents out`)}
        ${swatch(PLACE_ROLE_RGB.attracts, `red — ${counts.attracts} draw residents in`)}
        ${swatch(PLACE_ROLE_RGB.both, `purple — ${counts.both} do both`)}
        ${counts.neither ? swatch(PLACE_ROLE_RGB.neither, `grey — ${counts.neither} with no modelled trade`) : ''}
        <div style="color:#6c757d;margin-top:4px;">${basis}</div>
        <div style="color:#6c757d;margin-top:3px;">tile = the cells whose nearest place this is, by straight line; the model itself lets a cell use up to four places within 1 km</div>
        ${totals.beyondReachZones ? `<div style="color:#6c757d;margin-top:3px;"><b>grey tiles</b> are beyond the ${totals.maxAccessKm} km walk to their nearest stop — ${totals.beyondReachZones.toLocaleString()} cells, ${Math.round(totals.beyondReachPopulation).toLocaleString()} residents. The model does not serve them.</div>` : ''}
        <div style="color:#6c757d;margin-top:3px;"><b>a thin line is a boundary</b> — each outlined area is ONE place, so two places of the same colour are not one big one</div>
        <div style="color:#8a8f94;margin-top:2px;">click a marker for the place's numbers</div>`;
    demandLegendControl = L.control({ position: 'bottomleft' });
    demandLegendControl.onAdd = () => div;
    demandLegendControl.addTo(map);
}

let _demandLayerWarm = null;
function demandWiringForLayer(places, zones) {
    // Use only a fresh cached wiring here. A stale cache must not start a full demand build
    // inside a map repaint; warm it asynchronously and redraw the active layer when it is ready.
    const cached = peekDemandPlaceOD({ places, zones });
    if (cached) return cached;
    if (!_demandLayerWarm) {
        _demandLayerWarm = ensureDemandPlaceODAsync().then((result) => {
            _demandLayerWarm = null;
            if (!result || !result.ready) return;
            if (state.activeGridLayer && state.activeGridLayer !== 'none') {
                try { drawActiveGridLayer(); } catch (e) { console.warn('Demand layer redraw failed:', e); }
            }
        }, (e) => {
            _demandLayerWarm = null;
            console.warn('Demand layer warm failed:', e);
        });
    }
    return null;
}

function drawPlacesLayer() {
    clearPlacesLayer();
    const zones = computeDemandZones();
    const places = computePlaces();
    if (!baselineGrid || !zones.ready || !places.length) {
        hideDemandLegend();
        return;
    }

    const sig = `${zones.signature || 'zones'}|${places.map(p => `${p.id}:${p.centroid?.lat?.toFixed(6)},${p.centroid?.lon?.toFixed(6)}`).join(';')}`;
    // The model's own walking radius, not a guess: a cell beyond it belongs to the nearest place on
    // paper only, and painting it as served would promise service the model does not deliver.
    const maxAccessKm = Number(getDemandWiringSettings()?.maxAccessWalkKm) > 0
        ? Number(getDemandWiringSettings().maxAccessWalkKm) : 1.0;
    const sigWithReach = `${sig}|r${maxAccessKm}`;
    if (!placesPartitionCache.value || placesPartitionCache.sig !== sigWithReach) {
        placesPartitionCache = { sig: sigWithReach, value: buildPlacePartition(zones.zones, places, { maxAccessKm }) };
    }
    const partition = placesPartitionCache.value;
    // The roles come from the model's trade when it can run - raw magnitudes classify every stop
    // as "both" on real data. `state.period` is honoured for the same reason the partner view
    // honours it: inside a window a leg's direction is the traveller's direction.
    const demandOn = isDemandModelEnabled();
    const wiring = demandOn ? demandWiringForLayer(places, zones) : null;
    if (demandOn && !wiring) { hideDemandLegend(); return; }
    const periodId = state.period && state.period !== 'daily' ? state.period : null;
    const trade = wiring?.ready ? placeTradeFlows(wiring, periodId) : new Map();
    const rows = placeRows(places, partition, trade);
    const tradeMode = trade.size > 0;
    // Write the classification back onto the partition the inspector reads, so a tile and the popup
    // it opens cannot disagree. They did: the fill used the model's trade, the popup recomputed the
    // role from raw residents and attraction, and on real data that makes every place "both,
    // comparable" - a red tile opening a purple popup. One classification, used by both.
    for (const row of rows) {
        const target = partition.rows[row.index];
        if (!target) continue;
        target.role = row.role;
        target.out = row.out;
        target.inbound = row.inbound;
    }

    // Paint the partition: every cell takes the colour of the place nearest to it.
    const meta = baselineGrid.meta;
    const canvas = document.createElement('canvas');
    canvas.width = meta.width; canvas.height = meta.height;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(meta.width, meta.height);
    const colours = rows.map(r => placeTileColour(r.role, r.index));
    // Which place owns each canvas pixel. The boundary is drawn from this as VECTOR lines, not as
    // raster pixels: a data pixel is 200 m, so stroking the raster gave 200 m thick, blocky edges that
    // snapped to the cell grid - the owner spotted that immediately. The ownership map is still built
    // here because the boundary has to follow the same partition the fill used.
    const owner = new Int16Array(meta.width * meta.height).fill(-1);
    const nearestKm = partition.totals?.nearestKm || null;
    const UNREACHED = [120, 122, 130, 105];
    for (let i = 0; i < zones.zones.length; i++) {
        const p = partition.assignment[i];
        if (p < 0) continue;
        const reached = !nearestKm || nearestKm[i] <= maxAccessKm;
        const color = reached ? colours[p] : UNREACHED;
        const zone = zones.zones[i];
        const outStart = Math.max(0, Math.floor(getCanvasRowForDataRow(zone.cells.row0, meta)));
        const outEnd = Math.min(meta.height - 1, Math.ceil(getCanvasRowForDataRow(zone.cells.row1 + 1, meta)) - 1);
        for (let row = outStart; row <= outEnd; row++) {
            const base = row * meta.width;
            for (let col = zone.cells.col0; col <= zone.cells.col1; col++) {
                const idx = (base + col) * 4;
                imgData.data[idx] = color[0];
                imgData.data[idx + 1] = color[1];
                imgData.data[idx + 2] = color[2];
                imgData.data[idx + 3] = 175;
                owner[base + col] = p;
            }
        }
    }
    ctx.putImageData(imgData, 0, 0);
    const offX = state._previewBaselineOffset ? state._previewBaselineOffset.x : (state.baselineGridOffset?.x || 0);
    const offY = state._previewBaselineOffset ? state._previewBaselineOffset.y : (state.baselineGridOffset?.y || 0);
    activeGridDataUrl = canvas.toDataURL();
    currentRenderedLayer = 'places';
    currentRenderedVersion = state.gridsVersion || 0;
    activeGridLayerInstance = L.imageOverlay(activeGridDataUrl, [
        [meta.south + offY, meta.west + offX],
        [meta.north + offY, meta.east + offX]
    ], { className: 'population-overlay' }).addTo(map);

    // The place boundary, as lines in geographic space rather than pixels in the data grid. A data
    // pixel is ~200 m, so stroking the raster produced 200 m thick edges that snapped to the cell
    // grid and read as a black mesh; a vector line is a constant width on screen at every zoom.
    placesBoundaryLayer = placeBoundaryPolyline(owner, meta, offX, offY);
    if (placesBoundaryLayer) placesBoundaryLayer.addTo(map);

    // Markers carry the numbers the paint cannot: how many stops, residents, attraction, and how
    // many cells this place would be responsible for.
    placesLayerGroup = L.layerGroup();
    for (const r of rows) {
        const c = r.place.centroid;
        if (!c) continue;
        const colour = PLACE_ROLE_RGB[r.role] || PLACE_ROLE_RGB.neither;
        const stopCount = (r.place.memberStopIds || []).length;
        const marker = L.circleMarker([c.lat, c.lon], {
            radius: 4 + Math.min(6, Math.sqrt(stopCount) * 2.4),
            color: 'rgba(255,255,255,.9)',
            weight: 1.2,
            fillColor: `rgb(${colour[0]},${colour[1]},${colour[2]})`,
            fillOpacity: 0.85
        });
        const stopNames = (r.place.memberStopIds || [])
            .map(id => state.stopDatabase[id]?.name)
            .filter(Boolean);
        marker.bindPopup(placePopupHtml({
            // getPlaceName(), not the raw autoName: a planner's rename has to reach the marker too,
            // and the key is what that popup's pencil writes the new name under.
            name: getPlaceName(r.place),
            key: placeKey(r.place),
            stopCount,
            stopNames,
            population: r.population,
            attraction: r.attraction,
            role: r.role,
            row: r.row,
            out: r.out,
            inbound: r.inbound,
            totals: partition.totals
        }));
        marker.addTo(placesLayerGroup);
    }
    placesLayerGroup.addTo(map);
    console.log(`[Grid overlay] Redrew places (${sig.length} sig chars, ${rows.length} places, trade=${tradeMode ? 'model' : 'raw'})`);
    showPlacesLegend(rows, partition, tradeMode);
}

function drawDemandZoneLayer(layerType) {
    if (!baselineGrid) { hideDemandLegend(); return; }
    const zones = computeDemandZones();
    if (!zones.ready) { hideDemandLegend(); return; }

    const layerMeta = demandLayerMeta(layerType);
    // Origin production is available from population × rate alone. The
    // destination and total views need the streamed demand matrix for zone
    // attraction, so avoid that work when only origins are selected.
    const needsWiring = layerMeta.metric !== 'origin' && isDemandModelEnabled();
    const wiring = needsWiring ? demandWiringForLayer(computePlaces(), zones) : null;
    if (needsWiring && !wiring) { hideDemandLegend(); return; }
    const values = zones.zones
        .map((zone, i) => demandTripDensity(zone, i, wiring, layerMeta.metric))
        .filter(v => v > 0);
    const thresholds = demandBinThresholds(values, TRIP_COLORS.length);

    // Partnership mode. The focus zone and its partner flows are resolved once, before painting,
    // so the canvas loop stays a lookup.
    const partnerMode = layerType === 'demand_partners';
    let focusIndex = -1;
    let partnership = null;
    let partnerMaxShare = 0;
    if (partnerMode) {
        focusIndex = partnerFocusZoneId == null
            ? -1
            : zones.zones.findIndex(z => z.id === partnerFocusZoneId);
        if (focusIndex >= 0 && wiring?.ready) {
            // The partnership follows the reporting period the app is showing, like every other
            // readout: within a window the legs are directional, so the colours stay meaningful.
            const periodId = state.period && state.period !== 'daily' ? state.period : null;
            partnership = partnerZoneFlows(wiring, focusIndex, periodId);
            const total = partnership.total || 0;
            for (const entry of partnership.flows.values()) {
                const share = total > 0 ? (entry.out + entry.in) / total : 0;
                if (share > partnerMaxShare) partnerMaxShare = share;
            }
        }
    }

    const version = `${zones.signature || 'zones'}|layer=${layerType}|rate=${getDemandRate()}|w=${wiring?.signature || 'none'}|focus=${partnerMode ? (partnerFocusZoneId ?? 'none') : '-'}|p=${state.period || 'daily'}`;
    const needsRedraw = currentRenderedLayer !== layerType
        || !activeGridDataUrl
        || currentRenderedVersion !== version;

    const meta = baselineGrid.meta;
    if (needsRedraw) {
        const canvas = document.createElement('canvas');
        canvas.width = meta.width; canvas.height = meta.height;
        const ctx = canvas.getContext('2d');
        const imgData = ctx.createImageData(meta.width, meta.height);
        for (let i = 0; i < zones.zones.length; i++) {
            const zone = zones.zones[i];
            let color;
            let alpha = 220;
            if (partnerMode) {
                // Three cases, and each is a fact rather than a shade: the zone being inspected,
                // a zone that trades with it, and a zone that does not.
                if (i === focusIndex) {
                    color = [PARTNER_FOCUS[0], PARTNER_FOCUS[1], PARTNER_FOCUS[2]];
                    alpha = PARTNER_FOCUS[3];
                } else if (partnership) {
                    const flow = partnership.flows.get(i);
                    if (!flow) continue;                       // untouched: left unpainted, the city shows through
                    const share = partnership.total > 0 ? (flow.out + flow.in) / partnership.total : 0;
                    const painted = partnerCellColour({ out: flow.out, in: flow.in, share, maxShare: partnerMaxShare });
                    color = painted.rgb;
                    alpha = painted.alpha;
                } else {
                    color = [PARTNER_IDLE[0], PARTNER_IDLE[1], PARTNER_IDLE[2]];
                    alpha = PARTNER_IDLE[3];
                }
            } else {
                const value = demandTripDensity(zone, i, wiring, layerMeta.metric);
                if (!(value > 0)) continue;
                color = TRIP_COLORS[tripBin(value, thresholds)];
            }
            const r0 = zone.cells.row0, r1 = zone.cells.row1;
            const c0 = zone.cells.col0, c1 = zone.cells.col1;
            // Zones are expressed in data rows; the canvas is drawn in projected
            // space. The row mapping is monotonic, so a contiguous data row range
            // stays contiguous on the canvas.
            const outStart = Math.max(0, Math.floor(getCanvasRowForDataRow(r0, meta)));
            const outEnd = Math.min(meta.height - 1, Math.ceil(getCanvasRowForDataRow(r1 + 1, meta)) - 1);
            for (let row = outStart; row <= outEnd; row++) {
                const base = row * meta.width;
                for (let col = c0; col <= c1; col++) {
                    const idx = (base + col) * 4;
                    imgData.data[idx] = color[0];
                    imgData.data[idx + 1] = color[1];
                    imgData.data[idx + 2] = color[2];
                    imgData.data[idx + 3] = alpha;
                }
            }
        }
        ctx.putImageData(imgData, 0, 0);
        activeGridDataUrl = canvas.toDataURL();
        currentRenderedLayer = layerType;
        currentRenderedVersion = version;
    }

    const offX = state._previewBaselineOffset ? state._previewBaselineOffset.x : (state.baselineGridOffset?.x || 0);
    const offY = state._previewBaselineOffset ? state._previewBaselineOffset.y : (state.baselineGridOffset?.y || 0);
    activeGridLayerInstance = L.imageOverlay(activeGridDataUrl, [
        [meta.south + offY, meta.west + offX],
        [meta.north + offY, meta.east + offX]
    ], { className: 'population-overlay' }).addTo(map);
    // Smoke suite (AGENTS.md §7 check 2) asserts on this line for the demand
    // views too, so a weight or rate change is observable here as well.
    if (needsRedraw) console.log(`[Grid overlay] Redrew ${layerType} (${version})`);
    if (partnerMode) {
        showPartnerLegend({
            focused: focusIndex >= 0 ? zones.zones[focusIndex].id : null,
            partners: partnership ? partnership.flows.size : 0,
            total: partnership ? partnership.total : 0,
            strongest: partnerMaxShare,
            kind: partnership ? partnership.kind : 'tours'
        });
    } else {
        showDemandLegend(thresholds, layerType);
    }
}

// Stop marker colour and artwork by stop kind. Bus and trolleybus share the bus marker.
const STOP_MARKER_COLORS = {
    bus: '#0d6efd',
    tram: '#dc3545',
    subway: '#198754',
    railroad: '#fd7e14',
    ferry: '#0aa2c0'
};
const STOP_MARKER_ART = {
    bus: '<path d="M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z"/>',
    tram: '<path d="M19 16.94V8.5c0-2.79-2.61-3.4-6.01-3.49l.76-1.51H17V2H7v1.5h4.75l-.76 1.52C7.86 5.11 5 5.73 5 8.5v8.44c0 1.45 1.19 2.66 2.59 2.97L6 21.5v.5h2.23l2-2H14l2 2h2v-.5L16.5 20h-.08c1.4-.31 2.58-1.52 2.58-2.97zm-7-3.94c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm-4.5-6h9v4h-9v-4zm-1.5 9.88c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/>',
    subway: '<circle cx="15.5" cy="16" r="1"/><circle cx="8.5" cy="16" r="1"/><path d="M7.01 9h10v5h-10zM17.8 2.8C16 2.09 13.86 2 12 2c-1.86 0-4 .09-5.8.8C3.53 3.84 2 6.05 2 8.86V22h20V8.86c0-2.81-1.53-5.02-4.2-6.06zm.2 13.08c0 1.45-1.18 2.62-2.63 2.62l1.13 1.12V20H15l-1.5-1.5h-2.83L9.17 20H7.5v-.38l1.12-1.12C7.18 18.5 6 17.32 6 15.88V9c0-2.63 3-3 6-3 3.32 0 6 .38 6 3v6.88z"/>',
    railroad: '<path d="M12 2c-4 0-8 .5-8 4v9.5C4 17.43 5.57 19 7.5 19L6 20.5v.5h2.23l2-2H14l2 2h2v-.5L16.5 19c1.93 0 3.5-1.57 3.5-3.5V6c0-3.5-3.58-4-8-4zM7.5 17c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm3.5-7H6V6h5v4zm2 0V6h5v4h-5zm3.5 7c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/>',
    ferry: '<path d="M20 21c-1.39 0-2.78-.47-4-1.32-2.44 1.71-5.56 1.71-8 0C6.78 20.53 5.39 21 4 21H2v2h2c1.38 0 2.74-.35 4-.99 2.52 1.29 5.48 1.29 8 0 1.26.65 2.62.99 4 .99h2v-2h-2zM3.95 19H4c1.6 0 3.02-.88 4-2 .98 1.12 2.4 2 4 2s3.02-.88 4-2c.98 1.12 2.4 2 4 2h.05l1.89-6.68c.08-.26.06-.54-.06-.78s-.34-.42-.6-.5L20 10.62V6c0-1.1-.9-2-2-2h-3V1H9v3H6c-1.1 0-2 .9-2 2v4.62l-1.29.42c-.26.08-.48.26-.6.5s-.15.52-.06.78L3.95 19zM6 6h12v3.97L12 8 6 9.97V6z"/>'
};

function stopMarkerKind(stopType) {
    return Object.prototype.hasOwnProperty.call(STOP_MARKER_ART, stopType) ? stopType : 'bus';
}

function stopMarkerSvg(kind) {
    return `<svg viewBox="0 0 24 24" width="24" height="24" fill="${STOP_MARKER_COLORS[kind]}" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round">${STOP_MARKER_ART[kind]}</svg>`;
}

const stopMarkerIcons = {};
for (const kind of Object.keys(STOP_MARKER_ART)) {
    stopMarkerIcons[kind] = L.divIcon({ className: 'custom-stop-icon', html: stopMarkerSvg(kind), iconSize: [24, 24], iconAnchor: [12, 24], popupAnchor: [0, -24] });
}
export const waypointIcon = L.divIcon({ className: 'custom-waypoint', html: '<div class="custom-waypoint-icon"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });

// The bulk path draws on ONE canvas (774dae9, for the 2,400-stop lag), and it used to draw a plain
// circle. Owner, 2026-02-20: stops became indistinguishable from waypoints — *"It was all SVGs
// before and should be that way"*. So the canvas path now paints the SAME artwork as the divIcon:
// the bus/tram SVG is rasterised once into an Image, and each canvas marker draws that image at the
// divIcon's own size and anchor (bottom-centre on the stop). One artwork, two renderers, so the two
// paths cannot drift apart again. The circle survives only as the first-paint fallback while the
// image decodes (never as the steady state).
// A data-URI SVG is a STANDALONE document: without the namespace it parses as unknown XML and
// Chrome rejects it with EncodingError (the first version omitted it, so every bulk marker fell
// through to the dot and the "fix" looked applied while nothing changed). The inline divIcon path
// does not need it; the image path does.
const stopGlyphSrc = (svg) => 'data:image/svg+xml;charset=utf-8,'
    + encodeURIComponent(svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '));
// Node has no Image: the node checks import this module through the firebase->map chain, so the
// glyphs must be absent rather than fatal there. The browser always has Image; the canvas path is
// the only consumer.
const canRasteriseGlyphs = typeof Image === 'function';
const stopGlyphs = {};
for (const kind of Object.keys(STOP_MARKER_ART)) {
    const img = canRasteriseGlyphs ? new Image() : null;
    if (img) img.src = stopGlyphSrc(stopMarkerSvg(kind));
    stopGlyphs[kind] = img;
}
Object.values(stopGlyphs).forEach((img) => {
    if (img) img.onload = () => { if (inventoryRenderer && typeof inventoryRenderer._redraw === 'function') inventoryRenderer._redraw(); };
});

// A CircleMarker is still the cheapest canvas shape, but its geometry is replaced by the glyph. The
// radius stays 12 px so hit-testing, popups and dragging behave exactly as the 24 px divIcon did.
const StopGlyphMarker = L.CircleMarker.extend({
    _updatePath() {
        const ctx = this._renderer && this._renderer._ctx;
        const p = this._point;
        if (!ctx || !p) return;
        const img = this.options.glyph;
        if (img && img.complete) {
            ctx.beginPath();
            try {
                ctx.drawImage(img, p.x - 12, p.y - 24, 24, 24);
                return;
            } catch (e) { /* broken glyph: fall through to the dot */ }
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
        ctx.fillStyle = this.options.color || '#0d6efd';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
    }
});

export function buildUsedStopIdSet() {
    const ids = new Set();
    for (let op in state.operators) {
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            const refs = routes[rte].stopRefs || [];
            for (const r of refs) if (r && r.id) ids.add(r.id);
        }
    }
    return ids;
}

export function initLayerGroups() {
    for (let op in state.operators) {
        const routes = state.operators[op].routes || {};
        for (let rte in routes) { const key = routeLayerKey(op, rte); if (!state.routeLayerGroups[key]) state.routeLayerGroups[key] = L.layerGroup(); }
    }
}

export function updateAllLayerVisibilities() {
    for (let op in state.operators) {
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            const key = routeLayerKey(op, rte); const isVisible = state.operators[op].visible && state.operators[op].routes[rte].visible;
            if (isVisible && !map.hasLayer(state.routeLayerGroups[key])) map.addLayer(state.routeLayerGroups[key]);
            else if (!isVisible && map.hasLayer(state.routeLayerGroups[key])) map.removeLayer(state.routeLayerGroups[key]);
        }
    }
    if (!map.hasLayer(globalMarkerLayer)) map.addLayer(globalMarkerLayer);
    if (!map.hasLayer(catchmentLayer)) map.addLayer(catchmentLayer);
    if (!map.hasLayer(popupCatchmentLayer)) map.addLayer(popupCatchmentLayer);
    if (!map.hasLayer(trackGeometryLayer)) map.addLayer(trackGeometryLayer);
}

function renderPopupData(s) {
    let html = `<b>${escapeHtml(s.name || 'Stop')}</b><br>`;

    if (s.rawPopulation !== undefined) {
        let popStr = `<span style="color:#198754;">Pop:</span> ${s.rawPopulation.toLocaleString()} (Raw)`;
        if (s.residentialRatio !== null && s.residentialRatio !== undefined) {
            popStr += ` → ${(s.population || 0).toLocaleString()} (${Math.round(s.residentialRatio * 100)}% Res)`;
        }
        if (s.populationSource) {
            const color = s.populationSource === 'json' ? '#198754' : (s.populationSource === 'osm' ? '#0d6efd' : '#dc3545');
            let reason = s.populationSourceReason ? ` (${s.populationSourceReason})` : '';
            popStr += `<br><span style="font-size:11px;">Src: <span style="color:${color}; font-weight:bold;">${s.populationSource}${reason}</span></span>`;
        }
        html += `${popStr}<br>`;
    } else {
        html += `<span style="color:#dc3545;">Pop:</span> ${(s.population || 0).toLocaleString()}<br>`;
    }

    let rawCount = stopPoiCount(s);
    let attrCount = getAttractionMass(s);

    let poisStr = 'Pending';
    if (s.poisSource === 'baseline' || s.poisSource === 'osm') {
        poisStr = `<span style="color:#0d6efd; font-weight:bold;">${rawCount.toLocaleString()}</span> (Raw) / <span style="color:#0d6efd; font-weight:bold;">${attrCount.toLocaleString(undefined, {maximumFractionDigits: 1})}</span> (Attraction)`;
    } else if (s.poisSource === 'migrated') {
        poisStr = `<span style="color:#fd7e14; font-weight:bold;">Migrated</span>`;
    } else if (s.poisSource === 'estimate') {
        poisStr = `<span style="color:#dc3545;">Estimate</span>`;
    }

    html += `<div style="font-size:11px; margin-top:6px; line-height:1.4; background:#f8f9fa; padding:6px; border-radius:4px; border:1px solid #dee2e6;">`;
    html += `<div>POIs: ${poisStr}</div>`;
    html += `</div>`;

    if (!s.isWaypoint && s.exclusivePopulation === undefined) {
        html += `<div style="color:#fd7e14; font-size:10px; margin-top:2px;">⏳ Place refinement pending</div>`;
    }
    return html;
}

// ─────────────────────────────────────────────────────────────
// Grid overlay rendering (v2.3.11.1)
//
// A6: all layers use log-scaled gradients so low-density cells
// remain distinguishable from high-density ones.
// BUG-3: `state.gridsVersion` invalidates the cached canvas when
// `computeEffectiveGrids` bumps it (weight/ghostPopScale/offset
// changes), so the visual overlay stays in sync with the inspector.
// ─────────────────────────────────────────────────────────────
export function drawActiveGridLayer() {
    // A partnership is a property of the layer it was chosen on: changing the layer drops it,
    // because a green zone under "Trip origins" would be claiming something that layer never said.
    if (state.activeGridLayer !== 'demand_partners') partnerFocusZoneId = null;
    if (activeGridLayerInstance && map.hasLayer(activeGridLayerInstance)) {
        map.removeLayer(activeGridLayerInstance);
    }

    if (state.activeGridLayer !== 'places') clearPlacesLayer();

    if (state.activeGridLayer === 'none') {
        activeGridDataUrl = null;
        currentRenderedLayer = null;
        currentRenderedVersion = -1;
        hideDemandLegend();
        return;
    }

    const layerType = state.activeGridLayer;
    if (isPlacesLayer(layerType)) {
        drawPlacesLayer();
        return;
    }
    if (isDemandLayer(layerType)) {
        if (DEMAND_LAYER_META[layerType]) drawDemandZoneLayer(layerType);
        else hideDemandLegend();
        return;
    }
    hideDemandLegend();
    const currentVersion = state.gridsVersion || 0;
    let meta, bounds;
    let needsRedraw = (currentRenderedLayer !== layerType) ||
                      !activeGridDataUrl ||
                      (currentRenderedVersion !== currentVersion);

    if (layerType === 'pop') {
        if (!populationGrid) return;
        meta = populationGrid.meta;
        if (needsRedraw) {
            const { data } = populationGrid;
            const canvas = document.createElement('canvas');
            canvas.width = meta.width; canvas.height = meta.height;
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(meta.width, meta.height);
            const REF_POP_MAX = 500;
            // Row resampling: the array is linear in latitude but Leaflet draws
            // the canvas in projected space, so canvas row r must show the data
            // row whose true latitude equals where r lands. See geo.js.
            for (let row = 0; row < meta.height; row++) {
                const srcRow = Math.min(meta.height - 1, Math.max(0, Math.floor(getDataRowForCanvasRow(row, meta))));
                const srcBase = srcRow * meta.width;
                const dstBase = row * meta.width;
                for (let col = 0; col < meta.width; col++) {
                    const val = Number(data[srcBase + col] || 0);
                    if (val <= 0) continue;
                    const norm = logNormalize(val, REF_POP_MAX);
                    const idx = (dstBase + col) * 4;
                    imgData.data[idx]     = 255;
                    imgData.data[idx + 1] = Math.round(180 * (1 - norm));
                    imgData.data[idx + 2] = 0;
                    imgData.data[idx + 3] = Math.round(30 + norm * 225);
                }
            }
            ctx.putImageData(imgData, 0, 0);
            activeGridDataUrl = canvas.toDataURL();
            currentRenderedLayer = 'pop';
            currentRenderedVersion = currentVersion;
        }
        bounds = [[meta.south, meta.west], [meta.north, meta.east]];
    } else {
        if (!baselineGrid || !rawPoiGrid || !attractionPoiGrid) return;
        meta = baselineGrid.meta;
        if (needsRedraw) {
            const canvas = document.createElement('canvas');
            canvas.width = meta.width; canvas.height = meta.height;
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(meta.width, meta.height);

            for (let row = 0; row < meta.height; row++) {
                const srcRow = Math.min(meta.height - 1, Math.max(0, Math.floor(getDataRowForCanvasRow(row, meta))));
                const srcBase = srcRow * meta.width;
                const dstBase = row * meta.width;
                for (let col = 0; col < meta.width; col++) {
                const i = srcBase + col;
                const pxIdx = (dstBase + col) * 4;
                let cellValue = 0;
                let refMax = 100;

                    if (layerType === 'poi_residential') {
                        // Bounded [0,1] — multiply by 100 to reuse logNormalize.
                        // NOTE: keeps the existing vertical flip. It is inconsistent
                        // with every other baseline read (which is unflipped); see
                        // AGENTS.md open questions. Preserved, not fixed, so this
                        // change stays limited to the projection.
                        const actualRow = meta.height - 1 - srcRow;
                        const c = i % meta.width;
                        const idxB = (actualRow * meta.width + c) * 9;
                        const share = Number(baselineGrid.data[idxB + 8] || 0);
                        if (share <= 0) continue;
                        const norm = logNormalize(share * 100, 100);
                        imgData.data[pxIdx]     = 0;
                        imgData.data[pxIdx + 1] = 0;
                        imgData.data[pxIdx + 2] = Math.round(100 + norm * 155);
                        imgData.data[pxIdx + 3] = Math.round(50 + norm * 205);
                        continue;
                    }

                    if (layerType === 'poi_total') {
                        for (let j = 0; j < 8; j++) cellValue += attractionPoiGrid[i * 8 + j];
                        refMax = 500;
                    } else if (layerType === 'poi_total_raw') {
                        for (let j = 0; j < 8; j++) cellValue += rawPoiGrid[i * 8 + j];
                        refMax = 50;
                    } else {
                        const cat = layerType.replace('poi_', '');
                        const catIdx = POI_CATEGORIES.indexOf(cat);
                        cellValue = attractionPoiGrid[i * 8 + (catIdx >= 0 ? catIdx : 0)] || 0;
                        refMax = 100;
                    }

                    if (cellValue <= 0) continue;
                    const norm = logNormalize(cellValue, refMax);
                    imgData.data[pxIdx]     = 128;
                    imgData.data[pxIdx + 1] = 0;
                    imgData.data[pxIdx + 2] = 128;
                    imgData.data[pxIdx + 3] = Math.round(30 + norm * 225);
                }
            }
            ctx.putImageData(imgData, 0, 0);
            activeGridDataUrl = canvas.toDataURL();
            currentRenderedLayer = layerType;
            currentRenderedVersion = currentVersion;
        }

        bounds = [[meta.south, meta.west], [meta.north, meta.east]];
    }

    const isPop = layerType === 'pop';
    const offX = isPop ? (state._previewGridOffset ? state._previewGridOffset.x : (state.populationGridOffset?.x || 0)) : (state._previewBaselineOffset ? state._previewBaselineOffset.x : (state.baselineGridOffset?.x || 0));
    const offY = isPop ? (state._previewGridOffset ? state._previewGridOffset.y : (state.populationGridOffset?.y || 0)) : (state._previewBaselineOffset ? state._previewBaselineOffset.y : (state.baselineGridOffset?.y || 0));

    activeGridLayerInstance = L.imageOverlay(activeGridDataUrl, [
        [meta.south + offY, meta.west + offX],
        [meta.north + offY, meta.east + offX]
    ], { className: 'population-overlay' }).addTo(map);
    // Restored after the map.js split: the smoke suite's "weight change repaints
    // the active layer" check asserts on this message, and nothing else reports
    // that a repaint happened. Logged only on a real repaint, not on re-add.
    if (needsRedraw) console.log(`[Grid overlay] Redrew ${layerType} (v${currentVersion})`);
}

function trackRuleFor(mode) {
    const wanted = normalizeMode(mode);
    if (wanted === 'ferry') return null;
    const rules = normalizeCurveRules(state.curveRules);
    return rules[wanted] || (defaultCurveRules()[wanted] || null);
}

// Draw every saved custom line in the pale dashed style the editor uses for other lines.
// While the editor is open its own preview pane owns the geometry view.
function drawTrackGeometry() {
    trackGeometryLayer.clearLayers();
    if (state._geometryEditorOpen) return;
    const lines = Array.isArray(state.trackLines) ? state.trackLines : [];
    const fallbackSpeed = Number(state.modelConstants && state.modelConstants.speedKmH) > 0
        ? Number(state.modelConstants.speedKmH) : 20;
    for (const line of lines) {
        if (!line) continue;
        const mode = normalizeMode(line.mode);
        const color = TRACK_MODE_COLORS[mode] || '#0d6efd';
        const geometry = buildTrackGeometry({ nodes: line.nodes || [], segments: line.segments || [] }, trackRuleFor(mode), fallbackSpeed);
        const parts = geometry.ok
            ? [
                ...lineTrackPolylines(line, geometry),
                ...lineCrossoverPolylines(line, geometry).map(item => item.points),
                ...lineEndConnectorPolylines(line, geometry).map(item => item.points)
            ]
            : [(line.nodes || []).map(n => [Number(n.lat), Number(n.lon)])];
        for (const points of parts) {
            if (!Array.isArray(points) || points.length < 2) continue;
            if (points.some(p => !p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) continue;
            L.polyline(points, {
                pane: TRACK_GEOMETRY_PANE, color, weight: 3, opacity: 0.22,
                dashArray: '5 5', interactive: false
            }).addTo(trackGeometryLayer);
        }
    }
}

export function drawAllRoutes() {
    // Load-dependent colours are allowed only when the cached allocation matches the current state.
    // A stale cache is never solved from inside a map repaint; affected lines keep a pending style
    // until the single deferred solve finishes.
    const allocationFresh = allocationIsFresh();
    const allocSig = allocationFresh ? signatureHash(state.allocatedCache?.sig || 'fresh') : 'stale';

    popupCatchmentLayer.clearLayers();
    drawTrackGeometry();
    drawActiveGridLayer();

    const canEditGlobally = !state.isViewingShared && !state.isWorkspaceLocked;
    const canEditActive = window.canEditActiveRoute();
    const usedStopIds = buildUsedStopIdSet();

    // Catchments: rebuilt per stop only when that stop's circle changes.
    const seenCatchmentIds = new Set();
    const upsertCatchment = (id, s, color, fillColor) => {
        const sig = `${Number(s.lat)},${Number(s.lon)}|${color}|${fillColor}`;
        const prev = _renderedCatchments.get(id);
        seenCatchmentIds.add(id);
        if (prev && prev.sig === sig) return;
        if (prev) catchmentLayer.removeLayer(prev.circle);
        const circle = L.circle([s.lat, s.lon], {
            radius: 400, color, fillColor, fillOpacity: 0.15, weight: 2, dashArray: '4, 4',
            ...(state.inventoryMode ? { renderer: inventoryRenderer } : {})
        }).addTo(catchmentLayer);
        _renderedCatchments.set(id, { circle, sig });
    };
    if (state.showCatchment) {
        if (state.inventoryMode) {
            const activeRefs = (state.activeOperatorName && state.activeRouteName)
                ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs || [])
                : [];
            const activeIdSet = new Set(activeRefs.map(r => r.id));
            const activeRouteColor = (state.activeOperatorName && state.activeRouteName)
                ? ('#' + String(state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.color || '0d6efd').replace(/^#/, ''))
                : "#ffffff";
            for (let id in state.stopDatabase) {
                const s = state.stopDatabase[id];
                if (!s || s.isWaypoint || isNaN(s.lat) || isNaN(s.lon)) continue;
                const isActive = activeIdSet.has(id);
                upsertCatchment(id, s,
                    isActive ? activeRouteColor : '#343a40',
                    isActive ? activeRouteColor : '#ffffff');
            }
        } else if (state.activeRouteName && state.activeOperatorName) {
            const routeRefs = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs;
            if (routeRefs) {
                const routeColor = '#' + String(state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.color || '0d6efd').replace(/^#/, '');
                routeRefs.forEach(ref => {
                    const s = state.stopDatabase[ref.id];
                    if (s && !s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon)) {
                        upsertCatchment(ref.id, s, routeColor, routeColor);
                    }
                });
            }
        }
    }
    for (const [id, rec] of _renderedCatchments) {
        if (seenCatchmentIds.has(id)) continue;
        catchmentLayer.removeLayer(rec.circle);
        _renderedCatchments.delete(id);
    }

    const shouldRenderMarkers = state.inventoryMode || !!state.activeRouteName;
    const seenMarkerIds = new Set();
    // Move Stop mode needs a DOM marker with a drag handler. The canvas bulk path has no
    // dragging, so in this mode every visible stop is drawn as a normal, draggable marker.
    // The geometry editor is a separate level above the main interaction mode toggles.
    const moveStopMode = state._geometryEditorOpen
        ? !!state._geometryEditorMoveStops
        : getInteractionMode() === 'moveStop';
    // A large inventory stays on the canvas, except stops in the Move a stop viewport and the
    // active route stops. Those need a DOM marker to be draggable; building thousands of DOM
    // markers for the whole inventory froze the map for many seconds.
    const stopCount = Object.keys(state.stopDatabase).length;
    const bulkInventory = state.inventoryMode && stopCount > CANVAS_MARKER_LIMIT;
    const moveStopViewport = bulkInventory && moveStopMode && typeof map.getBounds === 'function'
        ? map.getBounds().pad(0.1) : null;
    if (shouldRenderMarkers) {
        const activeRefs = (state.activeOperatorName && state.activeRouteName)
            ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs || [])
            : [];
        const firstStopId = activeRefs.length > 0 ? activeRefs[0].id : null;
        const isRouteClosed = activeRefs.length >= 2 && activeRefs[0].id === activeRefs[activeRefs.length - 1].id;
        // With inventory mode OFF the map shows the ACTIVE ROUTE's stops and nothing else,
        // and shows none when no route is active (owner, 2026-02-19). The previous rule was
        // the union of every VISIBLE route's stops, so in a normal workspace — where every
        // stop belongs to some visible route — the inventory toggle appeared to add and
        // remove only the handful of orphan stops, which is not what it is for. Inventory
        // mode is now the only way to see the rest of the network, and that is its job.
        // Trade-off, accepted: with inventory off a stop of a neighbouring route can no
        // longer be dragged without selecting that route first.
        const activeStopIdSet = new Set(activeRefs.map(r => r && r.id).filter(Boolean));
        const activeRoute = (state.activeOperatorName && state.activeRouteName)
            ? (state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName] || null)
            : null;
        // Building a route can reuse waypoint geometry from another route. Keep those target
        // stops on the map even with inventory off, so the planner can open their popup and add
        // them through the shared chain.
        const connectableStopIdSet = new Set();
        let insertAnchorId = null;
        if (state._insertAfterStopId) {
            const stored = state._insertAfterIndex;
            if (Number.isInteger(stored) && activeRefs[stored]?.id === state._insertAfterStopId) insertAnchorId = state._insertAfterStopId;
            else if (activeStopIdSet.has(state._insertAfterStopId)) insertAnchorId = state._insertAfterStopId;
        }
        if (!insertAnchorId && activeRefs.length) insertAnchorId = activeRefs[activeRefs.length - 1].id;
        if (!state.inventoryMode && canEditActive && insertAnchorId) {
            for (const targetId of findWaypointPathTargets(state.stopDatabase, state.operators, insertAnchorId)) {
                if (!activeStopIdSet.has(targetId)) connectableStopIdSet.add(targetId);
            }
        }
        const insertAnchorName = state._insertAfterStopId && activeStopIdSet.has(state._insertAfterStopId)
            ? (state.stopDatabase[state._insertAfterStopId]?.name || state._insertAfterStopId)
            : '';
        const lineStopIdSet = new Set();
        for (const line of Array.isArray(state.trackLines) ? state.trackLines : []) {
            for (const row of Array.isArray(line && line.stops) ? line.stops : []) {
                if (row && row.id) lineStopIdSet.add(row.id);
            }
        }

        for (let id in state.stopDatabase) {
            try {
                const s = state.stopDatabase[id];
                if (isNaN(s.lat) || isNaN(s.lon)) continue;
                const renderable = state.inventoryMode || activeStopIdSet.has(id) || connectableStopIdSet.has(id)
                    || lineStopIdSet.has(id)
                    || (state._geometryEditorOpen && state._geometryEditorStopIds instanceof Set && state._geometryEditorStopIds.has(id));
                if (!renderable) continue;
                let isUsedByActive = false;
                if (state.activeRouteName && state.activeOperatorName) {
                    isUsedByActive = state.operators[state.activeOperatorName]?.routes?.[state.activeRouteName]?.stopRefs?.some(r => r.id === id) || false;
                }
                const orphan = !usedStopIds.has(id);
                const inMoveStopViewport = !moveStopViewport
                    || moveStopViewport.contains([Number(s.lat), Number(s.lon)]);
                let popupHTML = s.isWaypoint
                    ? `<b>${escapeHtml(s.name || 'Waypoint')}</b> (Waypoint)<br>`
                    : renderPopupData(s);
                if (canEditGlobally) {
                    // Only bus and tram stops can change kind here. Stops of the other modes are
                    // created and kept by the custom geometry editor.
                    const kind = s.stopType || 'bus';
                    if (!s.isWaypoint && (kind === 'tram' || kind === 'bus')) {
                        const isTram = kind === 'tram';
                        popupHTML += `<button class="popup-btn toggle-stop-mode-btn${isTram ? ' active' : ''}" data-id="${id}" data-stop-mode="tram" aria-pressed="${isTram ? 'true' : 'false'}">🚋 Make Tram</button>`;
                        popupHTML += `<button class="popup-btn toggle-stop-mode-btn${!isTram ? ' active' : ''}" data-id="${id}" data-stop-mode="bus" aria-pressed="${!isTram ? 'true' : 'false'}">🚌 Make Bus</button>`;
                    }
                    if (canEditActive && !s.isWaypoint && stopFitsRoute(s, activeRoute) && firstStopId === id && activeRefs.length >= 2 && !isRouteClosed) popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">🏁 Finish the route</button>`;
                    if (isUsedByActive && canEditActive) {
                        const isInsertAnchor = state._insertAfterStopId === id;
                        popupHTML += `<button class="popup-btn insert-after-btn" data-id="${id}">${isInsertAnchor ? '✓ Adding stops after this stop' : '➕ Add stops after this stop'}</button>`;
                        popupHTML += `<button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button><button class="popup-btn danger remove-stop-btn" data-id="${id}">🗑️ Remove from Route</button>`;
                    } else {
                        if (!isUsedByActive && canEditActive && stopFitsRoute(s, activeRoute)) {
                            const addLabel = insertAnchorName ? `🔗 Add after ${escapeHtml(insertAnchorName)}` : '🔗 Add to Active Route';
                            popupHTML += `<button class="popup-btn success add-stop-btn" data-id="${id}">${addLabel}</button>`;
                        }
                        if (!isUsedByActive) popupHTML += `<button class="popup-btn toggle-stop-type-btn" data-id="${id}">🔄 Make ${s.isWaypoint ? 'Stop' : 'Waypoint'}</button>`;
                    }
                    popupHTML += `<button class="popup-btn rename-stop-btn" data-id="${id}">✏️ Rename</button>`;
                    popupHTML += `<button class="popup-btn dark delete-stop-btn" data-id="${id}">💀 Delete Globally</button>`;
                }
                const glyphKind = stopMarkerKind(s.stopType);
                const isGlyph = !s.isWaypoint && bulkInventory && !isUsedByActive && !(moveStopMode && inMoveStopViewport);
                const layerKind = s.isWaypoint ? 'waypoint' : (isGlyph ? `glyph-${glyphKind}` : `icon-${glyphKind}`);
                const markerSig = `${layerKind}|${Number(s.lat)},${Number(s.lon)}|${canEditGlobally ? 1 : 0}:${moveStopMode ? 1 : 0}|${popupHTML}`;
                const cachedMarker = _renderedMarkers.get(id);
                if (cachedMarker && cachedMarker.sig === markerSig && cachedMarker.layer.hasLayer(cachedMarker.marker)) {
                    seenMarkerIds.add(id);
                    continue;
                }
                if (cachedMarker) cachedMarker.layer.removeLayer(cachedMarker.marker);
                const markerLayer = isGlyph ? inventoryMarkerLayer : globalMarkerLayer;
                let marker;
                if (s.isWaypoint) marker = L.marker([s.lat, s.lon], { icon: waypointIcon }).addTo(markerLayer);
                else if (isGlyph) {
                    // Bulk path: the same bus/tram glyph painted on one canvas instead of a DOM
                    // element per stop. Not draggable (route stops keep their draggable icons),
                    // but it opens the same popup with the same actions and looks like a stop,
                    // not like a waypoint (owner, 2026-02-20).
                    marker = new StopGlyphMarker([s.lat, s.lon], {
                        radius: 12, renderer: inventoryRenderer, glyph: stopGlyphs[glyphKind],
                        color: STOP_MARKER_COLORS[glyphKind]
                    }).addTo(markerLayer);
                }
                else { marker = L.marker([s.lat, s.lon], { icon: stopMarkerIcons[glyphKind] }).addTo(markerLayer); }

                // MOVING A STOP IS A MODE (owner, 2026-12-03). Dragging used to be live whenever the
                // workspace was editable, so a zoomed-out map moved a stop whenever the pointer
                // slipped — and with it every segment override touching that stop. The marker can
                // only be dragged in the move-stop mode; the handler stays attached either way, so
                // leaving the mode cannot leave a half-wired marker behind.
                if (canEditGlobally) {
                    if (marker.dragging) {
                        if (moveStopMode) marker.dragging.enable();
                        else marker.dragging.disable();
                    }
                    marker.on('dragstart', function() { _stopDragActive = true; });
                    marker.on('dragend', function(e) {
                        _stopDragActive = false;
                        const newLatLng = e.target.getLatLng();
                        const stop = state.stopDatabase[id];
                        if (!stop) return;
                        const oldLat = stop.lat, oldLon = stop.lon;
                        stop.lat = newLatLng.lat; stop.lon = newLatLng.lng;

                        const distMovedKm = getDistance(oldLat, oldLon, stop.lat, stop.lon);
                        if (distMovedKm > 0.05) {
                            for (const op in state.operators) {
                                for (const rte in state.operators[op].routes) {
                                    const refs = state.operators[op].routes[rte].stopRefs;
                                    const idx = refs.findIndex(r => r.id === id);
                                    if (idx > -1) {
                                        if (idx > 0) {
                                            const k = `${refs[idx-1].id}||${id}`;
                                            if (state.segmentOverrides[k]) {
                                                state.segmentOverrides[k].needsReview = true;
                                                state.segmentOverrides[k].reviewReason = 'stop_moved';
                                            }
                                        }
                                        if (idx < refs.length - 1) {
                                            const k = `${id}||${refs[idx+1].id}`;
                                            if (state.segmentOverrides[k]) {
                                                state.segmentOverrides[k].needsReview = true;
                                                state.segmentOverrides[k].reviewReason = 'stop_moved';
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        delete stop.exclusivePopulation;
                        bumpStopVersion(id);
                        if (state._geometryEditorOpen && typeof window.refreshEditorStopAttachment === 'function') {
                            window.refreshEditorStopAttachment(id);
                        }
                        // v2.3.11.1 (A8) — capture version for stale-fetch guard.
                        const expectedVersion = state.stopDatabase[id]?.dataVersion;
                        // Refresh snapshots old geometry before clearing caches, so the
                        // route keeps road-shaped segments while OSRM rebuilds them.
                        if (window.refreshAffectedSegments) window.refreshAffectedSegments(id);
                        else invalidateSegmentsForStop(id);
                        drawAllRoutes();
                        window.saveState?.();
                        if (window.scheduleVoronoiRecompute) window.scheduleVoronoiRecompute();
                        if (!stop.isWaypoint) {
                            state.pendingFetches++;
                            if (window.setBusyLabel) window.setBusyLabel('poi', "Fetching POI data");
                            (async () => {
                                try {
                                    const result = await fetchStopData(newLatLng.lat, newLatLng.lng);
                                    const s2 = state.stopDatabase[id];
                                    if (!s2) return;
                                    // v2.3.11.1 (A8) — if the stop changed again while we
                                    // were fetching (another drag, toggle, etc.), discard
                                    // this result to avoid overwriting newer data.
                                    if (s2.dataVersion !== expectedVersion) return;
                                    s2.rawPopulation = result.rawPopulation;
                                    s2.population = result.population;
                                    s2.populationSource = result.populationSource;
                                    copyPoiFields(s2, result);
                                    s2.poisSource = result.poisSource;
                                    s2.residentialRatio = result.residentialRatio;
                                    bumpStopVersion(id); drawAllRoutes(); recalculateModel({ deferAllocation: true }); window.saveState?.();
                                } catch (err) { console.error("Drag POI fetch failed:", err); }
                                finally {
                                    state.pendingFetches--;
                                    if (window.setBusyLabel) window.setBusyLabel('poi', null);
                                    if (window.updateRetryButton) window.updateRetryButton();
                                }
                            })();
                        }
                    });
                } else if (marker.dragging) marker.dragging.disable();

                marker.bindPopup(popupHTML);
                marker.on('popupopen', () => {
                    popupCatchmentLayer.clearLayers();
                    if (!s.isWaypoint && !isNaN(s.lat) && !isNaN(s.lon)) {
                        L.circle([s.lat, s.lon], {
                            radius: 400,
                            color: "#343a40",
                            fillColor: "#ffffff",
                            fillOpacity: 0.15,
                            weight: 2,
                            dashArray: '4, 4'
                        }).addTo(popupCatchmentLayer);
                    }
                    const popupEl = marker.getPopup()?.getElement();
                    if (!popupEl) return;
                    popupEl.querySelector('.insert-after-btn')?.addEventListener('click', () => { window.setInsertAfterStop(id); map.closePopup(); });
                    popupEl.querySelectorAll('.toggle-stop-mode-btn').forEach(btn => btn.addEventListener('click', () => window.toggleStopMode(id, btn.getAttribute('data-stop-mode'))));
                    popupEl.querySelector('.toggle-stop-type-btn')?.addEventListener('click', () => window.toggleStopType(id));
                    popupEl.querySelector('.rename-stop-btn')?.addEventListener('click', () => window.renameStop(id));
                    popupEl.querySelector('.remove-stop-btn')?.addEventListener('click', () => window.removeStopFromRoute(id));
                    popupEl.querySelector('.delete-stop-btn')?.addEventListener('click', () => window.deleteStopGlobally(id));
                    popupEl.querySelector('.add-stop-btn')?.addEventListener('click', () => window.addStopToActiveRoute(id));
                });
                marker.on('popupclose', () => {
                    popupCatchmentLayer.clearLayers();
                });
                seenMarkerIds.add(id);
                _renderedMarkers.set(id, { marker, layer: markerLayer, sig: markerSig });
            } catch (err) { console.error("Error drawing marker:", id, err); }
        }
    }
    for (const [id, rec] of _renderedMarkers) {
        if (seenMarkerIds.has(id)) continue;
        rec.layer.removeLayer(rec.marker);
        _renderedMarkers.delete(id);
    }

    // Route lines: one signature per route. Geometry is read from the stop list; allocation data is
    // used only when fresh, so a repaint never solves the network and never shows stale loads.
    let _trackWorldSig = null;
    const trackWorldSig = () => {
        if (_trackWorldSig === null) {
            try { _trackWorldSig = JSON.stringify([state.trackLines || [], state.curveRules || {}]); }
            catch (_) { _trackWorldSig = `t${state.trackLines?.length || 0}`; }
        }
        return _trackWorldSig;
    };
    const seenRouteKeys = new Set();
    for (let op in state.operators) {
        const routes = state.operators[op].routes || {};
        for (let rte in routes) {
            try {
                const key = routeLayerKey(op, rte);
                const group = state.routeLayerGroups[key];
                if (!group) continue;
                seenRouteKeys.add(key);
                const route = routes[rte];
                const isActive = (op === state.activeOperatorName && rte === state.activeRouteName);
                const routeColor = '#' + String(route.color || '0d6efd').replace(/^#/, '');
                const isProposed = route.category === "proposed";
                const weight = isActive ? 6 : 3;
                const refsSig = (route.stopRefs || []).map(r => {
                    const st = state.stopDatabase[r.id];
                    return `${r.id}:${r.isEndStop ? 1 : 0}:${st?.dataVersion || 0}:${st?.isWaypoint ? 1 : 0}:${st?.name || ''}:${Number(st?.lat)}:${Number(st?.lon)}`;
                }).join(',');
                const routeSig = [
                    state.globalColorMode, isActive ? 1 : 0, weight, routeColor, isProposed ? 1 : 0,
                    route.mode || '', state.activeDayTypeId || '', state.period || 'daily',
                    state.segmentCacheVersion || 0, state.modelVersion || 0,
                    allocSig, isCustomGeometryMode(route.mode) ? trackWorldSig() : '',
                    refsSig
                ].join('|');
                const cachedRoute = _renderedRoutes.get(key);
                if (cachedRoute && cachedRoute.sig === routeSig && cachedRoute.group === group
                    && group.getLayers().length === cachedRoute.layerCount) {
                    continue;
                }
                group.clearLayers();
                let od = allocationFresh ? cachedRouteOD(op, rte) : null;
                if (!od) od = computeRouteGeometry(op, rte);
                if (!od || od.segments.length === 0) {
                    _renderedRoutes.set(key, { sig: routeSig, group, layerCount: group.getLayers().length });
                    continue;
                }
                let flowReport = null;
                const flowPending = state.globalColorMode === 'flow' && !isProposed && !allocationFresh;
                if (state.globalColorMode === 'flow' && !isProposed && allocationFresh) {
                    try { flowReport = routeCapacityReport(op, rte, od); }
                    catch (e) { flowReport = null; }
                }
                for (let i = 0; i < od.segments.length; i++) {
                    const seg = od.segments[i];
                    const s1 = state.stopDatabase[seg.startId];
                    const s2 = state.stopDatabase[seg.endId];
                    if (!s1 || !s2) continue;
                    let fullLatLngs = seg.path && seg.path.length > 0 ? seg.path : [[s1.lat, s1.lon], [s2.lat, s2.lon]];
                    if (fullLatLngs.length < 2) continue;

                    let lineColor, opacity, dashArray;
                    let flowLine = null;
                    if (state.globalColorMode === 'flow') {
                        if (isProposed) {
                            lineColor = '#6c757d';
                            opacity = 0.4;
                            dashArray = null;
                        } else {
                            // 2.4.3.1 (owner): Load Flow paints the AVERAGE LOAD LEVEL of a bus on
                            // this segment over the window, not the daily demand total. Same solve
                            // as the capacity panel; the vehicle's own 1–5 bands decide the colour,
                            // so a green link and a green bus marker mean the same thing.
                            let level = null;
                            let average = null;
                            if (flowReport && flowReport.available && flowReport.segments) {
                                level = flowReport.segments.level[i];
                                average = flowReport.segments.average[i];
                            }
                            if (flowPending) {
                                lineColor = '#6c757d';
                                opacity = isActive ? 0.7 : 0.4;
                                dashArray = '6, 6';
                                flowLine = { level: null, average: null, pending: true };
                            } else {
                                lineColor = busColourForLevel(level);
                                opacity = isActive ? 1.0 : 0.6;
                                dashArray = level == null ? '6, 6' : null;
                                flowLine = { level, average };
                            }
                        }
                    } else {
                        lineColor = routeColor;
                        opacity = isActive ? 1.0 : 0.6;
                        dashArray = isProposed ? '12, 8' : null;
                    }

                    const line = L.polyline(fullLatLngs, { color: lineColor, weight, opacity, dashArray }).addTo(group);

                    if (flowLine && state.globalColorMode === 'flow' && !isProposed) {
                        const what = flowLine.pending
                            ? 'loads recalculating'
                            : (flowLine.level == null
                                ? 'no bus in this window'
                                : `avg ${flowLine.average.toFixed(1)} on board · level ${flowLine.level}`);
                        line.bindTooltip(`${escapeHtml(rte)}: ${escapeHtml(s1.name)} ➡️ ${escapeHtml(s2.name)}<br>${what}`);
                    }

                    if (isActive) {
                        line.bringToFront();
                        line.on('contextmenu', function(e) {
                            L.DomEvent.preventDefault(e);
                            if (!window.canEditActiveRoute() || !seg.subSegments || seg.subSegments.length === 0) return;

                            let closestSub = seg.subSegments[0];
                            let minDist = Infinity;
                            const clickLatLng = e.latlng;

                            for (const sub of seg.subSegments) {
                                for (let i = sub.startIdx; i <= sub.endIdx; i++) {
                                    const pt = seg.path[i];
                                    if (!pt) continue;
                                    const d = map.distance(clickLatLng, L.latLng(pt[0], pt[1]));
                                    if (d < minDist) {
                                        minDist = d;
                                        closestSub = sub;
                                    }
                                }
                            }

                            window.startSegmentDraw(closestSub.key);
                        });
                    }

                    const hasLoads = allocationFresh && Array.isArray(od.segmentLoads) && od.segmentLoads[i] != null;
                    const segLoad = hasLoads ? (od.segmentLoads[i] || 0) : null;
                    if (seg.isTerminalWaypoint) line.bindTooltip(`${escapeHtml(rte)}: ${escapeHtml(s1.name)} ➡️ ${escapeHtml(s2.name)} (waypoint)`);
                    else if (isProposed && state.globalColorMode === 'flow') line.bindTooltip(`${escapeHtml(rte)}: ${escapeHtml(s1.name)} ➡️ ${escapeHtml(s2.name)}<br>${seg.dist.toFixed(2)} km (proposed — no allocation)`);
                    else line.bindTooltip(`${escapeHtml(rte)}: ${escapeHtml(s1.name)} ➡️ ${escapeHtml(s2.name)}<br>${seg.dist.toFixed(2)} km${segLoad != null ? ` · ${segLoad.toLocaleString()} pax` : ' · loads recalculating'}`);
                }
                _renderedRoutes.set(key, { sig: routeSig, group, layerCount: group.getLayers().length });
            } catch(e) { console.error("Line error", e); }
        }
    }
    for (const [key, rec] of _renderedRoutes) {
        if (seenRouteKeys.has(key)) continue;
        _renderedRoutes.delete(key);
    }
}

// In Move a stop with a large inventory, panning brings new stops into the viewport. Rebuild the
// markers after the move so the newly visible stops become draggable DOM markers. Skip while a
// stop is being dragged, because auto-pan can fire moveend during the drag.
if (map && typeof map.on === 'function') {
    map.on('moveend', () => {
        const moveStopMode = state._geometryEditorOpen
            ? !!state._geometryEditorMoveStops
            : getInteractionMode() === 'moveStop';
        if (!moveStopMode || !state.inventoryMode || _stopDragActive) return;
        if (Object.keys(state.stopDatabase).length <= CANVAS_MARKER_LIMIT) return;
        if (_moveStopViewportTimer) clearTimeout(_moveStopViewportTimer);
        _moveStopViewportTimer = setTimeout(() => {
            _moveStopViewportTimer = null;
            if (!_stopDragActive) drawAllRoutes();
        }, 60);
    });
}
