// workspaceMigrations.js — persisted-payload migrations, as pure data transforms.
//
// Extracted from hydration.js in v6. The migrations are pure functions of a parsed
// payload, but hydration.js imports math.js (for the β0 auto-solve), which pulls in
// map.js -> leaflet.js and therefore requires a live Leaflet map. That made the
// migration gate impossible to test in the Tier 1 harness, which is a page with no
// map. A migration is the one thing in this project that MUST be tested, because a
// silent shift here changes every stored workspace on load. So it lives here.
//
// Hard invariant (AGENTS.md §2): anything touching persisted `state` shape needs a
// SCHEMA_VERSION bump and a migration in BOTH the load path (hydration.js) and the
// import path (workspace.js). Both go through this module.
//
// Two guarantees this module makes, and Tier 1 asserts:
//   1. Migrating is IDEMPOTENT — running it twice changes nothing further.
//   2. Migrating never moves a model number. v5 -> v6 was arithmetic-identical by
//      construction (a scalar became eight copies of itself); v6 -> v7 is additive and
//      inert (nothing in the model reads the new fields yet); v15 -> v16 is absent-or-repaired
//      (a payload without a key keeps not having one, and nothing reads the table).

import { SCHEMA_VERSION, normalizeGhostPopScale } from './state.js';
import { normalizeDeterrence } from './demandmodel.js';
import {
    normalizeOperatingModel,
    normalizeRouteService,
    normalizeTargetLevel
} from './operatingModel.js';
import { normalizeSegmentTimes } from './segmentTimes.js';
import { normalizeFareCollection } from './dwellModel.js';
import { normalizeStopDwell, endStopIds } from './stopDwell.js';
import { normalizeObservations } from './observations.js';

