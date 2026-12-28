// modes.mjs — the transit mode list and schema 31 (route and vehicle `mode`).
//
//     node --import ./dev/register.mjs dev/checks/modes.mjs
//
// Step 1 of the mode expansion: the pure list in transitModes.js. Step 2: the field on
// every route and every vehicle model, set to 'bus' by migration for every existing
// workspace. Nothing in the model reads the field yet, so no number moves.

import '../env.mjs';
import assert from 'node:assert/strict';
import { SCHEMA_VERSION } from '../../state.js';
import {
    TRANSIT_MODES, DEFAULT_TRANSIT_MODE, MODE_LABELS, MODE_GEOMETRY_GROUP,
    isTransitMode, normalizeMode, modeLabel, modeGeometryGroup, routeModeLocked, stopTypeForMode, modePillHtml
} from '../../transitModes.js';
import { migrateWorkspacePayload, migrationVersions } from '../../workspaceMigrations.js';
import {
    normalizeVehicle, validateVehicle, vehiclesForMode, defaultVehicleForMode,
    vehicleMatchesMode, vehicleModeProblem
} from '../../operatingModel.js';
import { normalizeRouteNumber, normalizeRouteName, normalizeRouteScope, routeTitle, routeNumberConflict, freeRouteKey } from '../../routeIdentity.js';
import { segmentKey, splitSegmentKey, normalizeSegmentTimes } from '../../segmentTimes.js';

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

check('the mode list is the six agreed modes, bus first', () => {
    assert.deepEqual(TRANSIT_MODES, ['bus', 'trolleybus', 'tram', 'railroad', 'subway', 'ferry']);
    assert.equal(DEFAULT_TRANSIT_MODE, 'bus');
    assert.equal(new Set(TRANSIT_MODES).size, TRANSIT_MODES.length, 'modes must be unique');
    for (const mode of TRANSIT_MODES) {
        assert.equal(isTransitMode(mode), true, `${mode} must be a mode`);
        assert.equal(typeof MODE_LABELS[mode], 'string', `${mode} needs a label`);
        assert.ok(MODE_LABELS[mode].length > 0, `${mode} label is empty`);
        assert.ok(MODE_GEOMETRY_GROUP[mode] === 'road' || MODE_GEOMETRY_GROUP[mode] === 'line',
            `${mode} has geometry group ${MODE_GEOMETRY_GROUP[mode]}`);
    }
    assert.equal(modeGeometryGroup('bus'), 'road');
    assert.equal(modeGeometryGroup('trolleybus'), 'road');
    for (const mode of ['tram', 'railroad', 'subway', 'ferry']) {
        assert.equal(modeGeometryGroup(mode), 'line', `${mode} must use its own line`);
    }
    return 'six modes; bus and trolleybus share the road group; four modes use a line';
});

check('a new stop takes the route mode, and road routes and orphans stay bus', () => {
    assert.equal(stopTypeForMode('bus'), 'bus');
    assert.equal(stopTypeForMode('trolleybus'), 'bus');
    assert.equal(stopTypeForMode('tram'), 'tram');
    assert.equal(stopTypeForMode('railroad'), 'railroad');
    assert.equal(stopTypeForMode('subway'), 'subway');
    assert.equal(stopTypeForMode('ferry'), 'ferry');
    assert.equal(stopTypeForMode(null), 'bus', 'no route is an orphan bus stop');
    assert.equal(stopTypeForMode(undefined), 'bus');
    assert.equal(stopTypeForMode('junk'), 'bus');
    return 'rail and water routes keep their own stop kind; road routes and orphans are bus';
});

check('normalizeMode keeps a valid mode and repairs junk to bus', () => {
    for (const mode of TRANSIT_MODES) {
        assert.equal(normalizeMode(mode), mode, `${mode} must round-trip`);
        assert.equal(isTransitMode(mode), true);
    }
    for (const bad of [undefined, null, '', 'BUS', 'metro', 42, {}, []]) {
        assert.equal(normalizeMode(bad), 'bus', `${JSON.stringify(bad)} must become bus`);
        assert.equal(isTransitMode(bad), false, `${JSON.stringify(bad)} is not a mode`);
    }
    assert.equal(normalizeMode('nonsense', 'tram'), 'tram', 'a valid fallback must be used');
    assert.equal(normalizeMode('tram', 'nonsense'), 'tram', 'a valid mode must beat a junk fallback');
    assert.equal(normalizeMode('nonsense', 'nonsense'), 'bus', 'junk fallback falls back to bus');
    assert.equal(modeLabel('trolleybus'), 'Trolleybus');
    assert.equal(modeLabel('junk'), 'Bus');
    assert.equal(modeGeometryGroup('unknown'), 'road');
    return 'valid modes kept, every junk form becomes bus, normaliser is idempotent';
});

