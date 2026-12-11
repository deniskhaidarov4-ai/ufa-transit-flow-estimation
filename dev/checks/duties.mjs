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
//   * MAX REST BETWEEN PARTS 180 min, and ONE per shift — a longer gap, or a second long gap, is
//     TWO duties, reported as such, whatever the seat;
//   * LUNCH on a shift over 240 min, 30-120 min chosen from a stand the timetable gives, and a
//     SECOND LUNCH over 480 min of DRIVING; the lunch is a lunch, never the special break;
//   * RELIEF: a change of driver needs a designated relief stop AND a stand of at least the special
//     break (45 min) at the junction - a lunch, the special break or the rest between parts. The
//     change costs no minutes of its own (handoverMin 0). A block has NO time cap: it is the bus's
//     whole day, so a change can only sit at a run boundary (the engine says so, it does not hide it).

import '../env.mjs';                 // browser globals first: state.js assigns window.state
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

registerHooks(await import('../cdnstub.mjs'));

const { state } = await import('../../state.js');
const { applyHydratedWorkspace } = await import('../../hydration.js');
const { assignBlocks, buildDuties, dutyReport, dutyRuleTable, normalizeRules, insertGeneratedResetStands, splitBlocksForRelief, cutRunsForShiftClock, headwayPicture, dealTripsToFleet, DEFAULT_DUTY_RULES } = await import('../../duties.js');
const { basicPlan, normalizeService, expandDepartures } = await import('../../serviceSchedule.js');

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
    sC: { id: 'sC', name: 'Terminus C', lat: 54.78, lon: 56.02 },
    sX: { id: 'sX', name: 'Mid-route X', lat: 54.72, lon: 55.93 },
    sY: { id: 'sY', name: 'Mid-route Y', lat: 54.76, lon: 55.99 }
};

const TIMES = { 'sA||sB': 32, 'sB||sA': 33, 'sB||sC': 32, 'sA||sX': 5, 'sX||sB': 5, 'sB||sY': 5, 'sY||sA': 5 };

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
        speedKmH: 18,
        // Generated runs start and end at a declared boundary; the first and last are the default
        // pair, and they are ordinary candidates rather than special cases.
        startBoundaries: ['sA'],
        endBoundaries: ['sA']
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
        speedKmH: 18,
        startBoundaries: ['sA'],
        endBoundaries: ['sC']
    };
}

// A fleet is part of a generated service now: a route with no fleet number is planned around the
// default ONE bus and the departures that bus cannot drive are reported (owner, 2026-12-04). These
// fixtures are about CHAINING and stands, so they declare the buses their day actually needs.
const LOOP_SERVICE = { mode: 'headway', headwayMin: 100, span: [6 * 60, 22 * 60 + 40], fleetSize: 2 };
const ONE_WAY_SERVICE = { mode: 'headway', headwayMin: 120, span: [6 * 60, 11 * 60 + 40], fleetSize: 3 };

// The owner's rule set, with one relief point. No block cap: the block is the bus's day.
// Base limits, no legal-exception tolerance: these checks are about the limits themselves.
const RULES = Object.freeze({ reliefStops: ['sA'], shiftToleranceMin: 0 });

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

// Hand-built fixtures are about the SHIFT rules only. The name is historical: there is no block
// ceiling to lift out of the way any more, and this is simply the rule set.
const BIG_BLOCK = RULES;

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
        // The fixture must still carry most of its day; a departure the service end or the fleet cannot
        // keep is reported (unservedDepartures), never half-planned into the plan.
        assert.ok(report.runs.length >= 18, `the fixture must carry most of its day, got ${report.runs.length} legs`);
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

check('a mid-route rest stop cuts the run at its stand, not by inventing travel', () => {
    // sA -> sB -> sC, with sB standing 45 min. A rest at sB makes two shortened pieces: the first
    // ends at sB on arrival, the second leaves after the stand. No minute of driving is added, and
    // the bus stays one block/vehicle; only the driver's part is cut.
    const run = timedRun('R1', 360, [60, 60], [45]);
    const route = {
        stopRefs: [{ id: 'sA' }, { id: 'sB' }, { id: 'sC' }],
        startBoundaries: ['sA'], endBoundaries: ['sC']
    };
    const built = buildDuties([makeBlock('B1', 'V1', [run])],
        { restStops: ['sB'], reliefStops: [] }, { route });
    assert.equal(built.duties.length, 1, 'one bus day is one duty');
    const duty = built.duties[0];
    assert.equal(duty.parts.length, 2, `two pieces expected, got ${duty.parts.length}`);
    assert.equal(duty.parts[0].toStopId, 'sB');
    assert.equal(duty.parts[0].endMinute, 420, 'the first part ends at the arrival');
    assert.equal(duty.parts[1].fromStopId, 'sB');
    assert.equal(duty.parts[1].startMinute, 465, 'the second part leaves after the 45-min stand');
    assert.equal(duty.rests[0].minutes, 45);
    assert.equal(duty.rests[0].atMinute, 420, 'the rest is at the arrival, not at the departure');
    assert.equal(duty.drivingMin, 120, 'the cut adds no driving');
    return 'sA→sB 360-420, 45-min rest at 420, sB→sC 465-525';
});

check('a driver does not change buses at the same clock minute', () => {
    // Two buses arrive and leave the same end stop at 420. One driver cannot be on both, so the
    // identical minute must NOT join them; a zero gap is only the same bus standing between runs.
    const first = timedRun('R1', 300, [60, 60]);
    first.stopTimes[2].stopId = 'sA';
    first.endStopId = 'sA';
    const second = timedRun('R2', 420, [60]);
    const twoBuses = buildDuties([makeBlock('B1', 'V1', [first]), makeBlock('B2', 'V2', [second])],
        { restStops: ['sA'], reliefStops: [] }, { serviceMode: 'headway' });
    assert.equal(twoBuses.duties.length, 2,
        `a zero-minute change between two buses must make two duties, got ${twoBuses.duties.length}`);
    assert.equal(twoBuses.duties.every(duty => duty.parts.length === 1), true,
        'neither duty crosses to the other bus');
    const oneBus = buildDuties([makeBlock('B1', 'V1', [first, second])],
        { restStops: ['sA'], reliefStops: [] }, { serviceMode: 'headway' });
    assert.equal(oneBus.duties.length, 1, 'the same bus standing at sA is still one duty');
    assert.equal(oneBus.duties[0].parts.length, 2, 'and the two runs stay two parts');
    return 'two buses at 420 → 2 duties; one bus at 420 → 1 duty of 2 parts';
});

check('continuing on ANOTHER bus is a relief: designated stop and lunch-length stand', () => {
    // The driver ends at sA at 360 and another bus leaves sA at 405: a 45-min stand. Staying on
    // one bus is a rest; changing buses is a relief, so it needs a designated relief point too.
    const first = timedRun('R1', 300, [60]);
    first.stopTimes[1].stopId = 'sA';
    first.endStopId = 'sA';
    const second = timedRun('R2', 405, [60]);
    const blocks = [makeBlock('B1', 'V1', [first]), makeBlock('B2', 'V2', [second])];
    const restOnly = buildDuties(blocks, { restStops: ['sA'], reliefStops: [], shiftToleranceMin: 0 },
        { serviceMode: 'headway' });
    assert.equal(restOnly.duties.length, 2,
        `a rest stop alone cannot hand a driver to another bus, got ${restOnly.duties.length} duty`);
    const relieved = buildDuties(blocks, { restStops: ['sA'], reliefStops: ['sA'], shiftToleranceMin: 0 },
        { serviceMode: 'headway' });
    assert.equal(relieved.duties.length, 1,
        `a designated relief stop with 45 min must join, got ${relieved.duties.length} duties`);
    const shortBus = timedRun('R2', 380, [60]);
    const shortRelief = buildDuties([makeBlock('B1', 'V1', [first]), makeBlock('B2', 'V2', [shortBus])],
        { restStops: ['sA'], reliefStops: ['sA'], shiftToleranceMin: 0 }, { serviceMode: 'headway' });
    assert.equal(shortRelief.duties.length, 2,
        `a 20-min stand is too short for a relief, got ${shortRelief.duties.length} duty`);
    const sameBus = buildDuties([makeBlock('B1', 'V1', [first, shortBus])],
        { restStops: ['sA'], reliefStops: [], shiftToleranceMin: 0 }, { serviceMode: 'headway' });
    assert.equal(sameBus.duties.length, 1,
        `the same bus may rest 20 min and continue, got ${sameBus.duties.length} duties`);
    return 'rest-only bus change → 2; relief + 45 min → 1; 20-min bus change → 2; same bus 20 min → 1';
});

check('a block with no relief stop is one driver or it becomes another vehicle', () => {
    // The afternoon duty owns the only lunch stand, so a greedy pass cannot see how the morning
    // duty could be legal. The whole-plan merge must still make it ONE driver on ONE bus.
    // 4 x 110 min of driving, so the day owes ONE lunch (440 driving is under the 480-min second
    // lunch threshold) and every rule fits: it must be one driver, not two.
    const fit = [
        makeRun('R1', 300, 110), makeRun('R2', 440, 110),
        makeRun('R3', 615, 110), makeRun('R4', 755, 110)
    ];
    const one = buildDuties([makeBlock('B1', 'V1', fit)],
        { restStops: ['sA'], reliefStops: [], shiftToleranceMin: 0 }, { serviceMode: 'headway' });
    assert.equal(one.duties.length, 1, `a day whose work fits must be one driver, got ${one.duties.length}`);
    const oneBuses = new Set(one.duties.flatMap(duty => duty.parts.map(part => part.blockId)));
    assert.equal(oneBuses.size, 1, `one driver must be one vehicle, got ${oneBuses.size}`);
    // 4 x 160 min of work does not fit one shift and there is no relief stop: two buses, not two
    // drivers on one bus.
    const long = [
        makeRun('R1', 300, 160), makeRun('R2', 470, 160),
        makeRun('R3', 640, 160), makeRun('R4', 810, 160)
    ];
    const splitRules = { restStops: ['sA'], reliefStops: [], shiftToleranceMin: 0 };
    const splitInput = splitBlocksForRelief([makeBlock('B1', 'V1', long)], splitRules, { serviceMode: 'headway', mealAware: true });
    const split = buildDuties(splitInput.blocks, splitRules, { serviceMode: 'headway' });
    const splitBuses = new Set(split.duties.flatMap(duty => duty.parts.map(part => part.blockId)));
    assert.ok(split.duties.length >= 2, `an over-long day must be more than one duty, got ${split.duties.length}`);
    assert.equal(split.duties.length, splitBuses.size,
        `without relief every duty needs its own bus, got ${split.duties.length} duties on ${splitBuses.size} buses`);
    // A 45-min REST stand is long enough for lunch, and it is still not a relief stop: five runs
    // whose work is 650 min must become two buses, never two drivers on one bus at that stand.
    const restDay = [
        makeRun('R1', 300, 130), makeRun('R2', 475, 130), makeRun('R3', 650, 130),
        makeRun('R4', 825, 130), makeRun('R5', 1000, 130)
    ];
    const restRules = { restStops: ['sA'], reliefStops: [], shiftToleranceMin: 0 };
    const restInput = splitBlocksForRelief([makeBlock('B2', 'V2', restDay)], restRules,
        { serviceMode: 'headway', mealAware: true, cutStops: ['sA'] });
    const restDuties = buildDuties(restInput.blocks, restRules, { serviceMode: 'headway' });
    const restBuses = new Set(restDuties.duties.flatMap(duty => duty.parts.map(part => part.blockId)));
    assert.equal(restDuties.duties.length, 2, `a 650-min day must be two duties, got ${restDuties.duties.length}`);
    assert.equal(restBuses.size, 2, `a 45-min REST stand must not hand the same bus over, got ${restBuses.size} buses`);
    return 'fits → 1 duty / 1 vehicle; over-long, no relief → 2 duties / 2 vehicles; 45-min rest stand → still 2 vehicles';
});

check('a second vehicle starts at a start boundary, never in the middle of a route', () => {
    // S(0) -> M(1) -> E(2), with each departure made of those two legs. A careless cut at the
    // over-long run leaves the second bus starting at M; the declared day boundary is S.
    const route = {
        stopRefs: [{ id: 'sA', isEndStop: true }, { id: 'sB', isEndStop: true }, { id: 'sC', isEndStop: true }],
        startBoundaries: ['sA'], endBoundaries: ['sC']
    };
    const indexed = (id, start, from, to, drive) => {
        const fromId = ['sA', 'sB', 'sC'][from];
        const toId = ['sA', 'sB', 'sC'][to];
        return {
            id, startStopId: fromId, endStopId: toId, startMinute: start, endMinute: start + drive,
            driveMinutes: drive, standingMinutes: 0, turnaroundMinutes: 0, legMinutes: [drive],
            stopTimes: [
                { stopId: fromId, index: from, arriveMinute: start, dwellMin: 0, departMinute: start },
                { stopId: toId, index: to, arriveMinute: start + drive, dwellMin: 0, departMinute: start + drive }
            ]
        };
    };
    const runs = [
        indexed('R1', 300, 0, 1, 110), indexed('R2', 420, 1, 2, 110),
        indexed('R3', 585, 0, 1, 110), indexed('R4', 705, 1, 2, 110),
        indexed('R5', 860, 0, 1, 110), indexed('R6', 980, 1, 2, 110)
    ];
    const split = splitBlocksForRelief([makeBlock('B1', 'V1', runs)],
        { reliefStops: [], shiftToleranceMin: 0 },
        { serviceMode: 'headway', mealAware: true, route });
    assert.equal(split.blocks.length, 2, `a 660-min day must be two vehicles, got ${split.blocks.length}`);
    for (const block of split.blocks) {
        const first = block.runs[0].stopTimes[0].index;
        const last = block.runs[block.runs.length - 1].stopTimes.at(-1).index;
        assert.equal(first, 0, `the new vehicle must start at sA (index 0), got index ${first}`);
        assert.equal(last, 2, `the old vehicle must finish at sC (index 2), got index ${last}`);
    }
    return '660 min → 2 vehicles, both bounded by S and E';
});
check('the planner refuses a join that would push the continuous clock over the limit', () => {
    // 200 + 200 driving minutes with only a 5-min gap: every other limit passes, but the driver
    // would reach 400 min without a 10-min reset. The rest-aware plan must open a second duty.
    const first = makeRun('R1', 300, 200);
    const second = makeRun('R2', 505, 200);
    // A relief point is designated so a second driver can lawfully take over at sA. Without one,
    // the block is one driver's day and the continuous overrun is reported instead of inventing a
    // handover (owner, 2026-02-24).
    const built = buildDuties([makeBlock('B1', 'V1', [first, second])],
        { restStops: ['sA'], reliefStops: ['sA'], shiftToleranceMin: 0 }, { serviceMode: 'headway' });
    assert.equal(built.duties.length, 2,
        `a 400-min unbroken stint must make two duties, got ${built.duties.length}`);
    assert.equal(built.duties.every(duty => duty.longestContinuousMin <= 270), true,
        `continuous clock: ${built.duties.map(duty => duty.longestContinuousMin).join(', ')}`);
    return `${built.duties.length} duties, longest continuous ${Math.max(...built.duties.map(d => d.longestContinuousMin))} min`;
});

check('a block is the whole of a bus day: no time cap, and one bus works one block', () => {
    return withFixture(TIMES, () => {
        // A full timetable is judged, never split for service end or meals, so the whole bus day
        // stays one block. Generated services may make a second vehicle when a meal would push the
        // last arrival past the service end; that case is covered by its own checks.
        const service = { mode: 'timetable', departures: Array.from({ length: 10 }, (_, i) => 360 + i * 100), span: [360, 1325] };
        const report = dutyReport(loopRoute(), service, RULES);
        assert.equal(report.blocks.length, 1, 'the 965-min day is one bus, so it is one block');
        assert.ok(report.blocks[0].endMinute - report.blocks[0].startMinute > 180,
            'and it is longer than the retired 180-min cap, which no longer applies');
        assert.equal(report.vehicles, report.blocks.length,
            'vehicles and blocks are the same count now: one bus, one block');
        assert.ok(report.duties.length >= 2, 'the day is too long for one driver, so it is split');
        assert.equal(report.duties.every(duty => duty.blockIds[0] === report.blocks[0].id), true,
            'every driver works that one bus: the split sits inside the block, never across blocks');
        return `${report.blocks.length} block of ${report.blocks[0].endMinute - report.blocks[0].startMinute} min, ${report.duties.length} drivers`;
    });
});