// Each entry migrates a payload FROM the numbered version TO the next one.
//
// v5 did not change any field the app reads — it changed the storage envelope
// (plain JSON -> gzip+base64 in workspaceCodec.js), which is decoded before this
// runs. The entry is kept so the version history stays honest.
//
// v6 IS a real shape change: `ghostPopScale` was one global divisor and is now one
// divisor per POI category. A stored scalar becomes eight copies of itself, which
// is arithmetically identical to the pre-v6 formula (asserted bit-for-bit in
// Tier 1), so a workspace saved before the change loads and produces the same
// numbers. That equivalence is the acceptance gate for the migration.
//
// v7 adds the 2.4 operating model: day types, vehicle library, per-route service and
// target level. Every part is additive and nothing in the demand model or allocation
// reads it yet, so the migration cannot change a number. Per-route service is only
// normalised where it already exists — a workspace that never used the feature gains
// three small top-level fields and no per-route data, which keeps the
// backwards-compatibility proof exact rather than approximate.
const PAYLOAD_MIGRATIONS = {
    4: (payload) => payload,
    5: (payload) => {
        payload.ghostPopScale = normalizeGhostPopScale(payload.ghostPopScale);
        return payload;
    },
    6: (payload) => {
        const model = normalizeOperatingModel(payload);
        payload.patterns = model.patterns;
        payload.defaultPatternId = model.defaultPatternId;
        payload.dayTypes = model.dayTypes;
        payload.activeDayTypeId = model.activeDayTypeId;
        payload.vehicleLibrary = model.vehicleLibrary;
        return payload;
    },
    // v7 -> v8: per-segment travel times. Absent means "derive from distance ÷ speed",
    // which is exactly what the previous version did, so this cannot move a bus.
    7: (payload) => {
        payload.segmentTimes = normalizeSegmentTimes(payload.segmentTimes);
        return payload;
    },
    // v8 -> v9: turnaround time at each terminus. Superseded by the v9 -> v10 step below, and kept
    // so an older payload still walks the whole history rather than jumping.
    8: (payload) => {
        payload.layovers = (payload.layovers && typeof payload.layovers === 'object') ? payload.layovers : {};
        return payload;
    },
    // v9 -> v10: standing time moves from an anonymous per-route { start, end } pair onto the END
    // STOPS the route already marks with 🛑. Where an old figure can be attributed — the route is
    // found and its end stops are known — it is carried across; the rest is dropped rather than
    // left in a shape nothing reads. Nothing here touches the demand chain.
    9: (payload) => {
        payload.layovers = (payload.layovers && typeof payload.layovers === 'object') ? payload.layovers : {};
        migrateLayoversToStopDwell(payload);
        delete payload.layovers;
        return payload;
    },
    // v10 -> v11: fleet-derived service ("we have N buses, so what headway does that mean").
    // 'fleet' is a new way to DESCRIBE the same departure list, not a new kind of number, so no
    // stored figure changes: a route that never uses the mode comes out of
    // normalizeRouteOperatingFields below with `fleetSize: null` and its mode, headway and
    // timetable untouched. That normaliser runs for EVERY payload whatever its version, which is
    // why this step is a pass-through — the real work is not version-specific. Nothing in the
    // demand chain reads a service, so this cannot move a model figure.
    10: (payload) => payload,
    // v11 -> v12: `fareCollection` per route (dwellModel.js). Pass-through for the same reason as
    // the step above: the field is materialised by `normalizeRouteOperatingFields`, which runs for
    // every payload whatever its version, so the real work is not version-specific. Nothing reads
    // it yet — dwell only reaches a journey time when that slice lands.
    11: (payload) => payload,
    // v12 -> v13: the observed average bus trip length (modelConstants.observedTripKm). This is the
    // step that makes the version history honest about a field that IS persisted. It does not need
    // to be version-specific work — it normalises whatever the payload has — but it is written as a
    // real migration rather than a pass-through so the record says what changed on disk: every
    // workspace now carries the field, with `null` meaning "never measured".
    //
    // Inert by construction: nothing reads observedTripKm until the peaked distance-decay form is
    // selected, and the shipped form is `power`. A workspace loaded through this step produces
    // exactly the numbers it produced before it, which is the acceptance gate.
    12: (payload) => {
        if (!payload || typeof payload !== 'object') return payload;
        const constants = payload.modelConstants && typeof payload.modelConstants === 'object'
            ? payload.modelConstants
            : {};
        const raw = Number(constants.observedTripKm);
        payload.modelConstants = {
            ...constants,
            observedTripKm: Number.isFinite(raw) && raw > 0 ? raw : null
        };
        return payload;
    },
    // v13 -> v14: how far a resident will walk to reach a stop (modelConstants.walkAccessKm).
    // It was a hidden constant of 1 km - reachable only from the console, invisible in the panel and
    // absent from the workspace, so two people with the same export could be running different
    // access radii without knowing it. `null` means "follow the trip-length full-demand distance",
    // which is what the hidden constant happened to equal; a number means the user chose it.
    // Inert on load: with null the radius resolves to tripPenalty.fullKm, whose default is 1.0 km -
    // the same value the constant held, so a workspace loaded through this step produces the numbers
    // it produced before.
    13: (payload) => {
        if (!payload || typeof payload !== 'object') return payload;
        const constants = payload.modelConstants && typeof payload.modelConstants === 'object'
            ? payload.modelConstants
            : {};
        const raw = Number(constants.walkAccessKm);
        payload.modelConstants = {
            ...constants,
            walkAccessKm: Number.isFinite(raw) && raw > 0 ? raw : null
        };
        return payload;
    },
    // v14 -> v15: the distance-decay form becomes workspace data, so an exported workspace carries
    // its own decay and cannot show one user a peak another user's session invented. INERT on an old
    // payload: an absent key means "no opinion, keep the session setting", so a v14 file keeps the
    // numbers it had (the shipped default is already peaked@15). Only a payload that HAS the key is
    // normalised, and an unusable shape is dropped rather than guessed.
    14: (payload) => {
        if (!payload || typeof payload !== 'object') return payload;
        if (!('deterrence' in payload)) return payload;
        const clean = normalizeDeterrence(payload.deterrence);
        if (clean) payload.deterrence = clean;
        else delete payload.deterrence;
        return payload;
    },
    // v15 -> v16: the department's observed loads (2.4.4a). INERT and, on an old payload, ABSENT: the
    // key is only normalised when it is already there, so a v15 file comes out of this step
    // byte-identical instead of gaining an empty table it never had. Nothing in the model reads it,
    // so no number can move; the rows that ARE present are repaired in place (an unreadable key or an
    // illegal level is dropped) because a stored count has no other legal form.
    15: (payload) => {
        if (!payload || typeof payload !== 'object') return payload;
        if (!('observations' in payload)) return payload;
        payload.observations = normalizeObservations(payload.observations);
        return payload;
    }
};

// Routes carry the operating model opt-in. Kept out of the version step so it also
// repairs a payload that is already at the current version (hand-edited import,
// interrupted write, a field dropped by a future exporter).
function normalizeRouteOperatingFields(payload) {
    const operators = payload && payload.operators;
    if (!operators || typeof operators !== 'object') return;
    for (const opKey of Object.keys(operators)) {
        const routes = operators[opKey] && operators[opKey].routes;
        if (!routes || typeof routes !== 'object') continue;
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || typeof route !== 'object') continue;

            if ('service' in route) {
                const normalised = normalizeRouteService(route.service);
                // Drop an empty service rather than persisting a null: an absent key is
                // what "no service described yet" looks like, and it keeps the payload
                // identical to an untouched workspace.
                if (normalised) route.service = normalised;
                else delete route.service;
            }
            if ('targetLevel' in route) {
                const level = normalizeTargetLevel(route.targetLevel);
                if (level == null) delete route.targetLevel;
                else route.targetLevel = level;
            }
            // v12: fare collection per route. Written for EVERY payload whatever its version (the
            // same unconditional-repair rule as the fields above), so a hand-edited import or a
            // payload from a future exporter still lands on a legal value.
            route.fareCollection = normalizeFareCollection(route.fareCollection);
        }
    }
}

