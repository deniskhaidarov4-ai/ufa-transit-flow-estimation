// feasibility.mjs — the shift planner's ONE verdict, pinned without a browser.
//
//     node --import ./dev/register.mjs dev/checks/feasibility.mjs
//
// `dutyReport()` used to say a day cannot be planned in three unrelated ways: `violations` (one per
// duty), `basicWarnings` (the fleet, the requested end, a boundary) and `verdict.notes` (what the
// engine did). The planner had to work out which sentence mattered and what to change.
//
// `report.feasibility` is the prototype of one object that answers both:
//
//     { ok, verdict: 'feasible' | 'exception' | 'infeasible', binding, also, escapes, addresses }
//
// These checks pin the three things it claims, one fixture per dimension the planner can get wrong:
//   * the FLEET    — Basic asked for 4 buses and the day fills 2;
//   * the RULES    — one bus drives a 730-min shift against 600 + 60, with no shape problem at all;
//   * the END      — a legal day that stops 20 min before the end the planner asked for.
// plus the ORDER: a legal-shaped end miss must never hide an illegal shift, so `rules` outranks
// `serviceEnd`; and an escape is not advice text — `verifyEscapes()` re-plans it, so a change that
// cannot fire (a clamped shift limit, a fleet the mode does not set, fewer buses that fit less) is
// marked instead of recommended, and the ones that do work are pinned to flip the verdict.
//
// The fixtures are FABRICATED and live only here, exactly as in dev/checks/duties.mjs: two termini,
// a closed loop, link times typed into `state.segmentTimes` for the duration of the run and put back.

import '../env.mjs';                 // browser globals first: state.js assigns window.state
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

registerHooks(await import('../cdnstub.mjs'));

const { state } = await import('../../state.js');
const { applyHydratedWorkspace } = await import('../../hydration.js');
const { dutyReport, DEFAULT_DUTY_RULES } = await import('../../shiftPlanner.js');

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
    sB: { id: 'sB', name: 'Terminus B', lat: 54.74, lon: 55.97 }
};

// One loop, A -> B -> A, 32 min out and 33 min back, 10 min standing at A.
const TIMES = { 'sA||sB': 32, 'sB||sA': 33 };
const RULES = Object.freeze({ reliefStops: [], shiftToleranceMin: 60 });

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

function loopRoute() {
    return {
        stopRefs: [
            { id: 'sA', isEndStop: true },
            { id: 'sB', isEndStop: true },
            { id: 'sA', isEndStop: true }
        ],
        stopDwell: { sA: 10, sB: 0 },
        speedKmH: 18,
        startBoundaries: ['sA'],
        endBoundaries: ['sA']
    };
}

// Basic is the mode whose fleet is an INPUT, so it is the one that can promise four buses and fill
// two. Everything here is a Basic day unless a check says otherwise.
function basicDay(fleetSize, startMinute, endMinute) {
    return { mode: 'basic', fleetSize, span: [startMinute, endMinute], spanEndOpen: false };
}

// These fixtures are about the VERDICT, not about how a day is repaired. `optimizeRest: false` keeps
// the legacy one-driver-per-block plan, so a statutory breach is still there to be summarised: with
// the rest-aware planner on, a 730-min day is legitimately split between two drivers at an end stop
// and nothing binds (see dev/checks/duties.mjs).
const plan = (service, rules = RULES) => dutyReport(loopRoute(), service, rules, { optimizeRest: false });
const kindsOf = report => report.feasibility.also.map(entry => entry.kind).join(', ');

// ── Checks ───────────────────────────────────────────────────────

