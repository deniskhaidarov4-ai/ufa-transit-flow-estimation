// validateShift — the one entry point. Pure: no I/O, no clock, no globals.
//
// Roster first: the shift container is judged before any departure exists, so a plan can
// only be built inside a legal container.

import type {
  DriverDay,
  Finding,
  Metrics,
  Optimization,
  Segment,
  SegmentKind,
  Shift,
  ShiftRules,
  ValidationResult,
} from './types.ts';
import { assertValidRules, defaultCitySuburbanRules } from './rules.ts';
import { formatMinutes, overlapMinutes, toEpochMinutes } from './time.ts';
import { scoreBreakPlacement, toMinuteIntervals } from './score.ts';

export interface ValidateOptions {
  /** Reserved: callers may ask for the score only. The score is always computed today. */
  withOptimization?: boolean;
}

interface Prepared {
  index: number;
  kind: SegmentKind;
  start: number;
  end: number;
  minutes: number;
}

const ZERO_METRICS: Metrics = {
  shiftMinutes: 0,
  drivingMinutes: 0,
  drivingBreakMinutes: 0,
  drivingBreakParts: 0,
  mealMinutes: 0,
  splitShiftBreakMinutes: 0,
  dailyRestMinutes: null,
  reducedRestCount: 0,
};

const ZERO_OPTIMIZATION: Optimization = {
  peakBreakMinutes: 0,
  offPeakBreakMinutes: 0,
  score: 0,
};

function finding(
  code: string,
  severity: Finding['severity'],
  message: string,
  actual: number,
  limit: number,
  segmentIndexes: number[],
): Finding {
  return { code, severity, message, actual, limit, segmentIndexes: segmentIndexes.slice() };
}

