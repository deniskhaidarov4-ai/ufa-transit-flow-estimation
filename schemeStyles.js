// schemeStyles.js — pure helpers for per-route scheme line styles.
//
// A route can be drawn as full color (default), dashed, or as a colored
// outline with white inside. The style is set for the whole route. A per-route
// toggle allows individual segments to override it. Outline style also turns
// the route's stop markers white with a colored outline.

export const LINE_STYLES = ['full', 'dashed', 'outline'];
export const ROUTE_LINE_STYLES = ['dashed', 'outline'];

export const DEFAULT_LINE_STYLE_OPTIONS = {
    outlineWidth: 1.5,
    markerOutlineWidth: 0.8,
    dashLength: 8,
    dashGap: 6,
};

const STYLE_LIMITS = {
    outlineWidth: [0.5, 3],
    markerOutlineWidth: [0.2, 1],
    dashLength: [2, 24],
    dashGap: [2, 24],
};

function clampNumber(raw, min, max, fallback) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

export function normalizeLineStyleValue(value, fallback = 'full') {
    return LINE_STYLES.includes(value) ? value : fallback;
}

export function sanitizeLineStyleOptions(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {};
    for (const key of Object.keys(DEFAULT_LINE_STYLE_OPTIONS)) {
        const [min, max] = STYLE_LIMITS[key];
        out[key] = clampNumber(src[key], min, max, DEFAULT_LINE_STYLE_OPTIONS[key]);
    }
    return out;
}

export function sanitizeRouteStyles(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
        if (!key) continue;
        if (value === 'dashed' || value === 'outline') out[String(key)] = value;
    }
    return out;
}

export function sanitizePerSegment(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
        if (!key) continue;
        if (value === true) out[String(key)] = true;
    }
    return out;
}

export function sanitizeSegmentStyles(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [routeKey, segments] of Object.entries(raw)) {
        if (!routeKey || !segments || typeof segments !== 'object' || Array.isArray(segments)) continue;
        const clean = {};
        for (const [segKey, style] of Object.entries(segments)) {
            if (!segKey || !LINE_STYLES.includes(style)) continue;
            clean[String(segKey)] = style;
        }
        if (Object.keys(clean).length) out[String(routeKey)] = clean;
    }
    return out;
}

export function sanitizeLineStyleState(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        routeStyles: sanitizeRouteStyles(src.routeStyles),
        perSegment: sanitizePerSegment(src.perSegment),
        segmentStyles: sanitizeSegmentStyles(src.segmentStyles),
        options: sanitizeLineStyleOptions(src.options || src),
    };
}

// Effective line style of one route, or of one segment when per-segment is on.
export function lineStyleFor(state, routeId, segmentId = null) {
    const rid = String(routeId || '');
    if (!rid) return 'full';
    const perSegmentOn = !!(state && state.perSegment && state.perSegment[rid]);
    const segments = state && state.segmentStyles ? state.segmentStyles[rid] : null;
    if (perSegmentOn && segments && segmentId != null && Object.prototype.hasOwnProperty.call(segments, String(segmentId))) {
        return normalizeLineStyleValue(segments[String(segmentId)]);
    }
    const routeStyle = state && state.routeStyles ? state.routeStyles[rid] : null;
    return routeStyle === 'dashed' || routeStyle === 'outline' ? routeStyle : 'full';
}

// Route-level style only. Stop markers belong to the route, not to one segment.
export function routeStyleFor(state, routeId) {
    const rid = String(routeId || '');
    const routeStyle = state && state.routeStyles ? state.routeStyles[rid] : null;
    return routeStyle === 'dashed' || routeStyle === 'outline' ? routeStyle : 'full';
}

export function dashArrayAttr(dashLength, dashGap) {
    const opts = sanitizeLineStyleOptions({ dashLength, dashGap });
    return `${opts.dashLength} ${opts.dashGap}`;
}

// Outer width stays the route's base width so parallel lines keep their lane.
// The white inner stroke is narrowed by the outline width on both sides.
export function outlineWidths(baseWidth, outlineWidth) {
    const base = Number.isFinite(Number(baseWidth)) ? Number(baseWidth) : 4;
    const opts = sanitizeLineStyleOptions({ outlineWidth });
    const inner = Math.max(0.4, base - 2 * opts.outlineWidth);
    return { outer: base, inner };
}

// SVG stroke layers, painted bottom to top. Outline uses a colored line below
// and a narrower white line above; no extra geometry is needed.
export function lineLayers(style, color, width, options = {}) {
    const stroke = color || '#0d6efd';
    const base = Number.isFinite(Number(width)) ? Number(width) : 4;
    const opts = sanitizeLineStyleOptions(options);
    if (style === 'dashed') {
        return [{
            color: stroke,
            width: base,
            dashArray: `${opts.dashLength} ${opts.dashGap}`,
            linecap: 'butt',
            inner: false,
        }];
    }
    if (style === 'outline') {
        const { outer, inner } = outlineWidths(base, opts.outlineWidth);
        return [
            { color: stroke, width: outer, linecap: 'round', inner: false },
            { color: '#ffffff', width: inner, linecap: 'round', inner: true },
        ];
    }
    return [{ color: stroke, width: base, linecap: 'round', inner: false }];
}

export function segmentKey(a, b) {
    const x = String(a || '');
    const y = String(b || '');
    if (!x || !y || x === y) return '';
    return x < y ? `${x}||${y}` : `${y}||${x}`;
}
