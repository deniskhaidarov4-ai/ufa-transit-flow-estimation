// duties.mjs — the owner's shift rule set, run without a browser.
//
//     node --import ./dev/register.mjs dev/checks/duties.mjs
//
// The fixtures are FABRICATED and live only here: two termini, a closed loop and a one-way list,
// with link times typed into `state.segmentTimes` for the duration of one check and then put back.
// Nothing is written to a workspace, a fixture file or a fixture row.
//
// The rules under test are the owner's restatement of 2026-02-20 (they REPLACE the old
// driving/spread pair and the block/duty/gap split):
//   * MAX SHIFT 600 min, and 720 ONLY when the workspace opts in with allow12hUrban;
//   * MAX CONTINUOUS DRIVING 270 min, reset only by a real (>= 45 min) stand;
//   * MAX DAILY DRIVING 540 min inside one shift, whatever the breaks;
//   * MAX REST BETWEEN PARTS 180 min — a longer gap is TWO duties, reported as such;
//   * LUNCH on a shift over 240 min, 30-120 min chosen from a stand the timetable gives, and a
//     SECOND LUNCH over 480 min; the lunch is a lunch, never the special break;
//   * MAX BLOCK 180 min stays a VEHICLE boundary; a driver who stays with the bus carries on.

import '../env.mjs';                 // browser globals first: state.js assigns window.state
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';

registerHooks(await import('../cdnstub.mjs'));

const { state } = await import('../../state.js');
const { assignBlocks, buildDuties, dutyReport, dutyRuleTable, normalizeRules, DEFAULT_DUTY_RULES } = await import('../../duties.js');

const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        results.push({ name, ok: false });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
    }
}

// ── Fabricated fixtures (this file only) ─────────────────────────

const STOPS = {
    sA: { id: 'sA', name: 'Terminus A', lat: 54.70, lon: 55.90 },
    sB: { id: 'sB', name: 'Terminus B', lat: 54.74, lon: 55.97 },
    sC: { id: 'sC', name: 'Terminus C', lat: 54.78, lon: 56.02 }
};

const TIMES = { 'sA||sB': 32, 'sB||sA': 33, 'sB||sC': 32 };

function withFixture(times, fn) {
    const stops = state.stopDatabase;
    const segmentTimes = state.segmentTimes;
    state.stopDatabase = { ...STOPS };
    state.segmentTimes = { ...times };
    try {
        return fn();
    } finally {
        state.stopDatabase = stops;
        state.segmentTimes = segmentTimes;
    }
}

// A -> B -> A: the stop list closes on its start, so runs chain into one bus's day.
function loopRoute() {
    return {
        stopRefs: [
            { id: 'sA', isEndStop: true },
            { id: 'sB', isEndStop: true },
            { id: 'sA', isEndStop: true }
        ],
        stopDwell: { sA: 10, sB: 0 },
        speedKmH: 18
    };
}

// A -> B -> C: one direction, so the bus disappears when the run ends.
function oneWayRoute() {
    return {
        stopRefs: [
            { id: 'sA', isEndStop: true },
            { id: 'sB', isEndStop: false },
            { id: 'sC', isEndStop: true }
        ],
        stopDwell: { sA: 10, sC: 10 },
        speedKmH: 18
    };
}

const LOOP_SERVICE = { mode: 'headway', headwayMin: 100, span: [6 * 60, 22 * 60] };
const ONE_WAY_SERVICE = { mode: 'headway', headwayMin: 60, span: [6 * 60, 9 * 60] };

const RULES = Object.freeze({ maxBlockMin: 180, reliefStops: ['sA'], blockStops: [] });

// A hand-built run with no stop list: one stretch of driving. The shift judgement only needs the
// minutes, so a rule can be tested without a timetable.
function makeRun(id, start, drive, opts = {}) {
    return {
        id,
        startStopId: opts.startStopId || 'sA',
        endStopId: opts.endStopId || 'sA',
        startMinute: start,
        endMinute: start + drive,
        driveMinutes: drive,
        standingMinutes: 0,
        turnaroundMinutes: 0
    };
}

