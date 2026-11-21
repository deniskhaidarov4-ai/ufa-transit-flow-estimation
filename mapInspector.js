// mapInspector.js — grid and demand-zone inspector popups (C4).
//
// Formatting and data lookup live here so mapLayers.js stays rendering-only
// and mapInteraction.js stays event wiring. The inspector resolves a click
// through geo.getPaintedCellIndexAt — the same canvas pixel the overlay
// actually painted — and draws that cell's outline so the reported cell is
// visible, not just described.

import { state, POI_CATEGORIES } from './state.js';
import { map } from './leaflet.js';
import { getPaintedCellIndexAt, getMercatorY, getLatFromMercatorY, cellAreaKm2 } from './geo.js';
import { populationGrid } from './grid.js';
import { baselineGrid, rawPoiGrid, attractionPoiGrid } from './baseline.js';
import { computeDemandZones } from './demandzones.js';
import { getDemandRate, getDemandPlaceOD, isDemandModelEnabled } from './demandwiring.js';
import { computePlaces } from './places.js';
import { activePeriodId } from './allocation.js';
import { isDemandLayer, isPopulationLayer, gridLayerLabel } from './layerKeys.js';
import { selectPartners, cellSkew, placeCentroids, partnerEntries, flowThresholds, flowColor, pairDirectionalArrows,
    directedPartnerEntries, partnerTint, partnerDirection, tourFlows } from './desireLines.js';
import { drawDesireLines, clearDesireLines } from './desireLayer.js';

// ── Grid Inspector feedback (v2.3.11.1, A10) ──
function showInspectorHint() {
    if (document.getElementById('_inspectorHint')) return;
    const hint = document.createElement('div');
    hint.id = '_inspectorHint';
    hint.style.cssText = 'position: fixed; top: 80px; left: 50%; transform: translateX(-50%); background: #fff3cd; color: #664d03; padding: 10px 18px; border-radius: 6px; font-size: 13px; font-weight: bold; box-shadow: 0 2px 10px rgba(0,0,0,0.25); z-index: 5000; border-left: 4px solid #ffc107;';
    hint.innerText = '🔍 Select a grid layer first (Grid Layer dropdown in sidebar)';
    document.body.appendChild(hint);
    setTimeout(() => { const el = document.getElementById('_inspectorHint'); if (el) el.remove(); }, 3000);
}

// ─────────────────────────────────────────────────────────────
// Grid Inspector (v2.3.11.1)
//
// C4: the inspector resolves a click through the canvas pixel that was
// painted, then to that pixel's source data row. The canvas is painted in
// projected space with row resampling; using the raw linear row here would
// sometimes return the neighbouring cell near a pixel boundary.
// BUG-4: density formula is raw × residentialShare ÷ cellAreaKm2, matching
// the "residential-adjusted population density" that the calibration
// workflow actually wants to see. Previously the code was raw ÷ resShare
// with a threshold branch — the opposite of the stated intent. The area is
// the grid's TRUE cell area (55 × 95.5 m for the population grid at Ufa's
// latitude), not the ×100 shortcut of a 100 m square cell; the shortcut
// understated every /km² value by ~1.9×.
// ── Inspector cell outline ──────────────────────────────────
// The popup says "painted cell row 386, col 508"; the outline shows WHERE that
// cell is, so a click near a boundary is checkable at a glance instead of
// guessed. The rectangle is the exact projected footprint of the painted
// canvas pixel: same corner math as the L.imageOverlay, so it can never
// disagree with the picture.
let _cellOutline = null;

