// metroView.js — SVG renderer for the octilinear Metro view.
//
// Uses the same visual tokens as the rest of the app: system font stack,
// route colors from the workspace, white stop circles, #212529 text, light
// borders and hover/click info. No external library.

import { lineStyleFor, lineLayers, routeStyleFor, sanitizeLineStyleOptions, usesOutlineMarkerStyle } from './schemeStyles.js';
import { capsuleSpacingFactor, roundedRectUnionPath } from './schemeGeometry.js';
import { capsuleConnectedCells, capsuleMarkerGrid } from './routeOrder.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// Capsule and waypoint groups use the same 15° turn steps as the editor's
// rotation controls. Builder geometry can lean a few degrees; snap the whole
// group axis so the capsule sits on a clean step and lines stay on its markers.
const CAPSULE_ANGLE_STEP = 15 * Math.PI / 180;
function quantizeCapsuleAngle(a) {
  return Math.round(a / CAPSULE_ANGLE_STEP) * CAPSULE_ANGLE_STEP;
}

function escapeText(v) {
  return v === undefined || v === null ? '' : String(v);
}

function colorOf(c) {
  const s = escapeText(c || '#0d6efd').trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (/^[0-9a-fA-F]{6}$/.test(s)) return '#' + s;
  return '#0d6efd';
}

function routeLabelsFromGeojson(geojson) {
  const map = new Map();
  for (const f of (geojson && geojson.features) || []) {
    if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
    for (const line of (f.properties && f.properties.lines) || []) {
      if (!map.has(line.id)) map.set(line.id, { id: line.id, label: line.label || line.id, color: colorOf(line.color) });
    }
  }
  return map;
}

function stopRouteLabels(geojson, stopId) {
  const refs = new Set();
  for (const f of (geojson && geojson.features) || []) {
    if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
    const p = f.properties || {};
    if (p.from !== stopId && p.to !== stopId) continue;
    for (const l of p.lines || []) refs.add(`${l.label || l.id}`);
  }
  return [...refs];
}

/**
 * Render a canonical/LOOM GeoJSON FeatureCollection into the Metro container.
 * Returns { svg, projection, cleanup } or null when there is no data.
 */
