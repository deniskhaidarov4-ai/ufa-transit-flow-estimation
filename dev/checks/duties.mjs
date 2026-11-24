// duties.mjs — the 2.5.0 duty/block rules, run without a browser.
//
//     node dev/checks/duties.mjs
//
// The fixtures in this file are FABRICATED and live only here: two termini, a closed loop and a
// one-way list, with link times typed into `state.segmentTimes` for the duration of one check and
// then put back. Nothing is written to a workspace, a fixture file or a fixture row — this is not
// observation data, and no model number may move because these checks ran.
//
// The assertions are the promises the engine makes:
//   * every run belongs to exactly one block (and one duty);
//   * no duty exceeds the limits the caller stated, and the limits are echoed in the report;
//   * the reported vehicle count is the block count;
//   * a schedule that cannot be covered legally is refused WITH A REASON;
//   * a one-directional run is a standalone block (the owner's rule: the bus disappears);
//   * the same input always produces the same report;
//   * a sixteen-hour span becomes several duties, with a break.

import '../env.mjs';                 // browser globals first: state.js assigns window.state
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';

// The app imports Firebase from a CDN URL; the stub lets Node resolve it. Registered before any app
// module is loaded, so the imports below are dynamic on purpose.
registerHooks(await import('../cdnstub.mjs'));

const { state } = await import('../../state.js');
const {
    buildRuns, assignBlocks, buildDuties, dutyReport, normalizeRules, DEFAULT_DUTY_RULES
} = await import('../../duties.js');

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

// The same two links the loop and the one-way list use, in minutes. Typed through the app's own
// shared-link mechanism so the travel times are exact and no speed/geometry arithmetic intrudes.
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

// A -> B -> A: the stop list closes on its start, so the bus IS at A again and runs can chain.
// A stands 10 min (the turnaround), B stands 0 (the bus turns and goes), so one run is 65 min.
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

// A -> B -> C: one direction. The bus ends 64 min away from where it started and cannot come back.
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

// 06:00 -> 22:00, every 100 min: ten departures, a 965-minute block.
const LOOP_SERVICE = { mode: 'headway', headwayMin: 100, span: [6 * 60, 22 * 60] };
// 06:00 -> 09:00, every 60 min: three one-way runs.
const ONE_WAY_SERVICE = { mode: 'headway', headwayMin: 60, span: [6 * 60, 9 * 60] };

const RULES = Object.freeze({
    maxDrivingMin: 270, maxSpreadMin: 600, breakMin: 30, breakAfterMin: 240, reliefStops: ['sA']
});
const RULES_NO_RELIEF = Object.freeze({ ...RULES, reliefStops: [] });

const minutes = list => list.join(', ');

// ── Checks ───────────────────────────────────────────────────────

check('every run belongs to exactly one block, and to exactly one duty', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.equal(report.runs.length, 10, `ten departures in the span, got ${report.runs.length}`);

        const runIds = report.runs.map(run => run.id).sort();
        const inBlocks = report.blocks.flatMap(block => block.runs.map(run => run.id));
        assert.deepEqual(inBlocks.slice().sort(), runIds, 'the blocks must partition the runs');
        assert.equal(new Set(inBlocks).size, inBlocks.length, 'a run may not sit in two blocks');

        const inDuties = report.duties.flatMap(duty => duty.runIds);
        assert.deepEqual(inDuties.slice().sort(), runIds, 'the duties must partition the same runs');
        assert.equal(new Set(inDuties).size, inDuties.length, 'a run may not sit in two duties');

        assert.equal(report.vehicles, report.blocks.length, 'the reported vehicles must be the block count');
        assert.equal(report.drivers, report.duties.length, 'the reported drivers must be the duty count');

        const first = report.runs[0];
        assert.equal(first.startMinute, 360, 'the first run departs at 06:00');
        assert.equal(first.endMinute, 425, 'one run is 65 min of travel with nothing standing inside it');
        assert.equal(first.turnaroundMinutes, 10, 'the run ends at A, which stands 10 min');
        assert.equal(first.standingMinutes, 0, 'nothing stands between the first and last stop');

        return `${report.runs.length} runs in ${report.blocks.length} block(s) / ${report.duties.length} duty(ies); first run ${first.startMinute}–${first.endMinute}`;
    });
});