function showCellOutline(cell, meta, offX, offY) {
    if (!cell || cell.canvasRow === undefined) return;
    const yTop = getMercatorY(meta.north + (offY || 0));
    const yBot = getMercatorY(meta.south + (offY || 0));
    const span = yTop - yBot;
    const latTop = getLatFromMercatorY(yTop - (cell.canvasRow / meta.height) * span);
    const latBot = getLatFromMercatorY(yTop - ((cell.canvasRow + 1) / meta.height) * span);
    const dLon = (meta.east - meta.west) / meta.width;
    const lonL = meta.west + (offX || 0) + cell.col * dLon;
    const lonR = meta.west + (offX || 0) + (cell.col + 1) * dLon;
    hideCellOutline();
    _cellOutline = L.rectangle([[latBot, lonL], [latTop, lonR]], {
        color: '#0d6efd', weight: 2, fill: true, fillColor: '#0d6efd',
        // A light fill makes the reported cell read as a block, so a one-or-two
        // pixel gap between the dashed edge and the painted colour (CSS scaling
        // at ~300-600 screen px per cell) can no longer be mistaken for a
        // misregistration. Measured alignment: ≤0.2 px on both axes.
        fillOpacity: 0.12, interactive: false,
        className: 'inspector-cell-outline', dashArray: '4 3'
    }).addTo(map);
}

function hideCellOutline() {
    if (_cellOutline) { try { map.removeLayer(_cellOutline); } catch (_) {}
        _cellOutline = null; }
}

// ── Desire lines outlive the popup they were asked for ─────────────
// Owner, 2026-02-19: lines must not stay on the map after the cell's popup is closed, and opening a
// different cell must not leave them pointing at the previous one. The middle ground the owner also
// allowed is kept: the chosen percentile PERSISTS, so opening another cell redraws its own lines at
// the same share instead of making the planner click again. Close → lines gone; another cell → lines
// redrawn from that cell; ✕ → share forgotten.
let activeDesireShare = null;
// Which of the three questions the partner view is answering. Defaults to 'total' (the
// green/red/yellow one), which is the only layer that uses the tour matrix's direction.
let activePartnerLayer = 'total';

function clearDesireForClosedPopup() {
    hideCellOutline();
    // The share survives; only the drawing goes. A popup that closes because another one opened is
    // followed immediately by that popup's own draw, so the lines reappear from the new cell.
    clearDesireLines();
}

map.on('popupclose', clearDesireForClosedPopup);

