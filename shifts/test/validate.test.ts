import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultCitySuburbanRules,
  defaultGeneralRules,
  assertValidRules,
  validateShift,
  type Segment,
  type SegmentKind,
  type Shift,
  type ShiftRules,
} from '../src/index.ts';

// One UTC day, so minute arithmetic is exact in every time zone.
const BASE = Date.UTC(2026, 0, 5, 7, 0, 0);
const at = (minutes: number): string => new Date(BASE + minutes * 60_000).toISOString();

function build(id: string, parts: Array<[SegmentKind, number]>): Shift {
  const segments: Segment[] = [];
  let cursor = 0;
  for (const [kind, minutes] of parts) {
    segments.push({ kind, start: at(cursor), end: at(cursor + minutes) });
    cursor += minutes;
  }
  return { id, segments };
}

const codesOf = (result: ReturnType<typeof validateShift>): string[] =>
  result.findings.map(entry => entry.code);

const shiftEnd = (shift: Shift): number => Date.parse(shift.segments[shift.segments.length - 1]!.end);

const COMPLIANT = build('compliant-8h', [
  ['otherWork', 15], ['driving', 240], ['break', 45], ['driving', 180],
]);

test('a compliant simple shift: 8 h of work, 7 h of driving, one 45-min break', () => {
  const result = validateShift({ shift: COMPLIANT }, defaultCitySuburbanRules);
  assert.equal(result.valid, true, JSON.stringify(result.findings));
  assert.equal(result.metrics.shiftMinutes, 480);
  assert.equal(result.metrics.drivingMinutes, 420);
  assert.equal(result.metrics.drivingBreakMinutes, 45);
  assert.equal(result.metrics.drivingBreakParts, 1);
  assert.equal(result.metrics.mealMinutes, 45, 'the long break stands in for the meal');
});

test('4 h 50 min of driving with no break is DRIVING_BREAK_TOO_LATE', () => {
  const shift = build('late-break', [['driving', 290], ['meal', 30]]);
  const result = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('DRIVING_BREAK_TOO_LATE'), codesOf(result).join(', '));
});

test('45 min taken as 5 x 9 min: each part is below the 10-min floor', () => {
  const parts: Array<[SegmentKind, number]> = [['driving', 240]];
  for (let i = 0; i < 5; i += 1) parts.push(['break', 9], ['otherWork', 1]);
  parts.push(['driving', 40], ['meal', 30]);
  const result = validateShift({ shift: build('five-nines', parts) }, defaultCitySuburbanRules);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('DRIVING_BREAK_PART_TOO_SHORT'), codesOf(result).join(', '));
  assert.equal(result.metrics.drivingBreakParts, 0);
});

test('45 min taken as 3 x 15 min: valid in the city preset, invalid in the general preset', () => {
  const shift = build('three-fifteens', [
    ['driving', 240], ['break', 15],
    ['driving', 15], ['break', 15],
    ['driving', 15], ['break', 15],
    ['meal', 30],
  ]);
  const city = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(city.valid, true, JSON.stringify(city.findings));
  assert.equal(city.metrics.drivingBreakParts, 3);

  const general = validateShift({ shift }, defaultGeneralRules);
  assert.equal(general.valid, false);
  assert.ok(codesOf(general).includes('DRIVING_BREAK_PART_TOO_SHORT'), codesOf(general).join(', '));
});

test('9 h 30 min of driving in a non-split shift is DRIVING_TOO_LONG', () => {
  const shift = build('non-split-9h30', [
    ['otherWork', 15], ['driving', 240], ['break', 45],
    ['driving', 240], ['break', 45], ['driving', 90],
    ['meal', 30], ['otherWork', 15],
  ]);
  const result = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('DRIVING_TOO_LONG'), codesOf(result).join(', '));
  assert.ok(!codesOf(result).includes('SHIFT_TOO_LONG'), '720 min is exactly the shift limit');
});

test('9 h 30 min of driving in a split shift is valid: the 10 h allowance applies', () => {
  const shift = build('split-9h30', [
    ['driving', 270], ['splitShiftBreak', 60],
    ['driving', 270], ['break', 45],
    ['driving', 30], ['meal', 30],
  ]);
  const result = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(result.valid, true, JSON.stringify(result.findings));
  assert.equal(result.metrics.drivingMinutes, 570);
  assert.equal(result.metrics.splitShiftBreakMinutes, 60);
  assert.equal(result.metrics.shiftMinutes, 705);
});

test('a split-shift break that starts 5 h 30 min into the shift is too late', () => {
  const shift = build('split-late', [
    ['driving', 240], ['break', 45], ['otherWork', 45],
    ['splitShiftBreak', 60], ['meal', 30],
  ]);
  const result = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('SPLIT_SHIFT_BREAK_TOO_LATE'), codesOf(result).join(', '));
});

test('a 4 h split-shift break is too long under the city preset', () => {
  const shift = build('split-long', [
    ['driving', 120], ['break', 45], ['splitShiftBreak', 240], ['meal', 30],
  ]);
  const result = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('SPLIT_SHIFT_BREAK_TOO_LONG'), codesOf(result).join(', '));
});

