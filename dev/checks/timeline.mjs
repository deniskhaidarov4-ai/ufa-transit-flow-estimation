// timeline.mjs — the shift planner's horizontal timeline, pinned without a browser.
//
//     node --import ./dev/register.mjs dev/checks/timeline.mjs
//
// `dutyTimeline.js` is pure: it draws one duty's runs and the stands between them, and it is the only
// place the bar's geometry is computed. What these checks pin is exactly what the owner asked for and
// what a bar can get wrong silently:
//
//   * a run block is as wide as its TRAVEL TIME, so two runs of 32 and 33 min differ by 3%;
//   * a run's colour is its LEG — green one direction, blue the other, and on a closed loop the
//     successive trips alternate;
//   * a run that is not a full declared S -> E run is YELLOW, because that is the shape a planner has
//     to see at a glance;
//   * stands are RED for a lunch, ORANGE for a special break and AMBER for a stand or a rest between
//     parts;
//   * a stand's length is adjustable, and the totals follow it — driving does not change, the shift
//     clock does;
//   * the bar is clamped to the route's service span, and anything outside it is named rather than
//     drawn as if the route ran later than it does.

import assert from 'node:assert/strict';
import { buildDutyTimeline, LEG_COLOURS, TRIMMED_COLOUR } from '../../dutyTimeline.js';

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

// A two-ended route: sA and sB are both declared starts and ends, so a normal return run is a full
// run. sC is an interior stop — a run that starts there is what the boundary shortened.
const ROUTE = {
    stopRefs: [{ id: 'sA', isEndStop: true }, { id: 'sB', isEndStop: true }, { id: 'sC', isEndStop: false }],
    startBoundaries: ['sA', 'sB'],
    endBoundaries: ['sA', 'sB']
};
const SPAN = { spanStart: 300, spanEnd: 600 };

const part = (runId, fromStopId, toStopId, startMinute, endMinute) =>
    ({ runId, fromStopId, toStopId, startMinute, endMinute });

// A-B (32), then A-B (33) back: 10 min standing at B and 10 at A.
const DUTY = {
    startMinute: 360,
    endMinute: 435,
    parts: [
        part('R1', 'sA', 'sB', 360, 392),
        part('R2', 'sB', 'sA', 402, 435)
    ],
    breaks: [{ kind: 'lunch', afterStopId: 'sB', atMinute: 392, minutes: 10 }]
};

const build = (duty = DUTY, options = {}) =>
    buildDutyTimeline(duty, { ...SPAN, route: ROUTE, ...options });

const blocksOf = (timeline, kind) => timeline.blocks.filter(block => block.kind === kind);

check('a run block is as wide as its travel time, and the bar covers the duty', () => {
    const timeline = build();
    const runs = blocksOf(timeline, 'run');
    assert.equal(runs.length, 2, `two runs expected, got ${runs.length}`);
    // The window is 360..435 = 75 min; 32/75 and 33/75 of it.
    assert.ok(Math.abs(runs[0].widthPct - (32 / 75) * 100) < 1e-6, `run 1 width ${runs[0].widthPct}`);
    assert.ok(Math.abs(runs[1].widthPct - (33 / 75) * 100) < 1e-6, `run 2 width ${runs[1].widthPct}`);
    assert.equal(timeline.totals.drivingMin, 65, 'driving is the runs, added');
    return `${runs[0].minutes} min and ${runs[1].minutes} min wide · window ${timeline.start}-${timeline.end}`;
});

check('a run is coloured by its leg: green one way, blue the other', () => {
    const runs = blocksOf(build(), 'run');
    assert.equal(runs[0].leg, 'out');
    assert.equal(runs[0].colour, LEG_COLOURS.out, 'the declared S -> E direction is the first leg');
    assert.equal(runs[1].leg, 'back');
    assert.equal(runs[1].colour, LEG_COLOURS.back);
    return 'sA->sB green · sB->sA blue';
});

check('a closed loop has no direction to read, so the legs are the successive trips and they alternate', () => {
    const duty = {
        startMinute: 400,
        endMinute: 530,
        parts: [
            part('R1', 'sA', 'sA', 400, 432),
            part('R2', 'sA', 'sA', 442, 475),
            part('R3', 'sA', 'sA', 485, 517)
        ],
        breaks: []
    };
    const runs = blocksOf(build(duty), 'run');
    assert.deepEqual(runs.map(run => run.leg), ['out', 'back', 'out'], 'a loop alternates instead of repeating one colour');
    assert.notEqual(runs[0].colour, runs[1].colour);
    return 'loop: green, blue, green';
});

check('a run the S or E boundary shortened is yellow, and a full S -> E run is not', () => {
    const duty = {
        startMinute: 380,
        endMinute: 500,
        parts: [
            part('R1', 'sA', 'sB', 380, 412),   // full declared S -> E
            part('R2', 'sB', 'sA', 420, 453),   // full declared S -> E the other way
            part('R3', 'sC', 'sA', 470, 500)    // starts at an interior stop, not at S
        ],
        breaks: []
    };
    const runs = blocksOf(build(duty), 'run');
    assert.equal(runs[0].trimmed, false, 'a declared full run is not shortened');
    assert.equal(runs[2].trimmed, true, 'a run that does not start at S is shortened by the boundary');
    assert.equal(runs[2].colour, TRIMMED_COLOUR, 'and it is yellow, not a leg colour');
    assert.notEqual(runs[0].colour, TRIMMED_COLOUR);
    return 'short-turn run painted yellow';
});

