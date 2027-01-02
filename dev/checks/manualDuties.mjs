// manualDuties.mjs — the precise-mode duty model and its geometry, run without a browser.
//
//     node --import ./dev/register.mjs dev/checks/manualDuties.mjs

import '../env.mjs';
import assert from 'node:assert/strict';

const { normalizeService, validateService } = await import('../../serviceSchedule.js');
const { parseTimeList, buildDutyGeometry, slotOfDeparture, nextDutyId, dutiesFromPlan } = await import('../../manualDuties.js');
const { timetableTemplateCsv, parseTimetableCsv, rowsFromDuties, csvSafeFilename } = await import('../../timetableCsv.js');

let passed = 0;
function check(name, fn) {
    try {
        const note = fn();
        passed += 1;
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        console.log(`  FAIL  ${name}\n        ${e.message}`);
        process.exitCode = 1;
    }
}

// A tiny two-terminus offset table: first stop at 0, last at 40 min.
const choices = {
    usable: true,
    firstId: 'a',
    lastId: 'b',
    stopIds: ['a', 'b'],
    offsets: [0, 40],
    startChoices: ['a'],
    endChoices: ['b'],
    endStopIds: ['b'],
    startDeclared: ['a'],
    endDeclared: ['b']
};

check('a time list is sorted and past-midnight aware', () => {
    // 23:50 first, then a clock that goes backwards is the next day.
    assert.deepEqual(parseTimeList('23:50 06:00 06:20').minutes, [1430, 1800, 1820]);
    // A plain ascending day stays on today.
    assert.deepEqual(parseTimeList('06:00 06:20 23:50').minutes, [360, 380, 1430]);
});

check('a three- or four-digit clock is understood, a bare 7 is refused', () => {
    assert.deepEqual(parseTimeList('705 0705 07:05').minutes, [425, 425, 425]);
    assert.deepEqual(parseTimeList('7').bad, ['7']);
});

check('the precise timetable is the union of the duties', () => {
    const svc = normalizeService({
        mode: 'timetable',
        span: [360, 1200],
        vehicleId: 'v1',
        duties: [
            { id: 'D1', runs: [{ minute: 360, from: 'a', to: 'b' }, { minute: 420, from: 'a', to: 'b' }] },
            { id: 'D2', runs: [{ minute: 390, from: 'a', to: 'b' }] }
        ]
    });
    assert.deepEqual(svc.departures, [360, 390, 420], JSON.stringify(svc.departures));
    assert.deepEqual(svc.departureStarts, ['a', 'a', 'a']);
    assert.deepEqual(svc.departureEnds, ['b', 'b', 'b']);
    assert.equal(svc.duties.length, 2);
});

check('an empty duties array means an empty timetable', () => {
    const svc = normalizeService({ mode: 'timetable', span: [360, 1200], vehicleId: 'v1', duties: [] });
    assert.deepEqual(svc.departures, []);
});

check('a precise service with no duties field keeps its departures, even after a second normalise', () => {
    const svc = normalizeService({ mode: 'timetable', span: [360, 1200], vehicleId: 'v1', departures: [400, 460] });
    // Schema 29: a service that never used duties must not GAIN the fields, so an old payload
    // normalises to exactly its old shape.
    assert(!('dutiesMode' in svc) && !('duties' in svc), 'a plain timetable must not gain duty fields');
    assert.deepEqual(svc.departures, [400, 460]);
    // The engine normalises a service it was given; that must not turn the absence into "none".
    const again = normalizeService(svc);
    assert.deepEqual(again.departures, [400, 460]);
    assert(!('dutiesMode' in again) && !('duties' in again), 'a second normalise must not invent the pair');
});

check('a full-route run with a null FROM/TO uses the route ends', () => {
    const geo = buildDutyGeometry({ id: 'D1', runs: [{ minute: 360, from: null, to: null }] }, choices, {});
    assert.equal(geo.runs[0].start, 360);
    assert.equal(geo.runs[0].end, 400);
});

check('a typed departure at a mid-route FROM becomes the right slot', () => {
    assert.equal(slotOfDeparture(420, choices, 'b'), 380); // 07:00 at the far end is slot 06:20
    assert.equal(slotOfDeparture(420, choices, 'a'), 420);
});

check('a duty run reads its own clock from the slots', () => {
    const geo = buildDutyGeometry({ id: 'D1', runs: [{ minute: 360, from: 'a', to: 'b' }] }, choices, {});
    assert.equal(geo.runs[0].start, 360);
    assert.equal(geo.runs[0].end, 400);
    assert.equal(geo.runs[0].minutes, 40);
});