test('a 13 h shift is SHIFT_TOO_LONG', () => {
  const shift = build('13h', [
    ['driving', 240], ['break', 45], ['driving', 240], ['otherWork', 225], ['meal', 30],
  ]);
  const result = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('SHIFT_TOO_LONG'), codesOf(result).join(', '));
  assert.equal(result.metrics.shiftMinutes, 780);
});

test('a 6 h shift with a 20-min meal is MEAL_BREAK_TOO_SHORT', () => {
  const shift = build('short-meal', [
    ['driving', 240], ['break', 45], ['driving', 60], ['meal', 20], ['otherWork', 35],
  ]);
  const result = validateShift({ shift }, defaultCitySuburbanRules);
  assert.equal(result.metrics.shiftMinutes, 400);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('MEAL_BREAK_TOO_SHORT'), codesOf(result).join(', '));
});

test('a 10 h 30 min daily rest is legal as a reduction; 8 h is too short', () => {
  const end = shiftEnd(COMPLIANT);
  const ok = validateShift(
    { shift: COMPLIANT, nextShiftStart: new Date(end + 630 * 60_000).toISOString() },
    defaultCitySuburbanRules,
  );
  assert.equal(ok.valid, true, JSON.stringify(ok.findings));
  assert.equal(ok.metrics.dailyRestMinutes, 630);
  assert.equal(ok.metrics.reducedRestCount, 1);
  assert.ok(codesOf(ok).includes('DAILY_REST_REDUCED'));

  const short = validateShift(
    { shift: COMPLIANT, nextShiftStart: new Date(end + 480 * 60_000).toISOString() },
    defaultCitySuburbanRules,
  );
  assert.equal(short.valid, false);
  assert.ok(codesOf(short).includes('DAILY_REST_TOO_SHORT'), codesOf(short).join(', '));
});

test('nothing is hardcoded: the same 620-min day fails a 600-min shift rule', () => {
  const shift = build('620-min', [
    ['driving', 240], ['break', 45], ['driving', 180], ['meal', 30], ['otherWork', 125],
  ]);
  assert.equal(validateShift({ shift }, defaultCitySuburbanRules).valid, true);

  const custom: ShiftRules = { ...structuredClone(defaultCitySuburbanRules), maxShiftMinutes: 600 };
  const result = validateShift({ shift }, custom);
  assert.equal(result.valid, false);
  assert.ok(codesOf(result).includes('SHIFT_TOO_LONG'), codesOf(result).join(', '));
});

test('the operational extension turns a long driving day into a warning, when opted in', () => {
  const shift = build('extension', [
    ['otherWork', 15], ['driving', 240], ['break', 45],
    ['driving', 240], ['break', 45], ['driving', 90],
    ['meal', 30], ['otherWork', 15],
  ]);
  const strict: ShiftRules = structuredClone(defaultCitySuburbanRules);
  strict.operational.allowInValidation = false;
  assert.equal(validateShift({ shift }, strict).valid, false);

  const lenient: ShiftRules = structuredClone(defaultCitySuburbanRules);
  lenient.operational.allowInValidation = true;
  const result = validateShift({ shift }, lenient);
  assert.equal(result.valid, true, JSON.stringify(result.findings));
  const extension = result.findings.find(entry => entry.code === 'OPERATIONAL_DRIVING_EXTENSION');
  assert.ok(extension, 'the extension must be reported');
  assert.equal(extension?.severity, 'warning');
});

test('scoring: a break outside the peak scores higher than the same break inside it', () => {
  const peak = { start: at(0), end: at(150) }; // 07:00-09:30
  const outside = build('break-outside-peak', [
    ['otherWork', 180], ['break', 45], ['driving', 225], ['meal', 30],
  ]);
  const inside = build('break-inside-peak', [
    ['otherWork', 60], ['break', 45], ['driving', 225], ['meal', 30], ['otherWork', 120],
  ]);

  const a = validateShift({ shift: outside, context: { peakPeriods: [peak] } }, defaultCitySuburbanRules);
  const b = validateShift({ shift: inside, context: { peakPeriods: [peak] } }, defaultCitySuburbanRules);

  assert.equal(a.valid, true, JSON.stringify(a.findings));
  assert.equal(b.valid, true, JSON.stringify(b.findings));
  assert.equal(a.optimization.peakBreakMinutes, 0);
  assert.equal(a.optimization.offPeakBreakMinutes, 75);
  assert.equal(a.optimization.score, 75);
  assert.equal(b.optimization.peakBreakMinutes, 45);
  assert.equal(b.optimization.offPeakBreakMinutes, 30);
  assert.equal(b.optimization.score, -15);
  assert.ok(a.optimization.score > b.optimization.score);
  assert.ok(codesOf(b).includes('BREAKS_IN_PEAK_PERIOD'), codesOf(b).join(', '));
  assert.ok(!codesOf(a).includes('BREAKS_IN_PEAK_PERIOD'));
});

test('assertValidRules rejects an impossible rule set', () => {
  assert.throws(() => assertValidRules({ ...structuredClone(defaultCitySuburbanRules), maxShiftMinutes: 0 }));
  const inverted = structuredClone(defaultCitySuburbanRules);
  inverted.dailyRest.reducedMinMinutes = inverted.dailyRest.minMinutes + 60;
  assert.throws(() => assertValidRules(inverted), /reducedMinMinutes/);
  assert.doesNotThrow(() => assertValidRules(defaultCitySuburbanRules));
});