check('the stand between two runs carries its kind: lunch red, special break orange, stand amber', () => {
    const withKind = (kind) => build({
        ...DUTY,
        breaks: [{ kind, afterStopId: 'sB', atMinute: 392, minutes: 10 }]
    });
    const lunch = blocksOf(withKind('lunch'), 'lunch')[0];
    const special = blocksOf(withKind('special'), 'special')[0];
    const rest = blocksOf(withKind('rest'), 'rest')[0];
    assert.equal(lunch.colour, '#dc3545', 'lunch is red');
    assert.equal(special.colour, '#fd7e14', 'the special break is orange');
    assert.equal(rest.colour, '#c98a1b', 'a rest between parts is amber');
    // A gap the engine did not classify is still a stand, and it is drawn.
    const plain = build({ ...DUTY, breaks: [] });
    const stand = blocksOf(plain, 'stand')[0];
    assert.ok(stand, 'the 10-min gap is drawn even with no break declared');
    assert.equal(stand.minutes, 10);
    return 'red / orange / amber, and an undeclared gap is a stand';
});

check('a stand can be lengthened and removed, and the bar follows without inventing a second shift clock', () => {
    // A day with room to stand: 20 minutes between the two runs.
    const roomy = {
        startMinute: 360,
        endMinute: 445,
        parts: [part('R1', 'sA', 'sB', 360, 392), part('R2', 'sB', 'sA', 412, 445)],
        breaks: [{ kind: 'special', afterStopId: 'sB', atMinute: 392, minutes: 20 }]
    };
    const base = build(roomy);
    const longer = build(roomy, { manual: { 392: 35 } });
    const stand = blocksOf(longer, 'special')[0];
    assert.equal(stand.requested, 35, 'the control carries the length the planner asked for');
    assert.equal(stand.minutes, 20, 'and the bar draws no more than the gap the timetable has');
    assert.equal(stand.fits, false);
    assert.equal(stand.manual, true);
    assert.equal(longer.totals.drivingMin, base.totals.drivingMin, 'a longer stand does not drive anything');
    assert.equal(longer.totals.breakMinutes, base.totals.breakMinutes, 'and it cannot add stood time the gap lacks');
    assert.equal(longer.totals.covered, base.totals.covered, 'the runs did not move');
    // Within the gap, the stand really grows and the bar says so.
    const within = build(roomy, { manual: { 392: 15 } });
    assert.equal(blocksOf(within, 'special')[0].minutes, 15);
    assert.equal(within.totals.breakMinutes, base.totals.breakMinutes - 5, 'five minutes given back to the bar');
    // The shift clock is `dutyReport()`'s figure, not the bar's: the timeline must not grow a second
    // version of it (it excludes the lunch and treats a rest gap differently from a stand).
    assert.equal(longer.totals.shiftMin, undefined, 'the bar reports no shift clock of its own');
    // 0 removes it from the bar.
    const removed = build(roomy, { manual: { 392: 0 } });
    assert.equal(blocksOf(removed, 'special').length, 0, 'a stand set to 0 is gone');
    assert.equal(removed.totals.breakMinutes, 0);
    return 'asked 35, drawn 20 (the gap) · 15 within it · 0 removes it';
});

check('a stand longer than the gap before the next departure is refused in words, not drawn as if it fit', () => {
    const timeline = build(DUTY, { manual: { 392: 40 } });   // the gap is 10 min
    const stand = blocksOf(timeline, 'lunch')[0];
    assert.equal(stand.fits, false, '40 min cannot live in a 10-min gap');
    assert.equal(stand.gap, 10);
    assert.match(timeline.warnings.join(' '), /leaves 10 min before the 06:42 departure|leaves 10 min/,
        timeline.warnings.join(' '));
    return 'warned, with the gap named';
});

check('the bar is clamped to the service span, and time outside it is named', () => {
    const duty = {
        startMinute: 280,
        endMinute: 620,
        parts: [part('R1', 'sA', 'sB', 280, 312), part('R2', 'sB', 'sA', 600, 620)],
        breaks: []
    };
    const timeline = build(duty);
    assert.equal(timeline.start, 300, 'the bar starts at the span, not before it');
    assert.equal(timeline.end, 600, 'and ends at the span, not after it');
    assert.equal(timeline.outside.length, 2, `both out-of-span runs are named: ${JSON.stringify(timeline.outside)}`);
    assert.match(timeline.outside[0].why, /before the service span/);
    assert.ok(timeline.blocks.length >= 2, 'and the runs are still drawn, clamped into the window');
    return `window ${timeline.start}-${timeline.end} · ${timeline.outside.length} blocks outside it`;
});

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