check('a route mode pill shows the mode key and label; junk becomes Bus', () => {
    const bus = modePillHtml('bus');
    assert.match(bus, /class="mode-badge"/);
    assert.match(bus, /data-mode-key="bus"/);
    assert.match(bus, />Bus</);
    const tram = modePillHtml('tram');
    assert.match(tram, /data-mode-key="tram"/);
    assert.match(tram, />Tram</);
    const junk = modePillHtml('junk');
    assert.match(junk, /data-mode-key="bus"/);
    assert.match(junk, />Bus</);
    return 'pill shows the mode key and translated label; junk becomes Bus';
});

check('a vehicle model carries mode bus by default and keeps a valid one', () => {
    const plain = normalizeVehicle({ seated: 30, capacity: 66 });
    assert.equal(plain.mode, 'bus');
    assert.deepEqual(Object.keys(plain).sort(), ['capacity', 'id', 'mode', 'name', 'note', 'seated']);
    assert.equal(normalizeVehicle({ seated: 30, capacity: 66, mode: 'tram' }).mode, 'tram');
    assert.equal(normalizeVehicle({ seated: 30, capacity: 66, mode: 'junk' }).mode, 'bus');
    return 'vehicle shape gains only mode; missing and junk become bus';
});

check('vehicle pickers use the route mode, and a wrong-mode vehicle is refused', () => {
    const bus = normalizeVehicle({ id: 'b1', name: 'Bus', seated: 30, capacity: 66, mode: 'bus' });
    const tram = normalizeVehicle({ id: 't1', name: 'Tram', seated: 40, capacity: 90, mode: 'tram' });
    const library = [bus, tram, normalizeVehicle({ id: 't2', name: 'Tram 2', seated: 30, capacity: 70, mode: 'tram' })];
    const buses = vehiclesForMode(library, 'bus');
    const trams = vehiclesForMode(library, 'tram');
    assert.deepEqual(buses.map(v => v.id), ['b1']);
    assert.deepEqual(trams.map(v => v.id), ['t1', 't2']);
    assert.equal(vehiclesForMode(library, 'ferry').length, 0, 'a mode with no models has an empty list');
    assert.equal(defaultVehicleForMode(library, 'tram').id, 't1', 'the default is the first model of the mode');
    assert.equal(defaultVehicleForMode(library, 'ferry'), null, 'no model of the mode means no default');
    assert.equal(vehicleMatchesMode(bus, 'bus'), true);
    assert.equal(vehicleMatchesMode(bus, 'tram'), false);
    assert.equal(vehicleModeProblem(tram, 'tram'), null);
    assert.match(vehicleModeProblem(bus, 'tram'), /Bus vehicle, not a Tram vehicle/);
    assert.equal(vehicleModeProblem(null, 'tram'), null, 'no vehicle is not a mode problem');
    assert.equal(validateVehicle(bus, 'bus').ok, true, 'a matching vehicle passes');
    const wrong = validateVehicle(bus, 'tram');
    assert.equal(wrong.ok, false, 'a wrong-mode vehicle must be refused');
    assert.ok(wrong.errors.some(e => /not a Tram vehicle/.test(e)), JSON.stringify(wrong.errors));
    return 'models filtered by mode, default is first of the mode, wrong mode refused';
});

check('a route mode locks once the route has stops or a line', () => {
    assert.equal(routeModeLocked(null), false);
    assert.equal(routeModeLocked({}), false);
    assert.equal(routeModeLocked({ stopRefs: [] }), false, 'an empty route may still change its mode');
    assert.equal(routeModeLocked({ stopRefs: [{ id: 's1' }] }), true, 'a route with a stop is locked');
    assert.equal(routeModeLocked({ stopRefs: [], lineId: null }), false);
    assert.equal(routeModeLocked({ stopRefs: [], lineId: 'line1' }), true, 'a route with a line is locked');
    return 'empty route free, stops lock, line locks';
});