check('no duty exceeds the stated limit (a block is a vehicle, not a driver)', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        for (const duty of report.duties) {
            assert.ok(duty.drivingMin <= RULES.maxDrivingMin,
                `duty ${duty.id} drives ${duty.drivingMin} min, over the ${RULES.maxDrivingMin}-min limit`);
            assert.ok(duty.spreadMin <= RULES.maxSpreadMin,
                `duty ${duty.id} spans ${duty.spreadMin} min, over the ${RULES.maxSpreadMin}-min limit`);
        }
        // A block is a VEHICLE, not a driver, so no driver limit applies to it. What must hold is that
        // its runs are all accounted for in its duties and its minutes add up.
        for (const block of report.blocks) {
            const blockDuties = report.duties.filter(duty => duty.block === block.id);
            assert.deepEqual(
                blockDuties.flatMap(duty => duty.runIds).sort(),
                block.runs.map(run => run.id).sort(),
                `block ${block.id}'s runs must all be inside its duties`
            );
            const driven = block.runs.reduce((sum, run) => sum + run.driveMinutes, 0);
            assert.equal(block.driveMinutes, driven, `block ${block.id}'s driving must be its runs' driving`);
            assert.equal(block.spreadMinutes, block.endMinute - block.startMinute, 'spread is end minus start');
        }
        return `${report.duties.length} duties, longest ${Math.max(...report.duties.map(d => d.drivingMin))} min driving`;
    });
});

check('a sixteen-hour span splits into duties, and the long ones carry a break', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        const block = report.blocks[0];
        assert.equal(block.spreadMinutes, 965, `a 06:00–22:05 vehicle day, got ${block.spreadMinutes} min`);
        assert.ok(block.spreadMinutes > 16 * 60, 'the fixture must really span sixteen hours');

        assert.ok(report.duties.length >= 2, `a 965-min block cannot be one 600-min duty, got ${report.duties.length}`);
        const paid = report.duties.reduce((sum, duty) => sum + duty.spreadMin, 0);
        const driven = report.duties.reduce((sum, duty) => sum + duty.drivingMin, 0);
        assert.ok(Math.abs(report.paidHours - paid / 60) < 1e-9, 'paid hours are the duties\u2019 spread');
        assert.ok(Math.abs(report.drivenHours - driven / 60) < 1e-9, 'driven hours are the duties\u2019 driving');
        assert.ok(report.paidHours > report.drivenHours, 'a duty is paid for its spread, not only for driving');

        const broken = report.duties.filter(duty => duty.breakMinutes >= RULES.breakMin);
        assert.ok(broken.length >= 2, `each long duty needs a ${RULES.breakMin}-min break, got ${broken.length}`);
        for (const duty of report.duties) {
            if (duty.drivingMin <= RULES.breakAfterMin) continue;
            assert.ok(duty.breakMinutes >= RULES.breakMin,
                `duty ${duty.id} drives ${duty.drivingMin} min with no ${RULES.breakMin}-min break`);
            assert.ok(duty.breaks.every(b => b.atMinute >= duty.startMinute && b.atMinute <= duty.endMinute),
                'a break must fall inside the duty it belongs to');
        }
        return `${report.duties.length} duties (${minutes(report.duties.map(d => d.drivingMin))} min driving), ${broken.length} with a break`;
    });
});

check('a one-way run is a standalone shift', () => {
    return withFixture(TIMES, () => {
        const report = dutyReport(oneWayRoute(), ONE_WAY_SERVICE, RULES);
        assert.equal(report.runs.length, 3, 'three departures in the span');
        assert.equal(report.blocks.length, 3, `a one-way run may not be chained, got ${report.blocks.length} blocks`);
        assert.equal(report.vehicles, 3, 'one vehicle per one-way run');
        assert.equal(report.drivers, 3, 'one driver per one-way run');
        for (const block of report.blocks) {
            assert.equal(block.runs.length, 1, `block ${block.id} must hold exactly one run`);
            assert.equal(block.startStopId, 'sA', 'the run starts at A');
            assert.equal(block.endStopId, 'sC', 'and ends at C, where the bus disappears');
        }
        return `3 runs -> ${report.blocks.length} standalone blocks, ${report.drivenHours.toFixed(2)} driven hours`;
    });
});