/** The whole day, judged. `valid` is true only when no error finding exists. */
export function validateShift(
  day: DriverDay,
  rules: ShiftRules = defaultCitySuburbanRules,
  _options: ValidateOptions = {},
): ValidationResult {
  assertValidRules(rules);

  const findings: Finding[] = [];
  const shift: Shift | undefined = day?.shift;
  const segments: Segment[] = shift && Array.isArray(shift.segments) ? shift.segments : [];

  if (!shift || segments.length === 0) {
    findings.push(finding('SHIFT_EMPTY', 'error',
      'The shift has no segments, so there is nothing to judge.', 0, 1, []));
    return { valid: false, findings, metrics: { ...ZERO_METRICS }, optimization: { ...ZERO_OPTIMIZATION } };
  }

  // ---- Structure: ordered, contiguous, non-empty -------------------------------------
  const prepared: Prepared[] = [];
  const structureErrors: Finding[] = [];
  segments.forEach((segment, index) => {
    let start = 0;
    let end = 0;
    try {
      start = toEpochMinutes(segment.start);
      end = toEpochMinutes(segment.end);
    } catch (error) {
      structureErrors.push(finding('INVALID_TIMESTAMP', 'error', (error as Error).message, 0, 0, [index]));
      return;
    }
    if (end <= start) {
      structureErrors.push(finding('SHIFT_SEGMENT_INVALID', 'error',
        `Segment ${index} (${segment.kind}) ends at or before it starts.`, end - start, 1, [index]));
      return;
    }
    prepared.push({ index, kind: segment.kind, start, end, minutes: end - start });
  });

  for (let i = 1; i < prepared.length; i += 1) {
    const previous = prepared[i - 1]!;
    const current = prepared[i]!;
    if (current.start !== previous.end) {
      structureErrors.push(finding('SHIFT_SEGMENTS_NOT_CONTIGUOUS', 'error',
        `Segment ${current.index} starts at ${formatMinutes(current.start - previous.end)} `
        + `${current.start > previous.end ? 'after' : 'before'} segment ${previous.index} ends. `
        + 'Segments must be ordered, non-overlapping and contiguous.',
        current.start - previous.end, 0, [previous.index, current.index]));
    }
  }

  if (structureErrors.length) {
    return {
      valid: false,
      findings: [...structureErrors],
      metrics: { ...ZERO_METRICS },
      optimization: { ...ZERO_OPTIMIZATION },
    };
  }

  const first = prepared[0]!;
  const last = prepared[prepared.length - 1]!;
  const shiftStart = first.start;
  const shiftEnd = last.end;
  const shiftMinutes = shiftEnd - shiftStart;

  const minutesOf = (kind: SegmentKind): number =>
    prepared.reduce((sum, part) => (part.kind === kind ? sum + part.minutes : sum), 0);
  const partsOf = (kind: SegmentKind): Prepared[] => prepared.filter(part => part.kind === kind);

  const drivingMinutes = minutesOf('driving');
  const drivingBreakMinutes = minutesOf('break');
  const mealSegments = partsOf('meal');
  const splitSegments = partsOf('splitShiftBreak');

  // ---- Hard constraint: shift too long -----------------------------------------------
  if (shiftMinutes > rules.maxShiftMinutes) {
    findings.push(finding('SHIFT_TOO_LONG', 'error',
      `The shift lasts ${formatMinutes(shiftMinutes)}; the limit is ${formatMinutes(rules.maxShiftMinutes)}.`,
      shiftMinutes, rules.maxShiftMinutes, prepared.map(part => part.index)));
  }

  // ---- Hard constraint: driving-break state machine ----------------------------------
  const { triggerAfterDrivingMinutes, totalMinutes, minPartMinutes, splittable } = rules.drivingBreak;
  let drivingAccum = 0;
  let breakAccum = 0;
  let drivingBreakParts = 0;
  let peakDrivingAccum = 0;
  const lateIndexes: number[] = [];
  const shortPartIndexes: number[] = [];
  let shortestPart = Number.POSITIVE_INFINITY;

  for (const part of prepared) {
    if (part.kind === 'driving') {
      drivingAccum += part.minutes;
      peakDrivingAccum = Math.max(peakDrivingAccum, drivingAccum);
      if (drivingAccum > triggerAfterDrivingMinutes) lateIndexes.push(part.index);
      continue;
    }
    if (part.kind === 'break') {
      const qualifies = splittable ? part.minutes >= minPartMinutes : part.minutes >= totalMinutes;
      if (qualifies) {
        drivingBreakParts += 1;
        breakAccum += part.minutes;
      } else {
        shortPartIndexes.push(part.index);
        shortestPart = Math.min(shortestPart, part.minutes);
      }
      if (breakAccum >= totalMinutes) {
        breakAccum = 0;
        drivingAccum = 0;
      }
      continue;
    }
    // A meal or a split-shift break is rest from driving, so it interrupts the driving
    // account. It does NOT count toward the 45-min driving-break account (see ASSUMPTIONS).
    if (part.minutes >= minPartMinutes) drivingAccum = 0;
  }

  if (lateIndexes.length) {
    findings.push(finding('DRIVING_BREAK_TOO_LATE', 'error',
      `Driving reached ${formatMinutes(peakDrivingAccum)} without a `
      + `${formatMinutes(totalMinutes)} break; a break is due after `
      + `${formatMinutes(triggerAfterDrivingMinutes)} of driving.`,
      peakDrivingAccum, triggerAfterDrivingMinutes, lateIndexes));
  }
  if (shortPartIndexes.length) {
    const floor = splittable ? minPartMinutes : totalMinutes;
    findings.push(finding('DRIVING_BREAK_PART_TOO_SHORT', 'error',
      `A break part lasts ${formatMinutes(shortestPart)}; the minimum part is ${formatMinutes(floor)}.`,
      Number.isFinite(shortestPart) ? shortestPart : 0, floor, shortPartIndexes));
  }

  // ---- Hard constraint: split shift ---------------------------------------------------
  const splitShiftBreakMinutes = minutesOf('splitShiftBreak');
  const splitShiftUsed = splitShiftBreakMinutes > 0;
  if (splitShiftUsed) {
    if (!rules.splitShift.enabled) {
      findings.push(finding('SPLIT_SHIFT_NOT_ALLOWED', 'error',
        'The rules do not allow a split shift on this day.', splitShiftBreakMinutes, 0,
        splitSegments.map(part => part.index)));
    }
    const firstSplit = splitSegments[0]!;
    const offset = firstSplit.start - shiftStart;
    if (offset > rules.splitShift.maxBreakStartOffsetMinutes) {
      findings.push(finding('SPLIT_SHIFT_BREAK_TOO_LATE', 'error',
        `The split-shift break starts ${formatMinutes(offset)} after the shift begins; it must start within `
        + `${formatMinutes(rules.splitShift.maxBreakStartOffsetMinutes)}.`,
        offset, rules.splitShift.maxBreakStartOffsetMinutes, splitSegments.map(part => part.index)));
    }
    if (splitShiftBreakMinutes > rules.splitShift.maxBreakTotalMinutes) {
      findings.push(finding('SPLIT_SHIFT_BREAK_TOO_LONG', 'error',
        `The split-shift break lasts ${formatMinutes(splitShiftBreakMinutes)}; the limit is `
        + `${formatMinutes(rules.splitShift.maxBreakTotalMinutes)}.`,
        splitShiftBreakMinutes, rules.splitShift.maxBreakTotalMinutes,
        splitSegments.map(part => part.index)));
    }
  }

  // ---- Hard constraint: driving too long ----------------------------------------------
  const drivingLimit = splitShiftUsed && rules.splitShift.enabled
    ? rules.maxDrivingMinutesWhenSplitShift
    : rules.maxDrivingMinutes;
  if (drivingMinutes > drivingLimit) {
    const extension = rules.operational.allowInValidation
      ? rules.operational.drivingExtensionMaxMinutes
      : 0;
    if (rules.operational.allowInValidation && drivingMinutes <= drivingLimit + extension) {
      findings.push(finding('OPERATIONAL_DRIVING_EXTENSION', 'warning',
        `Driving is ${formatMinutes(drivingMinutes)}, which is over the `
        + `${formatMinutes(drivingLimit)} limit but inside the opt-in operational extension of `
        + `${formatMinutes(extension)}.`, drivingMinutes, drivingLimit,
        partsOf('driving').map(part => part.index)));
    } else {
      findings.push(finding('DRIVING_TOO_LONG', 'error',
        `Driving is ${formatMinutes(drivingMinutes)}; the limit is ${formatMinutes(drivingLimit)}`
        + `${splitShiftUsed ? ' for a split shift' : ''}.`, drivingMinutes, drivingLimit,
        partsOf('driving').map(part => part.index)));
    }
  }

  // ---- Hard constraint: meal break ----------------------------------------------------
  const shiftOverMealLine = shiftMinutes > rules.mealBreak.requiredIfShiftExceedsMinutes;
  let mealMinutes = minutesOf('meal');
  let mealIndexes = mealSegments.map(part => part.index);
  if (shiftOverMealLine && mealMinutes === 0) {
    // One long break is the meal on many rosters. A break at or above the meal minimum
    // can stand in for a `meal` segment (see ASSUMPTIONS).
    const fallback = partsOf('break')
      .filter(part => part.minutes >= rules.mealBreak.minMinutes)
      .sort((a, b) => b.minutes - a.minutes)[0];
    if (fallback) {
      mealMinutes = fallback.minutes;
      mealIndexes = [fallback.index];
    }
  }
  if (shiftOverMealLine) {
    if (mealMinutes < rules.mealBreak.minMinutes) {
      findings.push(finding('MEAL_BREAK_TOO_SHORT', 'error',
        `The shift lasts ${formatMinutes(shiftMinutes)}, so it owes a meal of at least `
        + `${formatMinutes(rules.mealBreak.minMinutes)}; the meal is ${formatMinutes(mealMinutes)}.`,
        mealMinutes, rules.mealBreak.minMinutes, mealIndexes));
    } else if (mealMinutes > rules.mealBreak.maxMinutes) {
      findings.push(finding('MEAL_BREAK_TOO_LONG', 'error',
        `The meal lasts ${formatMinutes(mealMinutes)}; the limit is `
        + `${formatMinutes(rules.mealBreak.maxMinutes)}.`,
        mealMinutes, rules.mealBreak.maxMinutes, mealIndexes));
    }
    // A shift over maySplitIfShiftExceedsMinutes may take the meal in two or more parts,
    // with the same total bounds. Nothing else to reject.
  }

  // ---- Hard constraint: daily rest ----------------------------------------------------
  let dailyRestMinutes: number | null = null;
  let reducedRestCount = 0;
  if (day.nextShiftStart !== undefined) {
    let nextStart: number;
    try {
      nextStart = toEpochMinutes(day.nextShiftStart);
    } catch (error) {
      findings.push(finding('INVALID_TIMESTAMP', 'error', (error as Error).message, 0, 0, []));
      nextStart = shiftEnd;
    }
    const rest = nextStart - shiftEnd;
    dailyRestMinutes = rest;
    const { minMinutes, reducedMinMinutes, reducedMaxCount, split } = rules.dailyRest;
    const splitParts = day.dailyRestSplit;
    const splitOk = Boolean(splitParts)
      && (splitParts!.firstPartMinutes >= split.firstPartMinMinutes)
      && (splitParts!.lastPartMinutes >= split.lastPartMinMinutes);

    if (rest < reducedMinMinutes) {
      if (!splitOk) {
        findings.push(finding('DAILY_REST_TOO_SHORT', 'error',
          `The daily rest is ${formatMinutes(rest)}; the minimum is ${formatMinutes(minMinutes)}.`,
          rest, minMinutes, []));
      }
    } else if (rest < minMinutes) {
      if (splitOk) {
        // Split rest satisfies the rule as two parts.
      } else {
        reducedRestCount = 1;
        const overCount = reducedMaxCount !== null && reducedRestCount > reducedMaxCount;
        findings.push(overCount
          ? finding('DAILY_REST_TOO_SHORT', 'error',
            `The rest is reduced to ${formatMinutes(rest)} and the reduction allowance is used up `
            + `(${reducedMaxCount} allowed).`, rest, minMinutes, [])
          : finding('DAILY_REST_REDUCED', 'warning',
            `The daily rest is reduced to ${formatMinutes(rest)}; the rule is `
            + `${formatMinutes(minMinutes)}, with a reduction floor of `
            + `${formatMinutes(reducedMinMinutes)}.`, rest, minMinutes, []));
      }
    }
  }

  // ---- Soft constraint: where the breaks sit ------------------------------------------
  let peaks: { start: number; end: number }[] = [];
  try {
    peaks = toMinuteIntervals(day.context?.peakPeriods, toEpochMinutes);
  } catch (error) {
    findings.push(finding('INVALID_PEAK_PERIOD', 'error', (error as Error).message, 0, 0, []));
    peaks = [];
  }
  const restWindows = prepared
    .filter(part => part.kind === 'break' || part.kind === 'meal' || part.kind === 'splitShiftBreak')
    .map(part => ({ start: part.start, end: part.end }));
  const optimization = scoreBreakPlacement(restWindows, peaks);
  const totalRest = optimization.peakBreakMinutes + optimization.offPeakBreakMinutes;
  if (totalRest > 0 && optimization.peakBreakMinutes > totalRest * 0.2) {
    const share = Math.round((optimization.peakBreakMinutes / totalRest) * 100);
    findings.push(finding('BREAKS_IN_PEAK_PERIOD', 'warning',
      `${formatMinutes(optimization.peakBreakMinutes)} of the ${formatMinutes(totalRest)} of break time `
      + `(${share}%) falls inside a peak period. Move a break out of the peak to score better.`,
      optimization.peakBreakMinutes, Math.floor(totalRest * 0.2), []));
  }

  const metrics: Metrics = {
    shiftMinutes,
    drivingMinutes,
    drivingBreakMinutes,
    drivingBreakParts,
    mealMinutes,
    splitShiftBreakMinutes,
    dailyRestMinutes,
    reducedRestCount,
  };

  return {
    valid: findings.every(entry => entry.severity !== 'error'),
    findings,
    metrics,
    optimization,
  };
}

/** Kept exported so a caller can price one candidate break window without a full shift. */
export { overlapMinutes };
