// timeline.mjs — the shift planner's horizontal timeline, pinned without a browser.
//
//     node --import ./dev/register.mjs dev/checks/timeline.mjs
//
// `dutyTimeline.js` is pure: it draws one duty's runs and the stands between them, and it is the only
// place the bar's geometry is computed. What these checks pin is exactly what the owner asked for and
// what a bar can get wrong silently:
//
//   * a run block is as wide as its TRAVEL TIME, so two runs of 32 and 33 min differ by 3%;
//   * a run's colour is its LEG — green one direction, blue the other, and a closed loop is ONE leg,
//     so identical complete circuits share one colour (they used to alternate by run order);
//   * a run the ENGINE SHORTENED is YELLOW — a boundary trim, a meal cut or a peak short turn — and a
//     full generated leg stays green/blue even when it starts at an end stop rather than at S;
//   * stands are RED for a lunch, ORANGE for a special break and AMBER for a stand or a rest between
//     parts;
//   * a stand's length is adjustable, and the totals follow it — driving does not change, the shift
//     clock does;
//   * the bar is clamped to the route's service span, and anything outside it is named rather than
//     drawn as if the route ran later than it does.

import assert from 'node:assert/strict';
import {
    buildDutyTimeline, buildManualTimeStopDiagram, buildScheduleDiagram, LEG_COLOURS, TRIMMED_COLOUR, TIMELINE_KIND,
    diagramStopOrder, diagramStopOrderFromSequence
} from '../../dutyTimeline.js';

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

check('a closed loop is ONE leg, so identical circuits share one colour (owner, 2026-12-08)', () => {
    // Route 74 is a single circuit: every run of the day leaves the loop start and comes back to it.
    // The bar used to alternate green/blue by run order, so two identical complete circuits of one
    // duty were painted differently and the colour said nothing about the work being driven.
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
    assert.deepEqual(runs.map(run => run.leg), ['out', 'out', 'out'], 'a circuit is one leg, not an alternating pair');
    assert.equal(new Set(runs.map(run => run.colour)).size, 1, 'identical complete circuits must share one colour');
    assert.equal(runs[0].colour, LEG_COLOURS.out);
    return 'loop: one colour for every circuit';
});

check('a run the ENGINE shortened is yellow, and a whole leg of a loop is not — however it starts', () => {
    // The owner's bug (2026-12-04): route 226 declares S and E at the loop start, so every leg of the
    // day (loop start -> far end, far end -> loop start) was painted yellow even though none of them
    // was cut. Yellow must mean CUT, not "does not look like S -> E".
    const duty = {
        startMinute: 380,
        endMinute: 500,
        parts: [
            part('R1', 'sA', 'sB', 380, 412),   // whole leg, not cut
            part('R2', 'sB', 'sA', 420, 453),   // whole leg the other way, not cut
            { ...part('R3', 'sC', 'sA', 470, 500), startTrimmed: true }  // the engine cut this one
        ],
        breaks: []
    };
    const runs = blocksOf(build(duty), 'run');
    assert.equal(runs[0].trimmed, false, 'a whole leg is not shortened');
    assert.equal(runs[1].trimmed, false, 'and neither is the leg that starts at the far end');
    assert.equal(runs[2].trimmed, true, 'a run the engine CUT is shortened');
    assert.equal(runs[2].colour, TRIMMED_COLOUR, 'and it is yellow, not a leg colour');
    assert.notEqual(runs[0].colour, TRIMMED_COLOUR);
    // A meal cut marks its two halves; a peak short turn marks itself.
    const meal = blocksOf(build({
        ...duty,
        parts: [
            { ...part('R1', 'sA', 'sB', 380, 392), endTrimmed: true },
            { ...part('R2', 'sB', 'sA', 400, 430), startTrimmed: true }
        ]
    }), 'run');
    assert.deepEqual(meal.map(run => run.trimmed), [true, true], 'both halves of a meal cut are yellow');
    const turn = blocksOf(build({ ...duty, parts: [{ ...part('R1', 'sA', 'sB', 380, 412), shortTurn: true }] }), 'run');
    assert.equal(turn[0].trimmed, true, 'a peak short turn is yellow');
    return 'whole legs keep their colour · a boundary/meal cut and a short turn are yellow';
});