check('a schedule that cannot be covered legally is refused with a reason', () => {
    return withFixture(TIMES, () => {
        // The same sixteen-hour block, with no relief point declared: nothing may be split, so the
        // engine must refuse instead of inventing a handover at a stop nobody nominated.
        const noRelief = dutyReport(loopRoute(), LOOP_SERVICE, RULES_NO_RELIEF);
        assert.equal(noRelief.ok, false, 'a 965-min block with no relief point is not legal');
        assert.ok(noRelief.violations.length > 0, 'a refusal must carry at least one reason');
        assert.ok(noRelief.violations.every(v => typeof v.reason === 'string' && v.reason.length > 10),
            'every violation must be a readable reason');
        assert.ok(noRelief.violations.some(v => /relief/i.test(v.reason)),
            `the reason must name the missing relief point, got: ${noRelief.violations.map(v => v.reason).join(' | ')}`);
        assert.deepEqual(noRelief.verdict.reasons, noRelief.violations.map(v => v.reason),
            'the verdict must repeat the same reasons');
        // Every run still has an owner, even in a refusal: the report never loses work.
        assert.equal(noRelief.blocks.flatMap(b => b.runs).length, noRelief.runs.length,
            'a refusal must still account for every run');

        // A single run longer than the driving limit cannot be rescued by any split.
        const longTimes = { 'sA||sB': 150, 'sB||sC': 150 };
        const long = withFixture(longTimes, () => dutyReport(
            oneWayRoute(), { mode: 'timetable', departures: [480] }, RULES
        ));
        assert.equal(long.runs.length, 1, 'one departure');
        assert.equal(long.ok, false, 'a 300-min run is over the 270-min driving limit');
        assert.ok(long.violations.some(v => /driving limit/i.test(v.reason)),
            `the reason must name the driving limit, got: ${long.violations.map(v => v.reason).join(' | ')}`);
        return `${noRelief.violations.length} reasons for the relief case, ${long.violations.length} for the 300-min run`;
    });
});

check('the same input always produces the same report', () => {
    return withFixture(TIMES, () => {
        const first = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        const second = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.deepEqual(second, first, 'two identical calls must be identical, ids included');

        // Order of the runs handed to assignBlocks must not matter either: chaining sorts first.
        const runs = buildRuns(loopRoute(), LOOP_SERVICE).runs;
        const forward = assignBlocks(runs, RULES);
        const backward = assignBlocks(runs.slice().reverse(), RULES);
        assert.deepEqual(backward, forward, 'blocking must not depend on the caller\u2019s run order');

        // A second route must not be able to change the first route's report.
        const again = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        assert.deepEqual(again, first, 'no module state may leak between reports');
        return `${first.blocks.length} block(s) / ${first.duties.length} duties, stable`;
    });
});