// A hand-built run WITH stop times: `legs` are the drives, `dwells[i]` is the stand after leg i.
function timedRun(id, start, legs, dwells = []) {
    const stopTimes = [{ stopId: 'sA', arriveMinute: start, dwellMin: 0 }];
    let t = start;
    for (let i = 0; i < legs.length; i++) {
        t += legs[i];
        const dwell = dwells[i] || 0;
        stopTimes.push({ stopId: 's' + String.fromCharCode(66 + i), arriveMinute: t, dwellMin: dwell });
        if (i < legs.length - 1) t += dwell;
    }
    return {
        id,
        startStopId: 'sA',
        endStopId: stopTimes[stopTimes.length - 1].stopId,
        startMinute: start,
        endMinute: t,
        driveMinutes: legs.reduce((a, b) => a + b, 0),
        standingMinutes: dwells.slice(0, legs.length - 1).reduce((a, b) => a + (b || 0), 0),
        turnaroundMinutes: 0,
        stopTimes,
        legMinutes: legs.slice()
    };
}

function makeBlock(id, busId, runs) {
    return {
        id,
        busId,
        runs,
        startStopId: runs[0].startStopId,
        endStopId: runs[runs.length - 1].endStopId,
        startMinute: runs[0].startMinute,
        endMinute: runs[runs.length - 1].endMinute,
        driveMinutes: runs.reduce((sum, run) => sum + run.driveMinutes, 0),
        standingMinutes: 0,
        turnaroundMinutes: 0,
        spreadMinutes: runs[runs.length - 1].endMinute - runs[0].startMinute
    };
}

const runIdsOf = duty => duty.runIds;

// Hand-built fixtures are about the SHIFT rules, so the block ceiling is lifted out of the way;
// the block rule itself is pinned above on the real timetable and on assignBlocks below.
const BIG_BLOCK = Object.freeze({ ...RULES, maxBlockMin: 1000 });

function plan(blocks, rules = BIG_BLOCK) {
    const built = buildDuties(blocks, rules);
    return { ...built, ok: built.verdict.ok, rules: normalizeRules(rules) };
}
const reasonsOf = report => report.verdict.reasons.join(' | ');
const notesOf = report => report.verdict.notes.join(' | ');

// ── Checks ───────────────────────────────────────────────────────

check('every run belongs to exactly one block, and to exactly one duty', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(report.runs.length, 10, `ten departures in the span, got ${report.runs.length}`);
        const runIds = report.runs.map(run => run.id).sort();
        const inBlocks = report.blocks.flatMap(block => block.runs.map(run => run.id));
        assert.deepEqual(inBlocks.slice().sort(), runIds, 'the blocks must partition the runs');
        assert.equal(new Set(inBlocks).size, inBlocks.length, 'a run may not sit in two blocks');
        const inDuties = report.duties.flatMap(runIdsOf);
        assert.deepEqual(inDuties.slice().sort(), runIds, 'the duties must partition the runs too');
        assert.equal(new Set(inDuties).size, inDuties.length, 'a run may not sit in two duties');
        return `${report.blocks.length} blocks, ${report.duties.length} duties`;
    });
});

check('no block exceeds the 180-min block limit, and the same bus works the next block', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        for (const block of report.blocks) {
            assert.ok(block.endMinute - block.startMinute <= 180,
                `block ${block.id} runs ${block.endMinute - block.startMinute} min, over 180`);
        }
        assert.ok(report.blocks.length > 1, 'a 965-min day cannot be one 180-min block');
        const buses = new Set(report.blocks.map(block => block.busId));
        assert.ok(buses.size < report.blocks.length, 'the blocks must share physical buses');
        return `${report.blocks.length} blocks on ${buses.size} buses`;
    });
});

check('the block limit no longer cuts a driver day into five short duties', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.ok(report.blocks.length >= 4, 'the vehicle stint is still cut at 180');
        assert.ok(report.duties.length < report.blocks.length,
            'a driver who stays with the bus works several blocks, not one block per duty');
        for (const duty of report.duties) {
            assert.ok(duty.spanMin <= 600, `duty ${duty.id} runs ${duty.spanMin} min, over the 600-min shift`);
            assert.ok(duty.blockIds.length > 1 || report.duties.length === 1,
                'a duty that is not the only one should carry more than one block here');
        }
        return `${report.blocks.length} blocks -> ${report.duties.length} duty(shifts)`;
    });
});