check('a block built from mid-route runs starts and ends at their own stops and minutes', () => {
    // A closed loop A-B-A. The first run starts at the declared boundary B (slot 400 is still the
    // departure from the route's FIRST stop, so B sees it 32 min later), ends at the last A; the
    // second starts at A and ends early at B. Both are the same bus, so one block: it must run from
    // B at 432 to B at 532, not from A at 400 or to A at 565.
    return withFixture(TIMES, () => {
        const route = loopRoute();
        route.startBoundaries = ['sB'];
        route.endBoundaries = ['sB'];
        const service = {
            mode: 'timetable',
            departures: [400, 500],
            departureStarts: ['sB', null],
            departureEnds: [null, 'sB'],
            span: [400, 500]
        };
        const report = dutyReport(route, service, RULES);
        assert.equal(report.runs.length, 2, `two runs expected, got ${report.runs.length}`);
        assert.equal(report.runs[0].startStopId, 'sB', 'the first run starts at the boundary');
        assert.equal(report.runs[0].startMinute, 432, `B sees slot 400 at 432, got ${report.runs[0].startMinute}`);
        assert.equal(report.runs[1].endStopId, 'sB', 'the last run ends at the boundary');
        assert.equal(report.runs[1].endMinute, 532, `the early end is 532, got ${report.runs[1].endMinute}`);
        assert.equal(report.blocks.length, 1, 'both runs are the same bus, so one block');
        const block = report.blocks[0];
        assert.equal(block.runs.length, 2, 'the block must hold both runs');
        assert.equal(block.startStopId, 'sB', `the block starts where its first run starts, got ${block.startStopId}`);
        assert.equal(block.startMinute, 432, `the block starts at ${block.startMinute}, not at the route first stop`);
        assert.equal(block.endStopId, 'sB', `the block ends where its last run ends, got ${block.endStopId}`);
        assert.equal(block.endMinute, 532, `the block ends at ${block.endMinute}, not at the route last stop`);
        return `block B@432 -> B@532, two runs, one bus`;
    });
});

check('a full timetable is never rewritten by the break planner', () => {
    // Owner's ruling: in full-timetable mode the editor REPORTS compliance; it does not move a
    // departure to manufacture a stand. The timetable's own departure minutes must come back
    // untouched, with zero generated breaks, even when the day would otherwise owe a lunch.
    return withFixture(TIMES, () => {
        const route = loopRoute();
        const service = { mode: 'timetable', departures: [400, 500, 600], span: [400, 600] };
        const report = dutyReport(route, service, RULES);
        assert.equal(report.serviceMode, 'timetable', 'the report must know the timetable is fixed');
        assert.equal(report.autoBreaksPlaced, 0, 'a fixed timetable gets no generated breaks');
        assert.deepEqual(report.runs.map(run => run.startMinute), [400, 500, 600],
            'no departure minute was moved to manufacture a stand');
        assert.ok(report.duties.length >= 1, 'the timetable is still judged for compliance');
        return 'three departures unchanged · 0 generated breaks · compliance still reported';
    });
});

check('a generated day gets legal stands instead of an illegal plan', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(report.ok, true, 'the engine placed the stands the day needs: ' + reasonsOf(report));
        assert.ok(report.autoBreaksPlaced > 0, 'a generated service must have moved departures to place stands');
        assert.ok(report.runs.length >= 18, `the fixture must keep its day, got ${report.runs.length} legs`);
        return report.autoBreaksPlaced + ' stands placed, still 10 departures and 20 legs, verdict green';
    });
});

check('a 10-minute stand is inserted between runs when that alone resets the continuous clock', () => {
    const makeRun = (id, start, from, to) => ({
        id,
        startStopId: from,
        endStopId: to,
        startMinute: start,
        endMinute: start + 90,
        driveMinutes: 90,
        standingMinutes: 0,
        turnaroundMinutes: 0,
        legMinutes: [90],
        stopTimes: [
            { stopId: from, arriveMinute: start, departMinute: start, dwellMin: 0 },
            { stopId: to, arriveMinute: start + 90, departMinute: start + 90, dwellMin: 0 }
        ]
    });
    const route = loopRoute();
    const startstops = ['sA', 'sB', 'sA', 'sB'];
    const endstops = ['sB', 'sA', 'sB', 'sA'];
    const starts = [360, 455, 550, 645];
    const makeBlock = () => ({
        id: 'B1',
        busId: 'V1',
        runs: starts.map((start, i) => makeRun('R' + (i + 1), start, startstops[i], endstops[i]))
    });
    const limits = normalizeRules({ ...DEFAULT_DUTY_RULES, maxContinuousDrivingMin: 270, shiftToleranceMin: 0 });

    const block = makeBlock();
    const result = insertGeneratedResetStands([block], limits, route);
    assert.equal(result.placed, 1, 'one boundary stand is enough for four 90-min runs');
    assert.deepEqual(block.runs.map(run => run.startMinute), [360, 455, 550, 650],
        'the boundary before the fourth run gets the 10-minute reset; earlier turns already fit the driving clock');
    assert.equal(block.runs[3].startMinute - block.runs[2].endMinute, 10,
        'the inserted stand is exactly the 10-minute reset, not a 45-minute special break');

    const generous = makeBlock();
    const untouched = insertGeneratedResetStands([generous], normalizeRules({ ...DEFAULT_DUTY_RULES, maxContinuousDrivingMin: 400 }), route);
    assert.equal(untouched.placed, 0, 'no stand is inserted when the existing turnarounds already keep the clock under the limit');
    assert.deepEqual(generous.runs.map(run => run.startMinute), starts, 'the generous case is left byte-for-byte alone');
    return '5-min turn -> 10 min · one reset stand · later runs moved 5 min · no reset when unnecessary';
});

check('a generated day with no relief stop rests its driver at the default end stops', () => {
    return withFixture(TIMES, () => {
        // The owner's default (2026-02-24): rest stops are the route's END STOPS, so the absence of a
        // relief tick no longer forces another vehicle. One driver may rest at an end stop and carry
        // on with another bus; the block still belongs to one bus, and no duty borrows a second bus.
        const report = dutyReport(loopRoute(), { ...LOOP_SERVICE, span: [360, 1500], fleetSize: 2 }, { ...RULES, reliefStops: [] });
        assert.equal(report.ok, true, 'every driver works a legal day: ' + reasonsOf(report));
        assert.ok(report.blocks.length > 1, 'the over-long bus day is split into more than one block');
        assert.ok(report.duties.length <= report.runs.length,
            `a rest never invents more drivers than runs (${report.duties.length} duties, ${report.runs.length} runs)`);
        assert.equal(report.duties.every(duty => duty.runIds.length > 1), true,
            'no one-run duty: ' + report.duties.filter(d => d.runIds.length === 1)
                .map(d => d.id + ' = ' + d.runIds.join(',')).join(', '));
        assert.equal(report.duties.every(duty => new Set(duty.busIds).size === duty.busIds.length), true,
            'a duty never claims the same bus twice');
        assert.ok(/rest-aware plan/.test(notesOf(report)), notesOf(report));
        return `no relief tick: ${report.blocks.length} buses, ${report.duties.length} drivers, rests at the end stops`;
    });
});

check('a generated block launches at S, drops only the part before the mark, and ends at E', () => {
    return withFixture(TIMES, () => {
        const route = {
            stopRefs: [
                { id: 'sA', isEndStop: true },
                { id: 'sX' },
                { id: 'sB', isEndStop: true },
                { id: 'sY' },
                { id: 'sA', isEndStop: true }
            ],
            stopDwell: { sA: 10, sB: 10 },
            speedKmH: 18,
            startBoundaries: ['sX'],
            endBoundaries: ['sY']
        };
        const service = { mode: 'headway', headwayMin: 120, span: [360, 480] };
        const report = dutyReport(route, service, RULES);
        assert.equal(report.ok, true, 'the short block is legal: ' + reasonsOf(report));
        assert.equal(report.blocks.length, 1, 'one departure is one block');
        const block = report.blocks[0];
        assert.equal(block.startStopId, 'sX', 'the block starts at the starting boundary, not the route first stop');
        // S IS A MID-ROUTE LAUNCH POINT (owner, 2026-12-09). The plan's 06:00 run leaves sA and reaches
        // sX at 06:05, so the bus's shift starts at sX then: the five minutes before the mark are not
        // passenger service and are trimmed away. Every stop time after the mark stays as planned, and
        // no garage run is invented to walk the bus back to sA.
        assert.equal(block.startMinute, 365, `the shift launches at X at 06:05, got ${block.startMinute}`);
        assert.equal(block.endStopId, 'sY', 'the block ends at the ending boundary, not the route last stop');
        assert.equal(block.endMinute, 385, `the block ends at Y at 385, got ${block.endMinute}`);
        assert.equal(report.runs.some(run => run.startStopId === 'sX' && run.endStopId === 'sY'), false,
            'S and E are block ends, so no run may be sliced from S straight to E');
        assert.ok(report.runs.every(run => run.endMinute > run.startMinute), 'every kept run still has a journey');
        assert.equal(report.runs[0].startStopId, 'sX', 'the first kept run starts at S');
        assert.equal(report.runs[0].startMinute, 365, `and leaves at the plan's own minute at S, got ${report.runs[0].startMinute}`);
        assert.equal(report.runs[0].startTrimmed, true, 'the run is marked as shortened at its start');
        assert.equal(report.runs.some(run => run.garage), false, 'a launch at S needs no garage run');
        assert.equal(report.runs.some(run => run.startStopId === 'sA' && run.startMinute === 360), false,
            'the part of the run before S is dropped, so no 06:00 departure from sA is kept');
        assert.equal(report.runs[report.runs.length - 1].endStopId, 'sY', 'the last kept run ends at E');
        return `block X@365 -> Y@385, ${report.runs.length} real leg${report.runs.length === 1 ? '' : 's'}`;
    });
});

check('a loop whose S and E sit mid-leg keeps every departure instead of deleting whole legs', () => {
    // THE OWNER'S ROUTE 39 (2026-12-07): a bidirectional route is typed as a loop, so its terminus is
    // the first AND the last stop. S lies on the return half and E on the outbound half, so a block's
    // first and last WHOLE legs sit outside the marks. The old boundary pass sliced them away — a
    // 25.3 km duty that reached the terminus without completing a leg — and those departures ran in
    // halves while the report stayed silent. The bus now runs to and from the garage instead.
    const times = {};
    const stops = {};
    for (let i = 0; i < 8; i++) {
        times[`s${i}||s${(i + 1) % 8}`] = 10;
        stops[`s${i}`] = { id: `s${i}`, name: `s${i}`, lat: 54.70 + i * 0.001, lon: 55.90 + i * 0.001 };
    }
    times['s8||s0'] = 10;
    return withFixture(times, () => {
        // withFixture() installs its own stop dictionary, so the loop's stops go in on top of it.
        const restored = state.stopDatabase;
        state.stopDatabase = { ...restored, ...stops };
        try {
            const refs = [];
            for (let i = 0; i < 8; i++) refs.push({ id: `s${i}`, isEndStop: i === 4 });
            refs.push({ id: 's0', isEndStop: true });     // the loop closes on its terminus
            const route = { stopRefs: refs, startBoundaries: ['s6'], endBoundaries: ['s2'], speedKmH: 18 };
            const service = { mode: 'basic', fleetSize: 2, span: [360, 540], headwayMin: 60 };
            const report = dutyReport(route, service, DEFAULT_DUTY_RULES);

            assert.ok(report.blocks.length >= 1, 'the fixture must plan a day');
            assert.equal(report.unservedDepartures.length, 0, 'no departure is left without a bus');
            for (const block of report.blocks) {
                const shape = block.runs
                    .map(run => (run.garage ? 'G' : 'R') + run.startStopId + '->' + run.endStopId).join(' ');
                assert.equal(block.startStopId, 's6', `${block.id} must begin at the starting boundary`);
                assert.equal(block.endStopId, 's2', `${block.id} must end at the ending boundary`);
                assert.equal(block.runs[0].garage, true,
                    `${block.id} must leave the garage rather than start a passenger leg at S: ${shape}`);
            }

            const byTrip = new Map();
            for (const run of report.runs) {
                if (run.garage) continue;
                if (!byTrip.has(run.tripIndex)) byTrip.set(run.tripIndex, []);
                byTrip.get(run.tripIndex).push(run);
            }
            // The HEAD is the bug this pins: the old pass deleted the outbound leg of every departure
            // that began a block, so those trips ran only from S onwards. A tail leg may still be given
            // up where the service end cuts it — that is the span — but no first leg is ever lost.
            const orphaned = [...byTrip.entries()]
                .filter(([, list]) => !list.some(run => run.startStopId === 's0'))
                .map(([trip]) => `trip ${trip}`);
            assert.deepEqual(orphaned, [], 'every departure keeps its first leg: ' + orphaned.join(', '));

            const whole = run => run && !run.garage && !run.startTrimmed && !run.endTrimmed;
            assert.equal(
                report.duties.every(duty => duty.runIds.some(id => whole(report.runs.find(run => run.id === id)))),
                true,
                'no duty is made only of boundary-cut mileage'
            );
            return `${report.blocks.length} blocks, ${byTrip.size} departures left whole, `
                + `${report.runs.filter(run => run.garage).length} garage runs`;
        } finally {
            state.stopDatabase = restored;
        }
    });
});

check('a split shift takes ONE rest between parts of at most 180 min, on the same bus too', () => {
    // THE REST CAP IS THE SHIFT'S OWN, NOT JUST THE HANDOVER'S (owner, 2026-12-05): a shift may hold
    // one rest between its parts of up to three hours. A longer pause is a second shift, even when
    // the same driver keeps the same bus - a 4-hour midday gap is not a break between two parts.
    const two = plan([
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V2', [makeRun('R2', 760, 200)])
    ]);
    assert.equal(two.duties.length, 2, 'a 200-min gap before a change of bus is not one shift');
    assert.ok(/over the 180-min rest between parts/.test(notesOf(two)),
        'the note names the rest rule: ' + notesOf(two));
    assert.ok(/two duties/.test(notesOf(two)), 'and it says two duties');
    // ONE BUS, the same 200-min gap: still two duties, because the PAUSE itself is over the cap.
    const one = plan([
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V1', [makeRun('R2', 760, 200)])
    ]);
    assert.equal(one.duties.length, 2, 'a 200-min pause is over the 180-min rest cap, whatever the seat');
    assert.ok(/over the 180-min rest between parts/.test(notesOf(one)),
        'and the note says so: ' + notesOf(one));
    // THREE HOURS EXACTLY is the longest a single rest may be: that one IS one shift, off the clock.
    const legal = plan([
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V1', [makeRun('R2', 740, 200)])
    ]);
    assert.equal(legal.duties.length, 1, 'a 180-min rest is the split shift one rest: ' + notesOf(legal));
    assert.equal(legal.duties[0].rests[0].minutes, 180, 'and it is reported at its full length');
    assert.equal(Math.round(legal.duties[0].shiftMin), 400, 'the rest does not count towards the shift clock');
    return '200 min -> 2 duties on either seat · exactly 180 -> 1 duty, 180-min rest, 400-min clock';
});

check('one duty never carries TWO rests between parts', () => {
    // THE COMPLAINT (owner, 2026-12-05): two purple gap rests inside one shift. Two long gaps on one
    // bus are two shifts, and each part takes at most one rest between its own parts.
    const report = plan([
        makeBlock('B1', 'V1', [makeRun('R1', 360, 120), makeRun('R2', 620, 120)]),
        makeBlock('B2', 'V1', [makeRun('R3', 880, 120), makeRun('R4', 1140, 120)])
    ]);
    assert.equal(report.duties.length, 2, 'the second long gap is another shift: '
        + report.duties.map(duty => duty.runIds.join('+')).join(' | '));
    assert.ok(/ONE rest between parts/.test(notesOf(report)),
        'and the note says why: ' + notesOf(report));
    for (const duty of report.duties) {
        const long = (duty.rests || []).filter(rest => rest.minutes > 120);
        assert.ok(long.length <= 1, `a duty holds one rest between parts, not ${long.length}: ` + duty.id);
    }
    return 'two 140-min gaps on one bus -> 2 duties, one rest between parts each';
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

check('a change at a 20-min stand is refused, and the refusal is in minutes', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V2', [makeRun('R2', 580, 200)])      // 20-min stand at the junction
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: ['sA'] });
    assert.equal(report.duties.length, 2, 'a 20-min stand cannot host a change of driver');
    const note = notesOf(report);
    // The shortest stand a change may use is a lunch, so the floor is the lunch minimum (30), not the
    // special break: a 20-min stand is ten minutes short, and the note says so.
    assert.ok(/needs a stand of at least 30 min/.test(note), note);
    assert.ok(/10 min short/.test(note), 'the refusal names the shortfall: ' + note);
    return '20-min stand -> refused, 10 min short';
});