// A10: defensive toast if user somehow enters inspect mode with no layer.
// ─────────────────────────────────────────────────────────────
export function openDemandZoneInspector(latlng) {
    const zones = computeDemandZones();
    if (!zones.ready || !baselineGrid) {
        L.popup().setLatLng(latlng).setContent('<b>Demand zones</b><br>Grids or zone layer not ready.').openOn(map);
        return;
    }
    const bMeta = baselineGrid.meta;
    const bOffX = state.baselineGridOffset?.x || 0;
    const bOffY = state.baselineGridOffset?.y || 0;
    const cell = getPaintedCellIndexAt(latlng.lat, latlng.lng, bMeta, { x: bOffX, y: bOffY });
    showCellOutline(cell, bMeta, bOffX, bOffY);
    const zone = cell ? zones.zones.find(z =>
        cell.row >= z.cells.row0 && cell.row <= z.cells.row1 &&
        cell.col >= z.cells.col0 && cell.col <= z.cells.col1) : null;
    if (!zone) {
        L.popup().setLatLng(latlng).setContent('<b>No active demand zone</b><br>No population or POI in this cell.').openOn(map);
        return;
    }
    const density = zone.areaKm2 > 0 ? zone.population / zone.areaKm2 : 0;
    const attrDensity = zone.areaKm2 > 0 ? zone.attractionMass / zone.areaKm2 : 0;
    const zoneIndex = zones.zones.indexOf(zone);
    const wiring = isDemandModelEnabled()
        ? getDemandPlaceOD({ places: computePlaces() })
        : null;
    const productionOneWay = zone.population * getDemandRate();
    const attractionTours = wiring?.zoneAttractionToursAll
        ?? wiring?.zoneAttractionTours;
    const attractionOneWay = wiring?.ready
        ? 2 * (Number(attractionTours?.[zoneIndex]) || 0)
        : 0;
    const trips = productionOneWay + attractionOneWay;
    // Which way this cell leans. Reported because a residential block and an office block
    // are both "demand" on a heatmap, and only this tells them apart.
    const skew = cellSkew(productionOneWay, attractionOneWay);
    const area = zone.areaKm2 > 0 ? zone.areaKm2 : 0;
    const originDensity = area > 0 ? productionOneWay / area : 0;
    const destinationDensity = area > 0 ? attractionOneWay / area : 0;
    const tripDensity = area > 0 ? trips / area : 0;
    // Two jobs, two layers. The three spatial demand layers answer "how much demand is here"; the
    // partner layer answers "who is it traded with, and in which direction", which is a tour
    // question and should not be answered by a heatmap's click. Keeping them apart also keeps the
    // spatial layers honest: nothing on them draws lines that are not spatial.
    const partnerMode = state.activeGridLayer === 'demand_partners';
    const html = `<div style="font-size:13px; min-width:210px;">
        <b>Demand zone ${zone.id}</b><br>
        <span style="font-size:16px;">${Math.round(zone.population).toLocaleString()} residents</span>
        <div style="font-size:11px; color:#6c757d; margin-top:2px;">
            ${Math.round(density).toLocaleString()} residents/km² · ${zone.sizeM / 1000} km tier<br>
            <b>Origins:</b> ${Math.round(productionOneWay).toLocaleString()} trip ends · ${Math.round(originDensity).toLocaleString()}/km²<br>
            <b>Destinations:</b> ${Math.round(attractionOneWay).toLocaleString()} trip ends · ${Math.round(destinationDensity).toLocaleString()}/km²<br>
            <b>Total:</b> ${Math.round(trips).toLocaleString()} trip ends · ${Math.round(tripDensity).toLocaleString()}/km²<br>
            <span style="color:#6c757d;font-size:10px;">A tour = outbound + return, so one attracted tour contributes one arrival and one return departure here.</span><br>
            ${Math.round(zone.poiCount).toLocaleString()} POI · ${zone.attractionMass.toLocaleString(undefined, {maximumFractionDigits: 1})} attraction<br>
            ${zone.areaKm2.toFixed(2)} km² · ${Math.round(attrDensity).toLocaleString()} attraction/km²
        </div>
        <div style="margin-top:6px;padding-top:5px;border-top:1px solid #e9ecef;">
            <b>This cell:</b> ${skew.label}
            ${partnerMode ? '' : `<div style="font-size:9px;color:#6c757d;margin-top:3px;">Pick <b>Tour partners</b> in Grid Layer to see who this cell trades with.</div>`}
            <div style="margin-top:3px;display:${partnerMode ? 'flex' : 'none'};gap:4px;align-items:center;flex-wrap:wrap;">
                <span style="font-size:10px;color:#6c757d;">Partners:</span>
                <button class="mini-btn" data-layer="origins" style="padding:1px 6px;" ${wiring?.ready ? '' : 'disabled'}>Where they go</button>
                <button class="mini-btn" data-layer="destinations" style="padding:1px 6px;" ${wiring?.ready ? '' : 'disabled'}>Who comes here</button>
                <button class="mini-btn" data-layer="total" style="padding:1px 6px;" ${wiring?.ready ? '' : 'disabled'}>Both</button>
                <button class="mini-btn" data-desire="clear" style="padding:1px 6px;" ${wiring?.ready ? '' : 'disabled'}>✕</button>
            </div>
            <div style="margin-top:3px;display:${partnerMode ? 'flex' : 'none'};gap:4px;align-items:center;flex-wrap:wrap;">
                <span style="font-size:10px;color:#6c757d;">and show the ones carrying</span>
                <button class="mini-btn" data-desire="0.5" style="padding:1px 6px;" ${wiring?.ready ? '' : 'disabled'}>50%</button>
                <button class="mini-btn" data-desire="0.8" style="padding:1px 6px;" ${wiring?.ready ? '' : 'disabled'}>80%</button>
            </div>
            <div data-partner-kind style="font-size:9px;color:#6c757d;margin-top:3px;display:${partnerMode ? 'block' : 'none'};"></div>
            <div data-desire-note style="font-size:9px;color:#6c757d;margin-top:2px;display:${partnerMode ? 'block' : 'none'};">no lines drawn · pick a share</div>
        </div>
    </div>`;
    L.popup().setLatLng(latlng).setContent(html).openOn(map);

    // One of the few popups with actions: attach after openOn, when the element exists.
    const popupEl = map.getContainer().querySelector('.leaflet-popup-content');
    if (popupEl && wiring?.ready && partnerMode) {
        const centroids = placeCentroids(wiring);
        // Same ramp and banding idea as the heatmaps, over every pair flow in the matrix,
        // so a dark line means the same thing whichever cell it is drawn from.
        const thresholds = flowThresholds(wiring);

        // A partner PLACE's character comes from the zone it primarily serves, so both ends
        // of the arrow comparison are in the same unit (tour ends).
        const placeToZone = new Map();
        (wiring.mapping || []).forEach((placeId, index) => {
            if (placeId && !placeToZone.has(placeId)) placeToZone.set(placeId, index);
        });

        // The partner view reads the PRODUCTION-DIRECTED tour matrix: what this cell's residents
        // do to a partner is a different quantity from what the partner's residents do here. When
        // the wiring predates that matrix there is nothing honest to show, so fall back to the leg
        // matrix and say in the legend that the direction is unknown.
        // The selected window, not always the whole day: inside a period the directional flows
        // come from that period's leg matrix, where a leg's direction is the traveller's direction.
        const periodId = activePeriodId();
        const flows = tourFlows(wiring, periodId);
        const directed = flows.ready;
        const windowWord = flows.kind === 'legs' ? 'in this window' : 'per day';
        const entriesFor = (layer) => (directed
            ? directedPartnerEntries(wiring, zoneIndex, centroids, layer)
            : partnerEntries(wiring, zoneIndex, centroids));

        const partnerSkew = new Map();
        for (const entry of entriesFor('total')) {
            const index = placeToZone.get(entry.id);
            if (index == null) continue;
            partnerSkew.set(entry.id, cellSkew(
                (wiring.zoneProductionTours || [])[index],
                (wiring.zoneAttractionToursAll || [])[index]
            ));
        }

        const layerLegend = (layer, selection) => {
            if (!directed) return 'direction unknown · drawn from the two-leg matrix';
            if (layer === 'origins') return 'blue = where this cell\'s residents travel · stronger colour = larger share';
            if (layer === 'destinations') return 'orange = whose residents travel here · stronger colour = larger share';
            const kinds = selection.partners.reduce((acc, p) => {
                acc[p.kind] = (acc[p.kind] || 0) + 1;
                return acc;
            }, {});
            const legend = `green = this cell sends there (${kinds.origin || 0})`
                + ` · red = they send here (${kinds.destination || 0})`
                + ` · yellow = balanced (${kinds.balanced || 0})`;
            // A window where EVERY pair is exactly even is not a finding, it is flat timing
            // profiles: both legs of a tour land in the same window, so that window's legs carry
            // each journey in both directions. Said out loud, because yellow everywhere would
            // otherwise read as "this city is perfectly balanced".
            const flat = flows.kind === 'legs' && selection.partners.length > 0
                && selection.partners.every(p => Math.abs(p.outbound - p.inbound) <= 1e-9 * Math.max(1, p.total));
            return legend + (flat
                ? ' — every pair is even because the timing profiles are still flat: both legs of a tour land in this window, so the window cannot separate them'
                : '');
        };

        // One function for every trigger: the layer buttons, the share buttons, and a cell
        // opened while both are already active.
        const draw = (share, layer, isAuto = false) => {
            const entries = entriesFor(layer);
            const selection = selectPartners(entries, Number(share));
            const maxShare = selection.partners.reduce((m, p) => Math.max(m, p.share || 0), 0);
            const decorated = selection.partners.map(p => {
                if (directed && layer === 'total') {
                    const dir = partnerDirection(p.outbound, p.inbound, p.share, maxShare);
                    const other = partnerSkew.get(p.id);
                    const arrow = other
                        ? pairDirectionalArrows(skew.originShare, other.originShare)
                        : { arrows: 0, direction: 'none' };
                    return Object.assign({}, p, {
                        color: dir.color,
                        kind: dir.kind,
                        arrows: arrow.arrows,
                        direction: arrow.direction,
                        tooltip: `${Math.round(p.total).toLocaleString()} ${flows.kind === 'legs' ? 'trips' : 'tours'} ${windowWord}`
                            + ` · out ${Math.round(p.outbound).toLocaleString()}`
                            + ` / in ${Math.round(p.inbound).toLocaleString()}`
                            + ` · ${((p.share || 0) * 100).toFixed(1)}% of this cell's flows · ${dir.label}`
                    });
                }
                if (directed) {
                    const fromHere = layer === 'origins';
                    return Object.assign({}, p, {
                        color: partnerTint({ layer, share: p.share, maxShare }),
                        arrows: 0,
                        tooltip: `${Math.round(p.value).toLocaleString()} ${windowWord} `
                            + (fromHere ? 'from this cell' : 'into this cell')
                            + ` · ${((p.share || 0) * 100).toFixed(1)}% of its `
                            + (fromHere ? 'outgoing' : 'incoming') + ` ${flows.kind === 'legs' ? 'trips' : 'tours'}`
                    });
                }
                const other = partnerSkew.get(p.id);
                const arrow = other
                    ? pairDirectionalArrows(skew.originShare, other.originShare)
                    : { arrows: 0, direction: 'none' };
                return Object.assign({}, p, {
                    color: flowColor(p.value, thresholds),
                    arrows: arrow.arrows,
                    direction: arrow.direction
                });
            });
            drawDesireLines({ from: zone.centroid, partners: decorated });

            popupEl.querySelectorAll('[data-layer]').forEach(b => {
                const on = b.dataset.layer === layer;
                b.style.fontWeight = on ? '700' : '400';
                b.style.borderColor = on ? '#495057' : '';
                b.style.background = on ? '#e9ecef' : '';
            });
            const kindEl = popupEl.querySelector('[data-partner-kind]');
            if (kindEl) kindEl.textContent = layerLegend(layer, selection);
            const note = popupEl.querySelector('[data-desire-note]');
            if (note) {
                const head = isAuto ? `redrawn at ${(Number(share) * 100).toFixed(0)}% · ` : '';
                note.textContent = head + (selection.considered
                    ? `${selection.partners.length} of ${selection.considered} partner cells = ${(selection.covered * 100).toFixed(0)}% of this cell's flows`
                    : 'no partner flows to draw');
            }
        };

        popupEl.querySelectorAll('[data-desire]').forEach(btn => {
            btn.addEventListener('click', (ev) => {
                ev.preventDefault();
                if (btn.dataset.desire === 'clear') {
                    // ✕ forgets the share, so the NEXT cell opens with no lines at all.
                    activeDesireShare = null;
                    clearDesireLines();
                    const note = popupEl.querySelector('[data-desire-note]');
                    if (note) note.textContent = 'lines cleared';
                    return;
                }
                activeDesireShare = Number(btn.dataset.desire);
                draw(activeDesireShare, activePartnerLayer);
            });
        });

        // Switching the layer keeps the share you picked: both questions are asked of the same
        // inspected cell, so re-picking the coverage every time would be busywork.
        popupEl.querySelectorAll('[data-layer]').forEach(btn => {
            btn.addEventListener('click', (ev) => {
                ev.preventDefault();
                activePartnerLayer = btn.dataset.layer;
                if (activeDesireShare == null) activeDesireShare = 0.5;
                draw(activeDesireShare, activePartnerLayer);
            });
        });

        // Show which question is selected before anything is drawn, so the popup never opens
        // looking like none of its buttons are active.
        popupEl.querySelectorAll('[data-layer]').forEach(b => {
            const on = b.dataset.layer === activePartnerLayer;
            b.style.fontWeight = on ? '700' : '400';
            b.style.background = on ? '#e9ecef' : '';
        });

        // A cell opened while a share is active redraws from ITSELF. This runs after `openOn`, so the
        // closing popup has already cleared the old lines and the new set is drawn on top of nothing.
        if (activeDesireShare != null) draw(activeDesireShare, activePartnerLayer, true);
    }
}