check('the old plan is refused where it breaks the shift rules', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(report.ok, false, 'the 6:00-22:00 plan cannot be worked inside the new rules');
        assert.ok(/over the 270-min continuous driving limit/.test(reasonsOf(report)),
            'continuous driving is named: ' + reasonsOf(report));
        return 'refusals in the verdict, not hidden in a per-block split';
    });
});

check('a rest longer than 180 min is TWO duties, and the report says so', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V1', [makeRun('R2', 760, 200)])      // 200-min gap
    ];
    const report = plan(blocks);
    assert.equal(report.duties.length, 2, 'a 200-min gap between parts is not one shift');
    assert.equal(report.duties.every(duty => duty.blockIds.length === 1), true);
    assert.ok(/over the 180-min rest between parts/.test(notesOf(report)),
        'the note names the rest rule: ' + notesOf(report));
    assert.ok(/two duties/.test(notesOf(report)), 'and it says two duties');
    return '200-min gap -> 2 duties';
});

check('the same bus welds across a block boundary with no relief stop and no handover', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V1', [makeRun('R2', 620, 200)])      // 60-min gap, same bus
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: [] });
    assert.equal(report.duties.length, 1, 'the same seat needs no relief stop');
    const duty = report.duties[0];
    assert.equal(duty.split, true);
    assert.equal(duty.blockIds.length, 2);
    assert.equal(duty.handover, null, 'no handover is invented for the same bus');
    assert.equal(duty.rests.length, 1);
    assert.equal(duty.rests[0].minutes, 60);
    return 'one shift, 60-min rest, no handover';
});

check('a change of bus needs a designated relief stop', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V2', [makeRun('R2', 620, 200)])      // different bus, no relief stop
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: [] });
    assert.equal(report.duties.length, 2);
    assert.ok(/not a designated relief stop/.test(notesOf(report)),
        'the note names the stop: ' + notesOf(report));
    return 'refused, and the note says where';
});

check('with the relief stop declared the two blocks are one shift, and the handover costs the stand', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V2', [makeRun('R2', 620, 200)])
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: ['sA'] });
    assert.equal(report.duties.length, 1);
    const duty = report.duties[0];
    assert.equal(duty.handover.stopId, 'sA');
    assert.equal(duty.handoverMin, 10, 'the 10-min default relief stand, labelled as a default');
    assert.equal(duty.handover.defaulted, true);
    return 'one shift with a declared handover';
});

check('the 600-min shift limit is enforced, and the 12-hour shift is an opt-in', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 300)]),
        makeBlock('B2', 'V1', [makeRun('R2', 690, 300)])      // 630-min span
    ];
    const off = plan(blocks);
    assert.equal(off.duties.length, 2, '630 min is over the 600-min ceiling');
    assert.ok(/over the 600-min shift limit/.test(notesOf(off)), notesOf(off));
    return '630-min span -> 2 duties';
});

check('a 680-min shift is refused without the opt-in and allowed with it', () => {
    // Two 245-min blocks, each with its own 45-min stand, 90 min apart: 680 min on duty,
    // 500 min driving, two lunches. Legal at 720, illegal at 600.
    const blocks = [
        makeBlock('B1', 'V1', [timedRun('R1', 360, [125, 125], [45])]),   // 360-655
        makeBlock('B2', 'V1', [timedRun('R2', 745, [125, 125], [45])])    // 745-1040
    ];
    const off = plan(blocks);
    assert.equal(off.duties.length, 2, '680 min cannot be one shift without the opt-in');
    assert.ok(/would cover it, but allow_12h_urban is not opted in/.test(notesOf(off)),
        notesOf(off));
    const on = plan(blocks, { ...BIG_BLOCK, allow12hUrban: true, maxShiftMin: 720 });
    assert.equal(on.duties.length, 1, 'the opt-in allows the 680-min shift');
    assert.equal(on.duties[0].spanMin, 680);
    assert.equal(on.ok, true, reasonsOf(on));
    return '680 min: 2 duties off, 1 duty on';
});