check('a day that cannot be planned reports ONE verdict, the binding constraint, and its numbers', () => {
    return withFixture(TIMES, () => {
        // One bus, 13 hours of service: its own shift runs 707 min against the 600-min ceiling plus
        // the 60-min tolerance. Two limits are broken (shift and daily driving), which is exactly the
        // cascade this object replaces: one binds, the other is kept in `also`. The exact length is
        // the meal's: since 2026-12-08 the meal takes the boundary inside the middle third that leaves
        // the day evenest, and that boundary's turnaround is longer, so the same day is 23 min shorter
        // than when the meal was pinned to the exact midpoint.
        const report = plan(basicDay(1, 360, 1180));
        const f = report.feasibility;
        assert.equal(report.violations.length, 2, `the cascade must still exist underneath: ${report.violations.length} violations`);
        assert.equal(f.ok, false, 'a 730-min shift cannot be planned');
        assert.equal(f.verdict, 'infeasible', `verdict must be infeasible, got ${f.verdict}`);
        assert.deepEqual(kindsOf(report).split(',').filter(Boolean), ['rules'],
            `the second rules breach is grouped with the first, not listed twice: ${kindsOf(report)}`);
        assert.equal(f.binding.kind, 'rules', `binding kind is ${f.binding.kind}`);
        assert.equal(f.binding.key, 'maxShiftMin', `binding key is ${f.binding.key}`);
        assert.equal(f.binding.limit, 600, 'the limit it names is the shift ceiling');
        assert.equal(f.binding.tolerance, 60, 'and the tolerance it was judged with');
        assert.equal(f.binding.worst, 707, `the worst duty runs ${f.binding.worst} min`);
        assert.equal(f.binding.excess, 47, '47 min past 600 + 60');
        assert.equal(f.binding.affected, 1, 'one duty carries it');
        assert.match(f.binding.detail, /707 min, 47 min past the ceiling/, f.binding.detail);
        assert.equal(f.addresses, 'rules', 'the escapes address the rules, not the fleet');
        return '1 verdict · rules/maxShiftMin · 707 min vs 600 + 60';
    });
});

check('a small early-end shortfall within the worst gap is accepted, not reported', () => {
    return withFixture(TIMES, () => {
        // Two buses, 400-900. Every duty is legal; the day stops ~20 min before 15:00, which is
        // inside the route's worst departure gap (~33 min at this interval). The plan was simply
        // not precise enough, so it is accepted (yellow/orange), not reported as the wrong day.
        const report = plan(basicDay(2, 400, 900));
        const f = report.feasibility;
        assert.deepEqual(report.violations, [], 'this fixture must break NO driver rule');
        assert.equal(f.verdict, 'feasible', `a shortfall within the worst gap is close enough: ${f.verdict}`);
        assert.equal(f.binding, null, 'nothing binds');
        assert.equal(f.acceptedEarlyEnd, true, 'the early end is accepted, not a binding');
        assert.ok(report.basicWarnings.some(text => /accepted as close enough/.test(text)),
            `the panel says why: ${JSON.stringify(report.basicWarnings)}`);
        return '0 violations · feasible · early end accepted within the worst gap';
    });
});

check('a fleet the day cannot fill is named as the fleet, in vehicles rather than minutes', () => {
    return withFixture(TIMES, () => {
        const report = plan(basicDay(4, 400, 500));
        const f = report.feasibility;
        assert.deepEqual(report.violations, [], 'nothing is illegal here: the day is simply too short');
        assert.equal(f.verdict, 'infeasible');
        assert.equal(f.binding.kind, 'fleet', `binding kind is ${f.binding.kind}`);
        assert.equal(f.binding.key, 'fleetSize');
        assert.equal(f.binding.limit, 4, 'the fleet the planner asked for');
        assert.equal(f.binding.worst, 2, 'the buses the day actually fills');
        assert.equal(f.binding.excess, 2, 'excess is in VEHICLES for the fleet');
        assert.match(f.binding.detail, /2 vehicles of the 4 asked for/, f.binding.detail);
        assert.equal(f.escapes[0].id, 'lengthen-day', `the day is what is short, so that leads: ${f.escapes[0].id}`);
        assert.equal(f.escapes[0].cost, 'longer day, same fleet');
        assert.deepEqual(f.escapes[0].change, { serviceEndPlusMin: 150 },
            'one 75-min cycle of work per idle bus, so two cycles for two of them');
        assert.equal(f.escapes[1].id, 'trim-fleet', 'then asking for fewer buses');
        assert.deepEqual(f.escapes[1].change, { fleet: 2 }, 'with the count the day actually fills');
        return '4 asked, 2 filled · lengthen the day first, ask for 2 second';
    });
});

