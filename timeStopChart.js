// timeStopChart.js — paints a time–stop diagram as inline SVG, in the reference railway-pattern
// orientation: TIME runs LEFT TO RIGHT, and route stops run TOP TO BOTTOM in route order, evenly
// spaced. The horizontal rules are the order of stops, NEVER the distance between them. Each run is
// a line across the grid; a stand is a horizontal bar along one stop's row. The geometry comes from
// dutyTimeline.js; this file only turns that model into SVG marks.
//
// Labels:
//   * run labels (`labels: 'run'`) are small text tags on the shift editor's lines;
//   * duty labels (`labels: 'duty'`) are small pill tags on every line of the complete schedule
//     graph, saying which duty the line belongs to. Pills try several places along the line so
//     busy terminals do not pile them on top of each other.

import { escapeHtml } from './utils.js';

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
const r1 = (value) => String(Math.round(Number(value) * 10) / 10);
const r2 = (value) => String(Math.round(Number(value) * 100) / 100);

function clockText(minute) {
    const raw = Math.round(Number(minute) || 0);
    const day = Math.floor(raw / 1440);
    const wrapped = ((raw % 1440) + 1440) % 1440;
    return String(Math.floor(wrapped / 60)).padStart(2, '0') + ':'
        + String(wrapped % 60).padStart(2, '0') + (day > 0 ? '+1' : '');
}

function shortStopName(name, max) {
    const text = String(name == null ? '' : name).trim();
    if (text.length <= max) return text;
    return text.slice(0, Math.max(1, max - 1)) + '…';
}

// A point on the run at a given fraction of its time, interpolating both time and stop position.
function pointAtFraction(points, fraction) {
    if (!points.length) return null;
    if (points.length === 1) {
        return { minute: Number(points[0].minute) || 0, stopIndex: Number(points[0].stopIndex) || 0 };
    }
    const t0 = Number(points[0].minute) || 0;
    const t1 = Number(points[points.length - 1].minute) || 0;
    const target = t0 + (t1 - t0) * fraction;
    if (!(t1 > t0)) return { minute: t0, stopIndex: Number(points[0].stopIndex) || 0 };
    for (let i = 0; i < points.length - 1; i++) {
        const a = points[i];
        const b = points[i + 1];
        const am = Number(a.minute) || 0;
        const bm = Number(b.minute) || 0;
        if (target >= am && target <= bm) {
            const span = bm - am;
            const k = span > 0 ? (target - am) / span : 0;
            return {
                minute: target,
                stopIndex: (Number(a.stopIndex) || 0) + ((Number(b.stopIndex) || 0) - (Number(a.stopIndex) || 0)) * k
            };
        }
    }
    return { minute: target, stopIndex: Number(points[0].stopIndex) || 0 };
}

