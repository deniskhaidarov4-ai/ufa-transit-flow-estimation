// trackModel.js — the stored shape of custom track geometry and its curve rules.
//
// A LINE is geometry on its own: { id, name, mode, corners }. A corner is { lat, lon, radiusM }.
// Routes pick a line of their own mode (route.lineId), and several routes may share one line.
// The curve rules per custom mode say the hard minimum radius, the transition (spiral) time and
// the speed allowed by radius. Trolleybus and bus are not track modes: they share road geometry.
//
// Stored geometry is ONLY corners and radii. Straights, arcs and spirals are derived on every
// read by trackCurves.js, so changing a radius or a rule never leaves a stale polyline behind.
import { normalizeMode } from './transitModes.js';

export const TRACK_MODES = ['tram', 'railroad', 'subway', 'ferry'];
export const RULE_MODES = ['tram', 'railroad', 'subway'];

// Rule table per custom mode (owner, 2026-12-19). `minRadiusM` is a hard minimum and is NOT a
// speed row. Ferry has no rules: sharp corners are allowed and speed is not capped by a curve.
const DEFAULT_RULES = {
    tram: {
        minRadiusM: 25,
        transitionSeconds: 2,
        speedByRadius: [
            { radiusM: 25, speedKmH: 25 },
            { radiusM: 50, speedKmH: 35 },
            { radiusM: 100, speedKmH: 50 }
        ]
    },
    railroad: {
        minRadiusM: 300,
        transitionSeconds: 3,
        speedByRadius: [
            { radiusM: 300, speedKmH: 86 },
            { radiusM: 600, speedKmH: 122 },
            { radiusM: 1000, speedKmH: 157 }
        ]
    },
    subway: {
        minRadiusM: 200,
        transitionSeconds: 3,
        speedByRadius: [
            { radiusM: 200, speedKmH: 70 },
            { radiusM: 400, speedKmH: 99 },
            { radiusM: 800, speedKmH: 140 }
        ]
    }
};

export function defaultCurveRules() {
    return JSON.parse(JSON.stringify(DEFAULT_RULES));
}

// Speed used to draw and project a line: the route's own speed, else the workspace speed.
export function routeDesignSpeedKmH(route, fallbackKmH) {
    const own = Number(route && route.speedKmH);
    if (Number.isFinite(own) && own > 0) return own;
    const fallback = Number(fallbackKmH);
    return Number.isFinite(fallback) && fallback > 0 ? fallback : 20;
}

function finitePositive(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function finiteNonNegative(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

// One row is valid only when its radius is at or above the mode's hard minimum. A row below the
// minimum is refused here, so a stored rule table can never contain one.
export function validateCurveRule(mode, rule) {
    const wanted = normalizeMode(mode);
    if (!RULE_MODES.includes(wanted)) return { ok: false, reason: `${wanted} has no curve rules` };
    const minRadiusM = finitePositive(rule && rule.minRadiusM);
    if (minRadiusM === null) return { ok: false, reason: 'minimum radius must be greater than zero' };
    const transitionSeconds = finiteNonNegative(rule && rule.transitionSeconds);
    if (transitionSeconds === null) return { ok: false, reason: 'transition time must be zero or more seconds' };
    if (transitionSeconds > 30) return { ok: false, reason: 'transition time above 30 seconds is not realistic' };
    const rows = Array.isArray(rule && rule.speedByRadius) ? rule.speedByRadius : [];
    if (!rows.length) return { ok: false, reason: 'at least one speed row is required' };
    const seen = new Set();
    const cleanRows = [];
    for (const row of rows) {
        const radiusM = finitePositive(row && row.radiusM);
        const speedKmH = finitePositive(row && row.speedKmH);
        if (radiusM === null || speedKmH === null) return { ok: false, reason: 'each speed row needs a radius and a speed above zero' };
        if (radiusM < minRadiusM) return { ok: false, reason: `a speed row at ${radiusM} m is below the ${minRadiusM} m minimum` };
        if (seen.has(radiusM)) return { ok: false, reason: `two speed rows share the radius ${radiusM} m` };
        seen.add(radiusM);
        cleanRows.push({ radiusM, speedKmH });
    }
    cleanRows.sort((a, b) => a.radiusM - b.radiusM);
    for (let i = 1; i < cleanRows.length; i++) {
        if (cleanRows[i].speedKmH < cleanRows[i - 1].speedKmH) {
            return { ok: false, reason: 'speed must not fall as the radius grows' };
        }
    }
    return { ok: true, rule: { minRadiusM, transitionSeconds, speedByRadius: cleanRows } };
}

export function normalizeCurveRules(raw) {
    const out = defaultCurveRules();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const mode of RULE_MODES) {
        if (!(mode in raw)) continue;
        const checked = validateCurveRule(mode, raw[mode]);
        // An invalid stored/resumed block falls back to the mode's default rather than dropping
        // the table: a broken editor write must not remove the rules for a whole mode.
        if (checked.ok) out[mode] = checked.rule;
    }
    return out;
}

export function defaultTrackLineName(mode, lines) {
    const existing = Array.isArray(lines) ? lines : [];
    const base = `${normalizeMode(mode)} line`;
    for (let n = 1; n < 10000; n++) {
        const name = `${base} ${n}`;
        if (!existing.some(l => l && l.name === name)) return name;
    }
    return base;
}

export function newTrackLineId() {
    return `line_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeConnection(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lineId = typeof raw.lineId === 'string' ? raw.lineId.trim() : '';
    const at = raw.at === 'start' || raw.at === 'end' || raw.at === 'interior' ? raw.at : null;
    const chainageM = Number(raw.chainageM);
    if (!lineId || !at || !Number.isFinite(chainageM) || chainageM < 0) return null;
    return { lineId, at, chainageM };
}

export function normalizeTrackLines(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const usedIds = new Set();
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const mode = normalizeMode(item.mode);
        if (!TRACK_MODES.includes(mode)) continue;
        const corners = [];
        for (const c of Array.isArray(item.corners) ? item.corners : []) {
            if (!c || typeof c !== 'object') continue;
            const lat = Number(c.lat);
            const lon = Number(c.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
            const radiusM = mode === 'ferry' ? null : finitePositive(c.radiusM);
            const corner = { lat, lon, radiusM };
            const connection = normalizeConnection(c.connection);
            if (connection) corner.connection = connection;
            corners.push(corner);
        }
        if (corners.length < 2) continue;
        let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : newTrackLineId();
        while (usedIds.has(id)) id = newTrackLineId();
        usedIds.add(id);
        const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : defaultTrackLineName(mode, out);
        out.push({ id, name, mode, corners });
    }
    // A connection is valid only when it points to another existing line of the same mode.
    // Broken references are dropped; the stored coordinate stays where it was.
    const byId = new Map(out.map(line => [line.id, line]));
    for (const line of out) {
        for (const corner of line.corners) {
            const connection = corner.connection;
            if (!connection) continue;
            const target = connection.lineId === line.id ? null : byId.get(connection.lineId);
            if (!target || target.mode !== line.mode) delete corner.connection;
        }
    }
    return out;
}