check('an illegal shift is never hidden behind a day that merely ends early', () => {
    return withFixture(TIMES, () => {
        // 360-1240: the duty is 762 min (illegal) AND the last bus stops 18 min before the end. Both
        // are real; the rules bind, because a statutory breach cannot be accepted the way a shape can.
        const report = plan(basicDay(1, 360, 1240));
        const f = report.feasibility;
        assert.equal(f.binding.kind, 'rules', `binding kind is ${f.binding.kind}`);
        assert.equal(f.binding.key, 'maxShiftMin');
        assert.equal(f.binding.excess, 102, '762 against 600 + 60');
        // Nothing is swallowed: the daily-driving total is still broken as well, and it sits in
        // `also`. The 18-min end miss is now WITHIN the worst gap, so it is accepted (yellow), not
        // a second breach — the panel carries it as a warning instead.
        assert.deepEqual(f.also.map(entry => entry.kind + '/' + entry.key),
            ['rules/maxDailyDrivingMin'],
            `every other breach is kept: ${kindsOf(report)}`);
        assert.equal(f.also[0].excess, 82, '682 driving against 540 + 60');
        assert.equal(f.acceptedEarlyEnd, true, 'the 18-min end miss is accepted, not a breach');
        return 'rules first (102 over), daily driving (82) kept in also · end miss accepted';
    });
});

check('the escapes are ranked, and the cheapest one is not a vehicle', () => {
    return withFixture(TIMES, () => {
        const report = plan(basicDay(1, 360, 1180));
        const escapes = report.feasibility.escapes;
        assert.ok(escapes.length >= 2, `two escapes expected, got ${escapes.length}`);
        assert.deepEqual(escapes.map(escape => escape.rank), escapes.map((escape, index) => index + 1),
            'ranks are dense and ordered');
        assert.equal(escapes[0].id, 'designate-relief', `the free escape comes first: ${escapes[0].id}`);
        assert.equal(escapes[0].cost, 'no new vehicle');
        assert.deepEqual(escapes[0].change.rules.reliefStops, ['sB'],
            'the stop it names is the one the worst duty already stands at long enough to change driver there');
        assert.equal(escapes[1].id, 'add-vehicle', 'then one more vehicle');
        assert.equal(escapes[1].cost, '+1 vehicle');
        // The 12-hour opt-in is a real candidate on this day (707 fits inside 720) and ranks last,
        // because a re-plan finds the DAILY DRIVING limit still binding — a change the engine can
        // apply, offered without pretending it works.
        assert.equal(escapes[2].id, 'allow-12h', `a reachable limit is still offered last: ${escapes[2].id}`);
        // NO DEAD ESCAPE. "Raise the shift limit to 670" is not a change this engine can carry out:
        // normalizeRules() clamps the shift clock to 600 unless the 12-hour opt-in is on, so the
        // suggestion would silently undo itself. The opt-in is that dimension's real escape, and it
        // is offered only when the worst duty fits inside 720.
        assert.ok(!escapes.some(escape => escape.id === 'raise-limit'),
            'a limit the engine clamps must not be offered as a change');
        const clamped = plan({ mode: 'basic', fleetSize: 1, span: [360, 1180], spanEndOpen: false }, RULES);
        assert.equal(clamped.rules.maxShiftMin, 600, 'the shift ceiling is 600 without the opt-in');
        return escapes.map(escape => escape.rank + '.' + escape.id).join(' ');
    });
});