check('a run and a stand carry their start and end clock, so a block names both ends', () => {
    const runs = blocksOf(build(), 'run');
    assert.equal(runs[0].spanText, '06:00–06:32', runs[0].spanText);
    const lunch = blocksOf(build(), 'lunch')[0];
    assert.equal(lunch.spanText, '06:32–06:42', lunch.spanText);
    return 'run 06:00–06:32 · lunch 06:32–06:42';
});

check('a stand the planner adds says WHAT it is, and a lunch can exist where the engine placed none', () => {
    // An inserted stand with a kind: the draft lane paints it as a lunch, not an unlabelled gap.
    const tight = {
        startMinute: 360,
        endMinute: 425,
        parts: [part('R1', 'sA', 'sB', 360, 392), part('R2', 'sB', 'sA', 392, 425)],
        breaks: []
    };
    const added = build(tight, { manual: { 392: { minutes: 45, kind: 'lunch' } } });
    const stand = added.draft.blocks.filter(block => block.kind !== 'run')[0];
    assert.ok(stand, 'the draft draws it');
    assert.equal(stand.kind, 'lunch');
    assert.equal(stand.colour, TIMELINE_KIND.lunch.colour, 'red, because it is a lunch');
    assert.equal(stand.minutes, 45);
    assert.equal(added.blocks.filter(block => block.kind !== 'run').length, 0,
        'the engine lane still has no stand at that minute');
    // Changing the kind of an EXISTING stand keeps its length and recolours it.
    const special = build(DUTY, { manual: { 392: { minutes: 10, kind: 'special' } } });
    const relabelled = blocksOf(special, 'special')[0];
    assert.ok(relabelled, 'the 10-min stand is now an orange special break');
    assert.equal(relabelled.minutes, 10);
    // A bare number still means "just the length", and keeps the engine's kind.
    const bare = build(DUTY, { manual: { 392: 12 } });
    assert.ok(blocksOf(bare, 'lunch').length === 1, 'the bare length keeps the engine\'s lunch');
    return 'lunch added where there was no gap · a special break relabels a stand · a bare number keeps the kind';
});

