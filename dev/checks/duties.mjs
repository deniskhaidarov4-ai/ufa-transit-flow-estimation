// duties.mjs — the duty/block rules after pit stop 5 (R15-R17), run without a browser.
//
//     node --import ./dev/register.mjs dev/checks/duties.mjs
//
// The fixtures are FABRICATED and live only here: two termini, a closed loop and a one-way list,
// with link times typed into `state.segmentTimes` for the duration of one check and then put back.
// Nothing is written to a workspace, a fixture file or a fixture row.
//
// The rules under test are the owner's (2026-02-20), not the old driving/spread pair:
//   * a BLOCK is one driver's stint and never exceeds `maxBlockMin` (180);
//   * a DUTY may hold a second block when the idle gap is within `maxGapMin` and the second block
//     starts at a designated RELIEF stop;
//   * `maxDutyMin` bounds the SUM of blocks in a duty;
//   * block boundary stops and relief stops are two lists, and they are not interchangeable;
//   * an old payload that still says maxDrivingMin/maxSpreadMin is NOT reinterpreted.

import '../env.mjs';                 // browser globals first: state.js assigns window.state
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';

registerHooks(await import('../cdnstub.mjs'));

const { state } = await import('../../state.js');
const { assignBlocks, dutyReport, normalizeRules, DEFAULT_DUTY_RULES } = await import('../../duties.js');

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

const RULES = Object.freeze({
    maxBlockMin: 180, maxDutyMin: 600, breakMin: 30, breakAfterMin: 240,
    reliefStops: ['sA'], blockStops: []
});

const runIdsOf = duty => duty.runIds;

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
        assert.deepEqual(inDuties.slice().sort(), runIds, 'the duties must partition the runs too',);
        assert.equal(new Set(inDuties).size, inDuties.length, 'a run may not sit in two duties');
        return `${report.blocks.length} blocks, ${report.duties.length} duties`;
    });
});

check('no block exceeds the block limit, and the same bus works the next block', () => {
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

check('vehicles counts buses, not stints', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        const buses = new Set(report.blocks.map(block => block.busId)).size;
        assert.equal(report.vehicles, buses, 'vehicles must be distinct buses');
        assert.notEqual(report.vehicles, report.blocks.length, 'one bus works several blocks here');
        return `${report.vehicles} buses / ${report.blocks.length} blocks`;
    });
});

check('a split shift joins two blocks when the gap rule allows and the relief stop is there', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, maxGapMin: 60 });
        const split = report.duties.filter(duty => duty.split);
        assert.ok(split.length > 0, 'a 35-min gap inside a 60-min rule is a split shift');
        const duty = split[0];
        assert.equal(duty.blockIds.length, 2, 'a split duty holds two blocks');
        assert.ok(duty.gapMin > 0 && duty.gapMin <= 60, `the gap is ${duty.gapMin}`);
        assert.equal(duty.handover.stopId, 'sA', 'the driver joins the second bus at the relief stop');
        assert.equal(duty.dutyMinutes, duty.spans.reduce((sum, s) => sum + (s.end - s.start), 0),
            'the duty figure is the sum of its blocks');
        return `${split.length} split duties, first has a ${duty.gapMin}-min gap`;
    });
});

check('no split without a typed gap rule', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(report.duties.filter(duty => duty.split).length, 0,
            'unset maxGapMin means no split has been declared');
        assert.equal(report.duties.every(duty => duty.blockIds.length === 1), true);
        return 'every duty is one block';
    });
});

check('a gap over the limit is refused with the minutes named', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, maxGapMin: 5 });
        assert.equal(report.duties.filter(duty => duty.split).length, 0, 'a 35-min gap is over 5');
        assert.ok(report.verdict.notes.some(note => /over the 5-min split limit/.test(note)),
            'the refusal names the limit: ' + report.verdict.notes.join(' | '));
        return 'refused, with the gap and the limit in words';
    });
});