check('an overlap between runs is flagged red', () => {
    const geo = buildDutyGeometry({
        id: 'D1',
        runs: [{ minute: 360, from: 'a', to: 'b' }, { minute: 390, from: 'a', to: 'b' }]
    }, choices, {});
    assert.equal(geo.ok, false);
    assert.equal(geo.gaps[0].level, 'bad');
    assert.ok(geo.warnings[0].includes('overlap'), geo.warnings[0]);
});

check('a short stand is a warning, a long one can host a break', () => {
    const geo = buildDutyGeometry({
        id: 'D1',
        runs: [{ minute: 360, from: 'a', to: 'b' }, { minute: 415, from: 'a', to: 'b' }, { minute: 500, from: 'a', to: 'b' }]
    }, choices, { lunchMinMin: 30, lunchMaxMin: 120, specialBreakMin: 45 });
    assert.equal(geo.gaps[0].minutes, 15);
    assert.equal(geo.gaps[0].level, 'ok');
    assert.equal(geo.gaps[1].minutes, 45);
    assert.equal(geo.gaps[1].kind, 'special');
});

check('the next duty id does not collide', () => {
    assert.equal(nextDutyId([{ id: 'D1' }, { id: 'D3' }]), 'D4');
    assert.equal(nextDutyId([]), 'D1');
});

// ── Schema 29: the migration and the load repair ────────────────

const { migrateWorkspacePayload } = await import('../../workspaceMigrations.js');

function payloadWithService(service) {
    return {
        schemaVersion: 28,
        stopDatabase: { a: { lat: 54.7, lon: 55.9, name: 'A' }, b: { lat: 54.8, lon: 56.0, name: 'B' } },
        operators: {
            op: {
                routes: {
                    r: {
                        stopRefs: [{ id: 'a', isEndStop: true }, { id: 'b', isEndStop: true }],
                        service
                    }
                }
            }
        }
    };
}

check('a pre-v29 timetable keeps its exact keys and departures on load', () => {
    const raw = { mode: 'timetable', departures: [420, 450, 480] };
    const legacy = payloadWithService(raw);
    const after = migrateWorkspacePayload(legacy);
    // The load path wraps a bare spec in { base, byDayType }, exactly as it did before v29.
    const service = after.operators.op.routes.r.service.base;
    assert.deepEqual(Object.keys(service).sort(), Object.keys(normalizeService(raw)).sort(),
        'the key set must be the pre-v29 one');
    assert(!('duties' in service) && !('dutiesMode' in service), 'no duty fields may be invented');
    assert.deepEqual(service.departures, [420, 450, 480], `departures ${service.departures}`);
    assert.equal(service.mode, 'timetable');
    assert.deepEqual(service.span, normalizeService(raw).span);
});

check('a v29 duty-driven service derives its timetable from the runs', () => {
    const after = migrateWorkspacePayload(payloadWithService({
        mode: 'timetable',
        dutiesMode: true,
        departures: [999],
        duties: [
            { id: 'D1', runs: [{ minute: 400, from: 'a', to: 'b' }, { minute: 360, from: 'a', to: 'a' }] },
            { id: 'D2', runs: [{ minute: 420, from: 'a', to: 'b' }, { minute: 360, from: 'a', to: 'a' }] }
        ]
    }));
    const service = after.operators.op.routes.r.service.base;
    assert.deepEqual(service.departures, [360, 400, 420], `departures ${service.departures}`);
    assert.equal(service.duties.length, 2);
    assert.deepEqual(service.duties[0].runs.map(r => r.minute), [360, 400], 'runs are sorted');
    assert.equal(service.dutiesMode, true);
});

check('a service that is not duty-driven loses the duty fields, and keeps its departures', () => {
    const after = migrateWorkspacePayload(payloadWithService({
        mode: 'timetable', duties: [], dutiesMode: false, departures: [420, 450]
    }));
    const service = after.operators.op.routes.r.service.base;
    assert(!('duties' in service) && !('dutiesMode' in service), 'the pair must not persist');
    assert.deepEqual(service.departures, [420, 450]);
});

check('migrating a duty service twice changes nothing further', () => {
    const payload = payloadWithService({
        mode: 'timetable', dutiesMode: true, duties: [{ id: 'D1', runs: [{ minute: 360, from: 'a', to: 'b' }] }]
    });
    const once = JSON.stringify(migrateWorkspacePayload(payload));
    const twice = JSON.stringify(migrateWorkspacePayload(JSON.parse(once)));
    assert.equal(twice, once, 'the migration must be idempotent');
});