check('a stand too short for the rule is a stand, and the bar says the meal is still owed', () => {
    // A duty that OWES a meal: the point of the note is that a 5-min stand does not pay it.
    const tight = {
        startMinute: 360,
        endMinute: 425,
        parts: [part('R1', 'sA', 'sB', 360, 392), part('R2', 'sB', 'sA', 392, 425)],
        breaks: [],
        lunchRequired: 1,
        lunches: []
    };
    const floors = { mealMin: 30, specialMin: 45 };
    const standsOf = (frame) => frame.draft.blocks.filter(block => block.kind !== 'run');

    const short = build(tight, { ...floors, manual: { 392: { minutes: 5, kind: 'lunch' } } });
    const five = standsOf(short)[0];
    assert.ok(five, 'the draft still draws the stand');
    assert.equal(five.kind, 'stand', 'a 5-min gap is not a lunch');
    assert.equal(five.colour, TIMELINE_KIND.stand.colour, 'amber, not red');
    assert.ok(short.warnings.some(note => /STILL OWED/.test(note) && /5 min/.test(note)),
        'the bar must say the meal is owed: ' + short.warnings.join(' | '));

    const atFloor = build(tight, { ...floors, manual: { 392: { minutes: 30, kind: 'lunch' } } });
    assert.equal(standsOf(atFloor)[0].kind, 'lunch', 'at the minimum it IS a lunch');
    assert.ok(!atFloor.warnings.some(note => /STILL OWED/.test(note)), 'and nothing is owed');

    const shortSpecial = build(tight, { ...floors, manual: { 392: { minutes: 20, kind: 'special' } } });
    assert.equal(standsOf(shortSpecial)[0].kind, 'stand', 'a 20-min stand is not the 45-min special break');
    assert.ok(shortSpecial.warnings.some(note => /STILL OWED/.test(note) && /special break/.test(note)),
        shortSpecial.warnings.join(' | '));

    // A duty whose meal is already placed says so, instead of claiming a debt it does not have.
    const fed = build({ ...tight, lunches: [{ minutes: 45 }] }, { ...floors, manual: { 392: { minutes: 5, kind: 'lunch' } } });
    assert.equal(standsOf(fed)[0].kind, 'stand', 'still not a lunch');
    assert.ok(!fed.warnings.some(note => /STILL OWED/.test(note)), 'nothing is owed on that duty');
    assert.ok(fed.warnings.some(note => /meal is elsewhere/.test(note)),
        'the note names the truth: ' + fed.warnings.join(' | '));

    // With no floor passed (an older caller) nothing changes: the kind is a label, as before.
    const noFloor = build(tight, { manual: { 392: { minutes: 5, kind: 'lunch' } } });
    assert.equal(standsOf(noFloor)[0].kind, 'lunch', 'a caller that states no minimum keeps the old behaviour');
    return '5-min lunch → stand + still owed · 30 min → lunch · 20-min special → stand';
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

check('a gap rest the engine cut is painted in its own colour, with its own label', () => {
    // The engine removed the runs between 402 and 485 and recorded the pause as a shift-cut rest.
    // It is not a stand, a lunch or a special break, and the bar has to show that.
    const cut = build({
        startMinute: 360,
        endMinute: 560,
        parts: [part('R1', 'sA', 'sB', 360, 392), part('R2', 'sB', 'sA', 485, 560)],
        breaks: [],
        rests: [{ kind: 'shift-cut', atMinute: 392, afterStopId: 'sB', minutes: 93, fromMinute: 402, toMinute: 485 }]
    });
    const gap = blocksOf(cut, 'shift-cut')[0];
    assert.ok(gap, 'the gap rest is drawn: ' + cut.blocks.map(block => block.kind).join(','));
    assert.equal(gap.colour, TIMELINE_KIND['shift-cut'].colour, 'the gap rest has its own colour');
    assert.notEqual(gap.colour, TIMELINE_KIND.stand.colour, 'and it is not painted as an ordinary stand');
    assert.notEqual(gap.colour, TIMELINE_KIND.lunch.colour, 'nor as a lunch');
    assert.equal(gap.minutes, 93, 'its length is the hole the cut left');
    assert.equal(gap.start, 392, 'drawn from the arrival');
    assert.equal(gap.editable, false, 'the planner cannot relabel an engine cut');
    assert.match(gap.label, /gap rest 93 min/, 'the bar says what it is: ' + gap.label);
    return 'purple #6f42c1 - 93 min - not editable';
});

check('a lunch is painted at most two hours, and the rest of the stand is a stand', () => {
    // The engine records the meal's own minutes inside a long stand; a planner can store a longer
    // lunch. Neither may be painted as a three-hour meal (owner, 2026-12-05).
    const longDuty = {
        startMinute: 360,
        endMinute: 630,
        parts: [part('R1', 'sA', 'sB', 360, 420), part('R2', 'sB', 'sA', 570, 630)],
        breaks: [{ kind: 'lunch', afterStopId: 'sB', atMinute: 420, minutes: 120, stoodMin: 150 }]
    };
    const long = build(longDuty, { spanStart: 300, spanEnd: 700, mealMax: 120 });
    const lunches = blocksOf(long, 'lunch');
    assert.equal(lunches.length, 1, 'one lunch is painted');
    assert.equal(lunches[0].minutes, 120, 'and it is two hours long: ' + lunches[0].label);
    const rest = long.blocks.filter(block => block.kind === 'stand' && block.atMinute === 420)[0];
    assert.ok(rest, 'the rest of the 150-min stand is painted: ' + long.blocks.map(block => block.kind).join(','));
    assert.equal(rest.minutes, 30, 'as the stand it is');
    assert.equal(rest.colour, TIMELINE_KIND.stand.colour, 'amber, not red');
    // A stored lunch longer than the maximum is capped the same way, and the bar says so.
    const stored = build({ ...longDuty, breaks: [] },
        { spanStart: 300, spanEnd: 700, mealMax: 120, manual: { 420: { minutes: 180, kind: 'lunch' } } });
    const red = blocksOf(stored, 'lunch')[0];
    assert.equal(red.minutes, 120, 'a stored 180-min lunch is painted as 120: ' + red.label);
    assert.equal(stored.draft.blocks.filter(block => block.kind === 'lunch')[0].minutes, 120,
        'in the draft lane too');
    assert.match(stored.warnings.join(' '), /at most 120 min/, 'and the bar says so: ' + stored.warnings.join(' | '));
    return 'engine 150-min stand -> 120 lunch + 30 stand · stored 180 -> 120 + 60';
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

check('the draft is a second lane: the stand takes the stored length and the runs after it move', () => {
    const roomy = {
        startMinute: 360,
        endMinute: 445,
        parts: [part('R1', 'sA', 'sB', 360, 392), part('R2', 'sB', 'sA', 412, 445)],
        breaks: [{ kind: 'lunch', afterStopId: 'sB', atMinute: 392, minutes: 20 }]
    };
    const timeline = build(roomy, { manual: { 392: 35 } });
    const engineStand = timeline.blocks.filter(b => b.kind === 'lunch')[0];
    const draftStand = timeline.draft.blocks.filter(b => b.kind === 'lunch')[0];
    assert.equal(engineStand.minutes, 20, 'the engine\'s lane still says 20: a 20-min gap is a 20-min gap');
    assert.equal(engineStand.requested, 35, 'and the request is recorded beside it');
    assert.equal(draftStand.minutes, 35, 'the draft lane is the length the planner stored');
    assert.equal(timeline.draft.shiftedBy, 15, 'the 15 min the gap could not hold is the push');
    const engineRuns = timeline.blocks.filter(b => b.kind === 'run');
    const draftRuns = timeline.draft.blocks.filter(b => b.kind === 'run');
    assert.equal(engineRuns[1].start, 412, 'the engine\'s second run has not moved');
    assert.equal(draftRuns[1].start, 427, 'the draft\'s second run has, by 15 min');
    assert.equal(draftRuns[1].pushedBy, 15);
    assert.equal(timeline.draftTotals.covered, timeline.totals.covered + 15, 'and the draft day is 15 min longer');
    return 'engine 20 / draft 35 · the 06:52 run becomes 07:07';
});

check('a stand can be inserted where two runs leave no gap at all — in the draft lane only', () => {
    // No gap between the runs: the engine has nothing to put there.
    const tight = {
        startMinute: 360,
        endMinute: 425,
        parts: [part('R1', 'sA', 'sB', 360, 392), part('R2', 'sB', 'sA', 392, 425)],
        breaks: []
    };
    const before = build(tight);
    assert.equal(before.blocks.filter(b => b.kind !== 'run').length, 0, 'the engine has no stand to draw');
    assert.equal(before.draft.blocks.filter(b => b.kind !== 'run').length, 0, 'and neither has the draft');
    const after = build(tight, { manual: { 392: 10 } });
    assert.equal(after.blocks.filter(b => b.kind !== 'run').length, 0,
        'the inserted stand must never appear in the ENGINE\'s lane');
    const stand = after.draft.blocks.filter(b => b.kind !== 'run')[0];
    assert.ok(stand, 'the draft lane draws it');
    assert.equal(stand.inserted, true);
    assert.equal(stand.minutes, 10);
    assert.equal(stand.gap, 0);
    assert.equal(after.draft.inserted, 1);
    assert.equal(after.draft.shiftedBy, 10, 'the runs after it move by the whole stand');
    assert.equal(after.draft.blocks.filter(b => b.kind === 'run')[1].start, 402);
    assert.match(after.warnings.join(' '), /has no gap to sit in/, after.warnings.join(' '));
    return 'inserted 10 min: engine unchanged, draft pushes the 06:32 departure to 06:42';
});

check('a gap rest can be INSERTED by the planner, not only cut by the engine', () => {
    // The engine cuts a gap rest when it removes runs. The planner may also add one where two runs
    // meet, which is how a split shift is written by hand; it is a stored length with the kind, so it
    // survives a save, and it lives in the draft lane because the engine planned no pause there.
    const tight = {
        startMinute: 360,
        endMinute: 425,
        parts: [part('R1', 'sA', 'sB', 360, 392), part('R2', 'sB', 'sA', 392, 425)],
        breaks: []
    };
    const after = build(tight, { manual: { 392: { minutes: 30, kind: 'shift-cut' } } });
    assert.equal(after.blocks.filter(b => b.kind !== 'run').length, 0, 'the engine lane gains nothing');
    const gap = after.draft.blocks.filter(b => b.kind === 'shift-cut')[0];
    assert.ok(gap, 'the draft lane draws the gap rest: ' + after.draft.blocks.map(b => b.kind).join(','));
    assert.equal(gap.colour, TIMELINE_KIND['shift-cut'].colour, 'in its own purple');
    assert.equal(gap.minutes, 30, 'at the length the planner set');
    assert.equal(gap.inserted, true, 'as an inserted pause');
    assert.equal(after.draft.shiftedBy, 30, 'and the later runs move by it');
    return '30-min gap rest inserted, purple, draft lane only';
});

check('a stored length of 0 takes the stand out of both lanes', () => {
    const timeline = build(DUTY, { manual: { 392: 0 } });
    assert.equal(timeline.blocks.filter(b => b.kind !== 'run').length, 0, 'the engine lane drops it');
    assert.equal(timeline.draft.blocks.filter(b => b.kind !== 'run').length, 0, 'and so does the draft');
    assert.equal(timeline.draft.shiftedBy, 0, 'nothing moved');
    return 'removed in both lanes';
});

check('diagram stop order: a one-way route keeps its travel order', () => {
    // No end stop repeats in the sequence, so there is no return half to fold: keep the order.
    assert.deepEqual(diagramStopOrderFromSequence(['a', 'b', 'c', 'd'], ['a', 'd']), ['a', 'b', 'c', 'd']);
    // A stop repeated in the middle does not make the route two-ended; duplicates fold into one row.
    assert.deepEqual(diagramStopOrderFromSequence(['a', 'x', 'b', 'x', 'c'], ['a', 'c']), ['a', 'x', 'b', 'c']);
    // No declared ends, an end not in the sequence, or more than two ends: keep the order.
    assert.deepEqual(diagramStopOrderFromSequence(['a', 'b', 'c'], []), ['a', 'b', 'c']);
    assert.deepEqual(diagramStopOrderFromSequence(['a', 'b', 'c'], ['z']), ['a', 'b', 'c']);
    assert.deepEqual(diagramStopOrderFromSequence(['a', 'b', 'c', 'd'], ['a', 'b', 'c']), ['a', 'b', 'c', 'd']);
    assert.deepEqual(diagramStopOrderFromSequence([], ['a']), []);
    assert.deepEqual(diagramStopOrderFromSequence(['a', 'a', 'b'], []), ['a', 'b']);
    return 'one-way, unknown end and more than two ends leave the route order alone';
});

check('diagram stop order: an out-and-back route interleaves the return and outbound rows between its two end stops', () => {
    // Out-and-back with distinct outbound and return stops: the shared start/finish stop is top,
    // the other end stop is bottom, and rows alternate outbound then return:
    // 1, 2, n-1, 3, n-2, ... so the outbound line only moves down and the return line only moves up.
    const back = diagramStopOrderFromSequence(
        ['A', 'o1', 'o2', 'B', 'q1', 'q2', 'A'], ['B', 'A']);
    assert.deepEqual(back, ['A', 'o1', 'q2', 'o2', 'q1', 'B']);
    // Shared return stops (A..E and back over the same ids) still give one monotonically reading row
    // per stop with the far end stop at the bottom.
    const shared = diagramStopOrderFromSequence(['A', 'B', 'C', 'D', 'E', 'D', 'C', 'B', 'A'], ['A', 'E']);
    assert.deepEqual(shared, ['A', 'B', 'C', 'D', 'E']);
    // A one-way route keeps its travel order; the end stops do not rotate it.
    const rotated = diagramStopOrderFromSequence(['B', 'C', 'D', 'E', 'D', 'C'], ['C', 'D']);
    assert.deepEqual(rotated, ['B', 'C', 'D', 'E']);
    return 'top, return/outbound interleave, bottom end stop';
});

check('diagram stop order: extra stops of the longer leg sit next to the bottom end stop, and the leg lines stay monotone', () => {
    // Outbound leg longer: its surplus stops follow one another just above the bottom end stop B.
    const outLong = diagramStopOrderFromSequence(
        ['A', 'o1', 'o2', 'o3', 'o4', 'o5', 'B', 'q1', 'q2', 'q3', 'A'], ['A', 'B']);
    assert.deepEqual(outLong, ['A', 'o1', 'q3', 'o2', 'q2', 'o3', 'q1', 'o4', 'o5', 'B']);
    // Return leg longer: its surplus stops (the ones nearest B) sit sequentially above B.
    const retLong = diagramStopOrderFromSequence(
        ['A', 'o1', 'o2', 'B', 'q1', 'q2', 'q3', 'q4', 'q5', 'A'], ['A', 'B']);
    assert.deepEqual(retLong, ['A', 'o1', 'q5', 'o2', 'q4', 'q3', 'q2', 'q1', 'B']);
    // Check the rule on both: outbound rows rise strictly to the bottom, return rows fall strictly
    // back to the top.
    const rowOf = (order) => new Map(order.map((id, index) => [id, index]));
    for (const [order, outLeg, retLeg] of [
        [outLong, ['A', 'o1', 'o2', 'o3', 'o4', 'o5', 'B'], ['B', 'q1', 'q2', 'q3', 'A']],
        [retLong, ['A', 'o1', 'o2', 'B'], ['B', 'q1', 'q2', 'q3', 'q4', 'q5', 'A']]
    ]) {
        const row = rowOf(order);
        for (let i = 1; i < outLeg.length; i++) assert.ok(row.get(outLeg[i]) > row.get(outLeg[i - 1]), 'outbound only moves down: ' + order.join(','));
        for (let i = 1; i < retLeg.length; i++) assert.ok(row.get(retLeg[i]) < row.get(retLeg[i - 1]), 'return only moves up: ' + order.join(','));
        assert.equal(order[0], 'A');
        assert.equal(order[order.length - 1], 'B');
    }
    return 'surplus stops placed next to the bottom bound; both legs monotone';
});

check('diagram stop order: a loop without another end stop puts the halfway stop at the bottom, and the route helper reads stopRefs', () => {
    // Circle loop [a b c d e a] with only a declared: a is top, the halfway stop c is bottom, and the
    // return and outbound rows alternate between them.
    const loop = diagramStopOrderFromSequence(['a', 'b', 'c', 'd', 'e', 'a'], ['a']);
    assert.deepEqual(loop, ['a', 'b', 'e', 'd', 'c']);
    const rowOf = new Map(loop.map((id, index) => [id, index]));
    const travel = ['a', 'b', 'c', 'd', 'e', 'a'];
    for (let i = 1; i < 3; i++) assert.ok(rowOf.get(travel[i]) > rowOf.get(travel[i - 1]), 'first half moves down');
    for (let i = 4; i < travel.length; i++) assert.ok(rowOf.get(travel[i]) < rowOf.get(travel[i - 1]), 'second half moves up');
    // diagramStopOrder builds the sequence from stopRefs in travel order. X..A does not return to X,
    // so it keeps one row per stop in travel order.
    const route = {
        stopRefs: [
            { id: 'X', isEndStop: false },
            { id: 'A', isEndStop: true },
            { id: 'B', isEndStop: false },
            { id: 'C', isEndStop: true },
            { id: 'B', isEndStop: false },
            { id: 'A', isEndStop: true }
        ]
    };
    assert.deepEqual(diagramStopOrder(route), ['X', 'A', 'B', 'C']);
    assert.deepEqual(diagramStopOrder(null), []);
    assert.deepEqual(diagramStopOrder({ stopRefs: [] }), []);
    return 'halfway stop at the bottom; route helper reads stopRefs';
});

check('diagram stop order: a waypoint gets no row and no point', () => {
    // Waypoints are shape points on the route line, not timekeeping stops: the route helper drops
    // them before the rows are ordered, and the manual diagram drops them from rows and lines.
    const route = {
        stopRefs: [
            { id: 'A', isEndStop: true },
            { id: 'W1', isEndStop: false },
            { id: 'o1', isEndStop: false },
            { id: 'B', isEndStop: true },
            { id: 'W2', isEndStop: false },
            { id: 'q1', isEndStop: false },
            { id: 'A', isEndStop: true }
        ]
    };
    const isWaypoint = (id) => id === 'W1' || id === 'W2';
    assert.deepEqual(diagramStopOrder(route, isWaypoint), ['A', 'o1', 'q1', 'B'], 'waypoints leave the row order alone');
    const manual = buildManualTimeStopDiagram(
        { runs: [{ from: 'A', to: 'B', start: 360, end: 400, minutes: 40 }], gaps: [] },
        {
            stops: ['A', 'W1', 'o1', 'B', 'W2', 'q1', 'A'],
            endStopIds: ['A', 'B'],
            isWaypoint,
            stopName: (id) => id,
            titleFor: () => ''
        });
    assert.deepEqual(manual.stops.map(stop => stop.id), ['A', 'o1', 'q1', 'B'], 'no waypoint row: ' + manual.stops.map(stop => stop.id).join(','));
    const line = manual.lanes.engine.runs[0].points.map(point => point.stopId);
    assert.ok(!line.includes('W1') && !line.includes('W2'), 'no waypoint point: ' + line.join(','));
    assert.deepEqual(line, ['A', 'o1', 'B'], 'the line runs from the stop before the waypoint to the stop after it');
    return 'waypoints have no row and no point';
});

check('schedule diagram uses the same row order and drops waypoints', () => {
    // The route-service schedule graph reads the same row order and the same waypoint filter as
    // the duty charts: rows A, o1, q1, B, with no waypoint row and no waypoint point.
    const route = {
        stopRefs: [
            { id: 'A', isEndStop: true },
            { id: 'W1', isEndStop: false },
            { id: 'o1', isEndStop: false },
            { id: 'B', isEndStop: true },
            { id: 'W2', isEndStop: false },
            { id: 'q1', isEndStop: false },
            { id: 'A', isEndStop: true }
        ]
    };
    const isWaypoint = (id) => id === 'W1' || id === 'W2';
    const report = {
        runs: [{
            id: 'r1', garage: false, startTrimmed: false, endTrimmed: false,
            stopTimes: [
                { stopId: 'A', arriveMinute: 360, departMinute: 360 },
                { stopId: 'W1', arriveMinute: 370, departMinute: 370 },
                { stopId: 'o1', arriveMinute: 380, departMinute: 380 },
                { stopId: 'B', arriveMinute: 400, departMinute: 400 }
            ]
        }],
        duties: [{
            id: 'D1',
            parts: [{ runId: 'r1', fromStopId: 'A', toStopId: 'B', fromIndex: 0, toIndex: 3, startMinute: 360, endMinute: 400 }]
        }]
    };
    const schedule = buildScheduleDiagram(report, {
        route, isWaypoint, stopName: (id) => id, titleFor: () => ''
    });
    assert.deepEqual(schedule.stops.map(stop => stop.id), ['A', 'o1', 'q1', 'B'], 'schedule rows: ' + schedule.stops.map(stop => stop.id).join(','));
    const points = schedule.lanes.schedule.runs[0].points.map(point => point.stopId);
    assert.deepEqual(points, ['A', 'o1', 'B'], 'schedule line skips the waypoint: ' + points.join(','));
    return 'same order, no waypoint row or point';
});

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