check('a 30-min stand hosts a change: the lunch minimum is the floor', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V2', [makeRun('R2', 590, 200)])      // exactly a 30-min stand
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: ['sA'] });
    assert.equal(report.duties.length, 1, 'a 30-min lunch is long enough for a change');
    const duty = report.duties[0];
    assert.equal(duty.handoverMin, 0, 'the change costs no minutes of its own');
    assert.equal(duty.handover.minutes, 30);
    assert.equal(duty.handover.kind, 'lunch', 'the stand it used is the lunch');
    return '30-min lunch change, 0 min cost';
});

check('a change during a 45-min special break is free and costs no minutes', () => {
    const blocks = [
        makeBlock('B1', 'V1', [makeRun('R1', 360, 200)]),
        makeBlock('B2', 'V2', [makeRun('R2', 605, 200)])      // 45-min stand at the junction
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: ['sA'] });
    assert.equal(report.duties.length, 1, 'a 45-min stand is long enough to change driver during');
    const duty = report.duties[0];
    assert.equal(duty.handover.stopId, 'sA');
    assert.equal(duty.handoverMin, 0, 'the change adds no minutes of its own');
    assert.equal(duty.handover.minutes, 45, 'it rides on the 45-min stand the timetable gives');
    assert.equal(duty.handover.kind, 'lunch', 'and that stand is the lunch here');
    assert.ok(/the driver changes at sA during a 45-min lunch/.test(notesOf(report)),
        notesOf(report));
    assert.equal(report.ok, true, reasonsOf(report));
    return 'one shift, change during the 45-min lunch, 0 min cost';
});

// The arithmetic the owner's limits imply, pinned rather than argued: 540 min of driving plus two
// lunches that reset the 270-min clock cannot fit in 600 min. The engine must SAY that, in minutes,
// not quietly drop a lunch or let the clock run.
check('a change during a 45-min SPECIAL break (not the lunch) is free', () => {
    // The lunch is the earlier 45-min stand, so the junction stand is the special break itself.
    const blocks = [
        makeBlock('B1', 'V1', [timedRun('R1', 360, [150, 150], [45])]),
        makeBlock('B2', 'V2', [makeRun('R2', 750, 60, { startStopId: 'sC', endStopId: 'sC' })])
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: ['sC'] });
    assert.equal(report.duties.length, 1);
    const duty = report.duties[0];
    assert.equal(duty.handoverMin, 0, 'the change adds no minutes of its own');
    assert.equal(duty.handover.minutes, 45);
    assert.equal(duty.handover.kind, 'special', 'the junction stand is the special break, not the lunch');
    assert.equal(duty.lunches.length, 1, 'the lunch is the earlier stand');
    assert.ok(/during a 45-min special break/.test(notesOf(report)), notesOf(report));
    assert.equal(report.ok, true, reasonsOf(report));
    return 'special-break change free, lunch untouched';
});

// The owner's rule has a second half that needs its own pin: a change happens on a stand that is a
// lunch, the special break or the rest between parts - so a day too long for one driver must be split
// at such a stand, on the SAME bus, instead of being reported as one impossible shift.
check('a day too long for one driver is split at a relief stop, on the same bus', () => {
    const blocks = [
        makeBlock('B1', 'V1', [
            makeRun('R1', 360, 200),
            makeRun('R2', 605, 200),      // 45-min stand at the relief stop
            makeRun('R3', 850, 200)
        ])
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: ['sA'] });
    assert.equal(report.duties.length, 2, 'the 690-min day needs two drivers');
    assert.deepEqual(report.duties.map(duty => duty.runIds.join(',')), ['R1,R2', 'R3'],
        'the runs stay in order, and the change is at the last stand the first driver can reach');
    const second = report.duties[1];
    assert.equal(second.handover.stopId, 'sA', 'the change is at the designated relief stop');
    assert.equal(second.handover.minutes, 45, 'and rides on the 45-min stand');
    assert.equal(second.handoverMin, 0, 'the change costs no minutes of its own');
    assert.equal(report.duties.every(duty => duty.blockIds[0] === 'B1'), true, 'one bus, two drivers');
    assert.equal(report.ok, true, reasonsOf(report));
    return '690-min day -> 2 drivers of one bus, 45-min change';
});

check('a day with no stand long enough is reported whole, with the overrun in minutes', () => {
    const blocks = [
        makeBlock('B1', 'V1', [
            makeRun('R1', 360, 300),
            makeRun('R2', 680, 300)       // a 20-min stand: too short to change driver
        ])
    ];
    const report = plan(blocks, { ...BIG_BLOCK, reliefStops: ['sA'] });
    assert.equal(report.duties.length, 1, 'no split is invented where no stand can host one');
    assert.ok(/cannot host a change/.test(notesOf(report)), notesOf(report));
    // The 20-min gap is a rest between parts (over the 10-min reset), so it is off-duty: the
    // 620-min span is a 600-min shift, exactly at the ceiling. What remains over is the DAILY
    // DRIVING total; the refusal still names its own limit in minutes.
    assert.ok(/over the 540-min limit plus/.test(reasonsOf(report)), reasonsOf(report));
    return '620-min day -> one duty, 600 min shift at the ceiling, 600 min driving over 540';
});
check('540 min driving plus two 45-min lunches spans 630 min but is a 540-min shift', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [180, 180, 180], [45, 45])])];
    const report = plan(blocks);
    const duty = report.duties[0];
    assert.equal(duty.spanMin, 630, '540 driving + 90 min of breaks');
    assert.equal(duty.drivingMin, 540, 'at the daily ceiling and not over it');
    assert.equal(duty.lunches.length, 2, 'both 45-min stands are lunches');
    assert.equal(duty.longestContinuousMin, 180, 'each lunch resets the clock');
    // Max shift EXCLUDES lunch (owner, 2026-02-21), so 540 driving + 90 lunch = 540 shift time:
    // the day is inside the 600-min limit even though the bus spans 630 minutes.
    assert.equal(duty.shiftMin, 540, 'shift time excludes both lunches');
    assert.equal(report.ok, true, reasonsOf(report));
    return '630-min span -> 540-min shift, legal: the two lunches do not count';
});

check('a 600-min shift with 510 min driving and two lunches passes', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [170, 170, 170], [45, 45])])];
    const report = plan(blocks);
    const duty = report.duties[0];
    assert.equal(duty.spanMin, 600, 'at the ceiling and not over it');
    assert.equal(duty.drivingMin, 510, 'inside the 540 daily ceiling');
    assert.equal(duty.lunchRequired, 2);
    assert.equal(duty.lunches.length, 2);
    assert.equal(duty.longestContinuousMin, 170, 'each lunch resets the clock');
    assert.equal(report.ok, true, reasonsOf(report));
    return '600 min / 510 driving / two lunches -> legal';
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

check('a 9-min stand does not reset continuous driving; a 10-min stand does', () => {
    const short = plan([makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100], [9])])]);
    assert.equal(short.ok, false);
    assert.ok(/over the 270-min limit plus/.test(reasonsOf(short)), reasonsOf(short));
    assert.equal(short.duties[0].longestContinuousMin, 300, '9 min is under the reset threshold');

    const exact = plan([makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100], [10])])]);
    assert.equal(exact.duties[0].longestContinuousMin, 200, '10 min is the reset threshold, inclusive');
    assert.ok(!/continuous driving/.test(reasonsOf(exact)),
        'the continuous-driving clock was reset, whatever else the day owes: ' + reasonsOf(exact));
    return '9 min keeps 300 · 10 min resets to 200';
});

check('a 45-min stand also resets the continuous-driving clock', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100], [45])])];
    const report = plan(blocks);
    assert.equal(report.ok, true, reasonsOf(report));
    assert.equal(report.duties[0].longestContinuousMin, 200);
    assert.equal(report.duties[0].breaks[0].kind, 'lunch', 'the 45-min stand is the lunch here');
    return 'clock reset at 45 min';
});

check('the judgement is made to the second, not to a rounded minute', () => {
    const over = plan([makeBlock('B1', 'V1', [makeRun('R1', 360, 270.4)])]);
    assert.ok(/over the 270-min limit plus/.test(reasonsOf(over)),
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
    // TWO HOURS IS THE LONGEST LUNCH (owner, 2026-12-05), so a long stand buys the maximum, never its
    // own length: the rest of the stand belongs to the shift, not to the meal.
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
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100, 200], [60, 25])])];
    const report = plan(blocks);
    assert.equal(report.duties[0].lunchRequired, 2);
    assert.equal(report.duties[0].lunches.length, 1);
    assert.ok(/over the 480-min second-lunch threshold/.test(reasonsOf(report)), reasonsOf(report));
    return 'one stand, two lunches owed -> refused';
});

check('a 481-min span with a 45-min lunch is a 436-min shift and needs ONE lunch', () => {
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [200, 100, 136], [45])])];
    const report = plan(blocks);
    const duty = report.duties[0];
    assert.equal(duty.spanMin, 481);
    assert.equal(duty.shiftMin, 436);
    assert.equal(duty.lunchRequired, 1);
    assert.equal(duty.lunches.length, 1);
    assert.equal(report.ok, true, reasonsOf(report));
    return '481-min span - 45-min lunch = 436-min shift -> one lunch';
});

check('a 580-min day with two 45-min rests has 490 worked minutes and ONE lunch', () => {
    return withFixture({ 'sA||sB': 80, 'sB||sA': 80 }, () => {
        // Three departures on the A-B-A loop with 80-minute legs: the bus day is 580 min, over the
        // 510-min second-lunch threshold. The break planner must create two stands, at two different
        // end stops, and the judgement must count both rather than over-provision a third. The old
        // 425-min fixture only passed because a later planner pass added a second stand to a day that
        // did not owe one; this fixture owes two by its own duration.
        const report = dutyReport(loopRoute(), { mode: 'headway', headwayMin: 170, span: [360, 940] }, RULES,
            { optimizeRest: false });
        assert.equal(report.ok, true, reasonsOf(report));
        const duty = report.duties[0];
        assert.equal(duty.spanMin, 580);
        assert.equal(duty.restBetweenPartsMin, 90, 'two 45-min rests between the parts');
        assert.equal(duty.workedSpanMin, 490, 'the rests are off-duty time');
        assert.equal(duty.lunchRequired, 1, `a ${duty.workedSpanMin}-min worked span owes one lunch`);
        assert.equal(duty.lunches.length, 1, `one lunch required, got ${duty.lunches.length}`);
        assert.equal(report.duties.every(entry => entry.lunches.length >= entry.lunchRequired), true,
            'no duty may be left owing a lunch');
        return `${duty.spanMin}-min day, ${duty.workedSpanMin} worked minutes, one lunch at ${duty.lunches[0].atMinute}`;
    });
});

check('a fleet larger than the day needs is worked, not parked', () => {
    return withFixture(TIMES, () => {
        // 840 minutes of service at a 60-min headway on a 75-min cycle: two late-anchored windows
        // with two buses each is the MINIMUM. Asking for six used to plan four and leave two buses in
        // the garage while the report said the fleet was not filled. The spare buses are dealt to the
        // windows and every one of them works (owner, 2026-12-06).
        const report = dutyReport(loopRoute(), { mode: 'headway', headwayMin: 60, span: [360, 1200], fleetSize: 6 }, RULES);
        assert.equal(report.unservedDepartures.length, 0, 'every departure has a bus');
        assert.equal(report.vehicles, 6, `all six buses must work, got ${report.vehicles}`);
        assert.equal(report.blocks.length, 6, `one block per bus, got ${report.blocks.length}`);
        assert.equal(report.basicWarnings.some(note => /but this day fills/.test(note)), false,
            'the plan must not warn that it left a bus idle: ' + report.basicWarnings.join(' | '));
        return `${report.runs.length} runs over ${report.vehicles} buses, none parked`;
    });
});

check('a Basic fleet is staggered in waves: first duty opens the day, last one closes it, none spans it', () => {
    return withFixture(TIMES, () => {
        // A 14-hour service on THREE buses, no relief stop, a legal day of min(600 shift, 540 driving)
        // = 540. The owner's rule (2026-12-06): the day splits into ceil(840/540) = 2 waves of one
        // legal shift each, the first opening the day and the last closing it, and the three buses are
        // dealt across them (2 + 1) - so no bus is out from 06:00 to 20:00 and each wave runs at
        // cycle / its own buses.
        const span = [360, 1200];
        const report = dutyReport(loopRoute(), { mode: 'basic', fleetSize: 3, span, spanEndOpen: false, peakBands: [] },
            { ...RULES, reliefStops: [] });
        assert.equal(report.fleetShifts.length, 2, `two staggered waves, got ${report.fleetShifts.length}`);
        assert.equal(report.fleetShifts[0].start, span[0], 'the first wave opens at the first service minute');
        assert.equal(report.fleetShifts[1].end, span[1], 'the last wave ends at the service end');
        // The WINDOW is the bus's wall clock: its legal shift plus the meals that shift owes, which
        // the shift clock excludes. The legality of the duty itself is asserted below on `shiftMin`.
        assert.ok(report.fleetShifts.every(shift => shift.end - shift.start <= 540 + 2 * DEFAULT_DUTY_RULES.lunchMinMin),
            `every wave is one legal shift plus the meals it owes: ${JSON.stringify(report.fleetShifts)}`);
        assert.equal(report.unservedDepartures.length, 0, 'a staggered timetable must be driveable: ' + report.unservedDepartures.join(','));
        assert.equal(report.duties.length, 3, `every bus in the fleet must work, got ${report.duties.length} duties`);
        const longest = Math.max(...report.duties.map(duty => Number(duty.shiftMin) || 0));
        assert.ok(longest <= 540, `no duty may exceed the 540-min legal shift, longest ${longest}`);
        assert.ok(longest < span[1] - span[0], `no duty may span the whole service day, longest ${longest}`);
        // Both waves carry work: the early one before the second opens, the late one after the first
        // closes.
        const runStarts = report.runs.map(run => run.startMinute).sort((a, b) => a - b);
        assert.ok(runStarts[0] === span[0], `the day starts with the first wave, got ${runStarts[0]}`);
        assert.ok(runStarts.some(minute => minute < 660), 'the early wave drives before the late one opens');
        assert.ok(runStarts.some(minute => minute >= 900), 'the late wave drives after the early one closes');
        assert.equal(report.duties.length, report.blocks.length, 'one block, one duty');
        return `${report.duties.length} buses over ${report.fleetShifts.length} waves ${report.fleetShifts.map(s => s.start + '-' + s.end).join(' ')}, longest duty ${longest} min`;
    });
});