export function renderMetro(container, geojson, options = {}) {
  if (!container) return null;
  container.innerHTML = '';
  const features = (geojson && geojson.features) || [];
  const allPoints = features.filter((f) => f && f.geometry && f.geometry.type === 'Point');
  // Waypoints are geometry connectors, not stops. Build hides them by default;
  // the Schemes editor turns them on so they can be selected, moved and bent.
  const showWaypoints = !!options.showWaypoints;
  // LOOM may add junction points that are not stops (empty station_id, pointer id).
  // Do not draw them as stops; real stops always carry a canonical id.
  const points = allPoints.filter((f) => {
    const p = f.properties || {};
    const sid = String(p.station_id || '');
    const pid = String(p.id || '');
    if (!sid && !/^cs_/.test(pid)) return false;
    return p.waypoint ? showWaypoints : true;
  });
  const edges = features.filter((f) => f && f.geometry && f.geometry.type === 'LineString');
  if (points.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'metro-empty';
    empty.textContent = 'No stops in visible routes. Add stops or show routes to draw the Metro view.';
    container.appendChild(empty);
    return null;
  }

  // sheet size scales (matching Geographic view)
  const SHEET_SCALE = { A0: 4, A1: 2, A2: 1, A3: 0.707, A4: 0.5 };
  const sheetSize = options.sheetSize || 'A2';
  const sheetScale = SHEET_SCALE[sheetSize] || 1;
  const portrait = options.sheetOrientation === 'portrait';

  // compute base size from container, swap for portrait, then scale
  const rawWidth = Math.max(320, container.clientWidth || options.width || 960);
  const rawHeight = Math.max(240, container.clientHeight || options.height || 640);
  const baseWidth = portrait ? rawHeight : rawWidth;
  const baseHeight = portrait ? rawWidth : rawHeight;
  const width = Math.max(320, Math.round(baseWidth * sheetScale));
  const height = Math.max(240, Math.round(baseHeight * sheetScale));
  const padding = Math.round(56 * sheetScale);
  const fontFamily = options.fontFamily || 'PT Sans';
  const fontSize = options.fontSize != null ? String(options.fontSize) : '13';
  const fontBold = options.bold ? 'bold' : 'normal';
  const labelRotation = options.labelRotation != null ? Number(options.labelRotation) : 0;
  const labelDxGlobal = Number(options.labelDx) || 0;
  const labelDyGlobal = Number(options.labelDy) || 0;
  const labelAngleGlobal = options.labelAngle != null && Number.isFinite(Number(options.labelAngle))
    ? ((Number(options.labelAngle) % 360) + 360) % 360 : null;
  const manual = options.manual || {};
  // Line spacing between route lines, both on a shared edge and where
  // branches diverge from a node. 100 m gives 8 px center-to-center, so the
  // 4 px strokes keep a 4 px gap; 0 overlaps.
  const spacingRaw = options.lineSpacing === undefined || options.lineSpacing === null
    ? 100 : Number(options.lineSpacing);
  const lineSpacingPx = Number.isFinite(spacingRaw)
    ? (Math.max(0, Math.min(300, spacingRaw)) / 100) * 8 : 8;
  // Marker slots keep an even, readable spacing even when shared lines are off.
  const slotSpacingPx = lineSpacingPx > 0 ? lineSpacingPx : 8;
  const markerSlots = options.markerSlots && typeof options.markerSlots === 'object' ? options.markerSlots : {};
  const markerRows = options.markerRows && typeof options.markerRows === 'object' ? options.markerRows : {};
  const styleState = {
    routeStyles: options.routeStyles && typeof options.routeStyles === 'object' ? options.routeStyles : {},
    perSegment: options.perSegment && typeof options.perSegment === 'object' ? options.perSegment : {},
    segmentStyles: options.segmentStyles && typeof options.segmentStyles === 'object' ? options.segmentStyles : {},
  };
  // The Editor draws each line straight between editable nodes (stops or
  // waypoints). Build keeps short jog points near a node so parallel lanes
  // stay parallel through a corner; in the Editor such a jog would be a bend
  // with no editable handle.
  const nodeAnchoredLines = !!options.editorGeometry || showWaypoints;
  const styleOptions = sanitizeLineStyleOptions({
    outlineWidth: options.outlineWidth,
    haloWidth: options.haloWidth,
    markerOutlineWidth: options.markerOutlineWidth,
    dashLength: options.dashLength,
    dashGap: options.dashGap,
  });
  const markerOutlineWidth = styleOptions.markerOutlineWidth;

  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  const extend = (lon, lat) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };
  for (const p of points) extend(p.geometry.coordinates[0], p.geometry.coordinates[1]);
  for (const e of edges) for (const c of e.geometry.coordinates || []) extend(c[0], c[1]);

  const meanLat = (minLat + maxLat) / 2;
  const kx = Math.max(1e-6, Math.cos(meanLat * Math.PI / 180));
  const spanX = Math.max(1e-9, (maxLon - minLon) * kx);
  const spanY = Math.max(1e-9, (maxLat - minLat));
  const scale = Math.min((width - 2 * padding) / spanX, (height - 2 * padding) / spanY);
  const cx = ((minLon + maxLon) / 2) * kx;
  const cy = (minLat + maxLat) / 2;
  // OSM background data rect: projected bounds area within the SVG
  const dataW = spanX * scale;
  const dataH = spanY * scale;
  const dataX = (width - dataW) / 2;
  const dataY = (height - dataH) / 2;
  const project = (lon, lat) => ({
    x: width / 2 + (lon * kx - cx) * scale,
    y: height / 2 - (lat - cy) * scale,
  });
  const unproject = (x, y) => ({
    lon: (((x - width / 2) / scale) + cx) / kx,
    lat: cy - ((y - height / 2) / scale),
  });

  const root = document.createElement('div');
  root.className = 'metro-svg-wrap';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('data-sheet-width', String(width));
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Octilinear Metro network map');
  svg.classList.add('metro-svg');

  // white page background rect (match Geographic mode page outline)
  const pageRect = document.createElementNS(SVG_NS, 'rect');
  pageRect.setAttribute('x', '0');
  pageRect.setAttribute('y', '0');
  pageRect.setAttribute('width', width);
  pageRect.setAttribute('height', height);
  pageRect.setAttribute('fill', '#ffffff');
  svg.appendChild(pageRect);
  // OSM map background (geographic mode only)
  if (options.osmBackground) {
    const bgImg = document.createElementNS(SVG_NS, 'image');
    bgImg.setAttribute('href', options.osmBackground);
    bgImg.setAttribute('x', String(dataX));
    bgImg.setAttribute('y', String(dataY));
    bgImg.setAttribute('width', String(dataW));
    bgImg.setAttribute('height', String(dataH));
    bgImg.setAttribute('preserveAspectRatio', 'none');
    bgImg.setAttribute('opacity', '0.7');
    svg.appendChild(bgImg);
  }

  root.appendChild(svg);

  const tooltip = options.tooltip || document.createElement('div');
  tooltip.className = 'metro-tooltip';
  tooltip.hidden = true;
  root.appendChild(tooltip);

  let pinned = false;
  const showTip = (html, evt) => {
    tooltip.innerHTML = html;
    tooltip.hidden = false;
    const rect = container.getBoundingClientRect();
    const x = evt ? evt.clientX - rect.left : 16;
    const y = evt ? evt.clientY - rect.top : 16;
    const tw = tooltip.offsetWidth || 200;
    const th = tooltip.offsetHeight || 60;
    tooltip.style.left = Math.max(8, Math.min(rect.width - tw - 8, x + 12)) + 'px';
    tooltip.style.top = Math.max(8, Math.min(rect.height - th - 8, y + 12)) + 'px';
  };
  const hideTip = () => {
    if (!tooltip.dataset.pinned) tooltip.hidden = true;
  };

  // Route layer
  const edgeLayer = document.createElementNS(SVG_NS, 'g');
  edgeLayer.setAttribute('class', 'metro-edges');
  svg.appendChild(edgeLayer);

  const routeInfoAll = routeLabelsFromGeojson(geojson);
  const routeColor = new Map();
  for (const line of routeInfoAll.values()) routeColor.set(line.id, line.color);

  // Each edge gets one canonical side, so a straight corridor keeps the
  // same line order at its nodes instead of mirroring and crossing.
  const edgeSign = (coords) => {
    if (coords.length < 2) return 1;
    const a = coords[0], b = coords[coords.length - 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    return (dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dy > 1e-9)) ? -1 : 1;
  };
  const routeOrderKey = (rid) => {
    const info = routeInfoAll.get(rid);
    return String((info && info.label) || rid);
  };
  const compareRouteIds = (a, b) => routeOrderKey(a).localeCompare(routeOrderKey(b), undefined, { numeric: true });

  // Route lanes at each node: routes that leave the same node are spaced by
  // their rank in the node's route list, so diverging branches stay apart
  // and a branch keeps its lane when it splits off a shared edge.
  const nodeRouteSets = new Map();
  for (const edge of edges) {
    const p = edge.properties || {};
    const ids = (Array.isArray(p.lines) ? p.lines : []).map((l) => String((l && l.id) || '')).filter(Boolean);
    if (!ids.length) continue;
    for (const nodeId of [String(p.from || ''), String(p.to || '')]) {
      if (!nodeId) continue;
      let set = nodeRouteSets.get(nodeId);
      if (!set) { set = new Set(); nodeRouteSets.set(nodeId, set); }
      for (const rid of ids) set.add(rid);
    }
  }
  // Marker order is stored on each stop node. At each node the routes present
  // there take evenly spaced, centred slots in that node order. Lines attach
  // to the port of their own route marker, never to a slot position.
  const nodeMarkerOrders = new Map();
  for (const pt of points) {
    const pp = pt.properties || {};
    const sid = String(pp.station_id || pp.id || '');
    if (!sid || !Array.isArray(pp.markerOrder)) continue;
    nodeMarkerOrders.set(sid, pp.markerOrder.map(String).filter(Boolean));
  }
  const nodeLanes = new Map();
  const nodeSlotIndices = new Map();
  const nodeGridCells = new Map();
  for (const [nodeId, set] of nodeRouteSets) {
    const sorted = [...set].sort(compareRouteIds);
    const count = sorted.length;
    const laneMap = new Map();
    const wanted = nodeMarkerOrders.get(nodeId) || [];
    const order = [];
    const seen = new Set();
    for (const rid of wanted) {
      if (set.has(rid) && !seen.has(rid)) { seen.add(rid); order.push(rid); }
    }
    for (const rid of sorted) {
      if (!seen.has(rid)) { seen.add(rid); order.push(rid); }
    }
    const override = markerSlots[nodeId] && typeof markerSlots[nodeId] === 'object' ? markerSlots[nodeId] : null;
    const slotMap = new Map();
    order.forEach((rid, i) => {
      let slot = i;
      if (override && Number.isFinite(Number(override[rid]))) slot = Math.round(Number(override[rid]));
      slotMap.set(rid, slot);
    });
    const rowsRaw = Number(markerRows[nodeId]);
    const wantedRows = Number.isFinite(rowsRaw) ? Math.max(1, Math.min(8, Math.round(rowsRaw))) : 1;
    if (count > 1 && wantedRows > 1) {
      // Fixed multi-row slot grid: extra rows are empty until reorder mode
      // moves markers into them. Markers keep their own slot indices.
      const grid = capsuleMarkerGrid(count, wantedRows);
      const cells = new Map();
      order.forEach((rid) => {
        const rawSlot = Number.isFinite(Number(slotMap.get(rid))) ? Math.round(Number(slotMap.get(rid))) : 0;
        const slot = Math.max(0, Math.min(grid.capacity - 1, rawSlot));
        cells.set(rid, grid.positions[slot] || grid.positions[0]);
      });
      nodeGridCells.set(nodeId, { cells, grid, rows: grid.rows, cols: grid.cols, capacity: grid.capacity });
      order.forEach((rid) => laneMap.set(rid, cells.get(rid).x * slotSpacingPx));
    } else {
      // Evenly spaced, centred ports. Extra slot indices let a dragged marker
      // leave a gap or extend the capsule; restore clears the override.
      order.forEach((rid) => laneMap.set(rid, (slotMap.get(rid) - (count - 1) / 2) * slotSpacingPx));
    }
    nodeSlotIndices.set(nodeId, slotMap);
    nodeLanes.set(nodeId, laneMap);
  }
  const laneAt = (nodeId, rid) => {
    const map = nodeLanes.get(nodeId);
    return map && map.has(rid) ? map.get(rid) : null;
  };

  // One offset axis per node, taken from its heaviest incident edge. Every
  // route at the node gets one port on this axis. All edges that meet at the
  // node use that same port for the route, so lines stay attached to their
  // stop dots and do not swap order at a bend that has no node.
  const nodeNormals = new Map();
  for (const edge of edges) {
    const p = edge.properties || {};
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const coords = (edge.geometry.coordinates || []).map((c) => project(c[0], c[1]));
    if (coords.length < 2) continue;
    const sign = edgeSign(coords);
    let totalLen = 0;
    for (let j = 1; j < coords.length; j++) {
      totalLen += Math.hypot(coords[j].x - coords[j - 1].x, coords[j].y - coords[j - 1].y);
    }
    const weight = Math.max(1, lines.length) * 1000 + totalLen;
    const noteNormal = (sid, dx, dy) => {
      if (!sid) return;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * sign;
      const ny = (dx / len) * sign;
      const cur = nodeNormals.get(sid);
      if (!cur || weight > cur.weight) nodeNormals.set(sid, { nx, ny, weight });
    };
    const first = coords[0], second = coords[1];
    const last = coords[coords.length - 1], prev = coords[coords.length - 2];
    noteNormal(String(p.from || ''), second.x - first.x, second.y - first.y);
    noteNormal(String(p.to || ''), last.x - prev.x, last.y - prev.y);
  }
  for (const [sid, n] of nodeNormals) {
    const len = Math.hypot(n.nx, n.ny) || 1;
    const angle = quantizeCapsuleAngle(Math.atan2(n.ny / len, n.nx / len));
    n.nx = Math.cos(angle);
    n.ny = Math.sin(angle);
  }
  const nodePorts = new Map();
  for (const [nodeId, laneMap] of nodeLanes) {
    const axis = nodeNormals.get(nodeId) || { nx: 0, ny: 1 };
    const spacingFactor = capsuleSpacingFactor(Math.atan2(axis.ny, axis.nx) * 180 / Math.PI);
    const ports = new Map();
    const gridInfo = nodeGridCells.get(nodeId);
    for (const [rid, lane] of laneMap) {
      if (gridInfo) {
        const cell = gridInfo.cells.get(rid) || { x: 0, y: 0 };
        const lx = cell.x * slotSpacingPx * spacingFactor;
        const ly = cell.y * slotSpacingPx * spacingFactor;
        ports.set(rid, {
          x: axis.nx * lx - axis.ny * ly,
          y: axis.ny * lx + axis.nx * ly,
          lane: lx,
          localY: ly,
        });
      } else {
        const scaledLane = lane * spacingFactor;
        ports.set(rid, { x: axis.nx * scaledLane, y: axis.ny * scaledLane, lane: scaledLane });
      }
    }
    nodePorts.set(nodeId, ports);
  }
  const portAt = (nodeId, rid) => {
    const m = nodePorts.get(String(nodeId || ''));
    return m ? (m.get(String(rid || '')) || null) : null;
  };

  for (const edge of edges) {
    const p = edge.properties || {};
    const lines = Array.isArray(p.lines) && p.lines.length ? p.lines : [{ id: 'default', label: '', color: '#0d6efd' }];
    const coords = (edge.geometry.coordinates || []).map((c) => project(c[0], c[1]));
    if (coords.length < 2) continue;
    const n = lines.length;
    const sign = edgeSign(coords);
    // Distance fraction along the edge, used to blend the node lanes at both ends.
    const cum = [0];
    for (let j = 1; j < coords.length; j++) {
      cum.push(cum[j - 1] + Math.hypot(coords[j].x - coords[j - 1].x, coords[j].y - coords[j - 1].y));
    }
    const total = cum[cum.length - 1] || 1;
    const frac = cum.map((v) => v / total);
    for (let i = 0; i < n; i++) {
      const line = lines[i];
      const rid = String(line.id || '');
      const ownLane = (i - (n - 1) / 2) * lineSpacingPx;
      const startPort = portAt(p.from, rid);
      const endPort = portAt(p.to, rid);
      const startLane = startPort ? startPort.lane : (laneAt(String(p.from || ''), rid) ?? ownLane);
      const endLane = endPort ? endPort.lane : (laneAt(String(p.to || ''), rid) ?? ownLane);
      // Offset each vertex perpendicular to the segment direction, but pull
      // the two endpoints onto the node ports so lines meet marker dots.
      const localNormal = (idx) => {
        const a = coords[Math.max(0, idx - 1)];
        const b = coords[Math.min(coords.length - 1, idx + 1)];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        return { x: (-dy / len) * sign, y: (dx / len) * sign };
      };
      // Keep the whole edge on its own normal so lanes stay parallel. When a
      // node's marker axis differs from the edge normal, join the marker port
      // to the parallel lane with a short jog near the node instead of
      // fanning the correction across the entire edge.
      const rawCoords = coords.map((pt, idx) => {
        const ln = localNormal(idx);
        const lane = startLane + (endLane - startLane) * frac[idx];
        return { x: pt.x + ln.x * lane, y: pt.y + ln.y * lane };
      });
      const lastIdx = coords.length - 1;
      const startPoint = startPort
        ? { x: coords[0].x + startPort.x, y: coords[0].y + startPort.y }
        : rawCoords[0];
      const endPoint = endPort
        ? { x: coords[lastIdx].x + endPort.x, y: coords[lastIdx].y + endPort.y }
        : rawCoords[lastIdx];
      const startDiff = Math.hypot(startPoint.x - rawCoords[0].x, startPoint.y - rawCoords[0].y);
      const endDiff = Math.hypot(endPoint.x - rawCoords[lastIdx].x, endPoint.y - rawCoords[lastIdx].y);
      const jog = total > 1e-6 ? Math.min(12, total * 0.25) : 0;
      const dirBetween = (a, b) => {
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        return { x: dx / len, y: dy / len };
      };
      const dStart = dirBetween(coords[0], coords[1]);
      const dEnd = dirBetween(coords[lastIdx - 1], coords[lastIdx]);
      const offsetCoords = [];
      if (nodeAnchoredLines) {
        // Straight from one node marker port to the next, with no extra bend.
        offsetCoords.push(startPoint);
        for (let idx = 1; idx < lastIdx; idx++) offsetCoords.push(rawCoords[idx]);
        offsetCoords.push(endPoint);
      } else if (startDiff > 0.05 && jog > 0.5) {
        offsetCoords.push(startPoint);
        offsetCoords.push({ x: rawCoords[0].x + dStart.x * jog, y: rawCoords[0].y + dStart.y * jog });
      } else {
        offsetCoords.push(startDiff > 0.05 ? startPoint : rawCoords[0]);
      }
      if (!nodeAnchoredLines) {
        for (let idx = 1; idx < lastIdx; idx++) offsetCoords.push(rawCoords[idx]);
        if (endDiff > 0.05 && jog > 0.5) {
          offsetCoords.push({ x: rawCoords[lastIdx].x - dEnd.x * jog, y: rawCoords[lastIdx].y - dEnd.y * jog });
          offsetCoords.push(endPoint);
        } else {
          offsetCoords.push(endDiff > 0.05 ? endPoint : rawCoords[lastIdx]);
        }
      }
      const edgeKey = String(p.editorBaseEdgeId || p.id || `seg_${p.from || ''}__${p.to || ''}`);
      const edgeStyle = lineStyleFor(styleState, rid, edgeKey);
      const baseWidth = options.activeRouteId && line.id === options.activeRouteId ? 7 : 4;
      const layers = lineLayers(edgeStyle, colorOf(line.color), baseWidth, styleOptions);
      const pointsAttr = offsetCoords.map((pt) => `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join(' ');
      const fromName = stopLabel(points, p.from);
      const toName = stopLabel(points, p.to);
      const routeText = line.label || line.id || 'Route';
      const html = `<div class="metro-tip-title"><span class="metro-tip-swatch" style="background:${colorOf(line.color)}"></span>${escapeText(routeText)}</div><div class="metro-tip-line">${escapeText(fromName)} → ${escapeText(toName)}</div>`;
      for (const layer of layers) {
        const poly = document.createElementNS(SVG_NS, 'polyline');
        poly.setAttribute('points', pointsAttr);
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', layer.color);
        poly.setAttribute('stroke-width', String(layer.width));
        poly.setAttribute('stroke-linecap', layer.linecap || 'round');
        poly.setAttribute('stroke-linejoin', 'round');
        if (layer.dashArray) poly.setAttribute('stroke-dasharray', layer.dashArray);
        poly.setAttribute('stroke-opacity', String(layer.opacity != null ? layer.opacity : (layer.inner ? '1' : '0.92')));
        poly.classList.add('metro-edge');
        if (layer.inner) poly.classList.add('metro-edge-inner');
        poly.dataset.routeId = line.id || '';
        poly.dataset.edgeId = p.id || `seg_${p.from || ''}__${p.to || ''}`;
        poly.dataset.from = p.from || '';
        poly.dataset.to = p.to || '';
        poly.dataset.lineStyle = edgeStyle;
        poly.dataset.styleLayer = layer.role || (layer.inner ? 'inner' : 'outer');
        if (p.editorBaseEdgeId) poly.dataset.baseEdgeId = String(p.editorBaseEdgeId);
        poly.addEventListener('mouseenter', (evt) => {
          tooltip.dataset.pinned = '';
          showTip(html, evt);
        });
        poly.addEventListener('mousemove', (evt) => { if (tooltip.dataset.pinned !== '1') showTip(html, evt); });
        poly.addEventListener('mouseleave', hideTip);
        poly.addEventListener('click', (evt) => {
          evt.stopPropagation();
          pinned = true;
          tooltip.dataset.pinned = '1';
          showTip(html, evt);
          if (typeof options.onRouteClick === 'function') options.onRouteClick(line.id);
        });
        edgeLayer.appendChild(poly);
      }
    }
  }

  // Station + label layer
  const stationLayer = document.createElementNS(SVG_NS, 'g');
  stationLayer.setAttribute('class', 'metro-stations');
  const plainStationLayer = document.createElementNS(SVG_NS, 'g');
  plainStationLayer.setAttribute('class', 'metro-stations-plain');
  const capsuleStationLayer = document.createElementNS(SVG_NS, 'g');
  capsuleStationLayer.setAttribute('class', 'metro-stations-capsules');
  // Capsules first, then plain stop markers. A plain stop near a capsule must
  // stay visible and clickable instead of disappearing under the capsule body.
  stationLayer.appendChild(capsuleStationLayer);
  stationLayer.appendChild(plainStationLayer);
  svg.appendChild(stationLayer);
  const labelLayer = document.createElementNS(SVG_NS, 'g');
  labelLayer.setAttribute('class', 'metro-labels');
  svg.appendChild(labelLayer);

  const sortedPoints = [...points].sort((a, b) => {
    const pa = a.properties || {};
    const pb = b.properties || {};
    return String(pa.station_label || '').localeCompare(String(pb.station_label || ''));
  });

  // Projected stop positions, so a one-way glyph can point at its next stop.
  const projectedById = new Map();
  for (const pt of points) {
    const pp = pt.properties || {};
    const sid = String(pp.station_id || pp.id || '');
    if (sid) projectedById.set(sid, project(pt.geometry.coordinates[0], pt.geometry.coordinates[1]));
  }

  // Fallback travel direction from the routed edges. Edge endpoints are stored
  // undirected (from|to sorted), so this is only used when a point has no
  // route-specific next stop.
  const travelAngles = new Map();
  for (const edge of edges) {
    const p = edge.properties || {};
    const from = String(p.from || '');
    const to = String(p.to || '');
    const coords = (edge.geometry.coordinates || []).map((c) => project(c[0], c[1]));
    if (coords.length < 2) continue;
    const outAngle = Math.atan2(coords[1].y - coords[0].y, coords[1].x - coords[0].x);
    const inAngle = Math.atan2(coords[coords.length - 1].y - coords[coords.length - 2].y, coords[coords.length - 1].x - coords[coords.length - 2].x);
    if (from && !travelAngles.has(from)) travelAngles.set(from, outAngle);
    if (to && !travelAngles.has(to)) travelAngles.set(to, inAngle);
  }
  // Local line direction and the route ids at each stop, for the pill markers.
  const incidentRoutes = new Map();
  const routeNeighbors = new Map(); // stop id -> Map(route id -> Set of neighbor stop ids)
  const routeAngles = new Map(); // stop id -> Map(route id -> angle away from stop)
  const stopLineAngles = new Map();
  const normalizeLineAngle = (a) => {
    let x = a % Math.PI;
    if (x < -Math.PI / 2) x += Math.PI;
    else if (x > Math.PI / 2) x -= Math.PI;
    return x;
  };
  for (const edge of edges) {
    const p = edge.properties || {};
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const weight = Math.max(1, lines.length);
    const from = String(p.from || '');
    const to = String(p.to || '');
    const addNeighbor = (sid, rid, nid) => {
      if (!sid || !nid || !rid) return;
      let byRoute = routeNeighbors.get(sid);
      if (!byRoute) { byRoute = new Map(); routeNeighbors.set(sid, byRoute); }
      let set = byRoute.get(rid);
      if (!set) { set = new Set(); byRoute.set(rid, set); }
      set.add(nid);
    };
    for (const line of lines) {
      const rid = String(line.id || '');
      if (!rid) continue;
      for (const sid of [from, to]) {
        if (!sid) continue;
        if (!incidentRoutes.has(sid)) incidentRoutes.set(sid, new Set());
        incidentRoutes.get(sid).add(rid);
      }
      addNeighbor(from, rid, to);
      addNeighbor(to, rid, from);
    }
    const coords = (edge.geometry.coordinates || []).map((c) => project(c[0], c[1]));
    if (coords.length < 2) continue;
    const sign = edgeSign(coords);
    const first = coords[0], second = coords[1];
    const last = coords[coords.length - 1], prev = coords[coords.length - 2];
    const startDx = second.x - first.x, startDy = second.y - first.y;
    const endDx = last.x - prev.x, endDy = last.y - prev.y;
    const outAngle = Math.atan2(startDy, startDx);
    const inAngle = Math.atan2(endDy, endDx);
    const noteAngle = (sid, angle) => {
      if (!sid) return;
      const cur = stopLineAngles.get(sid);
      if (!cur || weight > cur.weight) {
        stopLineAngles.set(sid, { angle: normalizeLineAngle(angle), weight });
      }
    };
    noteAngle(from, outAngle);
    noteAngle(to, inAngle);
    const noteRouteAngle = (sid, rid, angle) => {
      if (!sid || !rid) return;
      let m = routeAngles.get(sid);
      if (!m) { m = new Map(); routeAngles.set(sid, m); }
      if (!m.has(rid)) m.set(rid, angle);
    };
    const awayFromTo = Math.atan2(prev.y - last.y, prev.x - last.x);
    for (const line of lines) {
      const rid = String(line.id || '');
      noteRouteAngle(from, rid, outAngle);
      noteRouteAngle(to, rid, awayFromTo);
    }
  }
  // Route markers use the same node ports as the line endpoints.
  const stopRouteOffsets = new Map();
  for (const [nid, ports] of nodePorts) {
    const m = new Map();
    for (const [rid, port] of ports) m.set(rid, { x: port.x, y: port.y, weight: 1 });
    stopRouteOffsets.set(nid, m);
  }
  const stopDotItems = (p, id) => {
    let ids = Array.isArray(p.routeIds) ? p.routeIds.map(String).filter(Boolean) : [];
    if (!ids.length) {
      const inc = incidentRoutes.get(id);
      ids = inc ? [...inc] : [];
    }
    ids = [...new Set(ids)];
    ids.sort((a, b) => {
      const la = String((routeInfoAll.get(a) || {}).label || a);
      const lb = String((routeInfoAll.get(b) || {}).label || b);
      return la.localeCompare(lb, undefined, { numeric: true });
    });
    if (!ids.length) return [{ rid: '', color: '#495057' }];
    return ids.map((rid) => ({ rid, color: colorOf((routeInfoAll.get(rid) || {}).color || routeColor.get(rid) || '#0d6efd') }));
  };
  // A node is a stop where the routes that meet split away or merge into
  // different neighbours. Shared stops with the same neighbour set on every
  // route are plain stops, whatever the travel direction.
  const isTopoNode = (items, id) => {
    if (items.length < 2) return false;
    const byRoute = routeNeighbors.get(id);
    if (!byRoute) return true;
    const sigs = items.map((it) => {
      const set = byRoute.get(it.rid);
      return set ? [...set].sort().join('|') : '';
    });
    return sigs.some((sig) => sig !== sigs[0]);
  };
  const isOneWayForRoute = (p, rid) => {
    const by = p.oneWayByRoute;
    if (by && typeof by === 'object' && Object.keys(by).length) {
      return rid && Object.prototype.hasOwnProperty.call(by, rid) ? !!by[rid] : false;
    }
    return !!p.oneWay;
  };
  const isEndForRoute = (p, rid) => {
    const by = p.endByRoute;
    if (by && typeof by === 'object' && Object.keys(by).length) {
      return rid && Object.prototype.hasOwnProperty.call(by, rid) ? !!by[rid] : false;
    }
    return !!(p.isEnd || p.terminal);
  };
  const oneWayAngleForRoute = (rid, id, p, coord) => {
    const nid = String((p.nextStopByRoute || {})[rid] || '');
    const next = nid ? projectedById.get(nid) : null;
    if (next) {
      const dx = next.x - coord.x;
      const dy = next.y - coord.y;
      if (Math.abs(dx) + Math.abs(dy) > 1e-6) return Math.atan2(dy, dx);
    }
    const byStop = routeAngles.get(id);
    if (byStop && byStop.has(rid)) return byStop.get(rid);
    return travelAngles.has(id) ? travelAngles.get(id) : 0;
  };
  // A small equilateral triangle that points along +x, centred on the origin.
  const trianglePath = (side) => {
    const h = side * Math.sqrt(3) / 2;
    const ap = 2 * h / 3, bs = h / 3, half = side / 2;
    return `M ${ap.toFixed(2)} 0 L ${(-bs).toFixed(2)} ${(-half).toFixed(2)} L ${(-bs).toFixed(2)} ${half.toFixed(2)} Z`;
  };

  // Precompute capsule and waypoint layouts. Plain markers that overlap a
  // capsule body get a dark outline so they stay visible on top of it.
  const marks = options.showMarks || {};
  const capsuleLayouts = new Map();
  const waypointLayouts = new Map();
  const sortByOffset = (list, offMap, ax, ay) => {
    if (!offMap) return list;
    return list.sort((a, b) => {
      const oa = offMap.get(a.rid), ob = offMap.get(b.rid);
      return (oa ? oa.x * ax + oa.y * ay : 0) - (ob ? ob.x * ax + ob.y * ay : 0);
    });
  };
  const slotsFor = (list, id) => {
    const slotMap = nodeSlotIndices.get(id);
    return list.map((it, i) => {
      const s = slotMap && slotMap.has(it.rid) ? Number(slotMap.get(it.rid)) : i;
      return Number.isFinite(s) ? Math.round(s) : i;
    });
  };
  for (const pt of sortedPoints) {
    const p = pt.properties || {};
    const id = String(p.station_id || p.id || '');
    const coord = project(pt.geometry.coordinates[0], pt.geometry.coordinates[1]);
    const items = stopDotItems(p, id);
    const axis = nodeNormals.get(id);
    const lineInfo = stopLineAngles.get(id);
    const baseAngle = lineInfo ? lineInfo.angle : 0;
    const rot = quantizeCapsuleAngle(axis ? Math.atan2(axis.ny, axis.nx) : baseAngle + Math.PI / 2);
    const ax = Math.cos(rot), ay = Math.sin(rot);
    const offMap = stopRouteOffsets.get(id);
    sortByOffset(items, offMap, ax, ay);
    const slots = slotsFor(items, id);
    const spacing = slotSpacingPx * capsuleSpacingFactor(rot * 180 / Math.PI);
    if (p.waypoint) {
      const xs = items.map((it, i) => {
        const o = offMap ? offMap.get(it.rid) : null;
        return o ? o.x * ax + o.y * ay : (slots[i] - (items.length - 1) / 2) * spacing;
      });
      waypointLayouts.set(pt, { items, rot, xs, slots, count: items.length, spacing });
      continue;
    }
    const routeEnd = items.some((it) => isEndForRoute(p, it.rid));
    const isEndCapsule = ((p.isEnd || p.terminal) || routeEnd) && !!marks.ends;
    if (!(isTopoNode(items, id) || isEndCapsule)) continue;
    const dotR = 2.3, pad = 2.8;
    // A capsule cell footprint follows the marker pitch so tilted capsules stay
    // connected. A constant overlap keeps neighbouring cells fused at every
    // spacing factor; at the base 8 px pitch this equals the old 10.2 px body.
    const cellOverlap = (pad + dotR) - slotSpacingPx / 2;
    const bodyHalf = Math.max(pad + dotR, spacing / 2 + cellOverlap);
    const th = 2 * bodyHalf;
    const hh = bodyHalf;
    // A capsule is square-ended when at least one route marker inside it is
    // an end-stop square. With no end marker it stays a regular capsule.
    const endShape = routeEnd;
    const gridInfo = nodeGridCells.get(id);
    const gridCells = gridInfo ? gridInfo.cells : null;
    const xs = items.map((it) => {
      if (gridCells) {
        const cell = gridCells.get(it.rid);
        return cell ? cell.x * spacing : 0;
      }
      const o = offMap ? offMap.get(it.rid) : null;
      return o ? (o.x * ax + o.y * ay) : 0;
    });
    const ys = items.map((it) => {
      if (!gridCells) return 0;
      const cell = gridCells.get(it.rid);
      return cell ? cell.y * spacing : 0;
    });
    const minX = xs.length ? Math.min(...xs) : 0;
    const maxX = xs.length ? Math.max(...xs) : 0;
    const len = Math.max(th, (maxX - minX) + 2 * (dotR + pad));
    const centerX = (minX + maxX) / 2;
    const hw = Math.max(Math.abs(minX), Math.abs(maxX)) + dotR + pad;
    const maxAbsY = ys.length ? Math.max(...ys.map(Math.abs)) : 0;
    const rx = endShape ? 2.2 : hh;
    let bodyRects = null;
    if (gridInfo && gridCells) {
      // Markers keep their cells. Empty cells between them become white bridge
      // cells so an H-like or sparse grid still has one capsule body.
      const occupied = items.map((it) => gridCells.get(it.rid))
        .filter(Boolean)
        .map((cell) => ({ row: cell.row, col: cell.col }));
      const bodyCells = capsuleConnectedCells(occupied);
      const byRow = new Map();
      for (const cell of bodyCells) {
        if (!byRow.has(cell.row)) byRow.set(cell.row, new Set());
        byRow.get(cell.row).add(cell.col);
      }
      const cols = gridInfo.cols || 1;
      const defs = [];
      for (const [row, colSet] of [...byRow.entries()].sort((a, b) => a[0] - b[0])) {
        const colsInRow = [...colSet].sort((a, b) => a - b);
        let runStart = 0;
        for (let j = 1; j <= colsInRow.length; j++) {
          if (j < colsInRow.length && colsInRow[j] === colsInRow[j - 1] + 1) continue;
          const run = colsInRow.slice(runStart, j);
          const rmin = (run[0] - (cols - 1) / 2) * spacing;
          const rmax = (run[run.length - 1] - (cols - 1) / 2) * spacing;
          const cy = row * spacing;
          defs.push({
            x: rmin - hh, y: cy - hh,
            width: Math.max(th, rmax - rmin + 2 * hh), height: th, cy, row,
          });
          runStart = j;
        }
      }
      if (defs.length) bodyRects = defs;
    }
    capsuleLayouts.set(pt, {
      coord, items, dotR, th, hh, endShape, rot, rx, xs, ys, slots, len, centerX, hw, spacing,
      rows: gridInfo ? gridInfo.rows : 1, bodyRects, maxAbsY,
      cos: ax, sin: ay, minLocalX: centerX - len / 2, maxLocalX: centerX + len / 2,
    });
  }
  for (const pt of sortedPoints) {
    const p = pt.properties || {};
    const id = String(p.station_id || p.id || '');
    const coord = project(pt.geometry.coordinates[0], pt.geometry.coordinates[1]);
    const waypoint = !!p.waypoint;
    const name = p.station_label || p.label || 'Stop';
    const routeTexts = stopRouteLabels(geojson, id);
    const members = Array.isArray(p.members) ? p.members : [];
    const html = `<div class="metro-tip-title">${escapeText(waypoint ? 'Waypoint' : name || 'Stop')}</div>` +
      (routeTexts.length ? `<div class="metro-tip-line">Routes: ${escapeText(routeTexts.join(', '))}</div>` : '') +
      (members.length > 1 ? `<div class="metro-tip-line">Merged stops: ${members.length}</div>` : '') +
      (p.bidirectional ? '<div class="metro-tip-line">Bidirectional</div>' : '');

    // Pill marker only on topological nodes: stops where two or more route
    // groups meet. Plain stops get a small white marker that matches line width.
    const isEnd = !waypoint && (p.isEnd || p.terminal);
    let glyph;
    let markerExtent = null;
    let isCapsuleMarker = false;
    let slotAxis = 0;
    let slotSpacing = slotSpacingPx;
    let slotCount = 0;
    if (waypoint) {
      // Waypoints are editor-only geometry handles. They show one colored
      // route marker per route, on the same slot axis as the lines, so route
      // markers can be reordered and the group can be rotated like a stop.
      const { items, rot, xs, slots, count, spacing } = waypointLayouts.get(pt);
      const rotDeg = rot * 180 / Math.PI;
      slotAxis = rot;
      slotSpacing = spacing;
      slotCount = count;
      glyph = document.createElementNS(SVG_NS, 'g');
      glyph.setAttribute('transform', `translate(${coord.x.toFixed(2)} ${coord.y.toFixed(2)}) rotate(${rotDeg.toFixed(2)})`);
      glyph.classList.add('metro-stop');
      glyph.classList.add('metro-waypoint');
      glyph.classList.add('scheme-editor-only');
      glyph.setAttribute('data-waypoint', '1');
      glyph.setAttribute('data-editor-only', '1');
      const halo = document.createElementNS(SVG_NS, 'rect');
      halo.setAttribute('x', '-6');
      halo.setAttribute('y', '-6');
      halo.setAttribute('width', '12');
      halo.setAttribute('height', '12');
      halo.setAttribute('rx', '2');
      halo.setAttribute('fill', 'rgba(13,110,253,0.16)');
      halo.setAttribute('stroke', '#0d6efd');
      halo.setAttribute('stroke-width', '1.2');
      halo.setAttribute('stroke-dasharray', '2.5 2');
      halo.classList.add('metro-waypoint-halo');
      glyph.appendChild(halo);
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const dx = Number(xs[i]) || 0;
        const slotIndex = slots[i] != null ? slots[i] : i;
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', dx.toFixed(2));
        dot.setAttribute('cy', '0');
        dot.setAttribute('r', '2.3');
        if (usesOutlineMarkerStyle(routeStyleFor(styleState, item.rid))) {
          dot.setAttribute('fill', '#ffffff');
          dot.setAttribute('stroke', item.color);
          dot.setAttribute('stroke-width', String(markerOutlineWidth));
        } else {
          dot.setAttribute('fill', item.color);
          dot.setAttribute('stroke', '#ffffff');
          dot.setAttribute('stroke-width', '0.6');
        }
        dot.classList.add('metro-stop-dot');
        dot.setAttribute('data-route-id', item.rid || '');
        dot.setAttribute('data-slot-index', String(slotIndex));
        glyph.appendChild(dot);
      }
    } else {
      const items = stopDotItems(p, id);
      const capsule = capsuleLayouts.get(pt);
      if (capsule) {
        isCapsuleMarker = true;
        slotAxis = capsule.rot;
        slotSpacing = capsule.spacing;
        slotCount = capsule.items.length;
        const { dotR, th, hh, endShape, rot, xs, ys, slots, len, centerX, hw, bodyRects } = capsule;
        glyph = document.createElementNS(SVG_NS, 'g');
        glyph.setAttribute('transform', `translate(${coord.x.toFixed(2)} ${coord.y.toFixed(2)}) rotate(${(rot * 180 / Math.PI).toFixed(2)})`);
        glyph.classList.add('metro-stop');
        if (endShape) glyph.classList.add('stop-end');
        if (p.bidirectional) glyph.classList.add('is-bidirectional');
        glyph.setAttribute('data-marker-rows', String(capsule.rows || 1));
        if (bodyRects && bodyRects.length > 1) {
          // Multi-row capsule: one connected outline around the marker body.
          // The radius follows the full body so round ends stay circular
          // instead of turning into flat or squished corners.
          const minX = Math.min(...bodyRects.map((rd) => rd.x));
          const minY = Math.min(...bodyRects.map((rd) => rd.y));
          const maxX = Math.max(...bodyRects.map((rd) => rd.x + rd.width));
          const maxY = Math.max(...bodyRects.map((rd) => rd.y + rd.height));
          const radius = endShape ? 2.2 : Math.min(maxX - minX, maxY - minY) / 2;
          const pillGroup = document.createElementNS(SVG_NS, 'path');
          pillGroup.classList.add('metro-stop-pill-group');
          pillGroup.setAttribute('d', roundedRectUnionPath(bodyRects, radius));
          pillGroup.setAttribute('fill', '#ffffff');
          pillGroup.setAttribute('fill-rule', 'nonzero');
          pillGroup.setAttribute('stroke', '#212529');
          pillGroup.setAttribute('stroke-width', '1.4');
          pillGroup.setAttribute('stroke-linejoin', 'round');
          pillGroup.setAttribute('data-pill-radius', radius.toFixed(2));
          pillGroup.setAttribute('data-pill-rects', bodyRects
            .map((rd) => [rd.x, rd.y, rd.width, rd.height].map((v) => Number(v).toFixed(6)).join(','))
            .join(';'));
          glyph.appendChild(pillGroup);
        } else {
          const rd = bodyRects && bodyRects.length === 1 ? bodyRects[0] : null;
          const body = document.createElementNS(SVG_NS, 'rect');
          const bodyWidth = rd ? rd.width : len;
          body.setAttribute('x', (rd ? rd.x : centerX - len / 2).toFixed(2));
          body.setAttribute('y', (rd ? rd.y : -hh).toFixed(2));
          body.setAttribute('width', bodyWidth.toFixed(2));
          body.setAttribute('height', th.toFixed(2));
          body.setAttribute('rx', (endShape ? 2.2 : Math.min(bodyWidth, th) / 2).toFixed(2));
          body.setAttribute('fill', '#ffffff');
          body.setAttribute('stroke', '#212529');
          body.setAttribute('stroke-width', '1.4');
          body.setAttribute('stroke-linejoin', 'round');
          body.classList.add('metro-stop-pill');
          glyph.appendChild(body);
        }
        for (let i = 0; i < capsule.items.length; i++) {
          const item = capsule.items[i];
          const dx = xs[i] || 0;
          const dy = ys && ys[i] ? ys[i] : 0;
          const slotIndex = slots && slots[i] != null ? slots[i] : i;
          if (isEndForRoute(p, item.rid)) {
            // End stop for this route: square route-colored marker.
            const side = dotR * 1.85;
            const sq = document.createElementNS(SVG_NS, 'rect');
            sq.setAttribute('x', (dx - side / 2).toFixed(2));
            sq.setAttribute('y', (dy - side / 2).toFixed(2));
            sq.setAttribute('width', side.toFixed(2));
            sq.setAttribute('height', side.toFixed(2));
            sq.setAttribute('rx', '0.5');
            if (usesOutlineMarkerStyle(routeStyleFor(styleState, item.rid))) {
              sq.setAttribute('fill', '#ffffff');
              sq.setAttribute('stroke', item.color);
              sq.setAttribute('stroke-width', String(markerOutlineWidth));
            } else {
              sq.setAttribute('fill', item.color);
              sq.setAttribute('stroke', '#ffffff');
              sq.setAttribute('stroke-width', '0.6');
            }
            sq.setAttribute('stroke-linejoin', 'round');
            sq.classList.add('metro-stop-square');
            sq.setAttribute('data-route-id', item.rid || '');
            sq.setAttribute('data-slot-index', String(slotIndex));
            glyph.appendChild(sq);
          } else if (isOneWayForRoute(p, item.rid)) {
            const tri = document.createElementNS(SVG_NS, 'path');
            const angle = oneWayAngleForRoute(item.rid, id, p, coord);
            const local = angle - rot;
            tri.setAttribute('d', trianglePath(dotR * 1.75));
            tri.setAttribute('transform', `translate(${dx.toFixed(2)} ${dy.toFixed(2)}) rotate(${(local * 180 / Math.PI).toFixed(2)})`);
            if (usesOutlineMarkerStyle(routeStyleFor(styleState, item.rid))) {
              tri.setAttribute('fill', '#ffffff');
              tri.setAttribute('stroke', item.color);
              tri.setAttribute('stroke-width', String(markerOutlineWidth));
            } else {
              tri.setAttribute('fill', item.color);
              tri.setAttribute('stroke', '#ffffff');
              tri.setAttribute('stroke-width', '0.6');
            }
            tri.setAttribute('stroke-linejoin', 'round');
            tri.classList.add('metro-stop-triangle');
            tri.setAttribute('data-route-id', item.rid || '');
            tri.setAttribute('data-slot-index', String(slotIndex));
            glyph.appendChild(tri);
          } else {
            const dot = document.createElementNS(SVG_NS, 'circle');
            dot.setAttribute('cx', dx.toFixed(2));
            dot.setAttribute('cy', dy.toFixed(2));
            dot.setAttribute('r', dotR.toFixed(2));
            if (usesOutlineMarkerStyle(routeStyleFor(styleState, item.rid))) {
              dot.setAttribute('fill', '#ffffff');
              dot.setAttribute('stroke', item.color);
              dot.setAttribute('stroke-width', String(markerOutlineWidth));
            } else {
              dot.setAttribute('fill', item.color);
              dot.setAttribute('stroke', '#ffffff');
              dot.setAttribute('stroke-width', '0.6');
            }
            dot.classList.add('metro-stop-dot');
            dot.setAttribute('data-route-id', item.rid || '');
            dot.setAttribute('data-slot-index', String(slotIndex));
            glyph.appendChild(dot);
          }
        }
        markerExtent = { hw, hh: capsule.maxAbsY ? capsule.maxAbsY + hh : hh, rot };
      } else {
        // Plain stop: one small white dot or triangle per route, on its own
        // route line, as wide as that line. One-way is per route. Plain
        // markers never get an automatic black outline, even near a capsule.
        const lineW = 4;
        const offMap = stopRouteOffsets.get(id);
        const np = nodeNormals.get(id);
        slotAxis = np ? Math.atan2(np.ny, np.nx) : 0;
        slotSpacing = slotSpacingPx * capsuleSpacingFactor(slotAxis * 180 / Math.PI);
        slotCount = items.length;
        const slotMap = nodeSlotIndices.get(id);
        glyph = document.createElementNS(SVG_NS, 'g');
        glyph.setAttribute('transform', `translate(${coord.x.toFixed(2)} ${coord.y.toFixed(2)})`);
        glyph.classList.add('metro-stop');
        glyph.classList.add('metro-stop-small');
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const off = offMap ? offMap.get(item.rid) : null;
          const ox = off ? off.x : 0;
          const oy = off ? off.y : 0;
          const slotIndex = slotMap && slotMap.has(item.rid) ? slotMap.get(item.rid) : i;
          const oneWay = !isEndForRoute(p, item.rid) && isOneWayForRoute(p, item.rid);
          if (oneWay) {
            const angle = oneWayAngleForRoute(item.rid, id, p, coord);
            const tri = document.createElementNS(SVG_NS, 'path');
            tri.setAttribute('d', trianglePath(lineW));
            tri.setAttribute('transform', `translate(${ox.toFixed(2)} ${oy.toFixed(2)}) rotate(${(angle * 180 / Math.PI).toFixed(2)})`);
            tri.setAttribute('fill', '#ffffff');
            if (usesOutlineMarkerStyle(routeStyleFor(styleState, item.rid))) {
              tri.setAttribute('stroke', item.color);
              tri.setAttribute('stroke-width', String(markerOutlineWidth));
            }
            tri.classList.add('metro-stop-small-shape');
            tri.classList.add('stop-oneway');
            tri.setAttribute('data-route-id', item.rid || '');
            tri.setAttribute('data-slot-index', String(slotIndex));
            glyph.appendChild(tri);
          } else {
            const dot = document.createElementNS(SVG_NS, 'circle');
            dot.setAttribute('cx', ox.toFixed(2));
            dot.setAttribute('cy', oy.toFixed(2));
            dot.setAttribute('r', (lineW / 2).toFixed(2));
            dot.setAttribute('fill', '#ffffff');
            if (usesOutlineMarkerStyle(routeStyleFor(styleState, item.rid))) {
              dot.setAttribute('stroke', item.color);
              dot.setAttribute('stroke-width', String(markerOutlineWidth));
            }
            dot.classList.add('metro-stop-small-shape');
            dot.setAttribute('data-route-id', item.rid || '');
            dot.setAttribute('data-slot-index', String(slotIndex));
            glyph.appendChild(dot);
          }
        }
      }
    }
    glyph.setAttribute('data-slot-axis', (slotAxis * 180 / Math.PI).toFixed(3));
    glyph.setAttribute('data-slot-spacing', String(slotSpacing));
    glyph.setAttribute('data-slot-base-spacing', String(slotSpacingPx));
    glyph.setAttribute('data-slot-count', String(slotCount));
    glyph.dataset.stopId = id;
    glyph.setAttribute('data-stop-id', id);
    glyph.addEventListener('mouseenter', (evt) => { if (!pinned) { tooltip.dataset.pinned = ''; showTip(html, evt); } });
    glyph.addEventListener('mousemove', (evt) => { if (tooltip.dataset.pinned !== '1') showTip(html, evt); });
    glyph.addEventListener('mouseleave', hideTip);
    glyph.addEventListener('click', (evt) => {
      evt.stopPropagation();
      pinned = true;
      tooltip.dataset.pinned = '1';
      showTip(html, evt);
      if (typeof options.onStopClick === 'function') options.onStopClick({ id, properties: p });
    });
    (isCapsuleMarker ? capsuleStationLayer : plainStationLayer).appendChild(glyph);

    if (!waypoint && name) {
      const text = document.createElementNS(SVG_NS, 'text');
      // apply per-stop manual rotation/side if set, otherwise fall back to global settings
      const pid = String(pt.properties.station_id || pt.properties.id || '');
      const rm = manual[pid] || {};
      const side = rm.side || 'auto';
      const fs = Number(fontSize) || 13;
      const label = rm.tag || name;
      const labelText = label;
      // Only routes that finish at this stop (square end markers in the
      // capsule) get route-number pills beside the name.
      const endRoutes = stopDotItems(p, id)
        .filter((it) => it.rid && isEndForRoute(p, it.rid))
        .map((it) => {
          const info = routeInfoAll.get(it.rid) || {};
          return {
            rid: it.rid,
            name: String(info.label || it.rid),
            color: colorOf(info.color || it.color),
          };
        });
      const pillH = Math.max(11, Math.round(fs * 0.95));
      const pillFs = Math.max(8, Math.round(fs * 0.72));
      const pillGap = 3;
      const nameGap = 5;
      const pillWidth = (routeName) => Math.max(pillH + 2, 7 + String(routeName || '').length * 5.5);
      const pillWidths = endRoutes.map((e) => pillWidth(e.name));
      const pillTotal = pillWidths.reduce((a, b) => a + b, 0) + pillGap * Math.max(0, endRoutes.length - 1);
      const hasPills = endRoutes.length > 0;
      const textW = Math.max(10, 0.62 * fs * String(labelText || '').length);
      const blockW = hasPills ? pillTotal + nameGap + textW : textW;
      let padX = 9, padY = 9;
      if (markerExtent) {
        const c = Math.abs(Math.cos(markerExtent.rot));
        const s = Math.abs(Math.sin(markerExtent.rot));
        const bx = c * markerExtent.hw + s * markerExtent.hh;
        const by = s * markerExtent.hw + c * markerExtent.hh;
        padX = Math.max(9, bx + 4);
        padY = Math.max(9, by + 4);
      }
      const labelAngleRaw = rm.labelRotation != null ? rm.labelRotation : labelAngleGlobal;
      const labelAngle = labelAngleRaw != null && Number.isFinite(Number(labelAngleRaw))
        ? ((Number(labelAngleRaw) % 360) + 360) % 360 : null;
      let lx = coord.x + padX;
      let ly = coord.y + 4;
      let anchor = 'start';
      let blockLeft = hasPills ? lx : null;
      if (labelAngle != null) {
        // Label rotation around the marker: 0° right, 90° below, 180° left,
        // 270° above. Text rotation stays independent below.
        const w = Math.max(10, blockW);
        const h = fs * 1.3;
        const ur = labelAngle * Math.PI / 180;
        const ux = Math.cos(ur), uy = Math.sin(ur);
        const dist = Math.max(padX, padY) + Math.max((w * Math.abs(ux)) / 2, (h * Math.abs(uy)) / 2);
        const cx = coord.x + ux * dist;
        const cy = coord.y + uy * dist;
        blockLeft = hasPills ? cx - blockW / 2 : null;
        lx = hasPills ? blockLeft + pillTotal + nameGap + textW / 2 : cx;
        ly = cy + fs * 0.35;
        anchor = 'middle';
      } else if (side === 'left') {
        lx = coord.x - padX; anchor = 'end';
        blockLeft = hasPills ? lx - textW - nameGap - pillTotal : null;
      } else if (side === 'above') {
        lx = coord.x; ly = coord.y - padY; anchor = 'middle';
        if (hasPills) {
          blockLeft = lx - blockW / 2;
          lx = blockLeft + pillTotal + nameGap + textW / 2;
        }
      } else if (side === 'below') {
        lx = coord.x; ly = coord.y + padY + fs; anchor = 'middle';
        if (hasPills) {
          blockLeft = lx - blockW / 2;
          lx = blockLeft + pillTotal + nameGap + textW / 2;
        }
      } else if (hasPills) {
        blockLeft = lx;
        lx += pillTotal + nameGap;
      }
      const rot = rm.rotation != null ? Number(rm.rotation) : Number(labelRotation);
      if (hasPills && !rm.hiddenLabel) {
        const pillGroup = document.createElementNS(SVG_NS, 'g');
        pillGroup.setAttribute('class', 'route-pills metro-route-pills');
        pillGroup.setAttribute('data-stop-id', id);
        pillGroup.setAttribute('data-node-key', id);
        const pillTop = ly - pillH + pillFs * 0.28;
        let px = blockLeft;
        endRoutes.forEach((e, i) => {
          const w = pillWidths[i];
          const rect = document.createElementNS(SVG_NS, 'rect');
          rect.setAttribute('class', 'route-pill');
          rect.setAttribute('x', px.toFixed(2));
          rect.setAttribute('y', pillTop.toFixed(2));
          rect.setAttribute('width', w.toFixed(2));
          rect.setAttribute('height', String(pillH));
          rect.setAttribute('rx', (pillH / 2).toFixed(2));
          rect.setAttribute('fill', e.color);
          rect.setAttribute('data-route-id', e.rid);
          pillGroup.appendChild(rect);
          const pillText = document.createElementNS(SVG_NS, 'text');
          pillText.setAttribute('class', 'route-pill-text');
          pillText.setAttribute('x', (px + w / 2).toFixed(2));
          pillText.setAttribute('y', (pillTop + pillH * 0.74).toFixed(2));
          pillText.setAttribute('text-anchor', 'middle');
          pillText.setAttribute('font-size', String(pillFs));
          pillText.setAttribute('fill', '#ffffff');
          pillText.setAttribute('font-weight', '700');
          pillText.setAttribute('style', 'font-family:' + fontFamily + ';');
          pillText.textContent = e.name;
          pillGroup.appendChild(pillText);
          px += w + pillGap;
        });
        labelLayer.appendChild(pillGroup);
      }
      const textX = lx + labelDxGlobal;
      const textY = ly + labelDyGlobal;
      const lxStr = textX.toFixed(2);
      const lyStr = textY.toFixed(2);
      text.setAttribute('x', lxStr);
      text.setAttribute('y', lyStr);
      if (anchor !== 'start') text.setAttribute('text-anchor', anchor);
      text.setAttribute('class', 'metro-label');
      text.setAttribute('data-stop-id', id);
      if (labelAngle != null) text.setAttribute('data-label-angle', String(labelAngle));
      const weight = rm.highlight ? '700' : '';
      const style = 'font-family:' + fontFamily + '; font-size:' + fontSize + '; font-weight:' + fontBold + weight + ';';
      text.setAttribute('style', style);
      if (rot) { text.setAttribute("transform", "rotate(" + rot + " " + lxStr + " " + lyStr + ")"); }
      text.textContent = labelText;
      // hide label if marked
      if (rm.hiddenLabel) text.setAttribute('visibility', 'hidden');
      labelLayer.appendChild(text);
    }
  }

  svg.addEventListener('click', () => {
    pinned = false;
    delete tooltip.dataset.pinned;
    tooltip.hidden = true;
    if (typeof options.onBackgroundClick === 'function') options.onBackgroundClick();
  });

  container.appendChild(root);
  return { root, svg, tooltip, width, height, project, unproject };
}

function stopLabel(points, id) {
  const pt = points.find((f) => String((f.properties || {}).station_id || (f.properties || {}).id || '') === String(id || ''));
  if (!pt) return id || '';
  const p = pt.properties || {};
  return p.station_label || p.label || id || '';
}
