// shiftValidation.mjs — the bridge from the planner's duty report to the `shifts/` validator.
//
//     node --import ./dev/register.mjs dev/checks/shiftValidation.mjs
//
// The fixtures are fabricated here: a small duty with two driving parts, a lunch and a split-shift
// break. Nothing is written to a workspace.

import '../env.mjs';
import assert from 'node:assert/strict';

const {
    mapLegacyToShift, shiftRulesFromDutyRules, validateDutyReport, scoreRoster, minutesToIso
} = await import('../../shiftValidation.js');
const { validateShift } = await import('../../shifts/dist/index.js');
const { buildDutyTimeline } = await import('../../dutyTimeline.js');
const { state } = await import('../../state.js');
const { dutyReport } = await import('../../shiftPlanner.js');

const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (error) {
        results.push({ name, ok: false });
        console.error(`  FAIL  ${name}\n        ${error.message}`);
    }
}

// 07:00-10:00 the first part (2 h driving), 10:00-10:45 lunch, 10:45-12:15 the split-shift
// break, then the second part 12:30-15:00 (2.5 h driving). Every minute between is otherWork.
const DUTY = {
    id: 'D1',
    parts: [
        { runId: 'R1', startMinute: 420, endMinute: 600, fromStopId: 'sA', toStopId: 'sB' },
        { runId: 'R2', startMinute: 750, endMinute: 900, fromStopId: 'sB', toStopId: 'sA' }
    ],
    lunches: [{ atMinute: 600, minutes: 45, afterStopId: 'sB' }],
    breaks: [],
    // A DECLARED split shift: only a rest marked `split` (or a stand authored in the bar) makes the
    // day a split shift. An ordinary rest between runs does not.
    rests: [{ atMinute: 645, minutes: 90, afterStopId: 'sB', kind: 'split' }]
};
const RUNS = [
    { id: 'R1', driveMinutes: 120 },
    { id: 'R2', driveMinutes: 150 }
];
const LEGAL_RULES = { allow12hUrban: true, maxShiftMin: 720 };

check('the mapper returns ordered, contiguous, half-open segments', () => {
    const shift = mapLegacyToShift(DUTY, { runs: RUNS });
    assert.ok(shift.segments.length >= 4, `segments ${shift.segments.length}`);
    for (let i = 1; i < shift.segments.length; i += 1) {
        assert.equal(shift.segments[i].start, shift.segments[i - 1].end,
            `segment ${i} must start where ${i - 1} ends`);
        assert.ok(Date.parse(shift.segments[i].end) > Date.parse(shift.segments[i].start),
            `segment ${i} must have a positive length`);
    }
    const kinds = shift.segments.map(segment => segment.kind);
    assert.ok(kinds.includes('driving'), kinds.join(','));
    assert.ok(kinds.includes('meal'), kinds.join(','));
    assert.ok(kinds.includes('splitShiftBreak'), kinds.join(','));
    assert.ok(kinds.includes('otherWork'), 'every uncovered minute is otherWork');
    return `${shift.segments.length} segments`;
});

check('an empty duty is mapped, and the validator reports SHIFT_EMPTY instead of throwing', () => {
    const shift = mapLegacyToShift({ id: 'D0', parts: [] }, {});
    assert.deepEqual(shift.segments, []);
    const result = validateShift({ shift });
    assert.equal(result.valid, false);
    assert.equal(result.findings[0].code, 'SHIFT_EMPTY');
});

check('the workspace rules are mapped field by field, with the 12-hour opt-in as the ceiling', () => {
    const base = shiftRulesFromDutyRules({});
    assert.equal(base.maxShiftMinutes, 600);
    assert.equal(base.maxDrivingMinutes, 540);
    assert.equal(base.drivingBreak.triggerAfterDrivingMinutes, 270);
    const opted = shiftRulesFromDutyRules({ allow12hUrban: true, maxShiftMin: 720 });
    assert.equal(opted.maxShiftMinutes, 720);
    const custom = shiftRulesFromDutyRules({ maxShiftMin: 480, specialBreakMin: 30, lunchMinMin: 20 });
    assert.equal(custom.maxShiftMinutes, 480);
    // The break TOTAL is the workspace reset length (10), not `specialBreakMin`: the planner resets
    // the clock at any stand that long, and owes the 45-min break only when no stand comes.
    assert.equal(custom.drivingBreak.totalMinutes, 10);
    assert.equal(custom.drivingBreak.minPartMinutes, 10);
    assert.equal(custom.mealBreak.minMinutes, 20);
    return 'opt-in ceiling respected';
});