check('an escape is a CANDIDATE until it is re-planned, and only a clean re-plan earns a rank', () => {
    return withFixture(TIMES, () => {
        // Nothing is asserted about `works` on a bulk report: verifying costs one plan per escape, so
        // it is the caller's choice, and an unverified list must not pretend to know.
        const bulk = plan(basicDay(1, 360, 1180));
        assert.equal(bulk.feasibility.escapesVerified, undefined, 'a bulk report does not verify');
        assert.ok(bulk.feasibility.escapes.every(escape => escape.works === undefined),
            'and its escapes carry no verdict');

        const verified = dutyReport(loopRoute(), basicDay(1, 360, 1180), RULES,
            { verifyEscapes: true, optimizeRest: false });
        const f = verified.feasibility;
        assert.equal(f.escapesVerified, true, 'the panel asks for verification and gets it');
        assert.ok(f.escapes.every(escape => typeof escape.works === 'boolean' || escape.works === null),
            'every escape now says what the re-plan did');
        // A relief stop NOW clears this day: the meal leaves a legal 45-min stand at sB, so the
        // handover splits one long duty into two at a stop the rules already accept, and it costs a
        // driver rather than a bus. It earns rank 1 on being cheaper, not on being suggested.
        const relief = f.escapes.find(escape => escape.id === 'designate-relief');
        assert.ok(relief, 'the relief escape is offered: ' + f.escapes.map(e => e.id).join(', '));
        assert.equal(relief.works, true, `the handover must re-plan cleanly: ${JSON.stringify(relief.after)}`);
        assert.equal(relief.rank, 1, 'the working, cheaper escape is ranked first');
        assert.equal(relief.after.vehiclesDelta, 0, 'no new bus');
        assert.ok(relief.after.driversDelta > 0, 'but a second driver, counted');
        // One more bus ALSO fixes the day: the fleet is staggered (2026-12-06), so the second bus
        // works a different window instead of sharing every departure, and both duties fit.
        const vehicle = f.escapes.find(escape => escape.id === 'add-vehicle');
        assert.equal(vehicle.works, true, 'a staggered second bus clears the shift clock');
        assert.equal(vehicle.after.verdict, 'feasible', JSON.stringify(vehicle.after));
        assert.equal(vehicle.after.vehicles, 2, 'two buses, two windows');
        assert.equal(vehicle.rank, 2, 'ranked behind the free one');
        // AN ESCAPE THAT DOES NOT WORK IS MARKED, NEVER RECOMMENDED. The 12-hour opt-in fits the
        // shift clock here but not the daily driving total, and the re-plan is what says so.
        const optIn = f.escapes.find(escape => escape.id === 'allow-12h');
        assert.ok(optIn, 'the opt-in is a candidate: ' + f.escapes.map(e => e.id).join(', '));
        assert.equal(optIn.works, false, 'it does not clear the day');
        assert.equal(optIn.after.binding, 'rules/maxDailyDrivingMin',
            `the re-plan names what still binds: ${JSON.stringify(optIn.after)}`);
        return 'designate-relief ✅ rank 1 · add-vehicle ✅ rank 2 · allow-12h ❌ (daily driving binds)';
    });
});

check('a re-plan that cannot fire is the one the planner is spared: asking for fewer buses does not fit them', () => {
    return withFixture(TIMES, () => {
        // The fleet fixture asked for 4 buses and fills 2. "Ask for 2" looks like the obvious answer
        // and is wrong: Basic derives the interval as cycle ÷ fleet, so 2 buses is a DIFFERENT day,
        // and the re-plan fills ONE of them. Re-planning is the only way to know that.
        const report = dutyReport(loopRoute(), basicDay(4, 400, 500), RULES, { verifyEscapes: true });
        const escapes = report.feasibility.escapes;
        const trimmed = escapes.find(escape => escape.id === 'trim-fleet');
        assert.equal(trimmed.works, false, `trim-fleet must not be recommended: ${JSON.stringify(trimmed.after)}`);
        assert.equal(trimmed.after.binding, 'fleet/fleetSize', 'the fleet is still the constraint after it');
        assert.equal(trimmed.after.vehicles, 1, 'at 2 requested, the longer interval fills one bus');
        const longer = escapes.find(escape => escape.id === 'lengthen-day');
        assert.equal(longer.works, true, `the longer day must work: ${JSON.stringify(longer.after)}`);
        assert.equal(longer.after.vehicles, 4, 'all four buses have work');
        assert.equal(longer.rank, 1, 'so the working escape is ranked first');
        return 'trim-fleet ❌ (2 asked, 1 filled) · lengthen-day ✅ (4 buses)';
    });
});