export function openGridInspector(latlng) {
    if (state.activeGridLayer === 'none') {
        showInspectorHint();
        return;
    }
    if (isDemandLayer(state.activeGridLayer)) {
        openDemandZoneInspector(latlng);
        return;
    }

    let grid, meta, offX, offY, isPop;
    if (isPopulationLayer(state.activeGridLayer)) {
        if (!populationGrid) return;
        grid = populationGrid; meta = grid.meta;
        offX = state.populationGridOffset?.x || 0; offY = state.populationGridOffset?.y || 0;
        isPop = true;
    } else {
        if (!baselineGrid) return;
        grid = baselineGrid; meta = grid.meta;
        offX = state.baselineGridOffset?.x || 0; offY = state.baselineGridOffset?.y || 0;
        isPop = false;
    }

    const cell = getPaintedCellIndexAt(latlng.lat, latlng.lng, meta, { x: offX, y: offY });
    if (!cell) return;
    showCellOutline(cell, meta, offX, offY);

    let html = `<div style="font-size:13px; min-width:150px;">`;
    const layerName = gridLayerLabel(state.activeGridLayer);

    if (isPop) {
        const rawVal = Number(grid.data[cell.idx] || 0);

        // Look up residential share from the baseline grid at the same click point.
        // BUG-4: density = raw × resShare × 100 (people per km² of residential footprint).
        let resShare = null;
        if (baselineGrid) {
            const bMeta = baselineGrid.meta;
            const bOffX = state.baselineGridOffset?.x || 0;
            const bOffY = state.baselineGridOffset?.y || 0;
            const bCell = getPaintedCellIndexAt(latlng.lat, latlng.lng, bMeta, { x: bOffX, y: bOffY });
            if (bCell) {
                const bActualRow = bMeta.height - 1 - bCell.row;
                resShare = Number(baselineGrid.data[(bActualRow * bMeta.width + bCell.col) * 9 + 8] || 0);
            }
        }

        // Population density uses the TRUE cell area, not an assumed
        // 100 m × 100 m. The population grid's cells are 55 × 95.5 m at Ufa's
        // latitude (uniform degree steps), so the old hardcoded ×100 factor
        // understated every /km² value by ~1.9×. People counts were never
        // affected — they are people per cell regardless of shape.
        const popCellKm2 = cellAreaKm2(grid.meta);
        const density = resShare !== null
            ? Math.round(rawVal * resShare / popCellKm2)
            : Math.round(rawVal / popCellKm2);
        const label = resShare !== null ? 'Residential-adjusted population density' : 'Population density (baseline unavailable)';
        html += `<b>${layerName}</b><br><span style="font-size:16px;">${density.toLocaleString()} /km²</span>`;
        html += `<div style="font-size:10px; color:#6c757d; margin-top:2px;">${label}${resShare !== null ? ` (raw ${rawVal.toLocaleString()} × ${(resShare * 100).toFixed(0)}% res)` : ''}</div>`;
    } else {
        if (state.activeGridLayer === 'poi_residential') {
            const actualRow = meta.height - 1 - cell.row;
            const flatIdx = (actualRow * meta.width + cell.col) * 9 + 8;
            let rawVal = Number(grid.data[flatIdx] || 0);
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${(rawVal * 100).toFixed(1)}%</span>`;
        } else if (state.activeGridLayer === 'poi_total_raw') {
            let sum = 0;
            for(let k=0; k<8; k++) sum += rawPoiGrid[cell.idx * 8 + k] || 0;
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${Math.round(sum).toLocaleString()}</span>`;
        } else if (state.activeGridLayer === 'poi_total') {
            let sum = 0;
            for(let k=0; k<8; k++) sum += attractionPoiGrid[cell.idx * 8 + k] || 0;
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${sum.toLocaleString(undefined, {maximumFractionDigits: 1})}</span>`;
        } else {
            const cat = state.activeGridLayer.replace('poi_', '');
            const catIdx = POI_CATEGORIES.indexOf(cat);
            const val = attractionPoiGrid[cell.idx * 8 + (catIdx >= 0 ? catIdx : 0)] || 0;
            html += `<b>${layerName}</b><br><span style="font-size:16px;">${val.toLocaleString(undefined, {maximumFractionDigits: 1})}</span>`;
        }
    }
    html += `<div style="font-size:9px;color:#6c757d;margin-top:3px;">painted cell row ${cell.row}, col ${cell.col}</div>`;
    html += `</div>`;

    L.popup()
        .setLatLng(latlng)
        .setContent(html)
        .openOn(map);
}
