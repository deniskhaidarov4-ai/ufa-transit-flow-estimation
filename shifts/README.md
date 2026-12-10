# Shift rules: validator and break-placement scorer

A small, dependency-free library that checks one bus driver's day against the city and
suburban work/rest rules, and scores where the breaks sit.

It follows a **roster-first** model. The legal shift (start, window, meals, break windows,
end) is the container. Departures are planned inside it later. This library only builds and
judges the container, so a timetable cannot be built on a shift that is already illegal.

- TypeScript, `strict: true`, ESM, zero runtime dependencies.
- Pure functions. No I/O, no clock, no globals.
- All durations are integer minutes. Intervals are half-open `[start, end)`.
- Every limit is a field of a `ShiftRules` object. Nothing is hardcoded in the checks.

## Run it

```bash
cd shifts
node --test test/                 # the test suite (Node 22.18+ runs TypeScript directly)
npm install && npm run typecheck  # optional: TypeScript strict check
node src/cli.ts --rules examples/rules.city-suburban.json --shift examples/shift.split-9h30.json
```

The CLI prints the result as JSON and exits `1` when the shift has an error, `2` when an
input is unreadable or the rules are invalid.

**Browser bridge.** The app has no build step, so the compiled library is committed in
`shifts/dist/`. `npm run build` regenerates it from `src/`. The app reaches it through
`shiftValidation.js` in the project root, which maps a planner duty to a `Shift`. Run the
build after any change in `src/`, or the app keeps the old `dist/`.

## API

```ts
import { validateShift, defaultCitySuburbanRules } from './src/index.ts';

const result = validateShift({ shift, nextShiftStart, context }, rules);
// result.valid, result.findings, result.metrics, result.optimization
```

`validateShift(day, rules = defaultCitySuburbanRules, options?)` returns:

| Field | Meaning |
|---|---|
| `valid` | `true` only when there is no `error` finding |
| `findings` | `{ code, severity, message, actual, limit, segmentIndexes }` |
| `metrics` | shift, driving, driving-break, meal, split-shift and daily-rest minutes |
| `optimization` | `peakBreakMinutes`, `offPeakBreakMinutes`, `score` |

`score = offPeakBreakMinutes − peakBreakMinutes`. Higher is better. A warning
(`BREAKS_IN_PEAK_PERIOD`) is added when more than 20% of all break time falls in a peak.
The score never overrides a hard rule.

## Constraint table

| # | Rule | Limit (city/suburban default) | Finding code |
|---|---|---|---|
| 1 | Shift length | ≤ 720 min (12 h) | `SHIFT_TOO_LONG` |
| 2 | Driving in a normal shift | ≤ 540 min (9 h) | `DRIVING_TOO_LONG` |
| 2 | Driving in a split shift | ≤ 600 min (10 h) | `DRIVING_TOO_LONG` |
| 3 | Driving before a break | ≤ 270 min (4.5 h) | `DRIVING_BREAK_TOO_LATE` |
| 3 | Break part | ≥ 10 min in the city preset | `DRIVING_BREAK_PART_TOO_SHORT` |
| 3 | Break total | ≥ 45 min, then the account resets | — |
| 4 | Split-shift break start | ≤ 300 min after shift start | `SPLIT_SHIFT_BREAK_TOO_LATE` |
| 4 | Split-shift break length | ≤ 180 min | `SPLIT_SHIFT_BREAK_TOO_LONG` |
| 5 | Meal, shift over 240 min | 30–120 min total | `MEAL_BREAK_TOO_SHORT` / `MEAL_BREAK_TOO_LONG` |
| 6 | Daily rest | ≥ 660 min, or ≥ 540 min as one reduction | `DAILY_REST_TOO_SHORT` |
| 7 | Operational +1 h driving exception | off by default; warning only when on | `OPERATIONAL_DRIVING_EXTENSION` |
| 8 | Breaks in peak | prefer off-peak | `BREAKS_IN_PEAK_PERIOD` (warning) |

A shift over 480 min may take its meal in two or more parts, with the same total bounds.

## Rule config

`defaultCitySuburbanRules` is the reference object. Pass a copy of it with any field
changed to override. `defaultGeneralRules` is the same set with a break that cannot be
split (`minPartMinutes = 45`).

| Field | Default | Meaning |
|---|---|---|
| `maxShiftMinutes` | 720 | Longest shift |
| `maxDrivingMinutes` | 540 | Longest driving in a normal shift |
| `maxDrivingMinutesWhenSplitShift` | 600 | Longest driving when a split-shift break exists |
| `drivingBreak.triggerAfterDrivingMinutes` | 270 | Driving allowed before a break is due |
| `drivingBreak.totalMinutes` | 45 | Break needed to reset the driving account |
| `drivingBreak.minPartMinutes` | 10 | Shortest part that counts |
| `drivingBreak.splittable` | true | `false` means one part must reach `totalMinutes` |
| `splitShift.enabled` | true | Allow a split shift |
| `splitShift.maxBreakStartOffsetMinutes` | 300 | Latest start of the split-shift break |
| `splitShift.maxBreakTotalMinutes` | 180 | Longest split-shift break |
| `mealBreak.requiredIfShiftExceedsMinutes` | 240 | A longer shift owes a meal |
| `mealBreak.minMinutes` / `maxMinutes` | 30 / 120 | Meal bounds |
| `mealBreak.maySplitIfShiftExceedsMinutes` | 480 | A longer shift may split the meal |
| `dailyRest.minMinutes` | 660 | Normal daily rest |
| `dailyRest.reducedMinMinutes` | 540 | Floor for one reduced rest |
| `dailyRest.reducedMaxCount` | null | Allowed reductions; `null` disables the count check |
| `dailyRest.split.firstPartMinMinutes` | 180 | First part of a split rest |
| `dailyRest.split.lastPartMinMinutes` | 540 | Last part of a split rest |
| `operational.drivingExtensionMaxMinutes` | 60 | The +1 h exception |
| `operational.allowInValidation` | false | Opt in to the exception as a warning |

Rules are checked by `assertValidRules(rules)`. It rejects structural mistakes, such as
`reducedMinMinutes > minMinutes` or a negative limit. JSON Schema for `ShiftRules`,
`Shift` and `DriverDay` is exported from `src/schema.ts`.

## Worked example: a legal 12 h split shift

This is `examples/shift.split-9h30.json`. Every segment is a row; the times are contiguous.

| From | To | Kind | Minutes |
|---|---|---|---|
| 07:00 | 11:30 | driving | 270 |
| 11:30 | 12:30 | splitShiftBreak | 60 |
| 12:30 | 17:00 | driving | 270 |
| 17:00 | 17:45 | break | 45 |
| 17:45 | 18:15 | driving | 30 |
| 18:15 | 18:45 | meal | 30 |

Derived: shift 705 min (≤ 720), driving 570 min (≤ 600 because it is a split shift), one
45-min break, split break starts 270 min after the start (≤ 300) and lasts 60 min (≤ 180),
meal 30 min, daily rest 11 h to the next shift. The result is `valid: true`.

With peaks at 07:00–09:30 and 17:00–19:00, the 45-min break at 17:00 is inside a peak, so the
score is negative and `BREAKS_IN_PEAK_PERIOD` is reported. Move the break to 15:00 and the
same day scores positive with no warning.

## Out of scope

Weekly limits (56 h / 90 h driving, 45 h / 24 h weekly rest, frequency per week) are not
implemented. `TODO(weekly)` in `src/rules.ts` marks where they attach.