// ── Taking over a generated day's duties ────────────────────────

check('the plan’s duties are copied, a mid-route start keeps its slot, and a garage run is left out', () => {
    const report = {
        blocks: [
            { runs: [{ id: 'R1' }, { id: 'G1', garage: true }] }
        ],
        duties: [
            {
                id: 'D1',
                parts: [
                    // Leaves the far terminus at 06:40: the slot at the first stop is 06:00.
                    { runId: 'R1', startMinute: 400, fromStopId: 'b', toStopId: 'a' },
                    // The bus going home: no passenger, so no departure.
                    { runId: 'G1', startMinute: 300, fromStopId: 'a', toStopId: 'b' }
                ]
            },
            { id: 'D2', parts: [{ runId: 'R1', startMinute: 420, fromStopId: 'a', toStopId: 'b' }] }
        ]
    };
    const built = dutiesFromPlan(report, choices);
    assert.equal(built.duties.length, 2, 'both duties must be copied');
    assert.equal(built.runs, 2, `runs ${built.runs}`);
    assert.deepEqual(built.duties[0].runs[0], { minute: 360, from: 'b', to: 'a' },
        `the far-terminus run must become the 06:00 slot: ${JSON.stringify(built.duties[0].runs)}`);
    assert.equal(built.merged, 0);
});

check('a copied plan normalises back to exactly the runs it was copied from', () => {
    const report = {
        blocks: [{ runs: [{ id: 'R1' }] }],
        duties: [
            { id: 'D1', parts: [{ runId: 'R1', startMinute: 360, fromStopId: 'a', toStopId: 'b' }] },
            { id: 'D2', parts: [{ runId: 'R1', startMinute: 380, fromStopId: 'a', toStopId: 'b' }] }
        ]
    };
    const built = dutiesFromPlan(report, choices);
    const svc = normalizeService({ mode: 'timetable', span: [360, 600], duties: built.duties, dutiesMode: true });
    assert.deepEqual(svc.departures, [360, 380], JSON.stringify(svc.departures));
    assert.equal(svc.dutiesMode, true);
});

check('two runs at one minute from different stops stay two departures', () => {
    const report = {
        blocks: [{ runs: [{ id: 'R1' }] }],
        duties: [
            { id: 'D1', parts: [{ runId: 'R1', startMinute: 360, fromStopId: 'a', toStopId: 'b' }] },
            // 06:40 at the far terminus is the same 06:00 slot as the run from the first stop.
            { id: 'D2', parts: [{ runId: 'R1', startMinute: 400, fromStopId: 'b', toStopId: 'b' }] }
        ]
    };
    const built = dutiesFromPlan(report, choices);
    assert.equal(built.merged, 0, `an identical run must be the only one merged: ${built.merged}`);
    const svc = normalizeService({ mode: 'timetable', duties: built.duties, dutiesMode: true });
    assert.deepEqual(svc.departures, [360, 360], `both departures must survive: ${JSON.stringify(svc.departures)}`);
    assert.deepEqual(svc.departureStarts, ['a', 'b'],
        `each run must keep its own FROM: ${JSON.stringify(svc.departureStarts)}`);
});

check('an exactly repeated run is one departure, and it is counted', () => {
    const report = {
        blocks: [{ runs: [{ id: 'R1' }] }],
        duties: [
            { id: 'D1', parts: [{ runId: 'R1', startMinute: 360, fromStopId: 'a', toStopId: 'b' }] },
            { id: 'D2', parts: [{ runId: 'R1', startMinute: 360, fromStopId: 'a', toStopId: 'b' }] }
        ]
    };
    const built = dutiesFromPlan(report, choices);
    assert.equal(built.merged, 1, `merged ${built.merged}`);
    const svc = normalizeService({ mode: 'timetable', duties: built.duties, dutiesMode: true });
    assert.deepEqual(svc.departures, [360], `one departure: ${JSON.stringify(svc.departures)}`);
});

// ── Schema 29: no service on a day ──────────────────────────────

check('no service is a legal service with no departures', () => {
    const svc = normalizeService({ mode: 'timetable', noService: true, departures: [420, 450] });
    assert.equal(svc.noService, true);
    assert.deepEqual(svc.departures, [], `departures ${JSON.stringify(svc.departures)}`);
    assert.equal(validateService({ mode: 'timetable', noService: true }).ok, true, 'a no-service day must validate');
});