export function migrateWorkspacePayload(parsed) {
    if (!parsed || typeof parsed !== 'object') return parsed;
    let version = Number(parsed.schemaVersion) || 1;
    while (version < SCHEMA_VERSION && PAYLOAD_MIGRATIONS[version]) {
        parsed = PAYLOAD_MIGRATIONS[version](parsed) || parsed;
        version += 1;
    }
    parsed.schemaVersion = Math.max(version, Number(parsed.schemaVersion) || 1);

    // Normalise UNCONDITIONALLY, not only on the version step. A payload already at the
    // current version can still arrive with a missing, partial or malformed field, and
    // the migration loop above never runs for it. An undefined divisor divides by
    // undefined and turns attraction into NaN; a malformed day type would break the
    // editors. Doing it here gives all load paths the guarantee instead of each call
    // site having to remember (this was a real bug in v6 — see the decision log).
    parsed.ghostPopScale = normalizeGhostPopScale(parsed.ghostPopScale);
    const model = normalizeOperatingModel(parsed);
    parsed.patterns = model.patterns;
    parsed.defaultPatternId = model.defaultPatternId;
    parsed.dayTypes = model.dayTypes;
    parsed.activeDayTypeId = model.activeDayTypeId;
    parsed.vehicleLibrary = model.vehicleLibrary;
    // v8: normalised unconditionally as well, for the same reason as everything above — a
    // payload already at the current version can still arrive with junk in this field.
    parsed.segmentTimes = normalizeSegmentTimes(parsed.segmentTimes);
    // v10: standing time is normalised unconditionally, for the same reason as everything above — a
    // payload already at the current version can still arrive with junk in a route's stopDwell.
    normalizeRouteStopDwell(parsed);
    normalizeRouteOperatingFields(parsed);
    // v15: repair a persisted deterrence block on every load path, but do NOT add one. An absent key
    // on an older payload is the signal "this workspace has no opinion", which is what keeps an old
    // workspace loading with exactly the session setting and the same numbers.
    if ('deterrence' in parsed) {
        const clean = normalizeDeterrence(parsed.deterrence);
        if (clean) parsed.deterrence = clean;
        else delete parsed.deterrence;
    }
    // v16: repair a present observations table on every load path, and DO NOT add one. A payload
    // without the key is a workspace that has never had a count typed into it, and it stays that way
    // on load so a v15 file is byte-identical after migration. `state.observations` (hydration.js)
    // reads absent as empty, which is why no model number changes either way.
    if ('observations' in parsed) {
        parsed.observations = normalizeObservations(parsed.observations);
    }
    return parsed;
}

// Carry v9's per-route { start, end } onto the route's own end stops. The old pair meant "at the
// first end" and "at the far end", which are the first and last marked end stops of the stop list.
// A route with a single end stop takes the first figure; a route with none (a circular route) keeps
// nothing, because it has nowhere to stand.
function migrateLayoversToStopDwell(payload) {
    const layovers = payload.layovers || {};
    for (const routeKey of Object.keys(layovers)) {
        const pair = layovers[routeKey];
        if (!pair || typeof pair !== 'object') continue;
        const [opKey, name] = String(routeKey).split('||');
        const route = payload.operators && payload.operators[opKey] && payload.operators[opKey].routes
            ? payload.operators[opKey].routes[name]
            : null;
        if (!route) continue;
        // Every end stop, in travel order — one field each, as the owner specified.
        const endStops = endStopIds(route);
        if (!endStops.length) continue;
        const next = { ...(route.stopDwell || {}) };
        // The old pair meant "at the near end" and "at the far end". Both have a home: the near end
        // is the stop the run starts from, which the vehicle reaches again on its way back, and the
        // far end is the last end stop of the list.
        const near = Number(pair.start);
        const far = Number(pair.end);
        if (Number.isFinite(near)) next[endStops[0]] = near;
        if (endStops.length > 1 && Number.isFinite(far)) next[endStops[endStops.length - 1]] = far;
        else if (endStops.length === 1 && Number.isFinite(far) && !Number.isFinite(near)) next[endStops[0]] = far;
        route.stopDwell = normalizeStopDwell(next);
        if (!Object.keys(route.stopDwell).length) delete route.stopDwell;
    }
}

// Every route's standing time, on every load path. Runs for a payload already at the current
// version too, because junk does not need a version number to arrive.
function normalizeRouteStopDwell(payload) {
    for (const opKey of Object.keys((payload && payload.operators) || {})) {
        const routes = payload.operators[opKey].routes || {};
        for (const routeKey of Object.keys(routes)) {
            const route = routes[routeKey];
            if (!route || typeof route !== 'object') continue;
            if (route.stopDwell == null) continue;
            const clean = normalizeStopDwell(route.stopDwell);
            if (Object.keys(clean).length) route.stopDwell = clean;
            else delete route.stopDwell;
        }
    }
}

// Exposed for the harness so it can assert the version history has no holes.
export function migrationVersions() {
    return Object.keys(PAYLOAD_MIGRATIONS).map(Number).sort((a, b) => a - b);
}