check('an 18-hour day splits a big fleet into overlapping waves: every bus works, none spans the day', () => {
    return withFixture(TIMES, () => {
        // 05:00-23:00 with no relief stop: one legal shift (600 min + the meal) cannot cover 18 hours,
        // so the day is split into overlapping waves on ONE shared departure grid. Every bus of the
        // fleet must be worked (40/40 and 50/50), no bus may cover the whole day, and every duty must
        // be inside the statutory limits. The grid keeps the interval smooth across a handover - a
        // dropped slot may double it, never quadruple it.
        const span = [300, 1380];
        const notes = [];
        for (const fleet of [40, 50]) {
            const service = { mode: 'basic', fleetSize: fleet, span, spanEndOpen: false, peakBands: [] };
            const report = dutyReport(loopRoute(), service, { ...RULES, reliefStops: [] });
            assert.equal(report.unservedDepartures.length, 0,
                `${fleet} buses must drive every departure, ${report.unservedDepartures.length} unserved: ${report.unservedDepartures.slice(0, 6)}`);
            assert.equal(report.duties.length, fleet, `${fleet} buses must all work, got ${report.duties.length} duties`);
            assert.equal(report.blocks.length, fleet, `one block per bus, got ${report.blocks.length}`);
            assert.equal(report.vehicles, fleet, `the fleet must be kept, got ${report.vehicles} vehicles`);
            assert.ok(report.duties.every(duty => (duty.parts || []).length > 0), 'no bus may be left in the garage');
            const longest = Math.max(...report.duties.map(duty => Number(duty.shiftMin) || 0));
            assert.ok(longest <= 600, `every shift must be legal, longest ${longest} min`);
            const driving = Math.max(...report.duties.map(duty => Number(duty.drivingMin) || 0));
            assert.ok(driving <= 540, `every driving day must be legal, longest ${driving} min`);
            assert.ok(longest < span[1] - span[0], `no bus may cover the whole 18-hour day, longest ${longest} min`);
            assert.ok(report.fleetShifts.length >= 2, `an 18-hour day needs waves, got ${report.fleetShifts.length}`);
            assert.equal(report.fleetShifts[0].start, span[0], 'the first wave opens the day');
            assert.equal(report.fleetShifts[report.fleetShifts.length - 1].end, span[1], 'the last wave closes it');
            assert.ok(report.fleetShifts.every(shift => shift.end - shift.start <= 600), 'every wave is one legal shift');
            // The generated timetable itself: one shared grid across the whole day, so the interval
            // rises at most to a multiple of itself where a wave ends, never to a handover hole.
            const plan = basicPlan(service, { cycleMinutes: 75, rules: { ...RULES, reliefStops: [] } });
            assert.equal(plan.shifts[0].start, span[0], 'the grid starts with the first wave');
            assert.equal(plan.shifts[plan.shifts.length - 1].end, span[1], 'and runs to the service end');
            const gaps = plan.departures.slice(1).map((minute, index) => minute - plan.departures[index]).filter(gap => gap > 0);
            const widest = Math.max(...gaps);
            const narrowest = Math.min(...gaps);
            // The grid TIGHTENS where both waves are on duty (owner, 2026-12-07: the overlap must not
            // leave paid buses idle), so it is no longer one rate all day. What may never happen is a
            // handover hole: no gap may be wider than the widest wave's own interval.
            const waveInterval = 75 / Math.max(...plan.busesPerWave);
            assert.ok(widest <= waveInterval + 1.5,
                `no handover hole: gaps ${narrowest}-${widest}, widest wave interval ${waveInterval.toFixed(1)}`);
            assert.ok(narrowest < waveInterval,
                `the overlap must use both waves' buses, not step at the widest wave: gaps ${narrowest}-${widest}`);
            // A wave's last bus finishes the leg it starts instead of losing the whole trip, so some
            // block ends at the far terminus rather than back at its own start.
            assert.ok(report.blocks.some(block => String(block.endStopId) !== String(block.startStopId)),
                'a closing wave must be allowed to finish its outbound leg and pull in from there');
            notes.push(`${fleet}/${fleet} buses over ${report.fleetShifts.length} waves, longest duty ${longest} min, gaps ${narrowest}-${widest}`);
        }
        return notes.join('; ');
    });
});

check('a 3-lap overnight day gets wave room for its meals: 38 buses, two waves, no duty spans the day', () => {
    // ROUTE 74's REAL DAY (owner, 2026-12-06): 05:00 to 00:43 next morning, a 221-min lap, 38 buses,
    // 720/660 rules and no relief stop. A 3-lap duty drives 648 min, so it OWES two lunches (648 is
    // past secondLunchAfterMin 480) which the shift clock excludes: the bus needs 663 + 60 = 723 min
    // of WALL clock. Sizing the wave at laps x cycle (663) left the meals nowhere and split the fleet
    // into THREE waves of 13/13/12 at a 17-min interval; with the meals in the window the day needs
    // two waves of 19 and runs at (cycle + meals per lap)/19 = 12.7 min, with 05:00 and 00:43 still
// covered.
    return withFixture({ 'sA||sX': 108, 'sX||sA': 108 }, () => {
        // One run per departure: the mid-route stop is not an end stop, so the bus turns at sA only.
        const route = {
            stopRefs: [{ id: 'sA', isEndStop: true }, { id: 'sX', isEndStop: false }, { id: 'sA', isEndStop: true }],
            stopDwell: { sX: 5 },
            speedKmH: 18,
            startBoundaries: ['sA'],
            endBoundaries: ['sA']
        };
        const service = { mode: 'basic', fleetSize: 38, span: [300, 1483], spanEndOpen: false, peakBands: [] };
        const rules = {
            reliefStops: [], shiftToleranceMin: 0, allow12hUrban: true,
            maxShiftMin: 720, maxDailyDrivingMin: 660, maxContinuousDrivingMin: 270,
            lunchThresholdMin: 240, lunchMinMin: 30, secondLunchAfterMin: 480
        };
        const plan = basicPlan(service, { cycleMinutes: 221, rules });
        assert.equal(plan.shifts.length, 2, `a 3-lap day with meals needs TWO waves, got ${plan.shifts.length}`);
        assert.equal(JSON.stringify(plan.busesPerWave), '[19,19]', `the fleet is split evenly, got ${JSON.stringify(plan.busesPerWave)}`);
        assert.equal(plan.shifts[0].start, 300, 'the first wave opens at 05:00');
        assert.equal(plan.shifts[plan.shifts.length - 1].end, 1483, 'the last wave closes at 00:43 next day');
        assert.ok(plan.shifts.every(shift => shift.lengthMin >= 663 + 60 - 1e-9),
            `each window carries the two lunches a 3-lap duty owes: ${JSON.stringify(plan.shifts.map(s => s.lengthMin))}`);
        // THE INTERVAL IS THE MEAL-AWARE CYCLE (owner, 2026-12-09): a bus that owes `M` minutes of
        // meals in three laps is off the road `M / 3` minutes in every lap, so the wave's beat is
        // (221 + M/3) / 19. `M` reserves the stand the engine actually places,
        // max(lunchMinMin, specialBreakMin) = 45 here (the fixture sets lunchMinMin 30 and takes
        // the default special break), so M = 90 and the beat is (221 + 30) / 19.
        assert.ok(Math.abs(plan.lowestHeadway - (221 + 90 / 3) / 19) < 1e-9,
            `the interval is the meal-aware cycle / widest wave, got ${plan.lowestHeadway}`);
        // 81 departures on the 13.2-min meal-aware beat (the cycle-only beat promised 87):
        // every step is read off the meal-aware cycle, so the day promises the laps its 38
        // buses can drive WITH their two lunches (owner, 2026-12-09).
        assert.equal(plan.departures.length, 81, `the day runs 81 departures, got ${plan.departures.length}`);
        assert.equal(plan.departures[0], 300, 'the first departure is 05:00');
        const report = dutyReport(route, service, rules);
        assert.equal(report.ok, true, reasonsOf(report));
        assert.equal(report.violations.length, 0, 'the plan must be legal: ' + report.violations.map(v => v.constraint).join(','));
        // 37 of 38: the meal-aware beat is 8 departures shorter than a cycle-only one, so there is one
        // lap less to hand out than the fleet can hold. The owner took that trade for a cadence every
        // crew can drive WITH its two lunches; what must never come back is a PARKED fleet (the window
        // sized to laps x cycle left 35 of 38 buses home).
        assert.ok(report.vehicles >= 37, `37 of 38 buses take work, got ${report.vehicles}`);
        assert.equal(report.duties.length, report.vehicles, `one duty per working bus, got ${report.duties.length}`);
        assert.equal(report.blocks.length, report.vehicles, `one block per working bus, got ${report.blocks.length}`);
        assert.equal(report.unservedDepartures.length, 0,
            `every departure must have a bus: ${report.unservedDepartures.slice(0, 6)}`);
        assert.ok(report.duties.every(duty => (Number(duty.shiftMin) || 0) <= 720),
            'every duty must fit the 720-min shift clock: '
            + Math.max(...report.duties.map(duty => Math.round(duty.shiftMin))));
        assert.ok(report.duties.every(duty => (Number(duty.drivingMin) || 0) <= 660),
            'every duty must fit the 660-min driving day: '
            + Math.max(...report.duties.map(duty => Math.round(duty.drivingMin || 0))));
        // A 3-lap duty is now reachable inside a window: 648 min of driving, the meals excluded from
        // the clock. At least one bus must work three laps, or the window is not doing its job.
        const threeLap = report.duties.filter(duty => (duty.runIds || []).length >= 3).length;
        assert.ok(threeLap >= 1, `the wider window must let a bus work 3 laps, got ${threeLap}`);
        const lastArrival = Math.max(...report.blocks.map(block => Number(block.endMinute) || 0));
        assert.ok(lastArrival > 1440, `the day must run past midnight, last arrival ${lastArrival}`);
        assert.ok(lastArrival <= 1483, `and inside the declared 00:43 end, last arrival ${lastArrival}`);
        return `${report.duties.length}/${report.vehicles} buses · ${plan.departures.length} departures at ${plan.lowestHeadway.toFixed(1)} min · `
            + `${threeLap} bus(es) on 3 laps · last arrival ${Math.round(lastArrival)} · legal`;
    });
});

check('an overnight service day plans past midnight, and the span survives a reload', () => {
    return withFixture(TIMES, () => {
        // 05:00 to 02:00 the next morning on a 75-min loop. 1440 is 24:00 and 1485 is 24:45: those
        // departures are ordinary runs of the same service day, not entries that wrap onto the
        // previous morning or fall outside a 24:00 ceiling. The span is stored in minutes past
        // midnight, so reloading it must not shorten the day back to 24:00.
        const service = {
            mode: 'timetable', fleetSize: 3, span: [300, 1560], spanEndOpen: false,
            departures: [300, 1440, 1485]
        };
        const report = dutyReport(loopRoute(), service, { ...RULES, reliefStops: [] });
        assert.equal(report.unservedDepartures.length, 0,
            `every overnight departure must be driven: ${report.unservedDepartures.slice(0, 6)}`);
        assert.equal(report.runs.length, 3, `three departures, three runs, got ${report.runs.length}`);
        const latest = Math.max(...report.runs.map(run => Number(run.endMinute)));
        assert.ok(latest > 1440, `the last run must finish after midnight, got ${latest}`);
        assert.ok(latest <= 1560, `the last run must finish inside the declared day, got ${latest}`);
        assert.ok(report.duties.every(duty => (duty.parts || []).length > 0), 'no duty may be empty');
        assert.ok(report.duties.every(duty => (Number(duty.shiftMin) || 0) <= 600),
            `every overnight shift must be legal, longest ${Math.max(...report.duties.map(d => Math.round(d.shiftMin)))}`);
        assert.ok(report.ok, reasonsOf(report));
        // A headway day over the same span expands to departures after 24:00, and its last arrival
        // is the span end rather than a 24:00 clamp.
        const nightly = normalizeService({ mode: 'headway', headwayMin: 15, span: [300, 60], vehicleId: 'v' });
        assert.equal(JSON.stringify(nightly.span), '[300,1500]', '05:00-01:00 is one day that ends at 25:00');
        const list = expandDepartures(nightly).out;
        assert.ok(list.some(minute => minute >= 1440), `a 01:00 service must schedule after midnight: ${list.slice(-3)}`);
        // Reload through JSON, exactly as a workspace does.
        const back = normalizeService(JSON.parse(JSON.stringify(service)));
        assert.equal(JSON.stringify(back.span), '[300,1560]', `the span must survive a reload, got ${JSON.stringify(back.span)}`);
        assert.equal(JSON.stringify(back.departures), '[300,1440,1485]', `the departures must survive a reload, got ${JSON.stringify(back.departures)}`);
        return `05:00-02:00 next day: ${report.duties.length} duties, last run ends ${latest}, ${list.filter(m => m >= 1440).length} departures after 24:00`;
    });
});

check('a fixed fleet is kept, and an over-long day is reported, never split between drivers', () => {
    return withFixture(TIMES, () => {
        // A 900-min headway day on THREE buses. The fleet is fixed, so no vehicle may be invented;
        // and with no relief point named, a block is also ONE driver's day. Three buses cannot cover
        // this day without one of them spanning it, so the overrun is REPORTED rather than hidden by
        // opening a second driver on the same bus.
        const report = dutyReport(loopRoute(), { mode: 'headway', headwayMin: 45, span: [300, 1200], fleetSize: 3 },
            { ...RULES, reliefStops: [] });
        assert.ok(report.vehicles >= 1 && report.vehicles <= 3, `the plan may use at most the three buses it has, got ${report.vehicles}`);
        assert.equal(report.blocksSplitForRelief, 0, 'no spare vehicle may be invented for a fixed fleet');
        assert.equal(report.duties.length, report.blocks.length,
            `every block must be one duty, got ${report.duties.length} duties for ${report.blocks.length} blocks`);
        assert.equal(report.duties.every(duty => (duty.blockIds || []).length === 1), true,
            'no duty may span two blocks');
        assert.equal(report.ok, false, 'an over-long bus day must be reported, not faked legal');
        assert.ok((report.verdict.reasons || []).some(reason => /drives|shift/i.test(reason)),
            'the verdict must name the limit that binds: ' + reasonsOf(report));
        return `${report.blocks.length} blocks on ${report.vehicles} buses, one duty per block, overrun reported`;
    });
});

check('block and bus ids stay dense when the service-end trim removes a late block', () => {
    return withFixture({ 'sA||sB': 120, 'sB||sA': 125 }, () => {
        // A long half-loop with a 60-min headway. The meal moves push the last departures past the
        // 16:40 service end, so trimBlocksAtServiceEnd() deletes a block entirely. Before the final
        // renumber this left the table reading ... B12, B17: four buses appeared to be missing.
        const report = dutyReport(loopRoute(), { mode: 'headway', headwayMin: 60, span: [240, 1000], fleetSize: 5 },
            { reliefStops: [], shiftToleranceMin: 0 });
        assert.ok((report.verdict.notes || []).some(note => /removed/.test(note)),
            'this fixture must actually exercise the service-end trim');
        const ids = report.blocks.map(block => block.id);
        assert.deepEqual(ids, ids.map((_, index) => 'B' + (index + 1)),
            'block ids must be a dense chronological sequence: ' + ids.join(', '));
        assert.deepEqual(report.blocks.map(block => block.busId), ids.map((_, index) => 'V' + (index + 1)),
            'bus ids must stay in step with their blocks');
        assert.equal(report.duties.every(duty => ids.includes(duty.block) && duty.busIds.every(id => report.blocks.some(block => block.busId === id))),
            true, 'a duty must name an existing block and bus');
        return `${ids.length} dense blocks after a late block was removed`;
    });
});

check('two lunches at ONE end stop use two separate stands, never the same stand twice', () => {
    return withFixture(TIMES, () => {
        // The loop calls at sA but sB is not an end stop. A day over 510 min owes two lunches. The
        // bus calls at sA twice, so it can take the second lunch from a SECOND call/stand there;
        // that is not the same stand twice. No extra vehicle is needed merely because the stop id
        // is shared. A one-run duty is still forbidden.
        const route = loopRoute();
        route.stopRefs = [
            { id: 'sA', isEndStop: true, endStop: true },
            { id: 'sB', isEndStop: false, endStop: false },
            { id: 'sA', isEndStop: true, endStop: true }
        ];
        const report = dutyReport(route, { mode: 'headway', headwayMin: 120, span: [360, 1320] }, { ...RULES, reliefStops: [] });
        assert.equal(report.ok, true, reasonsOf(report));
        assert.equal(report.duties.every(duty => duty.lunches.length >= duty.lunchRequired), true,
            'every duty gets the lunches it owes: ' + report.duties
                .filter(duty => duty.lunches.length < duty.lunchRequired)
                .map(duty => `${duty.id} needs ${duty.lunchRequired} got ${duty.lunches.length}`).join(', '));
        assert.equal(report.duties.every(duty => duty.runIds.length > 1), true,
            'no single-run duty: ' + report.duties.filter(duty => duty.runIds.length === 1)
                .map(duty => duty.id + ' = ' + duty.runIds.join(',')).join(', '));
        assert.equal(report.duties.every(duty => new Set(duty.lunches.map(lunch => lunch.atMinute)).size === duty.lunches.length), true,
            'two lunches may never share one stand');
        assert.equal(report.duties.every(duty => duty.lunchRequired <= 2), true, 'no duty owes more than two lunches');
        assert.ok(report.duties.some(duty => duty.lunchRequired >= 1), 'the fixture must still contain a duty that needs a lunch');
        return `${report.blocks.length} blocks, ${report.duties.length} duties, no one-run duty, all lunches met`;
    });
});