check('one stand of 10 min or more resets the continuous-driving clock', () => {
    // The workspace rule (shiftPlanner.js): ANY stand of CONTINUOUS_RESET_MIN (10) or more resets the
    // clock; the 45-min special break is owed only when NO such stand comes. A real Route 39 duty has
    // 5-, 27- and 28-min stands and must not be flagged: at a 45-min accumulated total it was.
    const runs = [{ id: 'R1', driveMinutes: 140 }, { id: 'R2', driveMinutes: 140 }];
    // 280 min of driving with a 28-min stand at the turn: the stand resets the clock.
    const day = {
        id: 'D-RESET',
        parts: [
            { runId: 'R1', startMinute: 360, endMinute: 500 },
            { runId: 'R2', startMinute: 533, endMinute: 673 }
        ],
        lunches: [], breaks: [],
        rests: [{ atMinute: 500, minutes: 28, afterStopId: 'sB' }]
    };
    const reset = validateDutyReport({ runs, duties: [day], basicPeakBands: [] }, {}).duties[0];
    assert.ok(!reset.findings.some(f => f.code === 'DRIVING_BREAK_TOO_LATE'),
        'a 28-min stand must reset the clock: ' + reset.findings.map(f => f.code).join(', '));

    // Control: the same 280 min of driving with only a 5-min turnaround there is still late.
    const short = {
        ...day,
        id: 'D-NO-RESET',
        parts: [
            { runId: 'R1', startMinute: 360, endMinute: 500 },
            { runId: 'R2', startMinute: 505, endMinute: 645 }
        ],
        rests: [{ atMinute: 500, minutes: 5, afterStopId: 'sB' }]
    };
    const late = validateDutyReport({ runs, duties: [short], basicPeakBands: [] }, {}).duties[0];
    assert.ok(late.findings.some(f => f.code === 'DRIVING_BREAK_TOO_LATE'),
        '280 min of driving with only a 5-min pause must be flagged: '
        + late.findings.map(f => f.code).join(', '));
    return '28-min stand resets; 5-min pause does not';
});

check('a long stand hosts a 2 h meal, not the whole stand', () => {
    // No lunch was recorded, so the longest break stands in for the meal. A 3 h 02 min gap rest must
    // give a 2 h meal (lunchMaxMin) plus a break of the rest, not a 3 h 02 min meal that the rules
    // reject as MEAL_BREAK_TOO_LONG.
    const duty = {
        id: 'D-LONG-STAND',
        parts: [
            { runId: 'R1', startMinute: 420, endMinute: 540 },
            { runId: 'R2', startMinute: 722, endMinute: 840 }
        ],
        lunches: [], breaks: [],
        rests: [{ atMinute: 722, minutes: 182, afterStopId: 'sB' }]
    };
    const summary = validateDutyReport({ runs: [], duties: [duty], basicPeakBands: [] }, {});
    const entry = summary.duties[0];
    assert.equal(entry.metrics.mealMinutes, 120, 'the meal is capped at lunchMaxMin');
    assert.ok(!entry.findings.some(f => f.code === 'MEAL_BREAK_TOO_LONG'),
        entry.findings.map(f => f.code).join(', '));
    return '182-min stand -> 2 h meal + 62-min break';
});

