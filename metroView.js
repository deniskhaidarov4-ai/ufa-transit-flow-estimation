// metroView.js — SVG renderer for the octilinear Metro view.
//
// Uses the same visual tokens as the rest of the app: system font stack,
// route colors from the workspace, white stop circles, #212529 text, light
// borders and hover/click info. No external library.

const SVG_NS = 'http://www.w3.org/2000/svg';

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
  // LOOM may add junction points that are not stops (empty station_id, pointer id).
  // Do not draw them as stops; real stops always carry a canonical id.
  const points = allPoints.filter((f) => {
    const p = f.properties || {};
    const sid = String(p.station_id || '');
    const pid = String(p.id || '');
    return !!(sid || /^cs_/.test(pid) || p.waypoint);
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

  // compute base size from container, then scale
  const baseWidth = Math.max(320, container.clientWidth || options.width || 960);
  const baseHeight = Math.max(240, container.clientHeight || options.height || 640);
  const width = Math.max(320, Math.round(baseWidth * sheetScale));
  const height = Math.max(240, Math.round(baseHeight * sheetScale));
  const padding = Math.round(56 * sheetScale);
  const fontFamily = options.fontFamily || 'PT Sans';
  const fontSize = options.fontSize != null ? String(options.fontSize) : '13';
  const fontBold = options.bold ? 'bold' : 'normal';
  const labelRotation = options.labelRotation != null ? Number(options.labelRotation) : 0;
  const manual = options.manual || {};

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
  const project = (lon, lat) => ({
    x: width / 2 + (lon * kx - cx) * scale,
    y: height / 2 - (lat - cy) * scale,
  });

  const root = document.createElement('div');
  root.className = 'metro-svg-wrap';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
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

  for (const edge of edges) {
    const p = edge.properties || {};
    const lines = Array.isArray(p.lines) && p.lines.length ? p.lines : [{ id: 'default', label: '', color: '#0d6efd' }];
    const coords = (edge.geometry.coordinates || []).map((c) => project(c[0], c[1]));
    if (coords.length < 2) continue;
    const n = lines.length;
    for (let i = 0; i < n; i++) {
      const line = lines[i];
      const offset = (i - (n - 1) / 2) * 4;
      // Offset each vertex perpendicular to the segment direction.
      const offsetCoords = coords.map((pt, idx) => {
        const a = coords[Math.max(0, idx - 1)];
        const b = coords[Math.min(coords.length - 1, idx + 1)];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        return { x: pt.x + (-dy / len) * offset, y: pt.y + (dx / len) * offset };
      });
      const poly = document.createElementNS(SVG_NS, 'polyline');
      poly.setAttribute('points', offsetCoords.map((pt) => `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join(' '));
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', colorOf(line.color));
      poly.setAttribute('stroke-width', String(options.activeRouteId && line.id === options.activeRouteId ? 7 : 4));
      poly.setAttribute('stroke-linecap', 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('stroke-opacity', '0.92');
      poly.classList.add('metro-edge');
      poly.dataset.routeId = line.id || '';
      poly.dataset.from = p.from || '';
      poly.dataset.to = p.to || '';
      const fromName = stopLabel(points, p.from);
      const toName = stopLabel(points, p.to);
      const routeText = line.label || line.id || 'Route';
      const html = `<div class="metro-tip-title"><span class="metro-tip-swatch" style="background:${colorOf(line.color)}"></span>${escapeText(routeText)}</div><div class="metro-tip-line">${escapeText(fromName)} → ${escapeText(toName)}</div>`;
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

  // Station + label layer
  const stationLayer = document.createElementNS(SVG_NS, 'g');
  stationLayer.setAttribute('class', 'metro-stations');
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
  const oneWayTravelAngle = (id, p, coord) => {
    const byRoute = p.oneWayByRoute || {};
    const nextByRoute = p.nextStopByRoute || {};
    for (const rid of Object.keys(byRoute)) {
      if (!byRoute[rid]) continue;
      const nid = String(nextByRoute[rid] || '');
      const next = nid ? projectedById.get(nid) : null;
      if (!next) continue;
      const dx = next.x - coord.x;
      const dy = next.y - coord.y;
      if (Math.abs(dx) + Math.abs(dy) > 1e-6) return Math.atan2(dy, dx);
    }
    return travelAngles.has(id) ? travelAngles.get(id) : 0;
  };

  // Local line direction and the route ids at each stop, for the pill markers.
  const incidentRoutes = new Map();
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
    for (const line of lines) {
      const rid = String(line.id || '');
      if (!rid) continue;
      for (const sid of [from, to]) {
        if (!sid) continue;
        if (!incidentRoutes.has(sid)) incidentRoutes.set(sid, new Set());
        incidentRoutes.get(sid).add(rid);
      }
    }
    const coords = (edge.geometry.coordinates || []).map((c) => project(c[0], c[1]));
    if (coords.length < 2) continue;
    const first = coords[0], second = coords[1];
    const last = coords[coords.length - 1], prev = coords[coords.length - 2];
    const outAngle = Math.atan2(second.y - first.y, second.x - first.x);
    const inAngle = Math.atan2(last.y - prev.y, last.x - prev.x);
    const noteAngle = (sid, angle) => {
      if (!sid) return;
      const cur = stopLineAngles.get(sid);
      if (!cur || weight > cur.weight) {
        stopLineAngles.set(sid, { angle: normalizeLineAngle(angle), weight });
      }
    };
    noteAngle(from, outAngle);
    noteAngle(to, inAngle);
  }
  const stopDotColors = (p, id) => {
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
    if (!ids.length) return ['#495057'];
    return ids.map((rid) => colorOf((routeInfoAll.get(rid) || {}).color || routeColor.get(rid) || '#0d6efd'));
  };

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

    // Pill marker: a white capsule holds one dot for each route at the stop.
    // End stops keep squared corners; one-way stops get a tip toward the next stop.
    const marks = options.showMarks || {};
    const isEnd = !waypoint && (p.isEnd || p.terminal);
    const isOneWay = !waypoint && p.oneWay;
    let glyph;
    let markerExtent = null;
    if (waypoint) {
      glyph = document.createElementNS(SVG_NS, 'circle');
      glyph.setAttribute('cx', coord.x.toFixed(2));
      glyph.setAttribute('cy', coord.y.toFixed(2));
      glyph.setAttribute('r', '2.6');
      glyph.setAttribute('fill', '#495057');
      glyph.setAttribute('stroke', '#495057');
      glyph.setAttribute('stroke-width', '1');
      glyph.classList.add('metro-stop');
    } else {
      const colors = stopDotColors(p, id);
      const dotR = 2.3, dotGap = 1.2, pad = 2.8;
      const th = 2 * (pad + dotR);
      const len = Math.max(th, colors.length * (2 * dotR) + (colors.length - 1) * dotGap + 2 * pad);
      const hh = th / 2, hw = len / 2;
      const endShape = isEnd && !!marks.ends;
      const tipShape = !endShape && isOneWay && !!marks.ticks && !p.isHub;
      const lineInfo = stopLineAngles.get(id);
      const baseAngle = tipShape
        ? oneWayTravelAngle(id, p, coord)
        : (lineInfo ? lineInfo.angle : 0);
      const rot = baseAngle + Math.PI / 2;
      const tipH = tipShape ? 3.2 : 0;
      glyph = document.createElementNS(SVG_NS, 'g');
      glyph.setAttribute('transform', `translate(${coord.x.toFixed(2)} ${coord.y.toFixed(2)}) rotate(${(rot * 180 / Math.PI).toFixed(2)})`);
      glyph.classList.add('metro-stop');
      if (endShape) glyph.classList.add('stop-end');
      else if (tipShape) glyph.classList.add('stop-oneway');
      if (p.bidirectional) glyph.classList.add('is-bidirectional');
      let body;
      if (tipShape) {
        body = document.createElementNS(SVG_NS, 'path');
        if (hw <= hh + 0.2) {
          const tp = Math.min(2.4, hh * 0.55);
          const yJoin = -Math.sqrt(Math.max(0, hh * hh - tp * tp));
          body.setAttribute('d', `M 0 ${(-hh - tipH).toFixed(2)} L ${tp.toFixed(2)} ${yJoin.toFixed(2)} A ${hh.toFixed(2)} ${hh.toFixed(2)} 0 1 1 ${(-tp).toFixed(2)} ${yJoin.toFixed(2)} Z`);
        } else {
          const tp = Math.min(2.6, Math.max(0, hw - hh));
          body.setAttribute('d', `M 0 ${(-hh - tipH).toFixed(2)} L ${tp.toFixed(2)} ${(-hh).toFixed(2)} L ${(hw - hh).toFixed(2)} ${(-hh).toFixed(2)} A ${hh.toFixed(2)} ${hh.toFixed(2)} 0 0 1 ${(hw - hh).toFixed(2)} ${hh.toFixed(2)} L ${(-hw + hh).toFixed(2)} ${hh.toFixed(2)} A ${hh.toFixed(2)} ${hh.toFixed(2)} 0 0 1 ${(-hw + hh).toFixed(2)} ${(-hh).toFixed(2)} L ${(-tp).toFixed(2)} ${(-hh).toFixed(2)} Z`);
        }
      } else {
        body = document.createElementNS(SVG_NS, 'rect');
        body.setAttribute('x', (-hw).toFixed(2));
        body.setAttribute('y', (-hh).toFixed(2));
        body.setAttribute('width', len.toFixed(2));
        body.setAttribute('height', th.toFixed(2));
        body.setAttribute('rx', (endShape ? 2.2 : hh).toFixed(2));
      }
      body.setAttribute('fill', '#ffffff');
      body.setAttribute('stroke', '#212529');
      body.setAttribute('stroke-width', '1.4');
      body.setAttribute('stroke-linejoin', 'round');
      body.classList.add('metro-stop-pill');
      glyph.appendChild(body);
      for (let i = 0; i < colors.length; i++) {
        const dot = document.createElementNS(SVG_NS, 'circle');
        const dx = -len / 2 + pad + dotR + i * (2 * dotR + dotGap);
        dot.setAttribute('cx', dx.toFixed(2));
        dot.setAttribute('cy', '0');
        dot.setAttribute('r', dotR.toFixed(2));
        dot.setAttribute('fill', colors[i]);
        dot.setAttribute('stroke', '#ffffff');
        dot.setAttribute('stroke-width', '0.6');
        dot.classList.add('metro-stop-dot');
        glyph.appendChild(dot);
      }
      markerExtent = { hw, hh: hh + tipH, rot };
    }
    glyph.dataset.stopId = id;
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
    stationLayer.appendChild(glyph);

    if (!waypoint && name) {
      const text = document.createElementNS(SVG_NS, 'text');
      // apply per-stop manual rotation/side if set, otherwise fall back to global settings
      const pid = String(pt.properties.station_id || pt.properties.id || '');
      const rm = manual[pid] || {};
      const side = rm.side || 'auto';
      const fs = Number(fontSize) || 13;
      let padX = 9, padY = 9;
      if (markerExtent) {
        const c = Math.abs(Math.cos(markerExtent.rot));
        const s = Math.abs(Math.sin(markerExtent.rot));
        const bx = c * markerExtent.hw + s * markerExtent.hh;
        const by = s * markerExtent.hw + c * markerExtent.hh;
        padX = Math.max(9, bx + 4);
        padY = Math.max(9, by + 4);
      }
      let lx = coord.x + padX;
      let ly = coord.y + 4;
      let anchor = 'start';
      if (side === 'left') {
        lx = coord.x - padX; anchor = 'end';
      } else if (side === 'above') {
        lx = coord.x; ly = coord.y - padY; anchor = 'middle';
      } else if (side === 'below') {
        lx = coord.x; ly = coord.y + padY + fs; anchor = 'middle';
      }
      const lxStr = lx.toFixed(2);
      const lyStr = ly.toFixed(2);
      text.setAttribute('x', lxStr);
      text.setAttribute('y', lyStr);
      if (anchor !== 'start') text.setAttribute('text-anchor', anchor);
      text.setAttribute('class', 'metro-label');
      const rot = rm.rotation != null ? Number(rm.rotation) : Number(labelRotation);
      const weight = rm.highlight ? '700' : '';
      const style = 'font-family:' + fontFamily + '; font-size:' + fontSize + '; font-weight:' + fontBold + weight + ';';
      text.setAttribute('style', style);
      if (rot) { text.setAttribute("transform", "rotate(" + rot + " " + lxStr + " " + lyStr + ")"); }
      // tag text overrides the stop name
      // show route pills for end stops
      const isEnd = p.isEnd || p.terminal;
      const routeTexts = stopRouteLabels(geojson, id);
      const label = rm.tag || name;
      const labelText = isEnd && routeTexts.length ? label + ' ' + escapeText(routeTexts.join(', ')) : label;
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
  return { root, svg, tooltip, width, height };
}

function stopLabel(points, id) {
  const pt = points.find((f) => String((f.properties || {}).station_id || (f.properties || {}).id || '') === String(id || ''));
  if (!pt) return id || '';
  const p = pt.properties || {};
  return p.station_label || p.label || id || '';
}
