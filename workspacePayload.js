// workspacePayload.js — the serialized shape of a workspace.
//
// Extracted from firebase.js in v2.3.11.5 so both backends (cloud and the
// local dev backend) build identical payloads from one definition. This is
// the single source of truth for what a saved workspace contains: adding a
// field here adds it to every backend at once.
//
// Pure function of `state` — no Firebase, no DOM, no side effects.
import { state, SCHEMA_VERSION, normalizeGhostPopScale, defaultDeterrence } from './state.js';
import { normalizeDeterrence } from './demandmodel.js';
import { normalizeOperatingModel } from './operatingModel.js';
import { normalizeSegmentTimes } from './segmentTimes.js';
import { normalizeObservations } from './observations.js';
import {
    normalizeStationGroups,
    normalizeUnmergedStops,
    normalizeDutyRules,
    normalizeDutyRulesByMode,
    normalizeRoutePricing,
    normalizeCostAssumptions,
    normalizeActiveRouteBySubview,
    routeStopIdsIn
} from './workspaceMigrations.js';
import { normalizeScenarioBase, normalizeScenarios, normalizeScenarioBar, normalizeScenarioStatsBase } from './scenarioStore.js';
import { normalizeCurveRules, normalizeTrackLines } from './trackModel.js';
import { normalizeSchemeLibrary } from './schemeLibrary.js';
import { getPersistedDailyAllocationCache } from './allocation.js';