check('a lunch RECORDED longer than the meal limit is capped, not reported', () => {
    // The planner's rests were capped, but a lunch typed in the bar came straight through: a real
    // duty with a 3 h 02 min lunch sat under a row that listed a 49-min lunch and the panel said
    // "the meal lasts 3 h 2 min; the limit is 2 h".
    const duty = {
        id: 'D-LONG-LUNCH',
        parts: [
            { runId: 'R1', startMinute: 420, endMinute: 600 },
            { runId: 'R2', startMinute: 900, endMinute: 1080 }
        ],
        lunches: [{ atMinute: 900, minutes: 182 }],
        breaks: [], rests: [],
        shiftMin: 480
    };
    const summary = validateDutyReport({ runs: [], duties: [duty], basicPeakBands: [] }, {});
    const entry = summary.duties[0];
    assert.equal(entry.metrics.mealMinutes, 120, 'the meal is capped at lunchMaxMin');
    assert.ok(!entry.findings.some(f => f.code === 'MEAL_BREAK_TOO_LONG'),
        entry.findings.map(f => f.message).join(' | '));
    return 'a 182-min lunch counts as 120 min of meal, with no MEAL_BREAK_TOO_LONG';
});

check('the shift the rules judge is the one the table prints', () => {
    // The library measures the shift from its first segment to its last, so a long stand sits inside
    // it. The planner's SHIFT column — and `maxShiftMin` — excludes a lunch and a stand between
    // parts. The panel printed both, so a 559-min row was headed by a 14 h 10 min verdict.
    const duty = {
        id: 'D-CLOCK',
        parts: [
            { runId: 'R1', startMinute: 420, endMinute: 600 },
            { runId: 'R2', startMinute: 1080, endMinute: 1290 }
        ],
        lunches: [{ atMinute: 1080, minutes: 45 }],
        breaks: [], rests: [],
        shiftMin: 559
    };
    const summary = validateDutyReport({ runs: [], duties: [duty], basicPeakBands: [] }, {});
    const entry = summary.duties[0];
    assert.equal(entry.metrics.shiftMinutes, 559, 'the metric is the planner clock');
    assert.ok(!entry.findings.some(f => f.code === 'SHIFT_TOO_LONG'),
        'a 559-min shift clock must not be judged as 14 h 30 min: '
        + entry.findings.map(f => f.code).join(', '));
    assert.equal(entry.valid, true, entry.findings.map(f => f.message).join(' | '));
    return 'shift clock 559 min, wall span 870 min, no SHIFT_TOO_LONG';
});

check('an ordinary rest between runs is a break, never a split shift', () => {
    const duty = {
        id: 'D-REST',
        parts: [
            { runId: 'R1', startMinute: 420, endMinute: 540 },
            { runId: 'R2', startMinute: 660, endMinute: 780 }
        ],
        lunches: [],
        breaks: [],
        rests: [{ atMinute: 660, minutes: 120, kind: 'rest' }]
    };
    const summary = validateDutyReport({ runs: [], duties: [duty], basicPeakBands: [] }, {});
    assert.equal(summary.duties[0].metrics.splitShiftBreakMinutes, 0,
        'a 120-min rest must not declare a split shift');
    // The day is over the meal line and no lunch was recorded, so the 120-min rest is the meal.
    assert.equal(summary.duties[0].metrics.mealMinutes, 120, 'the rest hosts the meal');
});

check('a split shift is legal, and its long rest is read as the split-shift break', () => {
    const report = { runs: RUNS, duties: [DUTY], basicPeakBands: [] };
    const summary = validateDutyReport(report, { legacyRules: LEGAL_RULES });
    const entry = summary.byId.D1;
    assert.equal(summary.valid, true, entry.findings.map(f => f.code + ': ' + f.message).join(' | '));
    assert.equal(entry.metrics.splitShiftBreakMinutes, 90);
    assert.equal(entry.metrics.drivingMinutes, 270);
    assert.equal(entry.metrics.mealMinutes, 45);
    return `valid, ${entry.metrics.splitShiftBreakMinutes} min split break`;
});

