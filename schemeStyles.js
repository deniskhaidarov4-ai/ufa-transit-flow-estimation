// schemeStyles.js — pure helpers for per-route scheme line styles.
//
// A route can be drawn as full color (default), dashed, outline (colored
// border, white inside), track (railway: colored border, white inside,
// colored center dashes), or halo (solid same-color outer casing with a
// translucent same-color core). The style is set for the whole route. A
// per-route toggle allows individual segments to override it. Outline and
// track styles also turn the route's stop markers white with a colored
// outline.

export const LINE_STYLES = ['full', 'dashed', 'outline', 'track', 'halo'];
export const ROUTE_LINE_STYLES = ['dashed', 'outline', 'track', 'halo'];

export const DEFAULT_LINE_STYLE_OPTIONS = {
    outlineWidth: 1.5,
    haloWidth: 1.5,
    markerOutlineWidth: 0.8,
    dashLength: 8,
    dashGap: 6,
};

const STYLE_LIMITS = {
    outlineWidth: [0.5, 3],
    haloWidth: [0.5, 3],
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
        if (ROUTE_LINE_STYLES.includes(value)) out[String(key)] = value;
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
    return ROUTE_LINE_STYLES.includes(routeStyle) ? routeStyle : 'full';
}

// Route-level style only. Stop markers belong to the route, not to one segment.
export function routeStyleFor(state, routeId) {
    const rid = String(routeId || '');
    const routeStyle = state && state.routeStyles ? state.routeStyles[rid] : null;
    return ROUTE_LINE_STYLES.includes(routeStyle) ? routeStyle : 'full';
}

// Outline and track styles draw their route markers as white shapes with a
// colored outline. Dashed, halo, and full-color routes keep colored markers.
export function usesOutlineMarkerStyle(style) {
    return style === 'outline' || style === 'track';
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

// Halo style: a solid outer casing with a translucent core inside. The halo
// width sets the solid outer casing thickness on each side; the translucent
// core stays at the base width so route lanes stay aligned.
export function haloWidths(baseWidth, haloWidth) {
    const base = Number.isFinite(Number(baseWidth)) ? Number(baseWidth) : 4;
    const opts = sanitizeLineStyleOptions({ haloWidth });
    return { halo: base + 2 * opts.haloWidth, casing: base };
}

// SVG stroke layers, painted bottom to top. Outline uses a colored line below
// and a narrower white line above. Track adds colored dashes in the center.
// Halo paints a solid same-color outer line first, then a narrower white
// overlay at 0.72 opacity. Over the solid casing that gives the same tint as
// 28% route color over white, so the outside is solid and the inside is
// translucent.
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
    if (style === 'track') {
        const { outer, inner } = outlineWidths(base, opts.outlineWidth);
        const dashWidth = Math.max(0.6, Math.min(opts.outlineWidth, inner * 0.6));
        return [
            { color: stroke, width: outer, linecap: 'round', inner: false, opacity: 1, role: 'outer' },
            { color: '#ffffff', width: inner, linecap: 'round', inner: true, opacity: 1, role: 'inner' },
            {
                color: stroke,
                width: dashWidth,
                linecap: 'butt',
                inner: true,
                opacity: 1,
                role: 'dash',
                dashArray: `${opts.dashLength} ${opts.dashGap}`,
            },
        ];
    }
    if (style === 'halo') {
        const { halo, casing } = haloWidths(base, opts.haloWidth);
        return [
            { color: stroke, width: halo, linecap: 'round', inner: false, opacity: 1, role: 'casing' },
            { color: '#ffffff', width: casing, linecap: 'round', inner: true, opacity: 0.72, role: 'halo' },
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

// WCAG contrast helpers for route colours. Pills and route lists pick dark or
// light text from the fill brightness so every route number stays readable.
export function hexToRgb(value) {
    let s = String(value || '').trim().replace(/^#/, '');
    if (s.length === 3 && /^[0-9a-fA-F]{3}$/.test(s)) s = s.split('').map((c) => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

function relativeLuminance(rgb) {
    const channel = (v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

export function colorContrastRatio(a, b) {
    const ra = hexToRgb(a), rb = hexToRgb(b);
    if (!ra || !rb) return 1;
    const la = relativeLuminance(ra), lb = relativeLuminance(rb);
    const hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
}

export function readableTextColor(fill) {
    return colorContrastRatio(fill, '#ffffff') >= colorContrastRatio(fill, '#111111') ? '#ffffff' : '#111111';
}