check('a lunch sits only at a designated rest stop, never at an end stop the planner left out', () => {
    return withFixture(TIMES, () => {
        // Owner, 2026-12-02: an end stop is where a bus can park, reset its ticket machines and turn
        // around. It may have no meal accommodation at all, so a meal needs a REST stop. The
        // rest-stop list defaults to the end stops, so this only bites when the planner narrows it.
        // fleetSize 2: the fixture is about WHERE meals sit, so it declares the buses its
        // 75-min cycle at a 60-min headway needs instead of the default ONE bus (whose
        // undriveable departures are the other check's subject).
        const service = { mode: 'headway', headwayMin: 60, span: [360, 1320], fleetSize: 2 };
        const onlyB = dutyReport(loopRoute(), service, { ...RULES, reliefStops: [], restStops: ['sB'] });
        assert.equal(onlyB.ok, true, reasonsOf(onlyB));
        assert.ok(onlyB.lunchCount > 0, 'the fixture must still place meals');
        const stops = onlyB.duties.flatMap(duty => duty.lunches.map(lunch => lunch.afterStopId));
        assert.equal(stops.every(id => id === 'sB'), true,
            'no meal at the end stop that is not a rest stop: ' + [...new Set(stops)].join(', '));
        return onlyB.lunchCount + ' lunches, all at the nominated rest stop';
    });
});

check('an empty rest-stop list places no meal and names the stop that would have hosted one', () => {
    return withFixture(TIMES, () => {
        const service = { mode: 'headway', headwayMin: 60, span: [360, 1320] };
        const none = dutyReport(loopRoute(), service, { ...RULES, reliefStops: [], restStops: [] });
        assert.equal(none.duties.every(duty => duty.lunches.length === 0), true,
            'no stop is designated, so no meal may be claimed');
        const owed = none.violations.filter(violation => violation.constraint === 'lunch');
        assert.ok(owed.length > 0, 'the meal the shift owes is still reported, not silently dropped');
        assert.ok(owed.every(violation => /not a designated rest stop/.test(violation.reason)),
            owed[0].reason);
        assert.ok(owed.some(violation => /\bsA\b/.test(violation.reason)),
            'the refusal names the stand it could not use: ' + owed[0].reason);
        return owed.length + ' meals reported unplaced, each naming its stop';
    });
});

check('a rest stop that is not an end stop can host the meal at the stand it already has', () => {
    return withFixture(TIMES, () => {
        // A circular route with no end-stop marks at all: the bus stands at its own loop start, which
        // is a block boundary but not an end stop. Owner, 2026-12-02: that stand may be a lunch.
        const route = {
            stopRefs: [{ id: 'sA' }, { id: 'sB' }, { id: 'sA' }],
            stopDwell: { sA: 10, sB: 10 }, speedKmH: 18,
            startBoundaries: ['sA'], endBoundaries: ['sA']
        };
        const report = dutyReport(route, { mode: 'headway', headwayMin: 60, span: [360, 1320] },
            { ...RULES, reliefStops: [], restStops: ['sA'] });
        assert.ok(report.lunchCount > 0, 'a rest stop with a real stand is enough: ' + reasonsOf(report));
        const stops = [...new Set(report.duties.flatMap(duty => duty.lunches.map(lunch => lunch.afterStopId)))];
        assert.deepEqual(stops, ['sA'], 'the meal sits at the nominated stop, got ' + stops.join(','));
        assert.equal(report.duties.every(duty => duty.lunches.length >= duty.lunchRequired), true,
            'every owed meal is placed');
        return report.lunchCount + ' lunches at the loop start, no end stop marked';
    });
});

check('a reset stand may sit at a rest stop that is not an end stop, and only where one is nominated', () => {
    // The 10-min reset is a SHORT stand, so it may use an end stop or a rest stop. A loop with no
    // end-stop marks anywhere proves the rest-stop half of that rule does the work.
    const runOf = (id, start, from, to) => ({
        id, startStopId: from, endStopId: to, startMinute: start, endMinute: start + 90,
        driveMinutes: 90, standingMinutes: 0, turnaroundMinutes: 0, legMinutes: [90],
        stopTimes: [
            { stopId: from, arriveMinute: start, departMinute: start, dwellMin: 0 },
            { stopId: to, arriveMinute: start + 90, departMinute: start + 90, dwellMin: 0 }
        ]
    });
    const route = {
        stopRefs: [{ id: 'sA' }, { id: 'sB' }, { id: 'sA' }],
        stopDwell: { sA: 0, sB: 0 }, startBoundaries: ['sA'], endBoundaries: ['sA']
    };
    const build = () => ({
        id: 'B1', busId: 'V1',
        runs: [runOf('R1', 360, 'sA', 'sB'), runOf('R2', 455, 'sB', 'sA'),
            runOf('R3', 550, 'sA', 'sB'), runOf('R4', 645, 'sB', 'sA')]
    });
    const limits = normalizeRules({ ...DEFAULT_DUTY_RULES, maxContinuousDrivingMin: 270, shiftToleranceMin: 0 });
    const nominated = build();
    const placed = insertGeneratedResetStands([nominated], { ...limits, restStops: ['sB'] }, route);
    assert.equal(placed.placed, 1, 'a nominated rest stop may take the 10-min reset stand');
    assert.equal(nominated.runs[3].startMinute - nominated.runs[2].endMinute, 10,
        'the stand is exactly the 10-minute reset');
    const unnamed = build();
    const refused = insertGeneratedResetStands([unnamed], limits, route);
    assert.equal(refused.placed, 0, 'without a nomination the same stand is refused');
    assert.deepEqual(unnamed.runs.map(run => run.startMinute), [360, 455, 550, 645],
        'and the refused case is left byte-for-byte alone');
    return 'reset stand at an unmarked stop only when it is a rest stop';
});

check('a meal the bus can only take mid-run cuts the run there, and both halves are shortened runs', () => {
    return withFixture({ 'sA||sX': 20, 'sX||sB': 20, 'sB||sX': 20, 'sX||sA': 20 }, () => {
        // A circular route with no end stops and ONE rest stop the bus only PASSES: there is no stand
        // and no run boundary there, so the stand has to be created by stopping the run at it
        // (owner, 2026-12-02). Both halves are then runs that do not go S to E - which is exactly how
        // the timeline already paints a shortened run.
        const route = {
            stopRefs: [{ id: 'sA' }, { id: 'sX' }, { id: 'sB' }, { id: 'sX' }, { id: 'sA' }],
            stopDwell: { sA: 5, sB: 5, sX: 0 },
            startBoundaries: ['sA'], endBoundaries: ['sA']
        };
        const service = { mode: 'headway', headwayMin: 90, span: [360, 1200], fleetSize: 2 };
        const report = dutyReport(route, service, { reliefStops: [], shiftToleranceMin: 0, restStops: ['sX'] });
        assert.equal(report.ok, true, reasonsOf(report));
        // One cut per bus day that owes the meal: the fixture is about HOW the meal is taken (a cut at
        // the stop the bus only passes), not about how many vehicles the day happens to use.
        assert.ok(report.mealCuts >= 1, `a meal needed a cut, got ${report.mealCuts}`);
        assert.deepEqual([...new Set(report.mealCutStops)], ['sX'], 'every cut must sit at the nominated rest stop');
        assert.ok(report.lunchCount >= 1, 'the meal the cut created must be reported as a lunch');
        assert.equal(report.duties.some(duty => duty.lunches.some(lunch => lunch.afterStopId === 'sX')), true,
            'the lunch must sit at the rest stop the bus was stopped at');
        const cut = report.runs.filter(run => run.mealCut);
        assert.equal(cut.length, report.mealCuts * 2, `each cut leaves exactly two halves, got ${cut.length}`);
        assert.equal(cut.every(run => run.startStopId === 'sX' || run.endStopId === 'sX'), true,
            'the bus must be stopped AT the rest stop: one half ends there, the next leaves from there');
        const fullRun = (run) => route.startBoundaries.includes(String(run.startStopId))
            && route.endBoundaries.includes(String(run.endStopId));
        assert.equal(cut.every(run => !fullRun(run)), true,
            'both halves are shortened runs, so the timeline paints them yellow');
        const stand = cut[1].startMinute - cut[0].endMinute;
        assert.ok(stand >= 45, `the stand created at the cut must be a meal long, got ${stand} min`);
        assert.ok(report.verdict.notes.some(note => /CUT/.test(note) && /sX/.test(note)),
            'the plan must say a run was cut, and where: ' + notesOf(report));
        return `1 cut at sX · ${stand}-min stand · ${report.runs.length} runs, two of them shortened`;
    });
});

check('a rest stop the bus already stands at takes the meal without cutting a run', () => {
    return withFixture({ 'sA||sX': 20, 'sX||sB': 20, 'sB||sX': 20, 'sX||sA': 20 }, () => {
        const route = {
            stopRefs: [{ id: 'sA' }, { id: 'sX' }, { id: 'sB' }, { id: 'sX' }, { id: 'sA' }],
            stopDwell: { sA: 5, sB: 5, sX: 0 },
            startBoundaries: ['sA'], endBoundaries: ['sA']
        };
        const service = { mode: 'headway', headwayMin: 90, span: [360, 1200], fleetSize: 2 };
        const report = dutyReport(route, service, { reliefStops: [], shiftToleranceMin: 0, restStops: ['sA'] });
        assert.equal(report.ok, true, reasonsOf(report));
        assert.equal(report.mealCuts, 0, 'a stand the bus already has needs no cut');
        assert.equal(report.runs.length, 9, `the day must keep its ${9} runs, got ${report.runs.length}`);
        assert.equal(report.runs.some(run => run.mealCut), false, 'no run may be marked as cut');
        assert.equal(report.duties.some(duty => duty.lunches.some(lunch => lunch.afterStopId === 'sA')), true,
            'the meal sits at the stop the bus already stands at');
        return '1 lunch at sA, no run cut';
    });
});

check('a stop nobody nominated is neither a meal stop nor a reason to cut a run', () => {
    return withFixture({ 'sA||sX': 20, 'sX||sB': 20, 'sB||sX': 20, 'sX||sA': 20 }, () => {
        const route = {
            stopRefs: [{ id: 'sA' }, { id: 'sX' }, { id: 'sB' }, { id: 'sX' }, { id: 'sA' }],
            stopDwell: { sA: 5, sB: 5, sX: 0 },
            startBoundaries: ['sA'], endBoundaries: ['sA']
        };
        const service = { mode: 'headway', headwayMin: 90, span: [360, 1200], fleetSize: 2 };
        const report = dutyReport(route, service, { reliefStops: [], shiftToleranceMin: 0, restStops: [] });
        assert.equal(report.mealCuts, 0, 'the engine must not cut a run at a stop nobody nominated');
        assert.equal(report.runs.length, 9, `and the day keeps its runs, got ${report.runs.length}`);
        assert.equal(report.violations.some(violation => violation.constraint === 'lunch'), true,
            'the meal it owes is still reported, not silently created');
        return 'no cut, meal reported unplaced';
    });
});

check('a shift over its clock is made legal by cutting the middle of the day, and the cut is reported', () => {
    // 27 runs of 20 min with an 8-min gap: 540 min at the wheel (at the daily limit) and 748 min on
    // duty. Extending a stand cannot fix that — a stand is already excluded from the shift clock — so
    // the owner's answer is to take runs out of the MIDDLE of the day and let the driver rest there.
    const route = {
        stopRefs: [{ id: 'sA' }, { id: 'sB' }],
        stopDwell: { sA: 8, sB: 8 },
        startBoundaries: ['sA'], endBoundaries: ['sA']
    };
    const runs = [];
    for (let i = 0; i < 27; i++) {
        const start = 360 + i * 28;
        runs.push({
            id: 'R' + (i + 1),
            startStopId: 'sA', endStopId: 'sA',
            startMinute: start, endMinute: start + 20,
            driveMinutes: 20, standingMinutes: 0, turnaroundMinutes: 8
        });
    }
    const block = {
        id: 'B1', busId: 'V1', runs,
        startStopId: 'sA', endStopId: 'sA',
        startMinute: runs[0].startMinute, endMinute: runs[runs.length - 1].endMinute,
        driveMinutes: 540, distanceKm: 0, standingMinutes: 0, turnaroundMinutes: 8
    };
    const limits = normalizeRules({ reliefStops: [], restStops: ['sA'] });
    const firstId = block.runs[0].id;
    const lastId = block.runs[block.runs.length - 1].id;
    const cut = cutRunsForShiftClock([block], limits, route);
    assert.equal(cut.blocks, 1, 'the block was over its clock');
    assert.ok(cut.runs > 0, 'runs were taken out of the middle');
    assert.equal(cut.stops[0], 'sA', 'the rest sits at the nominated rest stop');
    assert.equal(block.runs[0].id, firstId, 'the first run of the day stays');
    assert.equal(block.runs[block.runs.length - 1].id, lastId, 'and so does the last');
    // The clock the engine will judge: span minus the stands long enough to be a rest.
    const shift = (() => {
        let minutes = 0;
        block.runs.forEach((run, i) => {
            minutes += run.driveMinutes;
            if (i > 0) {
                const gap = run.startMinute - block.runs[i - 1].endMinute;
                if (gap < 10) minutes += gap;
            }
        });
        return minutes;
    })();
    assert.ok(shift <= limits.maxShiftMin, `the shift must fit: ${shift} against ${limits.maxShiftMin}`);
    assert.equal(!!block.runs.find(run => run.id === 'R1'), true, 'R1 is still there');
    return `${cut.runs} runs out (${cut.minutes} min of driving) · shift ${shift} min · rest at sA`;
});

check('a long SPAN is not an overlong shift: the gap rest is off the clock, so nothing is cut', () => {
    // OWNER'S POINT (2026-12-04): first departure to last arrival is naturally longer than one shift,
    // because a split day's gap rest does not count - 12 h of shift plus a 3 h gap is a legal 15 h
    // span. The cut therefore keys on the SHIFT clock, not the span, and a day like this is untouched.
    const runs = [];
    const add = (start, count) => {
        for (let i = 0; i < count; i++) {
            const at = start + i * 33;
            runs.push({
                id: 'R' + (runs.length + 1), startStopId: 'sA', endStopId: 'sA',
                startMinute: at, endMinute: at + 25,
                driveMinutes: 25, standingMinutes: 0, turnaroundMinutes: 8
            });
        }
        return start + count * 33 - 8;
    };
    const firstHalfEnd = add(360, 10);
    const secondStart = firstHalfEnd + 180;   // a 3-hour gap rest: NOT part of the shift clock
    add(secondStart, 8);
    const block = {
        id: 'B1', busId: 'V1', runs,
        startStopId: 'sA', endStopId: 'sA',
        startMinute: runs[0].startMinute, endMinute: runs[runs.length - 1].endMinute,
        driveMinutes: 450, distanceKm: 0, standingMinutes: 0, turnaroundMinutes: 8
    };
    const span = block.endMinute - block.startMinute;
    assert.ok(span > DEFAULT_DUTY_RULES.maxShiftMin, 'the span really is longer than one shift: ' + span);
    const route = {
        stopRefs: [{ id: 'sA' }, { id: 'sB' }],
        stopDwell: { sA: 8, sB: 8 },
        startBoundaries: ['sA'], endBoundaries: ['sA']
    };
    const limits = normalizeRules({ reliefStops: [], restStops: ['sA'] });
    const cut = cutRunsForShiftClock([block], limits, route);
    assert.equal(cut.blocks, 0, 'the span alone must not trigger a cut');
    assert.equal(cut.runs, 0, 'and no run is taken out');
    // What the engine judges: driving plus the short gaps, which is what `shiftMin` reports.
    let shift = 0;
    block.runs.forEach((run, i) => {
        shift += run.driveMinutes;
        if (i > 0) {
            const gap = run.startMinute - block.runs[i - 1].endMinute;
            if (gap < 10) shift += gap;
        }
    });
    assert.ok(shift <= limits.maxShiftMin, `the shift clock must fit: ${shift} of ${limits.maxShiftMin}`);
    return `span ${span} min · shift clock ${shift} min · no cut`;
});