check('breaks in the peak lose the score, and the warning names the duty', () => {
    const peaks = [{ from: 420, to: 645 }];
    const inside = validateDutyReport({ runs: RUNS, duties: [DUTY], basicPeakBands: peaks },
        { legacyRules: LEGAL_RULES });
    // Peaks after the whole duty: the same rests are now all off peak.
    const outside = validateDutyReport({ runs: RUNS, duties: [DUTY], basicPeakBands: [{ from: 900, to: 960 }] },
        { legacyRules: LEGAL_RULES });
    assert.ok(inside.score < outside.score, `${inside.score} must be below ${outside.score}`);
    assert.ok(inside.byId.D1.findings.some(f => f.code === 'BREAKS_IN_PEAK_PERIOD'));
    assert.ok(!outside.byId.D1.findings.some(f => f.code === 'BREAKS_IN_PEAK_PERIOD'));
    return `${inside.score} vs ${outside.score}`;
});

check('scoreRoster returns the same totals the panel prints', () => {
    const report = { runs: RUNS, duties: [DUTY], basicPeakBands: [] };
    const summary = validateDutyReport(report, { legacyRules: LEGAL_RULES });
    const score = scoreRoster(report, { legacyRules: LEGAL_RULES });
    assert.equal(score.score, summary.score);
    assert.equal(score.peakBreakMinutes, summary.peakBreakMinutes);
    assert.equal(score.offPeakBreakMinutes, summary.offPeakBreakMinutes);
});

check('the timeline shades the peak and marks an off-peak rest', () => {
    const duty = {
        id: 'D9',
        parts: [
            { runId: 'R1', startMinute: 420, endMinute: 510, fromStopId: 'sA', toStopId: 'sB' },
            { runId: 'R2', startMinute: 600, endMinute: 690, fromStopId: 'sB', toStopId: 'sA' }
        ],
        lunches: [{ atMinute: 510, minutes: 45 }],
        // The planner's own report lists a lunch in BOTH lists: `lunches` for the meal rule and
        // `breaks` for the bar. The timeline reads `breaks` for what to draw.
        breaks: [{ atMinute: 510, minutes: 45, kind: 'lunch' }],
        rests: []
    };
    const timeline = buildDutyTimeline(duty, {
        spanStart: 420, spanEnd: 690, runs: RUNS,
        peaks: [{ startMinute: 420, endMinute: 510 }]
    });
    assert.equal(timeline.peaks.length, 1, 'one peak band is drawn');
    const meal = timeline.blocks.find(block => block.kind === 'lunch');
    assert.ok(meal, 'the lunch is drawn');
    assert.equal(meal.inPeak, false, 'the 08:30 lunch is outside the 07:00-08:30 peak');
    const run = timeline.blocks.find(block => block.kind === 'run');
    assert.equal(run.inPeak, false, 'a run is never counted as a break in the peak');
    const draftMeal = timeline.draft.blocks.find(block => block.kind === 'lunch');
    assert.ok(draftMeal && draftMeal.inPeak === false, 'the draft lane carries the same mark');
    return `${timeline.peaks.length} peak band`;
});

check('minutes map to ISO on one fixed day, including past midnight', () => {
    assert.equal(minutesToIso(420), '2026-01-05T07:00:00.000Z');
    assert.equal(minutesToIso(1500), '2026-01-06T01:00:00.000Z');
});

check('a lunch recorded at the next departure lands in the gap BEFORE it', () => {
    // The planner records a stand at the minute the bus leaves again. Here the 50-min lunch is
    // recorded at 09:50, and the second run also starts at 09:50: the meal is 09:00-09:50, not
    // 09:50-10:40 (which the second run covers, so the meal used to vanish and the duty was
    // reported as MEAL_BREAK_TOO_SHORT with 0 min of meal).
    const duty = {
        id: 'D-LUNCH-AT-DEPARTURE',
        parts: [
            { runId: 'R1', startMinute: 420, endMinute: 540, fromStopId: 'sA', toStopId: 'sB' },
            { runId: 'R2', startMinute: 590, endMinute: 720, fromStopId: 'sB', toStopId: 'sA' }
        ],
        lunches: [{ atMinute: 590, minutes: 50, afterStopId: 'sB' }],
        breaks: [],
        rests: []
    };
    const runs = [{ id: 'R1', driveMinutes: 120 }, { id: 'R2', driveMinutes: 130 }];
    const shift = mapLegacyToShift(duty, { runs });
    const meal = shift.segments.find(segment => segment.kind === 'meal');
    assert.ok(meal, 'the lunch must survive the mapping');
    assert.equal(meal.start, minutesToIso(540), 'the meal must start when the first part ends');
    assert.equal(meal.end, minutesToIso(590), 'the meal must end when the next run starts');
    const summary = validateDutyReport({ runs, duties: [duty], basicPeakBands: [] }, {});
    assert.equal(summary.duties[0].metrics.mealMinutes, 50);
    assert.ok(!summary.duties[0].findings.some(f => f.code === 'MEAL_BREAK_TOO_SHORT'),
        summary.duties[0].findings.map(f => f.code).join(', '));
    return 'meal 09:00-09:50, 50 min counted';
});

