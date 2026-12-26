// observations.mjs — the rules the observed-loads table obeys.
//
//     node --import ./dev/register.mjs dev/checks/observations.mjs
//
// Standalone rather than folded into dev/checks.mjs because 2.4.4a is a self-contained slice: a
// schema step, a pure data module and one editor. The migration gate lives here too, because a
// migration is the one thing that must be asserted on every save path (AGENTS.md §2).
//
// What is pinned, in the order the feature fails:
//   1. normalisation — `5+` is a fact, not level 5; junk is refused, not repaired into a number;
//   2. the migration — absent stays absent (a v15 payload loads byte-identically) and a present
//      table is repaired, idempotently;
//   3. the payload — every save writes the key, empty for a workspace that has none;
//   4. validation — a departure the route's service does not produce, or a stop off that leg, is
//      refused with a reason, never silently dropped.

import '../env.mjs';                 // browser globals first: state.js is imported below
import assert from 'node:assert/strict';
import { state, SCHEMA_VERSION } from '../../state.js';
import { migrateWorkspacePayload, migrationVersions } from '../../workspaceMigrations.js';
import { buildWorkspacePayload } from '../../workspacePayload.js';
import { expandDepartures } from '../../serviceSchedule.js';
import {
    observationKey, parseObservationKey, normalizeObservation, normalizeObservations,
    persistObservation, addObservation, removeObservation, listObservations, coverage,
    routeLegs, validateObservation, OBSERVATION_PROVENANCE
} from '../../observations.js';

const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        results.push({ name, ok: false, note: e.message });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
    }
}

// A route with two legs, three stops each side of the end stop, and a 15-minute headway 07:00–10:00.
const ROUTE = {
    stopRefs: [
        { id: 's1' }, { id: 's2' }, { id: 's3', isEndStop: true },
        { id: 's4' }, { id: 's5' }
    ],
    service: { base: { mode: 'headway', headwayMin: 15, span: [420, 600], vehicleId: null } }
};
const SERVICE = ROUTE.service.base;

check('the key carries the identity, and reads back', () => {
    const key = observationKey('op', '39', 0, 'stop_12', 435);
    assert.equal(key, 'op||39||0||stop_12||435', key);
    assert.deepEqual(parseObservationKey(key),
        { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 'stop_12', departureMin: 435 });
    assert.equal(observationKey({ opKey: 'op', routeKey: '39', legIndex: 0, stopId: 'stop_12', departureMin: 435 }), key,
        'the row form and the positional form must build the same key');
    assert.equal(parseObservationKey('not a key'), null, 'a key with the wrong number of parts is not an observation');
    assert.equal(parseObservationKey('op||39||-1||s1||435'), null, 'a negative leg is not a leg');
    return key;
});

check('a row normalises to the persisted shape, and 5+ is never level 5', () => {
    const plain = normalizeObservation({ opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 435, level: 4, boardings: 37, alightings: 12 });
    assert.equal(plain.level, 4);
    assert.equal(plain.passUp, false);
    assert.equal(plain.provenance, OBSERVATION_PROVENANCE);
    assert.deepEqual(persistObservation(plain),
        { level: 4, passUp: false, boardings: 37, alightings: 12, provenance: 'observed' },
        'the persisted value carries no identity: the key already has it');

    const passUp = normalizeObservation({ opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 450, level: '5+' });
    assert.equal(passUp.level, null, '5+ must NOT become level 5');
    assert.equal(passUp.passUp, true, '5+ is the pass-up fact');
    assert.deepEqual(persistObservation(passUp), { level: null, passUp: true, provenance: 'observed' },
        '5+ round-trips as level null + passUp');

    const flagged = normalizeObservation({ opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 450, level: 5, passUp: true });
    assert.equal(flagged.level, null, 'a pass-up with a level is still a pass-up, not level 5');

    // Level 5 on its own is a legal observation: the model produces it for a full bus with nobody
    // refused (demandLevels.assessLoad), so it is not the same statement as 5+.
    const full = normalizeObservation({ opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 450, level: 5 });
    assert.equal(full.level, 5);
    assert.equal(full.passUp, false);

    // Absent counts mean NOT COUNTED, never zero.
    assert.ok(!('boardings' in persistObservation({ opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 435, level: 3 })));
    return '4 stays 4, 5+ is passUp with no level, absent is not zero';
});