check('no escape is offered that the engine\'s own rules would clamp or that cannot reach the duty', () => {
    return withFixture(TIMES, () => {
        // A 762-min duty. The shift clock's ceiling is 600 without the opt-in and 720 with it, so:
        //   * "raise the shift limit to 670" would be clamped straight back to 600 — not offered;
        //   * the 12-hour opt-in cannot reach 762 either, so it is not offered as a way out.
        // Both are the same rule: an escape has to be a change the engine can actually apply.
        const report = dutyReport(loopRoute(), basicDay(1, 360, 1240), RULES,
            { verifyEscapes: true, optimizeRest: false });
        const ids = report.feasibility.escapes.map(escape => escape.id);
        assert.equal(report.feasibility.binding.worst, 762);
        assert.ok(!ids.includes('raise-limit'), `a clamped limit must not be offered: ${ids.join(', ')}`);
        assert.ok(!ids.includes('allow-12h'), `the opt-in cannot reach 762 min: ${ids.join(', ')}`);
        // At 707 min the opt-in DOES fit inside 720, so the escape appears — the cutoff is the duty's
        // own length, not a fixed list.
        const inside = dutyReport(loopRoute(), basicDay(1, 360, 1180), RULES,
            { verifyEscapes: true, optimizeRest: false });
        const optIn = inside.feasibility.escapes.find(escape => escape.id === 'allow-12h');
        assert.ok(optIn, 'the 707-min day offers the opt-in: ' + inside.feasibility.escapes.map(e => e.id).join(', '));
        assert.ok(Number(inside.feasibility.binding.worst) <= 720, 'offered only for a duty the 720 ceiling covers');
        assert.equal(typeof optIn.works, 'boolean', 'and it was re-planned like every other escape');
        return '762: no raise-limit, no allow-12h · 707-min opt-in offered and re-planned (' + optIn.works + ')';
    });
});

check('applying an escape changes the verdict: the fleet and the end are exact changes', () => {
    return withFixture(TIMES, () => {
        const fleetReport = plan(basicDay(4, 400, 500));
        const longer = fleetReport.feasibility.escapes.find(escape => escape.id === 'lengthen-day');
        const lengthened = plan(basicDay(4, 400, 500 + longer.change.serviceEndPlusMin));
        assert.equal(lengthened.feasibility.verdict, 'feasible',
            `extending the day by ${longer.change.serviceEndPlusMin} min must plan cleanly: ${lengthened.feasibility.binding && lengthened.feasibility.binding.detail}`);
        assert.equal(lengthened.vehicles, 4, 'and all four buses now have work');

        const endReport = plan(basicDay(2, 400, 900));
        // The 20-min early end is now within the worst gap, so it is accepted rather than offered
        // an "accept-earlier-end" escape: a close-enough day needs no escape at all.
        assert.equal(endReport.feasibility.acceptedEarlyEnd, true,
            'a shortfall within the worst gap is accepted, so no end escape is offered');
        assert.ok(!endReport.feasibility.escapes.some(escape => escape.id === 'accept-earlier-end'),
            'and no accept-earlier-end escape is offered for an accepted day');
        return 'lengthen-day → feasible at 4 buses · small early end accepted (no escape needed)';
    });
});

check('a clean plan says so: feasible, no binding constraint, no escapes', () => {
    return withFixture(TIMES, () => {
        // A generated service is planned around a fleet; this one has enough buses that no departure
        // is left without one, which is what "clean" now means.
        const report = plan({ mode: 'headway', headwayMin: 30, span: [360, 1160], fleetSize: 6 });
        const f = report.feasibility;
        assert.equal(report.violations.length, 0);
        assert.equal(f.ok, true);
        assert.equal(f.verdict, 'feasible', `verdict is ${f.verdict}`);
        assert.equal(f.binding, null, 'nothing binds');
        assert.deepEqual(f.also, [], 'and nothing is waiting in second place');
        assert.deepEqual(f.escapes, [], 'a feasible plan is not asked to escape anything');
        assert.equal(f.addresses, null);
        return 'feasible · no binding constraint · no escapes';
    });
});