check('every applied rule is echoed in the report, labelled uncalibrated', () => {
    return withFixture(TIMES, () => {
        assert.equal(DEFAULT_DUTY_RULES.maxDrivingMin, 270);
        assert.equal(DEFAULT_DUTY_RULES.maxSpreadMin, 600);
        assert.equal(DEFAULT_DUTY_RULES.breakMin, 30);
        assert.equal(DEFAULT_DUTY_RULES.breakAfterMin, 240);
        assert.deepEqual([...DEFAULT_DUTY_RULES.reliefStops], []);

        const normalized = normalizeRules({});
        assert.equal(normalized.maxDrivingMin, 270);
        assert.equal(normalized.maxSpreadMin, 600);
        assert.equal(normalized.breakMin, 30);
        assert.equal(normalized.breakAfterMin, 240);
        assert.deepEqual(normalized.reliefStops, []);
        assert.equal(normalized.turnaroundMin, null, 'the turnaround defaults to the route\u2019s own dwell');

        const cleaned = normalizeRules({ maxDrivingMin: 'abc', reliefStops: ['sA', ' sA ', 7, '', null] });
        assert.equal(cleaned.maxDrivingMin, 270, 'junk falls back to the default, not to NaN');
        assert.deepEqual(cleaned.reliefStops, ['sA'], 'relief stops are strings only, deduped');

        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        for (const key of Object.keys(RULES)) {
            assert.deepEqual(report.rules[key], RULES[key], `rule "${key}" must appear in the report unchanged`);
        }
        assert.equal(report.provenance.rules.badge, 'uncalibrated', 'the limits must be labelled uncalibrated');
        assert.equal(report.turnaroundMinutes, 10, 'the turnaround is the route\u2019s own 10-min end-stop dwell');
        assert.equal(report.provenance.turnaround.badge, 'route end-stop dwell');

        const overridden = dutyReport(loopRoute(), LOOP_SERVICE, { ...RULES, turnaroundMin: 25 });
        assert.equal(overridden.turnaroundMinutes, 25, 'an explicit turnaround overrides the route');
        assert.equal(overridden.provenance.turnaround.badge, 'rules.turnaroundMin');
        return `rules ${JSON.stringify(report.rules)}`;
    });
});

check('the window keeps only the runs that start inside it', () => {
    return withFixture(TIMES, () => {
        const window = { startMin: 460, lengthMin: 200 };
        const report = dutyReport(loopRoute(), LOOP_SERVICE, RULES, { window });
        assert.deepEqual(report.runs.map(run => run.startMinute), [460, 560],
            `expected the 460 and 560 departures, got ${minutes(report.runs.map(r => r.startMinute))}`);
        assert.deepEqual(report.window, { startMin: 460, endMin: 660, lengthMin: 200 });
        assert.equal(report.runs[0].id, 'R1', 'ids are assigned inside the window, not from the whole day');
        return `${report.runs.length} of 10 departures in 460–660`;
    });
});

check('the engine refuses an untimeable route instead of inventing times', () => {
    return withFixture(TIMES, () => {
        // Stops that are not in the stop database give no path, so no run may be timed.
        const stops = state.stopDatabase;
        state.stopDatabase = {};
        let report;
        try {
            report = dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        } finally {
            state.stopDatabase = stops;
        }
        assert.equal(report.ok, false);
        assert.deepEqual(report.runs, []);
        assert.equal(report.blocks.length, 0);
        assert.equal(report.vehicles, 0);
        assert.ok(/no drivable path/i.test(report.violations[0].reason),
            `expected a path reason, got "${report.violations[0].reason}"`);

        // A stored { base, byDayType } wrapper must be resolved by the one resolver, not normalised
        // into a default 15-min headway with invented departures.
        const wrapped = { base: { mode: 'timetable', departures: [480, 540] } };
        const resolved = buildRuns(loopRoute(), wrapped);
        assert.equal(resolved.runs.length, 2, 'a stored service wrapper must be resolved, not misread');
        assert.equal(resolved.serviceSource, 'base');
        return 'untimed route refused; stored service wrapper resolved';
    });
});

check('buildRuns and the report write nothing into the workspace', () => {
    return withFixture(TIMES, () => {
        const before = JSON.stringify({ stops: state.stopDatabase, times: state.segmentTimes });
        const built = buildRuns(loopRoute(), LOOP_SERVICE);
        dutyReport(loopRoute(), LOOP_SERVICE, RULES);
        const after = JSON.stringify({ stops: state.stopDatabase, times: state.segmentTimes });
        assert.equal(after, before, 'the workspace must be untouched');
        assert.deepEqual(buildRuns(loopRoute(), LOOP_SERVICE), built, 'a read-only build is repeatable');
        assert.equal(built.runs.length, 10);
        assert.equal(built.travelMinutes, 65);
        assert.equal(built.standingMinutes, 0);
        assert.equal(built.turnaroundMinutes, 10);
        assert.equal(built.cycleMinutes, 75, 'travel 65 + both end stops 10 + 0 = 75');
        return 'state unchanged, build repeatable';
    });
});

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