check('a day-type no-service override survives load, and the base keeps no flag', () => {
    const payload = payloadWithService({
        base: { mode: 'timetable', departures: [420, 450] },
        byDayType: { default: { mode: 'timetable', noService: true } }
    });
    const after = migrateWorkspacePayload(payload);
    const service = after.operators.op.routes.r.service;
    assert.deepEqual(service.base.departures, [420, 450]);
    assert(!('noService' in service.base), 'the base must not gain the flag');
    assert.equal(service.byDayType.default.noService, true);
    assert.deepEqual(service.byDayType.default.departures, []);
});

check('a service that is not marked no-service drops a stray flag, and keeps its departures', () => {
    const after = migrateWorkspacePayload(payloadWithService({
        mode: 'timetable', noService: false, departures: [420, 450]
    }));
    const service = after.operators.op.routes.r.service.base;
    assert(!('noService' in service));
    assert.deepEqual(service.departures, [420, 450]);
});

// ── CSV templates for duties ────────────────────────────────────

check('whole-route and single-duty CSV templates round-trip every duty run', () => {
    const route = { stopRefs: [{ id: 'a' }, { id: 'b' }] };
    const nameOf = (id) => id === 'a' ? 'Alpha' : 'Beta';
    const duties = [
        { id: 'D1', runs: [{ minute: 360, from: null, to: null }, { minute: 420, from: 'a', to: 'b' }] },
        { id: 'D2', runs: [{ minute: 390, from: 'a', to: 'b' }] }
    ];
    const rows = rowsFromDuties(duties, choices);
    const csv = timetableTemplateCsv(route, rows, choices, { duties, nameOf });
    assert(csv.includes('DUTIES — reference list') && csv.includes('Duty,From stop,Leaves From,To stop'),
        'the whole-route template must show duties and the Duty column');
    assert(csv.includes('D1,Alpha,06:00,Beta') && csv.includes('D2,Alpha,06:30,Beta'),
        'both duties must be visible in the run table');
    assert(csv.includes('Stop ID,Stop name,Can start,Can end'), 'the stop reference must be present');
    const parsed = parseTimetableCsv(csv, route, { choices, nameOf });
    assert(parsed.ok, `template must parse: ${parsed.errors.join('; ')}`);
    assert(parsed.duties.length === 2 && parsed.duties[0].id === 'D1' && parsed.duties[1].id === 'D2',
        `two duties expected, got ${JSON.stringify(parsed.duties)}`);
    assert(parsed.duties[0].runs.length === 2 && parsed.duties[1].runs.length === 1, 'run counts must survive');
    const single = timetableTemplateCsv(route, rowsFromDuties([duties[0]], choices), choices,
        { duties: [duties[0]], nameOf, defaultDutyId: 'D1' });
    assert(single.includes('D1,Alpha,06:00,Beta') && !single.includes('D2,'), 'a single-duty template must hold only D1');
    const one = parseTimetableCsv(single, route, { choices, nameOf, fixedDutyId: 'D1' });
    assert(one.ok && one.rows.length === 2 && one.rows[0].minute === 360, 'the single-duty file must parse into D1');
    const wrong = parseTimetableCsv(csv, route, { choices, nameOf, fixedDutyId: 'D1' });
    assert(!wrong.ok && /does not match D1/.test(wrong.errors[0]),
        `a whole-route file must be refused for a single duty: ${wrong.errors[0]}`);
    return 'whole route → 2 duties (2+1 runs); D1 template → 2 runs; D2 row refused for D1';
});

check('a missing Duty value is refused when the file names duties, and filenames stay safe', () => {
    const route = { stopRefs: [{ id: 'a' }, { id: 'b' }] };
    const nameOf = (id) => id === 'a' ? 'Alpha' : 'Beta';
    const csv = 'Duty,From stop,Leaves From,To stop\nD1,Alpha,06:00,Beta\n,Alpha,06:15,Beta\n';
    const parsed = parseTimetableCsv(csv, route, { choices, nameOf });
    assert(!parsed.ok && /Duty is blank/.test(parsed.errors[0]),
        `a blank duty among named ones must be refused: ${parsed.errors[0]}`);
    assert(csvSafeFilename('Route 39 / Shift', 'duty_D1_template') === 'Route_39_Shift_duty_D1_template.csv',
        `filename got ${csvSafeFilename('Route 39 / Shift', 'duty_D1_template')}`);
    return 'blank Duty refused; filename Route_39_Shift_duty_D1_template.csv';
});

console.log(`\n${passed} checks passed`);