// The live workspace: the case the project already names, read through the new object rather than
// through ten violation strings. The export is gitignored user data, so a checkout without it SKIPS.
const BASELINE_EXPORT = new URL('../../workspace_Baseline_model_2026-11-24.json', import.meta.url);

check('at scale a legacy route with no fleet names the departures it cannot drive', () => {
    if (!existsSync(BASELINE_EXPORT)) return 'skipped: the baseline workspace export is not in this checkout (gitignored user data)';
    applyHydratedWorkspace(JSON.parse(readFileSync(BASELINE_EXPORT, 'utf8')));
    let operatorName = null;
    let most = -1;
    for (const [name, operator] of Object.entries(state.operators || {})) {
        const count = Object.values(operator.routes || {}).filter(route => route && route.service).length;
        if (count > most) { most = count; operatorName = name; }
    }
    const reports = new Map();
    for (const [routeKey, route] of Object.entries(state.operators[operatorName].routes)) {
        if (!route || !route.service) continue;
        reports.set(String(routeKey), dutyReport(route, route.service, DEFAULT_DUTY_RULES, {
            routeKey: `${operatorName}||${routeKey}`,
            dayTypeId: state.activeDayTypeId,
            verifyEscapes: true,
            // The shortfall this check names is a FLEET shortfall. A rest-aware plan would also give
            // the default bus a second driver, which is a different repair from the one being read.
            optimizeRest: false
        }));
    }
    // Every route in this workspace was saved before a fleet was an input, so every one is planned
    // around the default ONE bus and reports what that bus cannot drive. None of them is repaired by
    // inventing vehicles, and no route reads as feasible on a timetable it does not serve.
    const infeasible = [...reports.entries()].filter(([, report]) => !report.feasibility.ok)
        .map(([routeKey]) => routeKey);
    assert.deepEqual(infeasible.slice().sort(), [...reports.keys()].slice().sort(),
        `every legacy route must report its shortfall, got ${JSON.stringify(infeasible)}`);
    const f = reports.get('74').feasibility;
    assert.equal(f.verdict, 'infeasible');
    assert.equal(f.binding.kind, 'fleet', `binding kind is ${f.binding.kind}`);
    assert.equal(f.binding.key, 'fleetSize', `binding key is ${f.binding.key}`);
    assert.equal(f.binding.limit, 1, 'the owner\u2019s default is ONE bus');
    assert.equal(f.binding.worst, 15, `fifteen buses would drive it, verdict says ${f.binding.worst}`);
    assert.equal(f.binding.excess, 46, `46 departures have no bus, verdict says ${f.binding.excess}`);
    assert.equal(f.binding.affected, 46, `departures affected: ${f.binding.affected}`);
    assert.match(String(f.binding.detail), /46 departures of the timetable have no bus/);
    // The escapes are a bigger fleet or a shorter day; each one is re-planned, so a change that does
    // not clear the shortfall is marked rather than recommended.
    assert.equal(f.escapesVerified, true);
    assert.ok(f.escapes.some(escape => escape.id === 'add-vehicle'),
        `a fleet shortfall must offer more vehicles: ${f.escapes.map(escape => escape.id).join(', ')}`);
    assert.equal(f.escapes.every(escape => typeof escape.works === 'boolean'), true,
        'every escape was re-planned');
    // A route that DOES carry a fleet binds on the driver rules, not on the bus count.
    const withFleet = reports.get('9').feasibility;
    assert.equal(withFleet.binding.kind, 'rules', `route 9 has a fleet, so it binds ${withFleet.binding.kind}`);
    return `route 74 · fleet/fleetSize · 46 departures on the default one bus, 15 would drive them · every legacy route names its shortfall`;
});

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