check('the 720-min ceiling is reachable only through allow12hUrban (the engine clamps and says so)', () => {
    const clamped = normalizeRules({ maxShiftMin: 720 });
    assert.equal(clamped.maxShiftMin, 600, 'without the opt-in the ceiling is 600');
    assert.equal(clamped.allow12hUrban, false);
    const table = dutyRuleTable({ maxShiftMin: 720 });
    const row = table.rows.find(entry => entry.key === 'maxShiftMin');
    assert.ok(/NOT opted in/.test(row.verdict), row.verdict);
    assert.ok(/reduced to 600/.test(row.verdict), row.verdict);
    const opted = dutyRuleTable({ allow12hUrban: true, maxShiftMin: 720 });
    assert.equal(opted.rules.maxShiftMin, 720);
    assert.ok(/opted in/.test(opted.rows.find(entry => entry.key === 'maxShiftMin').verdict));
    assert.equal(normalizeRules({ allow_12h_urban: true }).maxShiftMin, 720,
        'the owner spelling allow_12h_urban is accepted too');
    return '600 by default, 720 only opted in';
});

check('max daily driving bounds the total inside one shift, breaks included', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 280)]),
        makeBlock('B2', 'V1', [makeRun('R2', 650, 280)])      // 570-min span, 560 driving
    ];
    const report = plan(blocks);
    assert.equal(report.duties.length, 2, '560 min of driving is over the 540-min ceiling');
    assert.ok(/over the 540-min daily driving limit/.test(notesOf(report)), notesOf(report));
    return '560 min driving -> 2 duties';
});

check('continuous driving runs through short stands and is refused in minutes', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100], [35])])];
    const report = plan(blocks);
    assert.equal(report.ok, false);
    assert.ok(/over the 270-min continuous driving limit/.test(reasonsOf(report)), reasonsOf(report));
    assert.equal(report.duties[0].breaks.some(entry => entry.kind === 'special'), false,
        'a 35-min stand is not a real break');
    assert.equal(report.duties[0].longestContinuousMin, 300);
    return '300 min with a 35-min stand -> refused';
});

check('a 45-min stand resets the continuous-driving clock', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100], [45])])];
    const report = plan(blocks);
    assert.equal(report.ok, true, reasonsOf(report));
    assert.equal(report.duties[0].longestContinuousMin, 200);
    assert.equal(report.duties[0].breaks[0].kind, 'lunch', 'the 45-min stand is the lunch here');
    return 'clock reset at 45 min';
});

check('the judgement is made to the second, not to a rounded minute', () => {
    const over = plan([makeBlock('B1', 'V1', [makeRun('R1', 360, 270.4)])]);
    assert.ok(/over the 270-min continuous driving limit/.test(reasonsOf(over)),
        '270.4 min is over 270: ' + reasonsOf(over));
    const exact = plan([makeBlock('B1', 'V1', [makeRun('R1', 360, 270)])]);
    assert.ok(!/continuous driving/.test(reasonsOf(exact)), 'exactly 270 is not over: ' + reasonsOf(exact));
    return '270.4 refused, 270.0 passed';
});

check('a shift over 240 min requires a lunch, chosen inside 30-120 and reported as a lunch', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [150, 150], [60])])];
    const report = plan(blocks);
    assert.equal(report.ok, true, reasonsOf(report));
    const duty = report.duties[0];
    assert.equal(duty.lunchRequired, 1);
    assert.equal(duty.lunchOwed, false);
    assert.equal(duty.lunches.length, 1);
    assert.equal(duty.lunches[0].minutes, 60);
    assert.equal(duty.breaks.length, 1);
    assert.equal(duty.breaks[0].kind, 'lunch', 'the lunch is not relabelled as the special break');
    return '60-min lunch at the stand the timetable gives';
});

check('the lunch length is chosen inside the range, capped at the maximum', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [100, 100], [200])])];
    const report = plan(blocks);
    const duty = report.duties[0];
    assert.equal(duty.lunches[0].minutes, 120, 'a 200-min stand still buys a 120-min lunch');
    assert.equal(duty.lunches[0].stoodMin, 200);
    return '200-min stand -> 120-min lunch';
});