function overlaps(a, b) {
    return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function overlapArea(a, b) {
    const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    return w > 0 && h > 0 ? w * h : 0;
}

/**
 * diagram: { stops, start, end, ticks, ... } from dutyTimeline.js.
 * lane:    { runs, holds } — engine/draft overlay, a manual duty, or the complete schedule.
 * options:
 *   ariaLabel, emptyText,
 *   labels: 'run' | 'duty' | 'none' (default 'run' for an opened shift),
 *   dashed: draw every run dashed,
 *   showHolds: horizontal stand bars (default true),
 *   showPoints: station circles at each call (default true for run labels, false for duty labels),
 *   hitArea: draw a wide transparent hit line for easier hover (default true for opened shifts),
 *   lineWidth: stroke width of a run line.
 */
export function timeStopChartSvg(diagram, lane, options = {}) {
    const stops = Array.isArray(diagram && diagram.stops) ? diagram.stops : [];
    const runs = Array.isArray(lane && lane.runs) ? lane.runs : [];
    const holds = Array.isArray(lane && lane.holds) ? lane.holds : [];
    if (!stops.length || !runs.length) {
        return `<div class="hint small" style="padding:8px;">${escapeHtml(options.emptyText || 'No runs to draw.')}</div>`;
    }
    const n = stops.length;
    const labels = options.labels === 'duty' || options.labels === 'none' ? options.labels : 'run';
    const showHolds = options.showHolds !== false;
    const showPoints = options.showPoints != null ? Boolean(options.showPoints) : labels === 'run';
    const hitArea = options.hitArea != null ? Boolean(options.hitArea) : labels === 'run';
    const lineWidth = Number(options.lineWidth) > 0 ? Number(options.lineWidth) : (labels === 'duty' ? 2.2 : 3);
    const labelCap = n > 16 ? 14 : (n > 8 ? 18 : 22);
    const names = stops.map(stop => shortStopName(stop.name, labelCap));
    const maxChars = Math.max(4, ...names.map(name => name.length));
    const left = Math.max(76, Math.min(164, Math.round(18 + maxChars * 5.8)));
    const right = 26;
    const top = 14;
    const bottom = 34;
    const ticks = Array.isArray(diagram.ticks) ? diagram.ticks : [];
    const gapCount = Math.max(1, ticks.length - 1);
    // A schedule graph passes the host's pixel width so the time axis fills the pane instead of
    // stopping at a fixed cap. The other charts keep their compact width.
    const fitWidth = Number(options.fitWidth) > 0 ? Number(options.fitWidth) : 0;
    const plotW = fitWidth > 0
        ? Math.max(320, fitWidth - left - right)
        : Math.max(520, Math.min(656, gapCount * 52));
    // Keep the chart near a readable height without hiding stop names. Every row is at least 9 px
    // tall when the route has up to ~77 rows, so every stop name can be printed; only a route with
    // more rows than that thins its labels (the first and last names always stay). An interleaved
    // out-and-back chart must show both legs, so skipping every other row would hide one leg.
    const rowGap = Math.max(6, Math.min(28, Math.floor(700 / Math.max(1, n))));
    const plotH = Math.max(170, n * rowGap);
    const W = left + plotW + right;
    const H = top + plotH + bottom;
    const startMinute = Number(diagram.start) || 0;
    const duration = Math.max(1, (Number(diagram.end) || 0) - startMinute);
    const plotRight = left + plotW;
    const plotBottom = top + plotH;
    const xOf = (minute) => left + ((Number(minute) - startMinute) / duration) * plotW;
    const yOf = (stopIndex) => top + plotH * ((Number(stopIndex) + 0.5) / n);
    const plotRect = { x1: left, x2: plotRight, y1: top, y2: plotBottom };

    const stopNameById = new Map(stops.map(stop => [String(stop.id), stop.name || stop.id]));
    const parts = [];
    parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
    parts.push(`<rect x="${left}" y="${top}" width="${plotW}" height="${plotH}" rx="3" fill="#fbfcfd" stroke="#dee2e6" stroke-width="1"/>`);

    // Time grid: vertical lines across the station rows, with the clock along the bottom. A long
    // overnight span has more hourly ticks than the width can label, so every other clock label is
    // skipped (the grid lines stay) instead of letting the clock text collide.
    const tickGap = ticks.length > 1 ? plotW / (ticks.length - 1) : plotW;
    const labelEvery = Math.max(1, Math.ceil(38 / Math.max(1, tickGap)));
    const lastTickIndex = ticks.length - 1;
    for (let tickIndex = 0; tickIndex < ticks.length; tickIndex++) {
        const tick = ticks[tickIndex];
        const x = xOf(tick);
        if (x < left - 0.5 || x > plotRight + 0.5) continue;
        parts.push(`<line x1="${r1(x)}" y1="${top}" x2="${r1(x)}" y2="${plotBottom}" stroke="#e3e6ea" stroke-width="1"/>`);
        const showLabel = labelEvery === 1 || tickIndex === 0 || tickIndex === lastTickIndex
            || (tickIndex % labelEvery === 0 && lastTickIndex - tickIndex > Math.ceil(labelEvery / 2));
        if (showLabel) {
            parts.push(`<text x="${r1(x)}" y="${plotBottom + 17}" text-anchor="middle" font-size="10" fill="#495057">${escapeHtml(clockText(tick))}</text>`);
        }
    }

    // Stops: one horizontal rule per stop, in route order from top to bottom, named at the left.
    // Every row keeps its name while the rows are at least 9 px apart; a very dense chart prints
    // every other name (or every few). The first and last rows always keep their names, and every
    // row keeps the full name in its hover title.
    const stopLabelEvery = rowGap >= 9 ? 1 : Math.max(1, Math.ceil(11 / rowGap));
    const stopFont = rowGap >= 11 ? 10.5 : 8.5;
    stops.forEach((stop, index) => {
        const y = yOf(index);
        parts.push(`<line x1="${left}" y1="${r1(y)}" x2="${plotRight}" y2="${r1(y)}" stroke="#e7eaee" stroke-width="1"/>`);
        const showName = index === 0 || index === n - 1 || index % stopLabelEvery === 0;
        parts.push(`<g><title>${escapeHtml(stop.name)}</title>`
            + (showName
                ? `<text x="${left - 9}" y="${r1(y + stopFont * 0.34)}" text-anchor="end" `
                    + `font-size="${stopFont}" fill="#343a40">${escapeHtml(names[index])}</text>`
                : '')
            + '</g>');
    });
    parts.push(`<line x1="${left}" y1="${plotBottom}" x2="${plotRight}" y2="${plotBottom}" stroke="#ced4da" stroke-width="1"/>`);

    // Stands: a horizontal bar along the stop where the bus waits.
    if (showHolds) {
        for (const hold of holds) {
            const x1 = xOf(hold.start);
            let x2 = xOf(hold.end);
            if (x2 - x1 < 2) x2 = x1 + 2;
            const y = yOf(hold.stopIndex);
            const title = hold.title || hold.label || '';
            const dashed = hold.dashed === true;
            parts.push(`<g><title>${escapeHtml(title)}</title>`
                + `<line x1="${r1(x1)}" y1="${r1(y)}" x2="${r1(x2)}" y2="${r1(y)}" stroke="${escapeHtml(hold.colour || '#c98a1b')}" `
                + `stroke-width="6" stroke-linecap="butt" opacity="${dashed ? '0.65' : '0.9'}"${dashed ? ' stroke-dasharray="4 2"' : ''}/></g>`);
        }
    }

    // Run lines: x is the clock, y is the stop's place in the route order.
    const labelItems = [];
    runs.forEach((run) => {
        const points = Array.isArray(run.points) ? run.points : [];
        if (!points.length) return;
        const pts = points.map(point => `${r1(xOf(point.minute))},${r1(yOf(point.stopIndex))}`).join(' ');
        const colour = run.colour || '#198754';
        const dashed = run.dashed != null ? run.dashed === true : options.dashed === true;
        const title = run.title || run.label || '';
        const dutyId = run.dutyId != null ? String(run.dutyId) : '';
        parts.push(`<g class="ts-run"${dutyId ? ` data-duty-id="${escapeHtml(dutyId)}"` : ''}><title>${escapeHtml(title)}</title>`);
        if (hitArea) {
            parts.push(`<polyline points="${pts}" fill="none" stroke="transparent" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>`);
        }
        parts.push(`<polyline points="${pts}" fill="none" stroke="${escapeHtml(colour)}" stroke-width="${r1(lineWidth)}" stroke-linecap="round" stroke-linejoin="round" `
            + `opacity="${dashed ? '0.72' : '1'}"${dashed ? ' stroke-dasharray="5 3"' : ''}/>`);
        if (showPoints) {
            points.forEach((point, index) => {
                const x = xOf(point.minute);
                const y = yOf(point.stopIndex);
                const end = index === 0 || index === points.length - 1;
                // Hovering a call shows when the bus is at that stop and the stop's name. The
                // transparent disc gives the small dot a comfortable hover target.
                const stopLabel = stopNameById.get(String(point.stopId)) || '';
                const callTitle = clockText(point.minute) + (stopLabel ? ' · ' + stopLabel : '');
                const hitRadius = Math.max(3.5, Math.min(6, rowGap / 2));
                parts.push(`<g class="ts-point"><title>${escapeHtml(callTitle)}</title>`
                    + `<circle cx="${r1(x)}" cy="${r1(y)}" r="${r1(hitRadius)}" fill="transparent"/>`
                    + (end
                        ? `<circle cx="${r1(x)}" cy="${r1(y)}" r="2.7" fill="${escapeHtml(colour)}" stroke="#ffffff" stroke-width="1.2"/>`
                        : `<circle cx="${r1(x)}" cy="${r1(y)}" r="1.7" fill="#ffffff" stroke="${escapeHtml(colour)}" stroke-width="1.4"/>`)
                    + '</g>');
            });
        }
        parts.push('</g>');
        const text = labels === 'none' || run.noLabel ? '' : (run.shortLabel ? String(run.shortLabel) : '');
        if (text) labelItems.push({ run, points, text });
    });

    // Labels. Each tries a few places along its own line and takes the first that collides with
    // nothing already placed; if every place collides, it takes the least crowded one. A label near
    // the plot's edge is clamped inside the grid so it never covers the stop names or the clock.
    const placed = [];
    const interactiveDuties = options.interactiveDuties === true;
    const fractions = [0.5, 0.34, 0.66, 0.22, 0.78, 0.42, 0.58, 0.14, 0.86];
    const renderLabels = [];
    for (const item of labelItems) {
        const isPill = labels === 'duty';
        const width = isPill
            ? Math.max(18, 8 + item.text.length * 5.6)
            : Math.max(10, 4 + item.text.length * 5.6);
        const height = isPill ? 14 : 12;
        let best = null;
        for (const fraction of fractions) {
            const point = pointAtFraction(item.points, fraction);
            if (!point) continue;
            const minCx = plotRect.x1 + width / 2 + 1;
            const maxCx = Math.max(minCx, plotRect.x2 - width / 2 - 1);
            const minCy = plotRect.y1 + height / 2 + 1;
            const maxCy = Math.max(minCy, plotRect.y2 - height / 2 - 1);
            const cx = Math.min(maxCx, Math.max(minCx, xOf(point.minute)));
            const cy = Math.min(maxCy, Math.max(minCy, yOf(point.stopIndex) - (isPill ? 0 : 5)));
            const rect = {
                x1: cx - width / 2, x2: cx + width / 2,
                y1: cy - height / 2, y2: cy + height / 2,
                cx, cy
            };
            const penalty = placed.reduce((sum, other) => sum + overlapArea(rect, other), 0);
            if (penalty === 0) { best = rect; break; }
            if (!best || penalty < best.penalty) best = { ...rect, penalty };
        }
        if (!best) continue;
        placed.push(best);
        if (isPill) {
            const dutyId = item.run.dutyId != null ? String(item.run.dutyId) : item.text;
            const clickable = interactiveDuties && dutyId;
            const pillAttrs = clickable
                ? ` class="ts-pill" data-duty-id="${escapeHtml(dutyId)}" data-graph-duty="${escapeHtml(dutyId)}" role="button" tabindex="0"`
                : '';
            renderLabels.push(
                `<g${pillAttrs}><title>${escapeHtml(item.run.title || '')}</title>`
                + `<rect x="${r1(best.x1)}" y="${r1(best.y1)}" width="${r2(width)}" height="${height}" rx="${height / 2}" `
                + `fill="${escapeHtml(item.run.colour || '#157347')}" stroke="#ffffff" stroke-width="1.4"/>`
                + `<text x="${r1(best.cx)}" y="${r1(best.cy + 3.2)}" text-anchor="middle" font-size="8.8" font-weight="700" fill="#ffffff">${escapeHtml(item.text)}</text></g>`
            );
        } else {
            renderLabels.push(
                `<text x="${r1(best.cx)}" y="${r1(best.cy)}" text-anchor="middle" font-size="9.5" font-weight="600" `
                + `fill="#212529" stroke="#ffffff" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${escapeHtml(item.text)}</text>`
            );
        }
    }
    parts.push(renderLabels.join(''));

    const svgWidth = fitWidth > 0 ? 'width:100%;max-width:100%;' : `width:${W}px;max-width:${W}px;`;
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(options.ariaLabel || 'Time–stop diagram')}" `
        + `style="display:block;${svgWidth}height:auto;font-family:${FONT};">${parts.join('')}</svg>`;
}