check('schema v31: every route and vehicle gets mode bus, and nothing else moves', () => {
    assert.equal(SCHEMA_VERSION, 43, `SCHEMA_VERSION is ${SCHEMA_VERSION}`);
    const versions = migrationVersions();
    assert.equal(versions[0], 4);
    assert.equal(versions[versions.length - 1], 42, 'the last migration key must be 42');
    for (let i = 1; i < versions.length; i++) {
        assert.equal(versions[i], versions[i - 1] + 1, `gap in the migration history at ${versions[i]}`);
    }

    const before = {
        schemaVersion: 30,
        workspaceName: 'baseline',
        stopDatabase: { s1: { lat: 54.7, lon: 55.9, name: 'A' } },
        operators: { op: { routes: {
            '39': { stopRefs: [{ id: 's1' }], fareCollection: 'exit', note: 'kept' },
            future: { stopRefs: [], mode: 'tram' }
        } } },
        vehicleLibrary: [
            { id: 'veh1', name: 'Bus', seated: 30, capacity: 66, note: null },
            { id: 'veh2', name: 'Tram', mode: 'tram', seated: 40, capacity: 90, note: 'keep' }
        ]
    };
    const after = migrateWorkspacePayload(JSON.parse(JSON.stringify(before)));
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    const route = after.operators.op.routes['39'];
    assert.equal(route.mode, 'bus', 'a route with no mode must get bus');
    assert.equal(route.fareCollection, 'exit');
    assert.equal(route.note, 'kept');
    assert.equal(route.stopRefs[0].id, 's1');
    assert.equal(after.operators.op.routes.future.mode, 'tram', 'a valid stored mode must survive');
    assert.equal(after.vehicleLibrary[0].mode, 'bus', 'a vehicle with no mode must get bus');
    assert.equal(after.vehicleLibrary[1].mode, 'tram', 'a valid vehicle mode must survive');
    assert.equal(after.vehicleLibrary[0].seated, 30);
    assert.equal(after.vehicleLibrary[1].note, 'keep');
    assert.equal(JSON.stringify(after.stopDatabase), JSON.stringify(before.stopDatabase));

    const twice = migrateWorkspacePayload(JSON.parse(JSON.stringify(after)));
    assert.equal(JSON.stringify(twice), JSON.stringify(after), 'a second pass must change nothing');

    // Junk is repaired on any load path, even a payload already stamped 31.
    const junk = migrateWorkspacePayload({
        schemaVersion: 31,
        operators: { op: { routes: { r: { stopRefs: [], mode: 'flying' } } } },
        vehicleLibrary: [{ id: 'v', name: 'V', mode: 42, seated: 1, capacity: 1 }]
    });
    assert.equal(junk.operators.op.routes.r.mode, 'bus');
    assert.equal(junk.vehicleLibrary[0].mode, 'bus');
    return 'mode bus on existing routes and vehicles, valid modes kept, other fields untouched, idempotent';
});

check('a route title shows the number first, then the name when present', () => {
    assert.equal(normalizeRouteNumber('  39  '), '39');
    assert.equal(normalizeRouteNumber('', '39'), '39');
    assert.equal(normalizeRouteNumber(null, '7'), '7');
    assert.equal(normalizeRouteNumber('  ', ''), '');
    assert.equal(normalizeRouteName('  Airport Express  '), 'Airport Express');
    assert.equal(normalizeRouteName(null), '');
    assert.equal(routeTitle({ number: '39', name: 'Airport Express' }, '39'), '39 — Airport Express');
    assert.equal(routeTitle({ number: '39', name: '' }, '39'), '39');
    assert.equal(routeTitle({}, '39'), '39', 'a route with no stored number falls back to its key');
    assert.equal(routeTitle({ name: 'Only a name' }, '39'), '39 — Only a name');
    return 'number trimmed, name trimmed, title is number — name or number alone';
});

