// demandLevels.js — the department's occupancy scale, and the capacity maths behind it.
//
// The department records load on a **5-point scale plus "5+"**, and describes a vehicle
// by its **seats and its total capacity** (owner, 2026-02-19). Both are the department's
// own numbers, so they live here as one pure mapping, shared by the report, the editors,
// the day animation and validation. NEVER duplicate these boundaries elsewhere: a second
// copy is how a level-3 route starts reading as level 4 in one screen and not another.
//
// WHAT IS STORED: `seated` and `capacity`. Nothing else. Standing room is DERIVED
// (capacity − seats) because the department knows the capacity it plans to, and asking
// for a floor area as well would invite the two to disagree.
//
// The 3-passengers-per-square-metre figure is NOT a stored field and NOT part of the
// model. It is a rule of thumb shown as a TOOLTIP in the vehicle editor, to help someone
// work out a capacity from a vehicle's floor area. `estimateCapacity()` is that helper.
// If a planner types a capacity directly, the tooltip is irrelevant.
//
// Bands (confirmed by the owner 2026-02-18, where S = seats, T = total capacity):
//   level 1       0            .. S/3            seats barely used
//   level 2       S/3          .. 2S/3           up to two thirds of seats
//   level 3       2S/3         .. S              up to and including all seats
//   level 4       S            .. S + (T-S)/2    seats full, up to half the standing space
//   level 5       S+(T-S)/2    .. T              up to maximum capacity
//   "5+"          T reached AND people left behind — a SERVICE OUTCOME, not a load
//
// "5+" is deliberately NOT a level in this module. It is derived from unmet demand
// (2.4.3), because the same head count of T is level 5 when everyone boarded and 5+ when
// somebody was refused. Keeping them apart is what stops a crowded-but-boarded bus being
// reported as unmet demand.

// Rule of thumb for the vehicle editor's tooltip. NOT a stored field, NOT a model input.
export const ESTIMATE_PAX_PER_M2 = 3;
export const ESTIMATE_NOTE =
    'Rule of thumb: about 3 standing passengers per square metre of free floor. ' +
    'Enter the capacity you plan to, not the floor area.';

export const LEVEL_MIN = 1;
export const LEVEL_MAX = 5;
export const PASS_UP_LABEL = '5+';

function nonNegative(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

// Stored fields -> the numbers everything else uses. Total is never below the seat
// count: a capacity typed as smaller than the seats is a data error, and treating it as
// "seats only" keeps the level scale honest instead of producing negative standing room.
//
// Deliberately does NOT return a `capacity` key: the typed capacity must survive into the
// persisted record unchanged, so the flag saying "this contradicts the seats" is still
// there next time it is loaded. Derived numbers live only in this return value.
export function vehicleCapacities(vehicle) {
    const v = vehicle || {};
    const seated = Math.floor(nonNegative(v.seated));
    const typed = Math.floor(nonNegative(v.capacity));
    const total = Math.max(seated, typed);
    return {
        seated,
        typedCapacity: typed,
        standing: total - seated,
        total,
        // Nothing was entered for capacity, so the vehicle is being treated as
        // seats-only. Validation surfaces this; it is not hidden.
        capacityMissing: typed <= 0,
        // A capacity smaller than the seat count is a contradiction, not a rounding.
        capacityBelowSeats: typed > 0 && typed < seated
    };
}

// Editor helper ONLY. Given a floor area, suggest a capacity to type in. Never stored:
// `normalizeVehicle` does not read `standingAreaM2` at all, so this cannot leak into a
// saved workspace.
export function estimateCapacity(seated, standingAreaM2, paxPerM2 = ESTIMATE_PAX_PER_M2) {
    const s = Math.floor(nonNegative(seated));
    const area = nonNegative(standingAreaM2);
    const per = Number(paxPerM2) > 0 ? Number(paxPerM2) : ESTIMATE_PAX_PER_M2;
    const standing = Math.floor(area * per);
    return { seated: s, standing, capacity: s + standing };
}

// The band table for one vehicle. Bands partition [0, T] with no gap and no overlap, so
// every head count maps to exactly one level. Level 1 includes 0; every other band is
// (min, max]. When standing room is 0 the level-4 and level-5 bands are zero-width, which
// is why assessLoad() caps a seats-only vehicle at level 3.
export function levelBands(vehicle) {
    const { seated: S, total: T } = vehicleCapacities(vehicle);
    const standing = T - S;
    const bands = [];
    const seatEdges = [S / 3, (2 * S) / 3, S];
    let prev = 0;
    for (let i = 0; i < 3; i++) {
        bands.push({ level: i + 1, min: prev, max: seatEdges[i], minInclusive: i === 0, maxInclusive: true });
        prev = seatEdges[i];
    }
    const halfStanding = S + standing / 2;
    bands.push({ level: 4, min: S, max: halfStanding, minInclusive: false, maxInclusive: true });
    bands.push({ level: 5, min: halfStanding, max: T, minInclusive: false, maxInclusive: true });
    return bands;
}

// The highest level a vehicle can actually reach. No standing room means it tops out at
// level 3, and that must never be silently reported as level 5.
export function maxReachableLevel(vehicle) {
    return vehicleCapacities(vehicle).standing > 0 ? LEVEL_MAX : 3;
}

export function assessLoad(load, vehicle) {
    const caps = vehicleCapacities(vehicle);
    const value = nonNegative(load);
    const maxLevel = maxReachableLevel(vehicle);
    let level = maxLevel;
    let matched = false;
    for (const band of levelBands(vehicle)) {
        const aboveMin = band.minInclusive ? value >= band.min : value > band.min;
        if (aboveMin && value <= band.max) { level = band.level; matched = true; break; }
    }
    return {
        level,
        load: value,
        seated: caps.seated,
        standing: caps.standing,
        total: caps.total,
        matchedBand: matched,
        // At or beyond physical capacity. Whether anyone was actually left behind is a
        // question for unmet demand, not for this function (see "5+" above).
        atCapacity: caps.total > 0 && value >= caps.total,
        overCapacity: value > caps.total,
        // Kept for the later vehicle-km / cost work, and not a user-facing number: the
        // department thinks in levels.
        loadFactor: caps.seated > 0 ? value / caps.seated : null
    };
}

export function loadLevel(load, vehicle) {
    return assessLoad(load, vehicle).level;
}

// Observed labels. The department records 1..5 and "5+"; parse both without inventing a
// level for "5+", because it carries the pass-up fact.
export function parseObservedLevel(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (s === PASS_UP_LABEL || s === '5 +' || s === '5plus' || s === '5 plus') {
        return { passUp: true, level: LEVEL_MAX, raw: s };
    }
    const n = Number(s);
    if (!Number.isFinite(n) || n < LEVEL_MIN || n > LEVEL_MAX) {
        return { passUp: false, level: null, raw: s };
    }
    return { passUp: false, level: Math.round(n), raw: s };
}

export function formatLevel(level, passUp = false) {
    if (passUp) return PASS_UP_LABEL;
    const n = Number(level);
    if (!Number.isFinite(n)) return '—';
    return String(Math.max(LEVEL_MIN, Math.min(LEVEL_MAX, Math.round(n))));
}

// Widths, for validation reporting: a level-4 band spans far more passengers than a
// level-3 band, so an exact match at 4 is weaker evidence than one at 3.
export function levelBandWidths(vehicle) {
    return levelBands(vehicle).map(b => ({ level: b.level, width: Math.max(0, b.max - b.min) }));
}