check('junk is refused, never repaired into a number', () => {
    const base = { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 435, level: 4 };
    const rejects = [
        [{ ...base, level: 0 }, 'level below the scale'],
        [{ ...base, level: 6 }, 'level above the scale'],
        [{ ...base, level: 'about four' }, 'text as a level'],
        [{ ...base, level: undefined }, 'no level at all'],
        [{ ...base, departureMin: 435.5 }, 'a fractional departure minute'],
        [{ ...base, departureMin: -15 }, 'a negative departure minute'],
        [{ ...base, departureMin: 1500 }, 'a departure outside the day'],
        [{ ...base, boardings: -1 }, 'a negative count'],
        [{ ...base, boardings: 2.5 }, 'half a passenger'],
        [{ ...base, legIndex: 1.2 }, 'a fractional leg'],
        [{ ...base, stopId: '' }, 'no stop'],
        [{ ...base, key: 'nonsense' }, 'an unreadable key']
    ];
    for (const [row, why] of rejects) {
        assert.equal(normalizeObservation(row), null, `must be refused: ${why}`);
    }
    assert.equal(normalizeObservation(null), null);
    assert.equal(normalizeObservation([]), null);

    // A clock string is a legal way to say the departure (the editor's time input produces one).
    const clock = normalizeObservation({ ...base, departureMin: '07:15' });
    assert.equal(clock.departureMin, 435, `a clock must be read as minutes, got ${clock && clock.departureMin}`);
    return `${rejects.length} illegal rows refused, a clock string accepted`;
});

check('a map normalises, and adding the same departure twice REPLACES it', () => {
    const row = { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 435, level: 3, boardings: 11 };
    const first = addObservation({}, row);
    assert.ok(first.ok, first.reason);
    assert.equal(Object.keys(first.observations).length, 1);

    const again = addObservation(first.observations, { ...row, level: 4, boardings: 19 });
    assert.ok(again.ok);
    assert.equal(Object.keys(again.observations).length, 1, 'the key is the identity: observing the same bus again replaces, it does not add');
    assert.equal(again.observations[again.key].level, 4);

    // PURE: the input map is never mutated, which is what makes Cancel free.
    assert.equal(first.observations[again.key].level, 3, 'addObservation must not mutate the map it was given');

    const removed = removeObservation(again.observations, again.key);
    assert.equal(removed.removed, true);
    assert.equal(Object.keys(removed.observations).length, 0);
    assert.equal(Object.keys(again.observations).length, 1, 'removeObservation must not mutate the map it was given');

    // A repaired map drops what cannot be repaired and keeps what can.
    const repaired = normalizeObservations({
        [observationKey('op', '39', 0, 's1', 435)]: { level: 4, passUp: false, provenance: 'observed' },
        [observationKey('op', '39', 0, 's1', 450)]: { level: 9, passUp: false },
        'garbage-key': { level: 3 },
        [observationKey('op', '39', 0, 's2', 465)]: { level: null, passUp: true, boardings: 4, provenance: 'observed' }
    });
    assert.equal(Object.keys(repaired).length, 2, JSON.stringify(repaired));
    assert.equal(repaired[observationKey('op', '39', 0, 's2', 465)].passUp, true);
    assert.equal(normalizeObservations(undefined).constructor, Object);
    assert.equal(Object.keys(normalizeObservations(undefined)).length, 0);
    return 'replace-not-add, both functions pure, 2 of 4 rows survive repair';
});

check('listing and coverage read the table back in reading order', () => {
    const rows = [
        { opKey: 'op', routeKey: '39', legIndex: 1, stopId: 's5', departureMin: 435, level: 2 },
        { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 435, level: 4 },
        { opKey: 'op', routeKey: '40', legIndex: 0, stopId: 's1', departureMin: 500, level: null, passUp: true }
    ];
    let map = {};
    for (const row of rows) {
        const added = addObservation(map, row);
        assert.ok(added.ok, added.reason);
        map = added.observations;
    }
    const all = listObservations(map);
    assert.equal(all.length, 3);
    assert.deepEqual(all.map(r => `${r.routeKey}/${r.legIndex}/${r.departureMin}`), ['39/0/435', '39/1/435', '40/0/500'],
        JSON.stringify(all.map(r => `${r.routeKey}/${r.legIndex}/${r.departureMin}`)));
    assert.equal(listObservations(map, { routeKey: '39' }).length, 2);
    assert.equal(listObservations(map, { passUp: true }).length, 1, 'the pass-up filter is the 5+ rows');

    const cov = coverage(map);
    assert.equal(cov.count, 3);
    assert.deepEqual(cov.routes, ['op||39', 'op||40']);
    assert.equal(cov.departures, 2, 'two distinct departure minutes were watched');
    return `${cov.count} observations across ${cov.routes.length} routes, ${cov.departures} departures`;
});