check('schema v32: old route label becomes the number, the name starts empty, and nothing else moves', () => {
    const before = {
        schemaVersion: 31,
        stopDatabase: { s1: { lat: 54.7, lon: 55.9, name: 'A' } },
        operators: { op: { routes: {
            '39': { stopRefs: [{ id: 's1' }], mode: 'bus', fareCollection: 'exit' },
            '7': { stopRefs: [], mode: 'bus', name: 'Airport Express' }
        } } }
    };
    const after = migrateWorkspacePayload(JSON.parse(JSON.stringify(before)));
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    const r39 = after.operators.op.routes['39'];
    assert.equal(r39.number, '39', 'a route with no stored name takes its key as the number');
    assert.equal(r39.name, '', 'the new name starts empty');
    assert.equal(r39.mode, 'bus');
    assert.equal(r39.fareCollection, 'exit');
    assert.equal(r39.stopRefs[0].id, 's1');
    const r7 = after.operators.op.routes['7'];
    assert.equal(r7.number, 'Airport Express', 'a stored old name moves to number');
    assert.equal(r7.name, '', 'and the new name starts empty');
    assert.equal(routeTitle(r7, '7'), 'Airport Express');
    assert.equal(JSON.stringify(after.stopDatabase), JSON.stringify(before.stopDatabase));
    // A second pass changes nothing; a payload already at 32 with a junk name is repaired.
    const twice = migrateWorkspacePayload(JSON.parse(JSON.stringify(after)));
    assert.equal(JSON.stringify(twice), JSON.stringify(after));
    const junk = migrateWorkspacePayload({ schemaVersion: 32, operators: { op: { routes: { r: { name: 42 } } } } });
    assert.equal(junk.operators.op.routes.r.number, 'r');
    assert.equal(junk.operators.op.routes.r.name, '');
    return 'v31 -> v32: number from old label or key, name empty, other fields untouched, idempotent';
});

check('schema v33: typed link times carry the mode, and a legacy key becomes bus', () => {
    assert.equal(segmentKey('a', 'b'), 'bus|a||b');
    assert.equal(segmentKey('a', 'b', 'trolleybus'), 'trolleybus|a||b');
    assert.deepEqual(splitSegmentKey('bus|a||b'), { mode: 'bus', fromStopId: 'a', toStopId: 'b' });
    assert.deepEqual(splitSegmentKey('tram|a||b'), { mode: 'tram', fromStopId: 'a', toStopId: 'b' });
    assert.deepEqual(splitSegmentKey('a||b'), { mode: 'bus', fromStopId: 'a', toStopId: 'b' }, 'a legacy key is bus');
    const clean = normalizeSegmentTimes({ 'a||b': 7, 'tram|a||b': 9, 'bus|b||a': 4 });
    assert.equal(clean['bus|a||b'], 7, 'a legacy key is rewritten with the bus prefix');
    assert.equal(clean['tram|a||b'], 9, 'a mode key keeps its mode and its own time');
    assert.equal(clean['bus|b||a'], 4);
    assert.equal(JSON.stringify(normalizeSegmentTimes(clean)), JSON.stringify(clean), 'idempotent');

    const before = {
        schemaVersion: 32,
        segmentTimes: { 's1||s2': 12, 'tram|s1||s2': 8 },
        operators: { op: { routes: { r: { stopRefs: [] } } } },
        vehicleLibrary: []
    };
    const after = migrateWorkspacePayload(JSON.parse(JSON.stringify(before)));
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    assert.equal(after.segmentTimes['bus|s1||s2'], 12, 'an old bus link keeps its minutes under the bus prefix');
    assert.equal(after.segmentTimes['tram|s1||s2'], 8, 'a tram link keeps its own minutes');
    assert.ok(!('s1||s2' in after.segmentTimes), 'the unprefixed key is gone');
    const twice = migrateWorkspacePayload(JSON.parse(JSON.stringify(after)));
    assert.equal(JSON.stringify(twice), JSON.stringify(after), 'a second pass changes nothing');
    return 'legacy key -> bus|, mode keys kept separate, values unchanged, idempotent';
});