check('the SHIFT PLANNER asks for the repair: a 13-hour fixed-fleet day plans legal with a midday cut', () => {
    // The same day feasibility.mjs pins as "reported, not repaired" becomes a plausible plan once the
    // PLANNER asks for it (`shiftCuts: true`, which the shifts panel passes): the middle of the day is
    // taken out, and the report names the runs, the minutes and the window.
    const service = { mode: 'basic', fleetSize: 1, span: [360, 1180], spanEndOpen: false };
    const rules = { reliefStops: [], shiftToleranceMin: 60, restStops: ['sA'] };
    return withFixture(TIMES, () => {
    // `optimizeRest: false` keeps the one-driver-per-block plan, which is the case a midday cut can
    // repair. With the rest-aware planner on, the same day is made legal by a second driver at the
    // end stop (see the fixed-fleet check above), and cutting service would be the worse answer.
    const reported = dutyReport(loopRoute(), service, rules, { optimizeRest: false });
    assert.ok('shiftCuts' in reported, 'the report carries the cut fields: ' + Object.keys(reported).join(','));
    assert.equal(reported.ok, false, 'a bulk read-out still REPORTS the overlong shift');
    assert.equal(reported.shiftCuts, 0, 'and cuts nothing');
    const planned = dutyReport(loopRoute(), service, rules, { shiftCuts: true, optimizeRest: false });
    assert.equal(planned.ok, true, reasonsOf(planned));
    assert.ok(planned.shiftCuts > 0, 'the planner\'s day was made legal by cutting runs');
    assert.ok(planned.shiftCutMin > 0, 'the driving it took out is counted');
    assert.ok(planned.shiftCutWindow && planned.shiftCutWindow.fromMinute < planned.shiftCutWindow.toMinute,
        'and the window it left is named');
    // The cut keeps taking runs until the DUTY's own clock is under the limit, not merely inside
    // the legal-exception tolerance: a 10-min stand is on duty just as it is for the duty clock.
    assert.ok(planned.duties.every(duty => duty.shiftMin <= 600),
        'no duty is over the shift clock any more: '
        + planned.duties.map(duty => Math.round(duty.shiftMin)).join(','));
    assert.ok(planned.verdict.notes.some(note => /middle of the day/.test(note)),
        'the plan says what it took out: ' + planned.verdict.notes.join(' | '));
    // WHAT THE CUT COSTS: the widest gap between two departures at one stop, 10:00–16:00. The cut is
    // CHOSEN by that number, so it is not allowed to make the printed figure worse than the uncut
    // day's — this was 150 (at sB) when the price was the extra gap each hole opened.
    assert.ok(reported.daytimeHeadway && reported.daytimeHeadway.minutes > 0,
        'the bulk read-out measures the biggest daytime headway too');
    const head = planned.daytimeHeadway;
    assert.ok(head && head.fromMinute >= 600 && head.toMinute <= 960,
        'the answer sits inside the daytime window: ' + JSON.stringify(head));
    assert.ok(head.minutes <= reported.daytimeHeadway.minutes,
        `the cut never worsens the widest daytime gap (${head.minutes} against ${reported.daytimeHeadway.minutes})`);
    return `${planned.shiftCuts} runs out (${planned.shiftCutMin} min of driving) · biggest daytime headway ${head.minutes} min at ${head.stopId} · legal`;
    });
});

check('the report says how even the day is: the widest gap, its LEG, and the holes over 1.5x the interval', () => {
    // Hand-built runs, no planning: one leg with a regular 12-min rhythm and a 76-min hole, a second
    // leg whose only two departures sit 100 min apart, a BRANCH that leaves the first stop at 660 (it
    // used to be read as service on the sA->sA stream and hid that 76-min hole), a CUT lap at 660
    // that is not a departure at all, and a garage run that is not a departure either.
    const run = (id, startStopId, startMinute, endStopId = startStopId) => ({
        id, startStopId, endStopId, startMinute, endMinute: startMinute + 30,
        driveMinutes: 30, standingMinutes: 0, turnaroundMinutes: 0
    });
    const picture = headwayPicture([
        run('a1', 'sA', 600), run('a2', 'sA', 612), run('a3', 'sA', 624),
        run('a4', 'sA', 700), run('a5', 'sA', 712),
        run('b1', 'sB', 600), run('b2', 'sB', 700),
        run('c1', 'sA', 660, 'sC'),
        { ...run('t1', 'sA', 660), endTrimmed: true },
        { ...run('g1', 'sA', 660, 'sZ'), garage: true }
    ]);
    assert.equal(picture.intervalMin, 12, `the plan's own rhythm is the median gap, got ${picture.intervalMin}`);
    assert.equal(picture.worst.minutes, 100, `the widest gap is sB's 100, got ${JSON.stringify(picture.worst)}`);
    assert.equal(picture.worst.stopId, 'sB', 'and the report names the leg it happened on');
    assert.equal(picture.worst.fromStopId, 'sB');
    assert.equal(picture.worst.toStopId, 'sB');
    assert.equal(picture.worst.fromMinute, 600);
    assert.equal(picture.worst.toMinute, 700, 'the window is both ends of the gap, not just its width');
    assert.equal(picture.holeCount, 2, `76 and 100 are both holes, got ${JSON.stringify(picture.holes)}`);
    assert.deepEqual(picture.holes.map(hole => hole.minutes), [100, 76], 'worst first');
    assert.deepEqual(picture.holes.map(hole => hole.legKey), ['sB||sB', 'sA||sA'], 'each hole names its leg');
    assert.equal(picture.holeMinutes, 88 + 64, `excess over the interval: ${picture.holeMinutes}`);
    assert.equal(picture.legs[0].legKey, 'sB||sB', 'the per-leg list reads worst first');
    const streamA = picture.legs.find(leg => leg.legKey === 'sA||sA');
    assert.equal(streamA.departures, 5, 'a garage run is not a departure: ' + JSON.stringify(picture.legs));
    assert.equal(streamA.worstGapMin, 76, 'the branch departure at 660 does NOT close the sA->sA hole');
    const branch = picture.legs.find(leg => leg.legKey === 'sA||sC');
    assert.equal(branch.departures, 1, 'the branch is its own leg, not service on the circuit');
    assert.equal(branch.worstGapMin, null, 'one departure opens no gap');
    assert.equal(picture.legCount, 3);
    assert.equal(picture.departures, 8, '8 service departures: the garage run and the cut lap are not service');
    return 'interval 12 (median) · worst 100 on sB->sB 600-700 · 2 holes, 152 min of excess · branch on its own leg, cut lap and garage run ignored';
});

check('a hole longer than a rest between parts is not left as one shift gap rest', () => {
    // The shape the live routes have: one bus, three 216-min loop runs, a 45-min turnaround. Every
    // hole this day can offer is over the 180-min rest cap, so NO hole is taken: the engine does not
    // invent a four-hour pause inside one shift to make the day look legal (owner, 2026-12-05).
    const route = loopRoute();
    const block = makeBlock('B1', 'V1', [
        makeRun('R1', 420, 216), makeRun('R2', 681, 216), makeRun('R3', 942, 216)
    ]);
    const cut = cutRunsForShiftClock([block], normalizeRules(RULES), route);
    assert.equal(cut.runs, 0, 'no run is taken out: ' + JSON.stringify(cut));
    assert.equal(cut.shiftCuts.length, 0, 'and no gap rest is recorded');
    assert.equal(block.runs.length, 3, 'the day keeps its runs');
    // The day is still a job for two drivers, and the report says so: at a relief point it becomes
    // two duties; with none it stays one duty and the overrun is reported, never papered over.
    const split = plan([makeBlock('B1', 'V1', block.runs)]);
    assert.equal(split.duties.length, 2, 'the day holds two shifts: '
        + split.duties.map(duty => duty.runIds.join('+')).join(' | '));
    return '3-run 648-min driving day: no cut, no gap rest, two duties';
});

check('the cut keeps the widest daytime headway it can, so it takes the window another bus covers', () => {
    // OWNER (2026-12-04): the price of a cut is the widest 10:00–16:00 gap the day is LEFT with, not
    // the extra gap the hole opens. Bus B1 runs sA every 30 min from 06:00 to 16:00 — one removal
    // takes its clock from 625 to 590, so the hole is a single window and the choice is visible. B2
    // already calls at sA every 4 min from 13:30 to 14:30, so a hole there leaves the 30-min figure
    // B1 already had; a hole at 11:07 (the geometric middle) or at 10:00 makes it 60. The old rule
    // cut at the middle (making it worse); this one has to cut inside B2's cover.
    const route = {
        stopRefs: [{ id: 'sA' }, { id: 'sB' }],
        stopDwell: { sA: 8, sB: 8 },
        startBoundaries: ['sA'], endBoundaries: ['sA']
    };
    const limits = normalizeRules({ reliefStops: [], restStops: ['sA'] });
    const b1 = [];
    for (let start = 360; start <= 960; start += 30) {
        b1.push({
            id: 'A' + (b1.length + 1), startStopId: 'sA', endStopId: 'sA',
            startMinute: start, endMinute: start + 25,
            driveMinutes: 25, standingMinutes: 0, turnaroundMinutes: 5
        });
    }
    const b2 = [];
    for (let start = 810; start <= 870; start += 4) {
        b2.push({
            id: 'C' + (b2.length + 1), startStopId: 'sA', endStopId: 'sA',
            startMinute: start, endMinute: start + 3,
            driveMinutes: 3, standingMinutes: 0, turnaroundMinutes: 1
        });
    }
    const clockOf = (runs) => runs.reduce((sum, run, i) => {
        let minutes = sum + run.driveMinutes;
        if (i > 0) {
            const gap = run.startMinute - runs[i - 1].endMinute;
            if (gap < 10) minutes += gap;
        }
        return minutes;
    }, 0);
    const block = {
        id: 'B1', busId: 'V1', runs: b1,
        startStopId: 'sA', endStopId: 'sA',
        startMinute: b1[0].startMinute, endMinute: b1[b1.length - 1].endMinute,
        driveMinutes: b1.reduce((sum, run) => sum + run.driveMinutes, 0),
        distanceKm: 0, standingMinutes: 0, turnaroundMinutes: 5
    };
    const other = {
        id: 'B2', busId: 'V2', runs: b2,
        startStopId: 'sA', endStopId: 'sA',
        startMinute: b2[0].startMinute, endMinute: b2[b2.length - 1].endMinute,
        driveMinutes: b2.reduce((sum, run) => sum + run.driveMinutes, 0), distanceKm: 0,
        standingMinutes: 0, turnaroundMinutes: 1
    };
    const before = clockOf(b1);
    assert.ok(before > limits.maxShiftMin, `B1 really is over the clock: ${before} of ${limits.maxShiftMin}`);
    const middle = (block.startMinute + block.endMinute) / 2;
    // The same measure the report prints: widest gap between two departures at sA, 10:00–16:00.
    const widest = (runs) => {
        const times = runs
            .map(run => Math.round(Number(run.startMinute)))
            .filter(at => at >= 600 && at <= 960)
            .sort((a, b) => a - b);
        let best = 0;
        for (let i = 1; i < times.length; i++) best = Math.max(best, times[i] - times[i - 1]);
        return best;
    };
    // The whole route, as the report reads it: B1's calls and B2's.
    const beforeWidest = widest([...b1, ...b2]);
    const twinBlock = JSON.parse(JSON.stringify(block));
    const cut = cutRunsForShiftClock([block, other], limits, route);
    assert.equal(cut.blocks, 1, 'B1 is the block that had to be cut');
    assert.equal(cut.runs, 1, 'one removal is all the clock needs');
    assert.ok(cut.fromMinute >= 810 && cut.fromMinute <= 870,
        `the hole sits where B2 already runs (13:30–14:30): ${cut.fromMinute}`);
    // WHAT THE PRICE BUYS: the widest daytime gap after the cut is the one the day already had.
    const afterWidest = widest([...block.runs, ...other.runs]);
    assert.equal(afterWidest, beforeWidest,
        `the cut leaves the widest daytime headway untouched (${afterWidest} against ${beforeWidest})`);
    assert.ok(cut.fromMinute > middle + 60,
        `and not at the geometric middle (${Math.round(middle)}): it starts at ${cut.fromMinute}`);
    // The same day with NO other bus has no window that keeps the figure: every hole raises the real
    // gap to 60, and the printed 10:00–16:00 figure only sees a hole whose earlier call is inside
    // the window. So the cheapest windows are the ones it cannot see (10:00, where 09:30 is
    // dropped) — never the geometric middle, whose 60-min hole the figure would print.
    const plain = cutRunsForShiftClock([twinBlock], limits, route);
    assert.equal(plain.runs, 1, 'the same block is cut either way');
    assert.ok(plain.fromMinute <= 690,
        `with nobody else on the route the hole sits at the window edge (${plain.fromMinute})`);
    assert.ok(Math.abs(plain.fromMinute - middle) > 30,
        `and not at the geometric middle (${Math.round(middle)})`);
    const shift = clockOf(block.runs);
    assert.ok(shift <= limits.maxShiftMin, `and the shift clock now fits: ${shift} of ${limits.maxShiftMin}`);
    return `${cut.runs} run out at ${cut.fromMinute} (B2 covers 810–870) · widest daytime ${beforeWidest} → ${afterWidest} · alone it opens ${plain.fromMinute} · shift ${before} → ${shift}`;
});

check('a meal still owed names the stand that could become one, and what growing it costs', () => {
    // Eight 20-min loop runs 40 min apart: a 300-min day, so one lunch is owed, and every stand is
    // 20 min — too short for the 30-min minimum. Nothing is cut and no run moves; the duty NAMES the
    // stand that could be grown, because moving a departure is the planner's decision, not the engine's.
    const runs = [];
    for (let i = 0; i < 11; i++) {
        const start = 360 + i * 45;
        runs.push({
            id: 'R' + (i + 1), startStopId: 'sA', endStopId: 'sA',
            startMinute: start, endMinute: start + 25,
            driveMinutes: 25, standingMinutes: 0, turnaroundMinutes: 8
        });
    }
    // One driver's day, so the meal obligation belongs to ONE duty: with the rest-aware planner on a
    // 500-min day would be split between drivers at sA and no single duty would owe the meal.
    const built = buildDuties([makeBlock('B1', 'V1', runs)],
        { restStops: ['sA'], reliefStops: [], shiftToleranceMin: 0 },
        { serviceMode: 'headway', optimizeRest: false });
    const duty = built.duties[0];
    assert.equal(duty.lunchRequired, 1, `a ${duty.workedSpanMin}-min working day owes one lunch`);
    assert.equal(duty.lunchOwed, true, 'and none of its 20-min stands can pay it');
    assert.ok(duty.mealProposal, 'so the duty names one: ' + JSON.stringify(duty.mealProposal));
    assert.equal(duty.mealProposal.fromMinutes, 20, 'the stand it uses is the longest it has');
    assert.equal(duty.mealProposal.toMinutes, 30, 'grown to the lunch minimum, not past it');
    assert.equal(duty.mealProposal.movesLaterRunsMin, 10, 'and the cost is the 10 min the later runs move');
    assert.equal(duty.lunches.length, 0, 'the proposal is NOT applied: the day still owes the meal');
    assert.ok(built.verdict.notes.some(note => /still owed/.test(note)),
        'the note says it: ' + built.verdict.notes.join(' | '));
    return '20-min stand → grown to 30 min, later runs move 10 · the meal is still owed until the planner saves it';
});

