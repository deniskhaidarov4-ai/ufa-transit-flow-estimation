# Assumptions

Every place where the brief left a choice, and the choice made. `VERIFY:` marks a point
where the legal text is ambiguous and a domain expert should confirm the reading.

## Time and units

1. **One clock.** Shift timestamps and peak periods are both parsed with `Date.parse` and
   rounded to whole epoch minutes. Strings without a zone are read in the machine's local
   zone; strings with `Z` are UTC. A caller must use the same convention for the shift and
   its peaks. `VERIFY:` whether the app should force one zone (for example Europe/Moscow).
2. **Rounding.** `Date.parse` is divided by 60,000 and rounded, so a timestamp with seconds
   becomes the nearest minute. The brief says integer minutes, so seconds are not modelled.
3. **Half-open intervals.** A segment `[a, b)` and a peak `[c, d)` share `max(0, min(b,d) −
   max(a,c))` minutes. A break that ends exactly when the peak starts has zero overlap.

## Shift structure

4. **Contiguity is required.** `SHIFT_SEGMENTS_NOT_CONTIGUOUS`, `SHIFT_SEGMENT_INVALID`,
   `INVALID_TIMESTAMP` and `SHIFT_EMPTY` are structural errors. A structural error returns
   zero metrics and a zero score, because no sensible total exists.
5. **Ordering.** Segments are expected in time order. A gap or an overlap is a structural
   error, not a silent reordering.
6. **Inclusive limits.** A shift of exactly 720 min is legal. Driving of exactly 540 min is
   legal. Driving of exactly 270 min since the last break is legal; the error needs
   `drivingAccum > triggerAfterDrivingMinutes`, as written in the brief.

## Driving-break state machine

7. **Only `break` counts toward the 45 min.** A `meal` or `splitShiftBreak` segment adds
   nothing to `breakAccum`, as the brief says.
8. **A real rest interrupts driving.** `VERIFY:` the brief does not say what a meal or a
   split-shift break does to `drivingAccum`. This engine resets `drivingAccum` on any
   `break`, `meal` or `splitShiftBreak` part of at least `minPartMinutes`, because the
   schedule `270 min driving → 60 min split break → 270 min driving` must be valid (it is
   one of the required tests) and a 60-min rest is plainly a break from driving. Only
   `break` parts still accumulate toward the 45-min requirement.
9. **The reset happens at the moment the total is reached.** A part that crosses the total
   resets both accounts; the extra minutes of that part do not carry forward.
10. **One late-break finding per day.** All driving segments that pushed the account over
    the trigger are listed in `segmentIndexes`, and `actual` is the peak accumulation.
11. **A non-splittable preset.** With `splittable: false`, a part counts only when it reaches
    `totalMinutes`; every shorter `break` part is `DRIVING_BREAK_PART_TOO_SHORT`.
12. **Lunch is not a driving break.** Following 7 and 8, a 60-min meal does not satisfy the
    45-min driving-break requirement. `VERIFY:` real practice may allow it.

## Meal

13. **A long break can be the meal.** `VERIFY:` the required test "8 h of work, 7 h of
    driving, one 45-min break" is compliant, but the default rules require a meal on any
    shift over 240 min. To satisfy both, when a shift owes a meal and has no `meal` segment,
    the longest `break` segment of at least `mealBreak.minMinutes` is counted as the meal.
    `metrics.mealMinutes` then reports that break's minutes, and the break also counts in
    `drivingBreakMinutes`. If the roster genuinely separates the two, add a `meal` segment.
14. **Split meals.** A shift over `maySplitIfShiftExceedsMinutes` may use two or more `meal`
    segments. The same total bounds apply. This engine does not require a split.
15. **Meal bounds are total minutes.** Parts are not bounded individually.

## Split shift

16. **One split break at most, in effect.** The check uses the first `splitShiftBreak` for
    the start offset and the total of all split-shift minutes for the length. A second one
    is added to the length.
17. **`enabled: false`.** A split-shift break then produces `SPLIT_SHIFT_NOT_ALLOWED`; that
    code is not in the brief's list and exists so the check is not silently skipped.
18. **The split limit replaces the normal limit.** When a split shift is used, driving is
    judged against `maxDrivingMinutesWhenSplitShift` only, never both.

## Daily rest

19. **Measured forward from the shift end** to `nextShiftStart`. Without `nextShiftStart`
    the metric is `null` and no check runs.
20. **A reduced rest is legal but warned.** `VERIFY:` the brief says to track the count and
    enforce `reducedMaxCount`. With one day there is no history, so a reduction is counted
    as 1. A warning `DAILY_REST_REDUCED` is emitted. When `reducedMaxCount` is not null and
    1 exceeds it, the finding becomes `DAILY_REST_TOO_SHORT` (an error).
21. **Split rest needs the parts.** `VERIFY:` the input model has no field for the parts of
    the daily rest, so the split test only runs when the caller supplies the optional
    `dailyRestSplit: { firstPartMinutes, lastPartMinutes }`. The parts are checked against
    the two minimums; the sum is not re-checked against `minMinutes`.
22. **Reductions per week.** `reducedMaxCount: null` means "not enforced here", because the
    real limit is weekly and weekly rules are out of scope.

## Operational extension

23. **The +1 h applies to the limit in force.** It extends the normal limit, or the split
    limit when a split shift is used, and only when `allowInValidation` is true. The result
    is a warning, never an error. Driving beyond `limit + extension` is still
    `DRIVING_TOO_LONG`.
24. **The extension never extends the shift.** `maxShiftMinutes` is unchanged.

## Scoring

25. **All rests count.** `drivingBreakMinutes`, meal and split-shift minutes are included in
    `peakBreakMinutes` and `offPeakBreakMinutes`.
26. **A rest in two peaks.** Overlap is summed over peaks and clamped to the rest's length,
    so overlapping peak periods cannot double-count a minute.
27. **Strict 20%.** The warning needs `peakBreakMinutes > 20%` of total break time, not `>=`.
    `limit` in that finding is `floor(total × 0.2)`.
28. **Always scored.** The score is computed even when the shift is invalid, so a caller can
    compare candidate rosters. A hard error is never removed to improve the score.

## Rules validation

29. **Structure, not policy.** `assertValidRules` rejects wrong types, non-integer minutes,
    negative values, and inverted bounds (`reducedMinMinutes > minMinutes`,
    `minPartMinutes > totalMinutes`, `minMinutes > maxMinutes`,
    `maxDrivingMinutes > maxShiftMinutes`,
    `maxDrivingMinutesWhenSplitShift < maxDrivingMinutes`). It does not judge whether a
    number matches the regulation.

## Out of scope

30. **Weekly rules.** `TODO(weekly)` in `src/rules.ts` marks the attachment point. The
    engine is day-scoped and has no week history.