check('a lunch recorded at its own start still runs forwards', () => {
    // The other shape: no run starts at the meal's minute, so the record is the stand's start.
    const duty = {
        id: 'D-LUNCH-AT-START',
        parts: [
            { runId: 'R1', startMinute: 420, endMinute: 540 },
            { runId: 'R2', startMinute: 660, endMinute: 780 }
        ],
        lunches: [{ atMinute: 570, minutes: 45 }],
        breaks: [],
        rests: []
    };
    const shift = mapLegacyToShift(duty, { runs: [{ id: 'R1', driveMinutes: 120 }, { id: 'R2', driveMinutes: 120 }] });
    const meal = shift.segments.find(segment => segment.kind === 'meal');
    assert.ok(meal, 'the lunch must be mapped');
    assert.equal(meal.start, minutesToIso(570));
    assert.equal(meal.end, minutesToIso(615));
    return 'meal 09:30-10:15';
});

check('a REAL planner report maps duty for duty, with no unreadable duty', () => {
    // The same fixture shape the planner checks use: A-B-A with typed link times, so the report's
    // duties carry real parts, lunches, breaks and rests rather than hand-built ones.
    const stops = state.stopDatabase;
    const segmentTimes = state.segmentTimes;
    state.stopDatabase = {
        sA: { id: 'sA', name: 'A', lat: 54.70, lon: 55.90 },
        sB: { id: 'sB', name: 'B', lat: 54.74, lon: 55.97 }
    };
    state.segmentTimes = { 'sA||sB': 32, 'sB||sA': 33 };
    try {
        const route = {
            stopRefs: [{ id: 'sA', isEndStop: true }, { id: 'sB', isEndStop: true }, { id: 'sA', isEndStop: true }],
            stopDwell: { sA: 10, sB: 0 },
            speedKmH: 18,
            startBoundaries: ['sA'],
            endBoundaries: ['sA']
        };
        const service = { mode: 'headway', headwayMin: 100, span: [360, 1360], fleetSize: 2 };
        const report = dutyReport(route, service, { reliefStops: ['sA'], shiftToleranceMin: 0 });
        assert.ok(report.duties.length > 0, 'the fixture must plan at least one duty');
        const summary = validateDutyReport(report, { peaks: report.basicPeakBands || [] });
        assert.equal(summary.duties.length, report.duties.length, 'one validation entry per duty');
        for (const entry of summary.duties) {
            assert.ok(entry.metrics, `${entry.dutyId} must carry metrics`);
            const codes = entry.findings.map(f => f.code);
            assert.ok(!codes.includes('SHIFT_EMPTY'), `${entry.dutyId} mapped to an empty shift`);
            assert.ok(!codes.includes('VALIDATION_FAILED'), `${entry.dutyId} could not be validated`);
            // The planner's own day must not come back late on the driving clock: it resets at any
            // stand of 10 min or more, and a reporting rule stricter than the planner's turned every
            // duty on the owner's 7-duty day red.
            assert.ok(!codes.includes('DRIVING_BREAK_TOO_LATE'),
                `${entry.dutyId} flagged late although the planner planned the stands`);
        }
        return `${report.duties.length} duties mapped from the real report`;
    } finally {
        state.stopDatabase = stops;
        state.segmentTimes = segmentTimes;
    }
});

const failed = results.filter(entry => !entry.ok).length;
console.log(`\n${results.length - failed}/${results.length} shift-validation checks passed`);
if (failed) process.exit(1);