export function buildWorkspacePayload() {
    // v7: persisted through the same normalisers the load path uses, so a saved
    // workspace is always in the shape the migration would have produced. Round-trip is
    // therefore a no-op, and a bug in an editor cannot write a shape that only shows up
    // as a broken load later.
    const operating = normalizeOperatingModel({
        patterns: state.patterns,
        defaultPatternId: state.defaultPatternId,
        dayTypes: state.dayTypes,
        activeDayTypeId: state.activeDayTypeId,
        vehicleLibrary: state.vehicleLibrary
    });
    const payload = {
        schemaVersion: SCHEMA_VERSION,
        workspaceName: (state.allMyWorkspaces.find(w => w.id === state.activeWorkspaceId) || {}).name || "Workspace",
        stopDatabase: state.stopDatabase,
        nextStopId: state.nextStopId,
        operators: state.operators,
        activeRouteName: state.activeRouteName,
        activeOperatorName: state.activeOperatorName,
        // Per-user: which user selected the active route. Keyed by lowercase email.
        // Only one owner at a time — the last user to select a route owns it.
        // Stops added by other users become orphans.
        _activeRouteMineBy: state._activeRouteMine && state.currentUserEmail
            ? state.currentUserEmail.toLowerCase() : null,
        isWorkspaceLocked: state.isWorkspaceLocked,
        globalColorMode: state.globalColorMode,
        showCatchment: state.showCatchment,
        activeGridLayer: state.activeGridLayer,
        populationGridOffset: state.populationGridOffset,
        baselineGridOffset: state.baselineGridOffset,
        inventoryMode: state.inventoryMode,
        segmentCache: state.segmentCache,
        segmentOverrides: state.segmentOverrides || {},
        ownerId: state.currentWorkspaceOwnerId,
        weights: state.weights || { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 },
        // v6: always persisted normalized, so a workspace can never be saved with a
        // scalar or a partial object that a later load would have to guess about.
        ghostPopScale: normalizeGhostPopScale(state.ghostPopScale),
        // v7 operating model. Inert until 2.4.2 — see workspaceMigrations.js.
        patterns: operating.patterns,
        defaultPatternId: operating.defaultPatternId,
        dayTypes: operating.dayTypes,
        activeDayTypeId: operating.activeDayTypeId,
        vehicleLibrary: operating.vehicleLibrary,
        // v8: per-segment travel times, always persisted normalised so a saved workspace can
        // never carry a junk key or a zero-minute link that a reload would have to repair.
        segmentTimes: normalizeSegmentTimes(state.segmentTimes),
        sliders: state.sliders,
        tripPenalty: state.tripPenalty,
        modelConstants: state.modelConstants,
        // v15: the decay travels with the workspace. `peakMin: null` keeps following the measured
        // trip length (or the 15-minute placeholder), which stays deterministic because the measured
        // anchor is itself stored in modelConstants. A typed peak is stored as the number.
        deterrence: normalizeDeterrence(state.deterrence) || defaultDeterrence(),
        // v16: the observed loads, ALWAYS written (empty for a workspace that has none), so "the
        // field exists" is true for every save from this version on rather than only for workspaces
        // that happened to have a count. Normalised on the way out for the same reason the other
        // fields are: an editor bug cannot persist a shape the load path would have to repair.
        observations: normalizeObservations(state.observations),
        // v34: the curve rule table is data and always written, seeded with the defaults.
        curveRules: normalizeCurveRules(state.curveRules),
        placeNameOverrides: state.placeNameOverrides || {},
        allocationSensitivity: state.allocationSensitivity ?? 5,
        _migratedBeta0_2_3_1: state._migratedBeta0_2_3_1 || false
    };
    // v17/v20: the department's shift rules, written ONLY once somebody has typed them. A blank or
    // untouched workspace must not claim figures nobody entered - that is what keeps an older file's
    // byte-identical load honest, and it is why the key is conditional here rather than always
    // present like `observations`. Since v20 the block carries the TEN SHIFT SETTINGS (max shift, the
    // 12-hour opt-in, continuous/daily driving, special break, rest between parts, lunch threshold and
    // window, second lunch) beside the relief stops; since v21 that is the whole block, because the
    // block cap and the relief stand are retired (a block is a bus's day, a change costs no minutes),
    // so a planner's change survives a reload. Normalised on the way out through the engine's own rule normaliser,
    // so an editor bug cannot persist a limit the duties engine would refuse (or a 720-min shift with
    // the opt-in off, or a lunch outside 30-120). Derived blocks and duties are never written: they
    // are recomputed from these rules on every read.
    // v30: station groups, written only once somebody has grouped stops. A
    // blank workspace carries no key, so its payload still says "no groups"
    // instead of an empty list nobody typed. Normalised on the way out, so
    // an editor cannot persist the old object shape.
    const stationGroups = normalizeStationGroups(state.stationGroups);
    if (stationGroups) payload.stationGroups = stationGroups;
    const unmergedStops = normalizeUnmergedStops(state.unmergedStops);
    if (unmergedStops.length) payload.unmergedStops = unmergedStops;
    // v34: a line is written only once one exists. No line = no key, so an untouched workspace
    // carries no empty geometry list.
    const trackLines = normalizeTrackLines(state.trackLines);
    if (trackLines.length) payload.trackLines = trackLines;
    const dutyRules = normalizeDutyRules(state.dutyRules, routeStopIdsIn(state.operators));
    if (dutyRules) payload.dutyRules = dutyRules;
    // v35: non-bus duty rules are written only when one exists, the same conditional rule as the
    // bus block. An empty map is left out so an untouched workspace carries no key.
    const dutyRulesByMode = normalizeDutyRulesByMode(state.dutyRulesByMode, routeStopIdsIn(state.operators));
    if (Object.keys(dutyRulesByMode).length) payload.dutyRulesByMode = dutyRulesByMode;
    // v18: per-route pricing, written the same conditional way and for the same reason. A workspace
    // in which nobody has typed a rate has NO pricing key at all, so its payload still says "nothing
    // priced here" instead of carrying an empty map that a reader could mistake for "priced at zero".
    // Normalised on the way out, so an editor bug cannot persist a negative rate or a derived figure.
    const routePricing = normalizeRoutePricing(state.routePricing);
    if (Object.keys(routePricing).length) payload.routePricing = routePricing;
    // v19: the fallback pair, written ONLY once somebody has typed one of the two figures. A pair of
    // nulls is "nothing typed", and writing it would make a blank workspace claim a fallback it never
    // had. A half-typed pair is written with the other half null: the reader requires both for a
    // price, so a lone rate still prices nothing and says so.
    const costAssumptions = normalizeCostAssumptions(state.costAssumptions);
    if (costAssumptions) payload.costAssumptions = costAssumptions;
    // v19: which route each Routes sub-view was last looking at. Written only when at least one
    // sub-view has a remembered choice; a fresh workspace carries no map, and the sub-views follow
    // the map's own active route exactly as they did before this field existed.
    const activeRouteBySubview = normalizeActiveRouteBySubview(state.activeRouteBySubview, state.operators);
    if (Object.keys(activeRouteBySubview).length) payload.activeRouteBySubview = activeRouteBySubview;
    // v25: the rate is a MODEL INPUT, so it is written only when somebody chose it. An untouched
    // workspace keeps no key and the wiring's 2.0 default, which is the arithmetic-neutral load.
    const rate = Number(state.demandRate);
    if (Number.isFinite(rate) && rate > 0) payload.demandRate = rate;
    // v25: scenario mode. The base is written ONLY when scenario mode has been used; the registry
    // and bar are written against it. Normalised on the way out, like every other persisted block,
    // so an editor bug cannot persist a scenario whose patch names a field this build cannot apply.
    const scenarioBase = normalizeScenarioBase(state.scenarioBase);
    if (scenarioBase) {
        payload.scenarioBase = scenarioBase;
        const scenarios = normalizeScenarios(state.scenarios, scenarioBase);
        if (scenarios.length) payload.scenarios = scenarios;
        const bar = normalizeScenarioBar(state.scenarioBar, scenarios, scenarioBase);
        if (bar) payload.scenarioBar = bar;
        const stats = normalizeScenarioStatsBase(state.scenarioStatsBase);
        if (stats) payload.scenarioStatsBase = stats;
    }
    // v41: the scheme library is written only when a valid block exists. No library = no key.
    const schemes = normalizeSchemeLibrary(state.schemes);
    if (schemes) payload.schemes = schemes;
    // v43: the compact daily allocation cache is derived data, written only when a fresh
    // whole-day solve exists in memory. A fresh workspace, or one on another window, omits it.
    // It must never block a save: if packing the cache fails, the workspace, its track lines
    // and every model input are still written, just without the derived block.
    try {
        const allocationCache = getPersistedDailyAllocationCache();
        if (allocationCache) payload.allocationCache = allocationCache;
    } catch (e) {
        console.warn('Daily allocation cache omitted from save:', e);
    }
    return payload;
}