check('the legs of a route close at its end stops, and the end stop is shared', () => {
    const legs = routeLegs(ROUTE);
    assert.equal(legs.length, 2, JSON.stringify(legs));
    assert.deepEqual(legs[0], { legIndex: 0, stops: ['s1', 's2', 's3'] });
    assert.deepEqual(legs[1], { legIndex: 1, stops: ['s3', 's4', 's5'] },
        'the end stop closes one leg and opens the next: it is one place the bus stands');
    assert.deepEqual(routeLegs({ stopRefs: [{ id: 'a' }, { id: 'b' }] }), [{ legIndex: 0, stops: ['a', 'b'] }],
        'a route with no marked end stop is one leg');
    assert.deepEqual(routeLegs({ stopRefs: [] }), []);
    return 'two legs, shared end stop, one leg when nothing is marked';
});

check('a departure the service does not produce is refused, and so is a stop off the leg', () => {
    const ok = validateObservation(
        { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's2', departureMin: 435, level: 4 },
        { route: ROUTE, service: SERVICE });
    assert.equal(ok.ok, true, ok.reason);
    assert.equal(ok.value.provenance, 'observed');

    const impossible = validateObservation(
        { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's2', departureMin: 433, level: 4 },
        { route: ROUTE, service: SERVICE });
    assert.equal(impossible.ok, false, 'a departure the service does not run must be refused');
    assert.match(impossible.reason, /no departure at 07:13/, impossible.reason);

    const offLeg = validateObservation(
        { opKey: 'op', routeKey: '39', legIndex: 1, stopId: 's1', departureMin: 435, level: 4 },
        { route: ROUTE, service: SERVICE });
    assert.equal(offLeg.ok, false, 'a stop that is not on that leg must be refused');
    assert.match(offLeg.reason, /not on leg 2/, offLeg.reason);

    const noLeg = validateObservation(
        { opKey: 'op', routeKey: '39', legIndex: 7, stopId: 's1', departureMin: 435, level: 4 },
        { route: ROUTE, service: SERVICE });
    assert.equal(noLeg.ok, false);
    assert.match(noLeg.reason, /does not exist/, noLeg.reason);

    const noService = validateObservation(
        { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 435, level: 4 },
        { route: ROUTE });
    assert.equal(noService.ok, false);
    assert.match(noService.reason, /no service/, noService.reason);

    const noRoute = validateObservation(
        { opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: 435, level: 4 }, {});
    assert.equal(noRoute.ok, false);
    assert.match(noRoute.reason, /not found/, noRoute.reason);

    // The departures the check accepts are exactly the ones expandDepartures produces.
    const produced = expandDepartures(SERVICE).out;
    for (const minute of produced) {
        const checked = validateObservation({ opKey: 'op', routeKey: '39', legIndex: 0, stopId: 's1', departureMin: minute, level: 1 }, { route: ROUTE, service: SERVICE });
        assert.equal(checked.ok, true, `${minute} is a real departure: ${checked.reason}`);
    }
    return 'refusals carry a reason; every produced departure is accepted';
});

check('a v15 payload loads byte-identically: the migration does not invent the key', () => {
    assert.equal(SCHEMA_VERSION, 42, `SCHEMA_VERSION is ${SCHEMA_VERSION}`);
    const versions = migrationVersions();
    // The chain is contiguous from v4 to the step below the current schema: a
    // missing step would strand every payload saved before it.
    assert.deepEqual(versions, Array.from({ length: SCHEMA_VERSION - 4 }, (_, i) => i + 4),
        JSON.stringify(versions));

    const v15 = {
        schemaVersion: 15,
        workspaceName: 'baseline',
        stopDatabase: { s1: { lat: 54.7, lon: 55.9, name: 'A' } },
        // What a real v15 save carries: fareCollection was materialised on every route by the v12
        // step, so a v15 file that lacks it is not a v15 file. (The unconditional repair would add
        // it — correctly — which is why the fixture states it rather than testing a fiction.)
        operators: { op: { routes: { '39': { stopRefs: [{ id: 's1' }], fareCollection: 'exit' } } } },
        deterrence: { form: 'peaked', peakMin: null, decay: null }
    };
    const before = JSON.stringify(v15);
    const after = migrateWorkspacePayload(JSON.parse(before));
    assert.equal(after.schemaVersion, SCHEMA_VERSION, `schemaVersion ${after.schemaVersion}`);
    assert.ok(!('observations' in after), 'a v15 payload must NOT gain an observations key');
    assert.ok(!('dutyRules' in after), 'a v15 payload must NOT gain a dutyRules key');
    // Nothing else may move either: every field the old file HAD survives unchanged.
    // One intended exception since this check was written: the v23 step materialises
    // startBoundaries/endBoundaries on every route (first=starting, last=ending are the
    // defaults a boundary-less route always behaved as), and the v31 step materialises
    // `mode: 'bus'` on every route, and the v32 step materialises `number` and `name`.
    // Those new keys are stripped
    // from the migrated side before comparing, so the pin still fails if a step ever
    // rewrites a value the file actually carried.
    for (const key of Object.keys(v15)) {
        if (key === 'schemaVersion') continue;
        const migrated = JSON.parse(JSON.stringify(after[key]));
        if (key === 'operators') {
            for (const op of Object.values(migrated)) {
                for (const route of Object.values(op.routes || {})) {
                    delete route.startBoundaries;
                    delete route.endBoundaries;
                    delete route.mode;
                    delete route.number;
                    delete route.name;
                    delete route.scope;
                    delete route.uid;
                }
            }
        }
        assert.equal(JSON.stringify(migrated), JSON.stringify(v15[key]), `${key} moved during the v15 -> v${SCHEMA_VERSION} migration`);
    }
    return `v15 -> v${SCHEMA_VERSION}: version only, no observations/dutyRules key, no field moved`;
});