check('schema v42: old routes become municipal, intermunicipal survives at v42, and no other field moves', () => {
    assert.equal(SCHEMA_VERSION, 43, `SCHEMA_VERSION is ${SCHEMA_VERSION}`);
    assert.equal(normalizeRouteScope('municipal'), 'municipal');
    assert.equal(normalizeRouteScope('intermunicipal'), 'intermunicipal');
    assert.equal(normalizeRouteScope('junk'), 'municipal', 'junk scope falls back to municipal');
    assert.equal(normalizeRouteScope(null), 'municipal', 'missing scope falls back to municipal');
    const before = {
        schemaVersion: 41,
        stopDatabase: { s1: { lat: 54.7, lon: 55.9, name: 'A' } },
        operators: { Op: { routes: {
            A: { stopRefs: [{ id: 's1' }], mode: 'bus', number: 'A', name: '', fareCollection: 'exit', color: '0d6efd', note: 'kept' },
            B: { stopRefs: [] }
        } } },
        scenarioBase: { operators: { Op: { routes: {
            A: { stopRefs: [], scope: 'intermunicipal' },
            B: { stopRefs: [] }
        } } } },
        scenarios: [{ id: 'sc1', name: 'Copy', patch: { operators: { Op: { routes: { A: { stopRefs: [] } } } } } }],
        scenarioBar: { activeId: 'sc1', previous: { activeId: 'baseline', label: 'Base', patch: { operators: { Op: { routes: { B: { stopRefs: [] } } } } } } }
    };
    const after = migrateWorkspacePayload(JSON.parse(JSON.stringify(before)));
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    const route = after.operators.Op.routes.A;
    assert.equal(route.scope, 'municipal', 'an old live route becomes municipal');
    assert.equal(after.operators.Op.routes.B.scope, 'municipal', 'every old live route becomes municipal');
    assert.equal(route.note, 'kept', 'other route fields survive');
    assert.equal(route.mode, 'bus');
    assert.equal(route.number, 'A');
    assert.equal(route.fareCollection, 'exit');
    assert.equal(route.color, '0d6efd');
    assert.equal(after.scenarioBase.operators.Op.routes.A.scope, 'municipal', 'old scenario base routes become municipal even with another value');
    assert.equal(after.scenarioBase.operators.Op.routes.B.scope, 'municipal');
    assert.equal(after.scenarios[0].patch.operators.Op.routes.A.scope, 'municipal', 'old scenario patch routes become municipal');
    assert.equal(after.scenarioBar.previous.patch.operators.Op.routes.B.scope, 'municipal', 'old scenario rollback routes become municipal');
    assert.equal(JSON.stringify(after.stopDatabase), JSON.stringify(before.stopDatabase), 'stop data must not move');
    const twice = migrateWorkspacePayload(JSON.parse(JSON.stringify(after)));
    assert.equal(JSON.stringify(twice), JSON.stringify(after), 'a second v42 pass must change nothing');

    const current = migrateWorkspacePayload({
        schemaVersion: 42,
        operators: { Op: { routes: {
            A: { stopRefs: [], scope: 'intermunicipal' },
            B: { stopRefs: [], scope: 'junk' },
            C: { stopRefs: [] }
        } } },
        scenarioBase: { operators: { Op: { routes: { A: { stopRefs: [], scope: 'intermunicipal' } } } } }
    });
    assert.equal(current.operators.Op.routes.A.scope, 'intermunicipal', 'a v42 intermunicipal route must survive');
    assert.equal(current.operators.Op.routes.B.scope, 'municipal', 'junk scope on v42 is repaired to municipal');
    assert.equal(current.operators.Op.routes.C.scope, 'municipal', 'missing scope on v42 becomes municipal');
    assert.equal(current.scenarioBase.operators.Op.routes.A.scope, 'intermunicipal', 'scenario base intermunicipal survives at v42');
    return 'v41 -> v42: all live, scenario base, scenario and rollback routes become municipal; v42 keeps intermunicipal and repairs junk; idempotent';
});

check('a route number can repeat in one operator when the mode differs', () => {
    const routes = {
        '5': { number: '5', name: 'Tram 5', mode: 'tram' },
        '5 (trolleybus)': { number: '5', name: 'Trolleybus 5', mode: 'trolleybus' },
        '7': { name: 'Legacy seven', mode: 'bus' }
    };
    assert.equal(routeNumberConflict(routes, '5', 'tram'), '5', 'same number and same mode conflicts');
    assert.equal(routeNumberConflict(routes, '5', 'trolleybus'), '5 (trolleybus)', 'same number and same mode conflicts on a suffixed key');
    assert.equal(routeNumberConflict(routes, '5', 'bus'), null, 'same number on another mode is allowed');
    assert.equal(routeNumberConflict(routes, '5', 'tram', '5'), null, 'a route does not conflict with itself');
    assert.equal(routeNumberConflict(routes, '7', 'bus'), '7', 'an old route with no stored number reads its key');
    assert.equal(freeRouteKey(routes, '5', 'tram'), '5 (tram)', 'a taken number gets a mode suffix');
    assert.equal(freeRouteKey(routes, '5', 'bus'), '5 (bus)', 'another mode gets its own suffix');
    assert.equal(freeRouteKey({ '5': {}, '5 (bus)': {} }, '5', 'bus'), '5 (bus 2)', 'a taken suffix gets a counter');
    assert.equal(freeRouteKey(routes, '9', 'tram'), '9', 'a free number stays the key');
    return 'conflicts only on number + mode; extra keys carry the mode suffix and a counter';
});

if (!passed && process.exitCode) console.log('\nFAILED');