check('a stand shorter than the lunch minimum cannot be the lunch', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [140, 140], [20])])];
    const report = plan(blocks);
    assert.ok(/over the 240-min lunch threshold/.test(reasonsOf(report)), reasonsOf(report));
    assert.ok(/longest stand inside the duty is 20 min/.test(reasonsOf(report)), reasonsOf(report));
    return '20-min stand -> lunch owed, in minutes';
});

check('a shift over 480 min requires a SECOND lunch, from another stand', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100, 200], [45, 45])])];
    const report = plan(blocks);
    const duty = report.duties[0];
    assert.equal(duty.spanMin, 590);
    assert.equal(duty.lunchRequired, 2);
    assert.equal(duty.lunches.length, 2);
    assert.notEqual(duty.lunches[0].atMinute, duty.lunches[1].atMinute, 'two different stands');
    assert.equal(report.ok, true, reasonsOf(report));
    return 'two 45-min lunches on a 590-min shift';
});

check('a second lunch with no second stand is refused, not quietly dropped', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100, 100], [60, 25])])];
    const report = plan(blocks);
    assert.equal(report.duties[0].lunchRequired, 2);
    assert.equal(report.duties[0].lunches.length, 1);
    assert.ok(/over the 480-min second-lunch threshold/.test(reasonsOf(report)), reasonsOf(report));
    return 'one stand, two lunches owed -> refused';
});

check('the rule table is the engine own numbers, one row per applied setting', () => {
    const table = dutyRuleTable();
    const applied = ['maxShiftMin', 'allow12hUrban', 'maxContinuousDrivingMin', 'specialBreakMin',
        'maxDailyDrivingMin', 'maxRestBetweenPartsMin', 'lunchThresholdMin', 'lunchMinMin',
        'lunchMaxMin', 'secondLunchAfterMin', 'maxBlockMin'];
    assert.deepEqual(table.rows.map(row => row.key), applied, 'no applied setting is missing, none is extra');
    for (const row of table.rows) {
        assert.equal(row.value, table.rules[row.key], `${row.key} prints the applied value`);
        assert.equal(row.default, DEFAULT_DUTY_RULES[row.key], `${row.key} prints the default`);
        assert.ok(typeof row.verdict === 'string' && row.verdict.length > 10, `${row.key} has a verdict`);
    }
    assert.ok(/270/.test(table.rows.find(row => row.key === 'maxContinuousDrivingMin').verdict));
    assert.ok(/540/.test(table.rows.find(row => row.key === 'maxDailyDrivingMin').verdict));
    return `${table.rows.length} settings, all applied`;
});

// v20 DROPS the four retired keys on save (see workspaceMigrations.normalizeDutyRules), but the
// engine still TOLERATES them in a block it is handed -- an in-memory state from before a load, a
// hand-edited file, a caller of plan() -- and echoes them back. Tolerating is not applying: the
// checks below pin that the figures neither join nor split a duty. Nothing is stored from them.
check('the carried schema-19 keys are tolerated in memory and no longer steer the plan', () => {
    const carried = normalizeRules({ maxDutyMin: 590, breakMin: 40, breakAfterMin: 210, maxGapMin: 60 });
    assert.equal(carried.maxDutyMin, 590, 'a stored legacy figure is carried, not rewritten');
    assert.equal(carried.breakMin, 40);
    assert.equal(carried.breakAfterMin, 210);
    assert.equal(carried.maxGapMin, 60);
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V1', [makeRun('R2', 620, 200)])
    ];
    const report = plan(blocks, { ...BIG_BLOCK, maxGapMin: 5, maxDutyMin: 100 });
    assert.equal(report.duties.length, 1, 'the retired max-gap/max-duty pair no longer joins or splits');
    assert.equal(report.rules.maxGapMin, 5, 'and the carried value is still echoed');
    return 'legacy figures tolerated and echoed, never applied, never stored by v20';
});

check('the old limit names are not resurrected', () => {
    const stored = normalizeRules({ maxDrivingMin: 90, maxSpreadMin: 500 });
    assert.equal('maxDrivingMin' in stored, false);
    assert.equal('maxSpreadMin' in stored, false);
    assert.equal(stored.maxBlockMin, 180);
    assert.equal(stored.maxShiftMin, 600);
    return 'old pair dropped, new pair defaulted';
});