check('a present table is repaired, and the migration is idempotent', () => {
    const payload = {
        schemaVersion: 15,
        stopDatabase: {}, operators: {},
        observations: {
            'op||39||0||stop_12||435': { level: 4, passUp: false, boardings: 37, alightings: 12, provenance: 'observed' },
            'op||39||0||stop_12||450': { level: null, passUp: true, provenance: 'observed' },
            'op||39||0||stop_12||460': { level: 5, passUp: true, provenance: 'observed' },     // 5+ written as 5
            'op||39||0||stop_12||470': { level: 9, passUp: false },                             // no legal level
            'nonsense': { level: 4 }                                                            // unreadable key
        }
    };
    const after = migrateWorkspacePayload(JSON.parse(JSON.stringify(payload)));
    const keys = Object.keys(after.observations).sort();
    assert.deepEqual(keys, ['op||39||0||stop_12||435', 'op||39||0||stop_12||450', 'op||39||0||stop_12||460'],
        JSON.stringify(keys));
    assert.equal(after.observations['op||39||0||stop_12||450'].passUp, true);
    assert.equal(after.observations['op||39||0||stop_12||460'].level, null, '5+ stored as 5 must be repaired to no level');
    assert.equal(after.observations['op||39||0||stop_12||460'].passUp, true);
    for (const key of keys) {
        assert.equal(after.observations[key].provenance, 'observed', 'provenance is always observed');
    }

    // Idempotent: a second pass changes nothing, byte for byte.
    const twice = migrateWorkspacePayload(JSON.parse(JSON.stringify(after)));
    assert.equal(JSON.stringify(twice), JSON.stringify(after), 'a second migration must change nothing');

    // …and so is loading it again through a payload that is already at v16.
    const reloaded = migrateWorkspacePayload(JSON.parse(JSON.stringify(after)));
    assert.equal(JSON.stringify(reloaded.observations), JSON.stringify(after.observations));
    return 'unreadable keys and illegal levels dropped, 5+ repaired, second pass byte-identical';
});

check('every save writes the key, and an empty table writes empty', () => {
    const saved = state.observations;
    try {
        state.observations = {};
        const blank = JSON.parse(JSON.stringify(buildWorkspacePayload()));
        assert.ok('observations' in blank, 'a blank save must still carry the key');
        assert.deepEqual(blank.observations, {}, 'and it must be empty, not null and not invented rows');
        assert.equal(blank.schemaVersion, SCHEMA_VERSION);

        state.observations = {
            [observationKey('op', '39', 0, 's1', 435)]: { level: 4, passUp: false, provenance: 'observed' }
        };
        const savedPayload = JSON.parse(JSON.stringify(buildWorkspacePayload()));
        assert.deepEqual(savedPayload.observations,
            { 'op||39||0||s1||435': { level: 4, passUp: false, provenance: 'observed' } },
            JSON.stringify(savedPayload.observations));

        // Round trip: what the payload writes is what the load path reads.
        const reloaded = migrateWorkspacePayload(JSON.parse(JSON.stringify(savedPayload)));
        assert.deepEqual(reloaded.observations, savedPayload.observations);
        assert.equal(coverage(reloaded.observations).count, 1);
    } finally {
        state.observations = saved;
    }
    return 'fresh save carries an empty observations map; a filled one round-trips';
});

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
