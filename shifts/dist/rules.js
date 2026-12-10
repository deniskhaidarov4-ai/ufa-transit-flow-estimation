// The rule sets. Every number the engine applies lives here, as a default in a plain
// object. Nothing is hardcoded in the validator; a caller may pass any ShiftRules.
//
// TODO(weekly): the weekly limits attach here — 56 h of driving per week, 90 h over two
// weeks, a 45 h weekly rest (24 h reduced), and the "no more than N times per week"
// frequency rules. They need a week of days, not one DriverDay.
/** The city and suburban preset: the regulation's own numbers. */
export const defaultCitySuburbanRules = {
    id: 'city-suburban',
    version: '1.0.0',
    maxShiftMinutes: 720,
    maxDrivingMinutes: 540,
    maxDrivingMinutesWhenSplitShift: 600,
    drivingBreak: {
        triggerAfterDrivingMinutes: 270,
        totalMinutes: 45,
        minPartMinutes: 10,
        splittable: true,
    },
    splitShift: {
        enabled: true,
        maxBreakStartOffsetMinutes: 300,
        maxBreakTotalMinutes: 180,
    },
    mealBreak: {
        requiredIfShiftExceedsMinutes: 240,
        minMinutes: 30,
        maxMinutes: 120,
        maySplitIfShiftExceedsMinutes: 480,
    },
    dailyRest: {
        minMinutes: 660,
        reducedMinMinutes: 540,
        reducedMaxCount: null,
        split: {
            firstPartMinMinutes: 180,
            lastPartMinMinutes: 540,
        },
    },
    operational: {
        drivingExtensionMaxMinutes: 60,
        allowInValidation: false,
    },
};
/**
 * The general preset: a driving break is one uninterrupted block of the full length, so
 * parts below 45 min do not count. It exists to prove the rules are data, not code.
 */
export const defaultGeneralRules = {
    ...defaultCitySuburbanRules,
    id: 'general',
    version: '1.0.0',
    drivingBreak: {
        triggerAfterDrivingMinutes: 270,
        totalMinutes: 45,
        minPartMinutes: 45,
        splittable: false,
    },
};
const isInt = (value) => typeof value === 'number' && Number.isInteger(value);
/**
 * Reject a rules object that cannot describe a legal day. Returns the problems; the
 * caller decides whether to throw. Checks only structure and internal order, never the
 * real-world truth of a number the owner typed.
 */
export function rulesProblems(rules) {
    const problems = [];
    if (rules === null || typeof rules !== 'object')
        return ['the rules must be an object'];
    const r = rules;
    const need = (label, value, positive) => {
        if (!isInt(value))
            problems.push(`${label} must be an integer number of minutes`);
        else if (positive && value <= 0)
            problems.push(`${label} must be greater than 0`);
        else if (!positive && value < 0)
            problems.push(`${label} must not be negative`);
    };
    if (typeof r.id !== 'string' || !r.id)
        problems.push('id must be a non-empty string');
    if (typeof r.version !== 'string' || !r.version)
        problems.push('version must be a non-empty string');
    need('maxShiftMinutes', r.maxShiftMinutes, true);
    need('maxDrivingMinutes', r.maxDrivingMinutes, true);
    need('maxDrivingMinutesWhenSplitShift', r.maxDrivingMinutesWhenSplitShift, true);
    if (isInt(r.maxDrivingMinutes) && isInt(r.maxShiftMinutes)
        && r.maxDrivingMinutes > r.maxShiftMinutes) {
        problems.push('maxDrivingMinutes must not exceed maxShiftMinutes');
    }
    if (isInt(r.maxDrivingMinutesWhenSplitShift) && isInt(r.maxDrivingMinutes)
        && r.maxDrivingMinutesWhenSplitShift < r.maxDrivingMinutes) {
        problems.push('maxDrivingMinutesWhenSplitShift must not be below maxDrivingMinutes');
    }
    const b = r.drivingBreak;
    if (!b)
        problems.push('drivingBreak is required');
    else {
        need('drivingBreak.triggerAfterDrivingMinutes', b.triggerAfterDrivingMinutes, true);
        need('drivingBreak.totalMinutes', b.totalMinutes, true);
        need('drivingBreak.minPartMinutes', b.minPartMinutes, true);
        if (isInt(b.minPartMinutes) && isInt(b.totalMinutes) && b.minPartMinutes > b.totalMinutes) {
            problems.push('drivingBreak.minPartMinutes must not exceed drivingBreak.totalMinutes');
        }
        if (typeof b.splittable !== 'boolean')
            problems.push('drivingBreak.splittable must be a boolean');
    }
    const s = r.splitShift;
    if (!s)
        problems.push('splitShift is required');
    else {
        if (typeof s.enabled !== 'boolean')
            problems.push('splitShift.enabled must be a boolean');
        need('splitShift.maxBreakStartOffsetMinutes', s.maxBreakStartOffsetMinutes, true);
        need('splitShift.maxBreakTotalMinutes', s.maxBreakTotalMinutes, true);
    }
    const m = r.mealBreak;
    if (!m)
        problems.push('mealBreak is required');
    else {
        need('mealBreak.requiredIfShiftExceedsMinutes', m.requiredIfShiftExceedsMinutes, true);
        need('mealBreak.minMinutes', m.minMinutes, true);
        need('mealBreak.maxMinutes', m.maxMinutes, true);
        need('mealBreak.maySplitIfShiftExceedsMinutes', m.maySplitIfShiftExceedsMinutes, true);
        if (isInt(m.minMinutes) && isInt(m.maxMinutes) && m.minMinutes > m.maxMinutes) {
            problems.push('mealBreak.minMinutes must not exceed mealBreak.maxMinutes');
        }
    }
    const d = r.dailyRest;
    if (!d)
        problems.push('dailyRest is required');
    else {
        need('dailyRest.minMinutes', d.minMinutes, true);
        need('dailyRest.reducedMinMinutes', d.reducedMinMinutes, true);
        if (isInt(d.reducedMinMinutes) && isInt(d.minMinutes)
            && d.reducedMinMinutes > d.minMinutes) {
            problems.push('dailyRest.reducedMinMinutes must not exceed dailyRest.minMinutes');
        }
        if (d.reducedMaxCount !== null && (!isInt(d.reducedMaxCount) || d.reducedMaxCount < 0)) {
            problems.push('dailyRest.reducedMaxCount must be a non-negative integer or null');
        }
        if (!d.split)
            problems.push('dailyRest.split is required');
        else {
            need('dailyRest.split.firstPartMinMinutes', d.split.firstPartMinMinutes, true);
            need('dailyRest.split.lastPartMinMinutes', d.split.lastPartMinMinutes, true);
        }
    }
    const o = r.operational;
    if (!o)
        problems.push('operational is required');
    else {
        need('operational.drivingExtensionMaxMinutes', o.drivingExtensionMaxMinutes, false);
        if (typeof o.allowInValidation !== 'boolean') {
            problems.push('operational.allowInValidation must be a boolean');
        }
    }
    return problems;
}
/** Throw a RangeError when the rules cannot describe a legal day. */
export function assertValidRules(rules) {
    const problems = rulesProblems(rules);
    if (problems.length)
        throw new RangeError(`Invalid ShiftRules: ${problems.join('; ')}`);
}