check('the rule table is the engine own numbers, one row per applied setting', () => {
    const table = dutyRuleTable();
    const applied = ['maxShiftMin', 'allow12hUrban', 'maxContinuousDrivingMin', 'shiftToleranceMin',
        'specialBreakMin', 'maxDailyDrivingMin', 'maxRestBetweenPartsMin', 'lunchThresholdMin',
        'lunchMinMin', 'lunchMaxMin', 'secondLunchAfterMin', 'relief', 'rest'];
    assert.deepEqual(table.rows.map(row => row.key), applied, 'no applied setting is missing, none is extra');
    for (const row of table.rows) {
        if (row.unit === 'rule') {
            assert.equal(row.value, null, `${row.key} is a rule, so it prints no number`);
            assert.ok(typeof row.text === 'string' && row.text.length > 0, `${row.key} prints its text`);
            assert.equal(row.default, null, `${row.key} has no numeric default either`);
        } else {
            assert.equal(row.value, table.rules[row.key], `${row.key} prints the applied value`);
            assert.equal(row.default, DEFAULT_DUTY_RULES[row.key], `${row.key} prints the default`);
        }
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
    assert.equal('maxBlockMin' in stored, false, 'the block cap is retired, not defaulted');
    assert.equal('blockStops' in stored, false, 'and so is its second stop selector');
    assert.equal('reliefStandMin' in stored, false, 'and the 10-min relief stand');
    assert.equal(stored.maxShiftMin, 600);
    return 'old pair dropped, retired trio absent, shift rules defaulted';
});

check('the defaults are the owner figures, and the retired keys are gone', () => {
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
    assert.equal(DEFAULT_DUTY_RULES.maxGapMin, null);
    assert.deepEqual(DEFAULT_DUTY_RULES.reliefStops, []);
    assert.equal('maxBlockMin' in DEFAULT_DUTY_RULES, false, 'no block cap in the defaults');
    assert.equal('blockStops' in DEFAULT_DUTY_RULES, false, 'no second stop selector either');
    assert.equal('reliefStandMin' in DEFAULT_DUTY_RULES, false, 'a change costs no minutes');
});

check('a payload carrying the three retired keys loses them and keeps the shift rules', () => {
    // A schema-20 workspace saved maxBlockMin / blockStops / reliefStandMin. Loading it must keep
    // every shift rule it had and drop the three keys, because the engine no longer reads them.
    const v20 = {
        maxShiftMin: 660, maxContinuousDrivingMin: 250, maxDailyDrivingMin: 500,
        specialBreakMin: 40, lunchThresholdMin: 300, lunchMinMin: 40, lunchMaxMin: 90,
        maxRestBetweenPartsMin: 150, secondLunchAfterMin: 500, allow12hUrban: true,
        maxBlockMin: 180, blockStops: ['sB'], reliefStandMin: 15, reliefStops: ['sA']
    };
    const loaded = normalizeRules(v20);
    assert.equal(loaded.maxShiftMin, 660, 'the shift rules survive the load');
    assert.equal(loaded.specialBreakMin, 40);
    assert.equal(loaded.lunchMinMin, 40);
    assert.equal(loaded.allow12hUrban, true);
    assert.deepEqual(loaded.reliefStops, ['sA']);
    assert.equal('maxBlockMin' in loaded, false, 'the block cap is dropped');
    assert.equal('blockStops' in loaded, false, 'its selector is dropped');
    assert.equal('reliefStandMin' in loaded, false, 'the relief stand is dropped');
    return 'v20 shift rules kept, three retired keys gone';
});

check('a boundary that is not an end stop is never used for lunch', () => {
    const route = { stopRefs: [{ id: 'sA', isEndStop: true }, { id: 'sB' }, { id: 'sC', isEndStop: true }] };
    const blocks = [makeBlock('B1', 'V1', [timedRun('R1', 360, [150, 150], [90])])];
    const report = buildDuties(blocks, RULES, { route });
    const duty = report.duties[0];
    assert.equal(duty.lunchRequired, 1, 'the 390-min shift owes a lunch');
    assert.equal(duty.lunches.length, 0, 'but the only 90-min stand is at B, which is not an end stop');
    assert.equal(duty.lunchOwed, true, 'so the lunch is still owed and the report says so');
    return 'B has no end-stop mark -> the 90-min stand cannot be the lunch';
});

check('the 60-min legal exception is YELLOW up to the base+60 ceiling, RED beyond it', () => {
    const route = { stopRefs: [{ id: 'sA', isEndStop: true }, { id: 'sB', isEndStop: true }, { id: 'sC', isEndStop: true }] };
    const rules = { ...RULES, shiftToleranceMin: 60 };
    const inside = buildDuties([makeBlock('B1', 'V1', [timedRun('R1', 360, [330, 50], [60])])], rules, { route });
    assert.equal(inside.duties[0].longestContinuousMin, 330, '330 is the base 270 plus the 60 tolerance');
    assert.equal(inside.violations.filter(v => /continuous|no 45-min stand/.test(v.reason)).length, 0,
        '330 must not be a continuous-driving violation');
    assert.equal(inside.exceptions.filter(e => /continuous|no 45-min stand/.test(e.reason)).length, 1,
        '330 uses the full 60-min legal exception, so it is YELLOW');

    const over = buildDuties([makeBlock('B2', 'V2', [timedRun('R2', 360, [331, 50], [60])])], rules, { route });
    const reasons = over.violations.map(v => v.reason).join(' | ');
    assert.match(reasons, /331 min with no 45-min stand.*over the 270-min limit plus the 60-min legal-exception tolerance/,
        '331 is past 270+60 and must be RED: ' + reasons);
    return '330 yellow (full exception) · 331 red, and the reason names both the limit and the tolerance';
});

check('a final run over 270+60 is cut at the last compliant boundary and flagged YELLOW', () => {
    return withFixture({ 'sA||sB': 200, 'sB||sC': 200 }, () => {
        const route = { ...oneWayRoute(), startBoundaries: ['sA'], endBoundaries: ['sB', 'sC'] };
        const service = { mode: 'headway', headwayMin: 1000, span: [420, 820] };
        const report = dutyReport(route, service, { ...RULES, shiftToleranceMin: 60 });
        assert.equal(report.runs.length, 1, 'one generated run');
        assert.equal(report.engineCuts.length, 1, 'the engine had to cut the final run');
        assert.equal(report.engineCuts[0].stopId, 'sB', 'the last compliant boundary is B');
        assert.equal(report.runs[0].endStopId, 'sB', 'the run now ends at that boundary');
        assert.equal(report.runs[0].endMinute, 620, 'and at that boundary minute');
        assert.equal(report.ok, true, 'the cut made the plan legal, so it is not red');
        assert.equal(report.legalException, true, 'it is a legal exception, flagged yellow');
        assert.match(report.exceptions[0].reason, /cut the final run at the Terminus B boundary/);
        assert.equal(report.duties[0].legalException, true, 'the duty is marked as using the exception');
        return '400-min run cut at B (200 min) · legal, yellow, named';
    });
});

check('a one-directional run is a standalone block, and each is its own shift', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(oneWayRoute(), ONE_WAY_SERVICE, { ...RULES, reliefStops: [] });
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

check('assignBlocks alone chains a whole day into one block, whatever its length', () => {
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
        const blocks = assignBlocks(runs, { maxBlockMin: 180, blockStops: [] });
        assert.equal(blocks.length, 1, 'the bus keeps its own day: no cap splits it');
        assert.equal(blocks[0].runs.length, 4);
        assert.ok(blocks[0].endMinute - blocks[0].startMinute > 180,
            'and the day is longer than the retired cap');
        return `${blocks.length} block carrying all 4 runs`;
    });
});

// A PRECISE day given a fleet (owner, 2026-12-11): the typed departures are DEALT across that many
// buses instead of chained into as many as the day happens to need. Same fleet, whole trips, no
// re-timing and no spare bus.
check('a typed day given a fleet is spread across exactly that many buses', () => {
    return withFixture(TIMES, () => {
        const runs = [];
        for (let i = 0; i < 12; i++) {
            const start = 360 + i * 30;
            runs.push({
                id: `R${i}`, tripIndex: i, startStopId: 'sA', endStopId: 'sA',
                startMinute: start, endMinute: start + 20, turnaroundMinutes: 5,
                driveMinutes: 20, standingMinutes: 0
            });
        }
        const three = assignBlocks(runs, {}, { exactFleet: 3, serviceMode: 'timetable' });
        assert.equal(three.length, 3, `three buses must be worked, got ${three.length}`);
        assert.deepEqual(three.map(block => block.runs.length), [4, 4, 4],
            `the twelve departures must spread evenly: ${three.map(block => block.runs.length)}`);
        assert.equal(new Set(three.map(block => block.busId)).size, 3, 'one bus per block');
        assert.equal(three.unservedTrips.length, 0, 'every typed departure is driven');
        const times = three.flatMap(block => block.runs.map(run => run.startMinute)).sort((a, b) => a - b);
        assert.deepEqual(times, runs.map(run => run.startMinute), 'no departure is re-timed');
        const two = assignBlocks(runs, {}, { exactFleet: 2, serviceMode: 'timetable' });
        assert.deepEqual(two.map(block => block.runs.length), [6, 6],
            `two buses must take six each: ${two.map(block => block.runs.length)}`);
        return '3 buses → 4+4+4 · 2 buses → 6+6, every time kept';
    });
});

check('a typed day whose fleet is too small names the departures it cannot drive', () => {
    return withFixture(TIMES, () => {
        const runs = [];
        for (let i = 0; i < 6; i++) {
            const start = 360 + i * 5;
            runs.push({
                id: `R${i}`, tripIndex: i, startStopId: 'sA', endStopId: 'sA',
                startMinute: start, endMinute: start + 20, turnaroundMinutes: 0,
                driveMinutes: 20, standingMinutes: 0
            });
        }
        const blocks = assignBlocks(runs, {}, { exactFleet: 1, serviceMode: 'timetable' });
        assert.equal(blocks.length, 1, 'one bus is the fleet');
        const driven = blocks[0].runs.length;
        assert.equal(blocks.unservedTrips.length, 4, `four departures cannot fit, got ${blocks.unservedTrips.length}`);
        assert.equal(driven + blocks.unservedTrips.length, 6, 'no departure is lost: each is driven or named');
        const minutes = blocks.unservedTrips.map(trip => trip[0].startMinute).join(',');
        assert.equal(minutes, '365,370,375,385', `the named minutes must be the ones that do not fit: ${minutes}`);
        return `1 bus drives ${driven}, names ${blocks.unservedTrips.length}`;
    });
});