check('a second block not starting at a relief stop cannot be joined', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, maxGapMin: 60, reliefStops: ['sB'] });
        assert.equal(report.duties.filter(duty => duty.split).length, 0,
            'the second block starts at sA, which is not a relief stop');
        assert.ok(report.verdict.notes.some(note => /not a designated relief stop/.test(note)),
            'the note says why: ' + report.verdict.notes.join(' | '));
        return 'refused, and the note names the stop';
    });
});

check('the duty limit bounds the SUM of blocks', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, maxGapMin: 60, maxDutyMin: 200 });
        assert.equal(report.duties.filter(duty => duty.split).length, 0,
            'a 330-min two-block duty is over a 200-min ceiling');
        assert.ok(report.verdict.notes.some(note => /over the 200-min duty limit/.test(note)),
            'the note names the ceiling and the total');
        return 'two duties instead of one 330-min shift';
    });
});

check('a block limit that cannot be met is named, not hidden', () => {
    return withFixture(TIMES, () => {
        // blockStops:['sB'] forbids a cut at the loop's terminus, where the block has to break.
        const report = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, blockStops: ['sB'] });
        assert.equal(report.ok, false, 'the schedule cannot be covered at a legal boundary');
        assert.ok(report.violations.some(v => /not a designated block boundary/.test(v.reason)),
            'the refusal names the stop: ' + report.violations.map(v => v.reason).join(' | '));
        return 'forced change reported at the unlisted stop';
    });
});

check('a one-directional run is a standalone block', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(oneWayRoute(), ONE_WAY_SERVICE, RULES);
        assert.equal(report.runs.length, 3);
        assert.equal(report.blocks.length, 3, 'the bus disappears at C, so nothing chains');
        assert.equal(report.blocks.every(block => block.runs.length === 1), true);
        return '3 runs -> 3 standalone blocks';
    });
});

check('every applied rule is echoed, and the old limit names are not resurrected', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(report.rules.maxBlockMin, 180);
        assert.equal(report.rules.maxDutyMin, 600);
        assert.deepEqual(report.rules.reliefStops, ['sA']);
        assert.deepEqual(report.rules.blockStops, []);
        assert.equal('maxDrivingMin' in report.rules, false, 'the removed rule must not come back');
        assert.equal('maxSpreadMin' in report.rules, false);
        const stored = normalizeRules({ maxDrivingMin: 90, maxSpreadMin: 500 });
        assert.equal(stored.maxBlockMin, 180, 'a stored old limit is not read as the block limit');
        assert.equal(stored.maxDutyMin, 600);
        assert.equal(report.provenance.rules.badge, 'uncalibrated');
        return 'block 180 / duty 600, old pair ignored';
    });
});

check('the defaults are the owner figure and a stated placeholder', () => {
    assert.equal(DEFAULT_DUTY_RULES.maxBlockMin, 180, 'the owner gave 180');
    assert.equal(DEFAULT_DUTY_RULES.maxGapMin, null, 'no split is declared by default');
    assert.deepEqual(DEFAULT_DUTY_RULES.blockStops, []);
    assert.deepEqual(DEFAULT_DUTY_RULES.reliefStops, []);
});

check('the same input always produces the same report', () => {
    return withFixture(TIMES, () => {
        const a = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, maxGapMin: 60 });
        const b = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, maxGapMin: 60 });
        assert.equal(JSON.stringify(a.duties.map(d => [d.id, d.blockIds, d.partIds ? 1 : d.runIds])),
            JSON.stringify(b.duties.map(d => [d.id, d.blockIds, d.partIds ? 1 : d.runIds])));
        assert.equal(JSON.stringify(a.blocks.map(bl => [bl.id, bl.busId])),
            JSON.stringify(b.blocks.map(bl => [bl.id, bl.busId])));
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
        const before = JSON.stringify([state.stopDatabase, state.segmentTimes]);
        dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(JSON.stringify([state.stopDatabase, state.segmentTimes]), before);
        return 'state unchanged';
    });
});

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;