check('the defaults are the owner figures, and the block rule has not moved', () => {
    assert.equal(DEFAULT_DUTY_RULES.maxShiftMin, 600);
    assert.equal(DEFAULT_DUTY_RULES.allow12hUrban, false, '12-hour urban shifts are off by default');
    assert.equal(DEFAULT_DUTY_RULES.maxContinuousDrivingMin, 270);
    assert.equal(DEFAULT_DUTY_RULES.specialBreakMin, 45);
    assert.equal(DEFAULT_DUTY_RULES.maxDailyDrivingMin, 540);
    assert.equal(DEFAULT_DUTY_RULES.maxRestBetweenPartsMin, 180);
    assert.equal(DEFAULT_DUTY_RULES.lunchThresholdMin, 240);
    assert.equal(DEFAULT_DUTY_RULES.lunchMinMin, 30);
    assert.equal(DEFAULT_DUTY_RULES.lunchMaxMin, 120);
    assert.equal(DEFAULT_DUTY_RULES.secondLunchAfterMin, 480);
    assert.equal(DEFAULT_DUTY_RULES.maxBlockMin, 180, 'the owner gave 180 for the block rule');
    assert.equal(DEFAULT_DUTY_RULES.maxGapMin, null);
    assert.deepEqual(DEFAULT_DUTY_RULES.blockStops, []);
    assert.deepEqual(DEFAULT_DUTY_RULES.reliefStops, []);
});

check('a block limit that cannot be met is named, not hidden', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, blockStops: ['sB'] });
        assert.equal(report.ok, false, 'the schedule cannot be covered at a legal boundary');
        assert.ok(report.violations.some(v => /not a designated block boundary/.test(v.reason)),
            'the refusal names the stop: ' + report.violations.map(v => v.reason).join(' | '));
        return 'forced change reported at the unlisted stop';
    });
});

check('a one-directional run is a standalone block, and each is its own shift', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(oneWayRoute(), ONE_WAY_SERVICE, RULES);
        assert.equal(report.runs.length, 3);
        assert.equal(report.blocks.length, 3, 'the bus disappears at C, so nothing chains');
        assert.equal(report.blocks.every(block => block.runs.length === 1), true);
        assert.equal(report.duties.length, 3);
        return '3 runs -> 3 standalone blocks -> 3 duties';
    });
});

check('the same input always produces the same report', () => {
    return withFixture(TIMES, () => {
        const a = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        const b = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(JSON.stringify(a.duties.map(d => [d.id, d.blockIds, d.runIds])),
            JSON.stringify(b.duties.map(d => [d.id, d.blockIds, d.runIds])));
        assert.equal(JSON.stringify(a.blocks.map(block => [block.id, block.busId])),
            JSON.stringify(b.blocks.map(block => [block.id, block.busId])));
        return 'stable ids, stable grouping';
    });
});

check('assignBlocks alone refuses to grow a block past the limit', () => {
    return withFixture(TIMES, () => {
        const runs = [];
        for (let i = 0; i < 4; i++) {
            const start = 360 + i * 100;
            runs.push({
                id: `R${i}`, startStopId: 'sA', endStopId: 'sA',
                startMinute: start, endMinute: start + 65, turnaroundMinutes: 0,
                driveMinutes: 65, standingMinutes: 0
            });
        }
        const blocks = assignBlocks(runs, { maxBlockMin: 180 });
        assert.ok(blocks.every(block => block.endMinute - block.startMinute <= 180));
        assert.equal(blocks.filter(block => block.runs.length === 2).length >= 1, true,
            'two 65-min runs still fit in 180, a third does not');
        return `${blocks.length} blocks`;
    });
});

check('the report writes nothing into the workspace', () => {
    return withFixture(TIMES, () => {
        const before = JSON.stringify([state.stopDatabase, state.segmentTimes, state.dutyRules]);
        dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(JSON.stringify([state.stopDatabase, state.segmentTimes, state.dutyRules]), before);
        return 'state unchanged';
    });
});

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;