check('the shift plan honours a precise day’s own fleet', () => {
    return withFixture(TIMES, () => {
        const departures = [];
        for (let i = 0; i < 8; i++) departures.push(6 * 60 + i * 30);
        const span = [6 * 60, 22 * 60];
        const report = dutyReport(loopRoute(), { mode: 'timetable', departures, span, fleetSize: 3 }, RULES);
        assert.equal(report.vehicles, 3, `three buses must be worked, got ${report.vehicles}`);
        assert.equal(report.blocks.length, 3, `three blocks, got ${report.blocks.length}`);
        assert.equal(report.unservedDepartures.length, 0, 'every typed departure is still driven');
        const derived = dutyReport(loopRoute(), { mode: 'timetable', departures, span }, RULES);
        assert.equal(derived.blocks.length, derived.vehicles, 'the derived count is the blocks the day needs');
        assert.equal(derived.unservedDepartures.length, 0, 'a derived fleet never leaves a departure unserved');
        return `fleet 3 → 3 buses · blank → ${derived.vehicles} derived`;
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

// The live workspace: the planner at scale, not in a five-stop fixture.
//
// Everything above runs on fabricated routes. The defect class that kept recurring through 2.5.0 (a
// run counted in two blocks, a duty driving two buses, a one-run duty, an owed lunch, ids with holes)
// is only visible on a real day, and a five-stop fixture cannot show it. This block runs the engine
// over the whole baseline workspace when that export is present.
//
// The export is user data and is gitignored, so a checkout without it SKIPS rather than fails: a
// green suite must never depend on a file the repository does not carry.
const BASELINE_EXPORT = new URL('../../workspace_Baseline_model_2026-11-24.json', import.meta.url);

let baselineCache = null;
function baselineAtScale() {
    if (!existsSync(BASELINE_EXPORT)) return null;
    if (baselineCache) return baselineCache;
    applyHydratedWorkspace(JSON.parse(readFileSync(BASELINE_EXPORT, 'utf8')));
    // The operator with the most scheduled routes, so no Cyrillic name is hard-coded here.
    let operatorName = null;
    let most = -1;
    for (const [name, operator] of Object.entries(state.operators || {})) {
        const count = Object.values(operator.routes || {}).filter(route => route && route.service).length;
        if (count > most) { most = count; operatorName = name; }
    }
    const reports = [];
    const started = performance.now();
    for (const [routeKey, route] of Object.entries(state.operators[operatorName].routes)) {
        if (!route || !route.service) continue;
        const spec = route.service.base || route.service;
        reports.push({
            routeKey: String(routeKey),
            // True when the route carries no vehicle count, so the engine plans the default ONE bus.
            defaultedFleet: !(Number(spec && spec.fleetSize) >= 1),
            report: dutyReport(route, route.service, DEFAULT_DUTY_RULES, {
                routeKey: `${operatorName}||${routeKey}`,
                dayTypeId: state.activeDayTypeId
            })
        });
    }
    baselineCache = { operatorName, reports, elapsedMs: performance.now() - started };
    return baselineCache;
}

check('at scale every run is in exactly one block, and one block is one bus', () => {
    const scale = baselineAtScale();
    if (!scale) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    const problems = [];
    let runs = 0;
    let blocks = 0;
    let duties = 0;
    for (const { routeKey, report } of scale.reports) {
        runs += report.runs.length;
        blocks += report.blocks.length;
        duties += report.duties.length;
        const placed = new Map();
        for (const block of report.blocks) {
            if (!block.runs.length) problems.push(`route ${routeKey}: ${block.id} carries no runs`);
            for (const run of block.runs) placed.set(run.id, (placed.get(run.id) || 0) + 1);
        }
        for (const [runId, count] of placed) {
            if (count !== 1) problems.push(`route ${routeKey}: run ${runId} sits in ${count} blocks`);
        }
        // A block is a VEHICLE's day; a duty is a DRIVER's. With driver changes disabled again, one
        // block is one duty unless a relief stop is nominated, so the count may match.
        for (const duty of report.duties) {
            if ((duty.blockIds || []).length !== 1) {
                problems.push(`route ${routeKey}: ${duty.id} drives ${duty.blockIds.length} buses`);
            }
            const block = report.blocks.find(entry => entry.id === duty.block);
            if (!block) problems.push(`route ${routeKey}: ${duty.id} names block ${duty.block}, which does not exist`);
            if ((duty.lunchRequired || 0) > (duty.lunches || []).length) {
                problems.push(`route ${routeKey}: ${duty.id} owes a lunch`);
            }
        }
        }
    assert.deepEqual(problems, [], problems.join(' | '));
    // Every generated route is planned around a FLEET now, so a legacy route with no vehicle count
    // contributes only the work ONE bus can drive; the rest is named by the next check instead of
    // being invented as extra buses.
    assert.ok(runs > 90, `the workspace should carry a whole day's worth of one-bus work, got ${runs} runs`);
    return `${scale.reports.length} routes: ${runs} runs -> ${blocks} blocks -> ${duties} duties, one bus and one driver each`;
});

check('a route with no fleet number names the departures one bus cannot drive', () => {
    const scale = baselineAtScale();
    if (!scale) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    // Every route that was entered before the fleet was an input carries no vehicle count. Those are
    // planned around the owner's default of ONE bus, and the departures that bus cannot drive are the
    // binding constraint — never a reason to invent a second bus.
    const defaulted = scale.reports.filter(entry => entry.defaultedFleet);
    assert.ok(defaulted.length >= 6, `most of this workspace has no fleet number, got ${defaulted.length} of ${scale.reports.length}`);
    for (const { routeKey, report } of defaulted) {
        assert.ok(report.unservedDepartures.length > 0,
            `route ${routeKey} must name the departures its default bus cannot drive`);
        assert.equal(report.feasibility.binding.kind, 'fleet',
            `route ${routeKey} binds ${report.feasibility.binding.kind}, not the fleet`);
        assert.ok(Number(report.feasibility.binding.worst) > 1, 'the escape names a real fleet, not one bus');
        assert.match(String(report.feasibility.binding.detail), /departures? of the timetable/,
            `route ${routeKey}: ${report.feasibility.binding.detail}`);
    }
    // A route that DOES carry a fleet is planned around it, so every trip has a bus; whether the
    // resulting shifts are legal is the driver rules' answer, not a fleet shortfall.
    for (const { routeKey, report } of scale.reports.filter(entry => !entry.defaultedFleet)) {
        assert.equal(report.unservedDepartures.length, 0,
            `route ${routeKey} has a fleet, so no departure may be left without a bus`);
    }
    const seventyFour = defaulted.find(entry => entry.routeKey === '74').report;
    assert.equal(seventyFour.unservedDepartures.length, 46,
        `route 74 should name its 46 uncovered departures, got ${seventyFour.unservedDepartures.length}`);
    assert.equal(seventyFour.feasibility.binding.worst, 15,
        `route 74 needs 15 buses, the verdict says ${seventyFour.feasibility.binding.worst}`);
    assert.ok(scale.elapsedMs < 4000,
        `the whole network planned in ${Math.round(scale.elapsedMs)} ms, over the 4000 ms budget`);
    return `route 74: 46 departures have no bus at the default one, 15 would drive them; ${Math.round(scale.elapsedMs)} ms for the network`;
});

// ── THE MEAL GOES WHERE THE FLEET HAS COVER, PINNED ON ROUTE 39 (owner, 2026-12-08) ───────────
//
// The lunch used to be pinned to the exact middle of each block, so every bus of a wave ate at the
// same clock minute and the stop that lost its beat carried a 100-min hole (23 lunches in two
// windows: 101 min at stop_15 17:14-18:55). The meal now takes the boundary inside the middle third
// that leaves the day evenest, priced by the widest gap and the hole-minutes the day is LEFT with,
// with the departures other buses make there as a tie-break. These four checks pin the four things
// the owner asked to lock down, on the real 23-bus day.
const ROUTE39_SPEC = Object.freeze({ mode: 'basic', fleetSize: 23, span: [360, 1385], spanEndOpen: false, peakBands: [] });

let route39Cache = null;
function route39Day() {
    const scale = baselineAtScale();
    if (!scale) return null;
    if (route39Cache) return route39Cache;
    const route = state.operators[scale.operatorName].routes['39'];
    assert.ok(route, 'the baseline workspace must carry route 39');
    route39Cache = {
        route,
        operatorName: scale.operatorName,
        report: dutyReport(route, ROUTE39_SPEC, DEFAULT_DUTY_RULES, {
            routeKey: `${scale.operatorName}||39`, dayTypeId: state.activeDayTypeId
        })
    };
    return route39Cache;
}

check("a wave's meals never come due at one stop inside half an interval", () => {
    const day = route39Day();
    if (!day) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    const report = day.report;
    const meals = [];
    for (const duty of report.duties) {
        for (const lunch of duty.lunches || []) {
            // A meal comes due when the crew sits down (the stand starts): lunch.atMinute is the
            // stand's END, the departure after it. In the waves' overlap departures legitimately
            // run at half the single-wave interval, so two post-meal departures one overlap slot
            // apart (7 min at a 14-min beat) are consecutive slots, not a clump. The clump that
            // starved stop_15 in the midpoint era was crews coming due at the same minute.
            const stood = Number(lunch.stoodMin ?? lunch.minutes) || 0;
            meals.push({ at: Math.round(lunch.atMinute) - Math.round(stood), stop: String(lunch.afterStopId || lunch.stopId || '') });
        }
    }
    assert.ok(meals.length >= 20, `the day owes a meal per duty, got ${meals.length}`);
    meals.sort((a, b) => a.at - b.at);
    const interval = Number(report.headway.intervalMin) || 0;
    const threshold = Math.max(1, interval / 2);
    const clashes = [];
    let closest = Infinity;
    for (let i = 1; i < meals.length; i++) {
        if (meals[i].stop !== meals[i - 1].stop) continue;
        const gap = meals[i].at - meals[i - 1].at;
        if (gap < closest) closest = gap;
        if (gap < threshold - 1e-9) clashes.push(`${meals[i - 1].at}->${meals[i].at} at ${meals[i].stop}`);
    }
    assert.deepEqual(clashes, [], `two crews must not come due for a meal at one stop inside half an interval: ${clashes.join(', ')}`);
    return `${meals.length} meals · closest pair at one stop ${closest} min apart · half an interval is ${threshold} min`;
});

check('buying the meal where the fleet has cover keeps the 89/104-min holes off the day', () => {
    const day = route39Day();
    if (!day) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    const picture = day.report.headway;
    assert.ok(picture.worst && picture.worst.minutes > 0, 'the day has a widest gap');
    assert.ok(picture.worst.minutes < 89,
        `the widest gap must stay under the 89-min hole this fixture used to carry, got ${picture.worst.minutes}`);
    assert.ok((picture.holes || []).every(hole => hole.minutes < 104),
        'and no 104-min hole may come back: ' + JSON.stringify(picture.holes));
    // PINNED: the day the cost rule now buys (was worst 101 at stop_15 17:14-18:55, 9 holes, 368 min).
    assert.ok(picture.worst.minutes <= 65,
        `pinned at 64 min, got ${picture.worst.minutes} at ${picture.worst.stopId}`);
    assert.ok(picture.holeMinutes <= 285, `pinned at 271 min of excess, got ${Math.round(picture.holeMinutes)}`);
    return `worst ${picture.worst.minutes} min at ${picture.worst.stopId} · ${picture.holeCount} holes · `
        + `${Math.round(picture.holeMinutes)} min of excess (the midpoint rule left 101 / 9 / 368)`;
});

check('a meal moves a departure, it never adds, removes or cuts one', () => {
    const day = route39Day();
    if (!day) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    const report = day.report;
    const counts = new Map();
    for (const run of report.runs) {
        if (run.garage) continue;
        const stopId = String(run.startStopId || '');
        counts.set(stopId, (counts.get(stopId) || 0) + 1);
    }
    // A meal is a longer STAND, never a lost trip: the run after it leaves later, and no run is cut or
    // dropped to pay for it. The plan's own interval is meal-aware now (owner, 2026-12-09), so these
    // two figures are the day the widened beat gives its 23 buses (146 runs: the closing wave's
    // last outbound prefix leg has no return); what must stay true is that the meal bought none
    // of them and cost none of them, which `mealCuts` and the two termini check below.
    assert.equal(report.mealCuts, 0, 'no run may be cut at a rest stop to buy a meal');
    assert.ok(report.autoBreaksPlaced > 0, 'and the day does owe and place meals');
    assert.equal(counts.get('stop_15'), 75, `stop_15 holds its 75 departures, got ${counts.get('stop_15')}`);
    assert.equal(counts.get('stop_47'), 71, `stop_47 holds its 71 departures, got ${counts.get('stop_47')}`);
    assert.equal(counts.size, 2, 'the day serves the two termini and no invented stop: ' + JSON.stringify([...counts.keys()]));
    return 'stop_15 75 · stop_47 71 · 146 departures, none bought by a meal and no run cut';
});

check('every duty is still green and every block still leaves from the starting boundary', () => {
    const day = route39Day();
    if (!day) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    const report = day.report;
    assert.deepEqual(report.violations, [], 'the meal plan may not cost a duty its legality: '
        + JSON.stringify(report.violations));
    const cap = Number(DEFAULT_DUTY_RULES.maxShiftMin) + (Number(DEFAULT_DUTY_RULES.shiftToleranceMin) || 0);
    const longest = report.duties.reduce((most, duty) => Math.max(most, Number(duty.workedSpanMin) || 0), 0);
    assert.ok(longest <= cap, `every duty fits the shift clock, longest ${longest} against ${cap}`);
    const start = String((day.route.startBoundaries || [])[0] || '');
    const starts = new Set(report.blocks.map(block => String(block.runs[0].startStopId)));
    assert.deepEqual([...starts], [start], `every block leaves from the S boundary ${start}: ${[...starts].join(', ')}`);
    const garage = report.runs.filter(run => run.garage).length;
    assert.equal(Number(report.deadheadKm) >= 0, true, 'the deadhead is reported, never hidden');
    return `${report.duties.length} duties, longest ${longest} min of a ${cap} clock · every block leaves ${start} · `
        + `${garage} garage runs, ${Math.round(Number(report.deadheadKm) || 0)} km of deadhead`;
});

check('the panel path (shiftCuts) plans the same Route 39 day as the plain report', () => {
    const day = route39Day();
    if (!day) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    // The Shifts and route-service panes both pass shiftCuts:true; the checks above pass nothing.
    // The paths must not disagree about the day when no cut is taken: the cut path applies the
    // boundaries and service-end trim BEFORE the meal passes, and that order used to slice the
    // evening wave's finishing legs at the final boundaries pass (142 runs here, 146 in the
    // plain report, 144 in the app on the owner's workspace).
    const cuts = dutyReport(day.route, ROUTE39_SPEC, DEFAULT_DUTY_RULES, {
        routeKey: `${day.operatorName}||39`, dayTypeId: state.activeDayTypeId, shiftCuts: true
    });
    assert.equal(cuts.shiftCuts, 0, 'no shift cut is taken on this day, so nothing may be removed for one');
    assert.equal(cuts.runs.length, day.report.runs.length,
        `the panel path keeps every run the plain report keeps: ${cuts.runs.length} vs ${day.report.runs.length}`);
    assert.equal(cuts.runs.length, 146, `the day runs 146 legs in the panel too, got ${cuts.runs.length}`);
    return `${cuts.runs.length} runs via shiftCuts:true · identical to the plain report`;
});

// ── THE DEAL ITSELF (2026-12-09 rewrite): soft delay rescues, the rest is named ──────────────

check('a soft delay of at most 15 min rescues a trip without mutating the timetable it was dealt', () => {
    const leg = (id, start) => ({
        id, startStopId: 'sA', endStopId: 'sA', startMinute: start, endMinute: start + 70,
        driveMinutes: 70, standingMinutes: 0, turnaroundMinutes: 0, tripIndex: 0
    });
    const trips = [[leg('R1', 360)], [leg('R2', 425)]];
    const dealt = dealTripsToFleet(trips, 1, normalizeRules({}), {});
    assert.equal(dealt.unserved.length, 0, 'the 5-min-late bus takes the trip at its free minute');
    assert.equal(dealt.blocks[0].length, 2, 'both trips on the one bus');
    assert.equal(dealt.blocks[0][1].startMinute, 430, 'the second trip leaves when the bus is free');
    assert.equal(trips[1][0].startMinute, 425, 'the dealt trip itself is never rewritten');
    assert.deepEqual(dealt.meals, [], 'the uniform return carries meals on every path');
    return '425 -> served at 430 · original trips untouched';
});

check('a trip no bus can legally reach is named unserved, never overlapped onto a busy bus', () => {
    const leg = (id, start) => ({
        id, startStopId: 'sA', endStopId: 'sA', startMinute: start, endMinute: start + 70,
        driveMinutes: 70, standingMinutes: 0, turnaroundMinutes: 0, tripIndex: 0
    });
    const trips = [[leg('R1', 360)], [leg('R2', 414)]];
    const dealt = dealTripsToFleet(trips, 1, normalizeRules({}), {});
    assert.equal(dealt.unserved.length, 1, 'a 16-min wait is over the soft-delay cap: named, not driven late');
    assert.equal(dealt.unserved[0][0].id, 'R2', 'the ORIGINAL trip is named, undelayed');
    assert.equal(dealt.blocks[0].length, 1, 'the busy bus is never given overlapping work');
    assert.equal(dealt.minimumFleet, 2, 'the escape names the fleet that would drive the day');
    return 'R2 unserved · minimumFleet 2 · no overlap';
});

check('a meal overlapped by more than 15 min of peak is not booked in the deal', () => {
    const leg = (id, start) => ({
        id, startStopId: 'sA', endStopId: 'sA', startMinute: start, endMinute: start + 70,
        driveMinutes: 70, standingMinutes: 0, turnaroundMinutes: 10, tripIndex: 0
    });
    // Trips every 80 min from 06:00; the trip ending 16:30 is deep inside the evening peak
    // (960-1140) with the lunch clock long due. Booking the 45-min meal there would take the
    // bus off the road through the peak; deferring it keeps the 17:40 departure on time.
    const starts = [360, 440, 520, 600, 680, 760, 840, 920, 1000, 1080];
    const trips = starts.map((s, i) => [leg('R' + (i + 1), s)]);
    const dealt = dealTripsToFleet(trips, 1, normalizeRules({}), {});
    assert.equal(dealt.unserved.length, 0, 'every trip has its bus');
    const runs = dealt.blocks[0];
    assert.equal(runs.length, starts.length, 'no trip dropped for a meal');
    const stands = runs.slice(1).map((run, i) => Math.round(run.startMinute - runs[i].endMinute));
    assert.ok(stands.every(stand => stand < 45), 'no meal-length stand was booked in the peak: ' + stands.join(','));
    assert.equal(runs[8].startMinute, 1000, 'the departure after the peak trip leaves on the grid minute');
    return 'stands ' + stands.join('/') + ' · no peak meal booked';
});

check('a 17-hour day at 23 buses deals every departure inside its wave window, meals off the peak', () => {
    // The brief's shape: 06:00-23:00 (1020 min), 23 buses, a ~130-min cycle. The day is longer
    // than one shift, so the fleet runs in staggered waves and nobody works outside theirs.
    const rules = {
        reliefStops: [], shiftToleranceMin: 0, allow12hUrban: true,
        maxShiftMin: 720, maxDailyDrivingMin: 660, maxContinuousDrivingMin: 270,
        lunchThresholdMin: 240, lunchMinMin: 30, secondLunchAfterMin: 480
    };
    const service = { mode: 'basic', fleetSize: 23, span: [360, 1380], spanEndOpen: false, peakBands: [] };
    const plan = basicPlan(service, { cycleMinutes: 135, rules });
    assert.ok(plan.shifts.length >= 2, `a 17-hour day needs waves, got ${JSON.stringify(plan.shifts)}`);
    const trips = plan.departures.map((d, i) => [
        {
            id: `T${i}a`, tripIndex: i, startStopId: 'sA', endStopId: 'sX',
            startMinute: d, endMinute: d + 65, driveMinutes: 65, standingMinutes: 0, turnaroundMinutes: 10
        },
        {
            id: `T${i}b`, tripIndex: i, startStopId: 'sX', endStopId: 'sA',
            startMinute: d + 70, endMinute: d + 135, driveMinutes: 65, standingMinutes: 0, turnaroundMinutes: 10
        }
    ]);
    const snapshot = JSON.stringify(trips);
    const dealt = dealTripsToFleet(trips, 23, normalizeRules(rules), {
        loopTrips: true, fleetWindows: plan.shifts, fleetBusesPerWave: plan.busesPerWave,
        cycleMinutes: 135, firstLegMinutes: 65, peakWindows: [[420, 540], [960, 1140]]
    });
    assert.equal(JSON.stringify(trips), snapshot, 'the dealt trips are never mutated');
    assert.equal(dealt.blocks.length, 23, 'one hand per bus');
    assert.equal(dealt.unserved.length, 0,
        'every departure has a bus: ' + dealt.unserved.map(t => t[0].startMinute).join(','));
    assert.equal(dealt.minimumFleet, 23, 'the fleet that was asked for is the fleet that drives it');
    const peakOverlapOf = (start) => [[420, 540], [960, 1140]].reduce((sum, [a, b]) =>
        sum + Math.max(0, Math.min(start + 45, b) - Math.max(start, a)), 0);
    dealt.blocks.forEach((runs, i) => {
        const window = dealt.windows[i];
        assert.ok(window, `hand ${i} has a wave window`);
        let freeAt = -Infinity;
        for (const run of runs) {
            assert.ok(run.startMinute >= window.start - 1e-9 && run.endMinute <= window.end + 1e-9,
                `hand ${i} works ${run.startMinute}-${run.endMinute} outside its window ${window.start}-${window.end}`);
            assert.ok(run.startMinute >= freeAt - 1e-9, `hand ${i} is overlapped at ${run.startMinute}`);
            freeAt = run.endMinute;
        }
        for (const meal of dealt.meals[i] || []) {
            assert.ok(peakOverlapOf(meal.minute) <= 15,
                `hand ${i} booked a meal at ${meal.minute} overlapped by peak`);
        }
    });
    const worked = dealt.blocks.filter(runs => runs.length).length;
    return `${plan.departures.length} departures · ${plan.shifts.length} waves · ${worked}/23 buses worked · 0 unserved`;
});

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
