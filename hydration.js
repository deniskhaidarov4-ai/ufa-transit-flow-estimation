import { state, SCHEMA_VERSION, POI_CATEGORIES, zeroPoiFields } from './state.js';
import { solveBeta0 } from './math.js';

export function migrateStopDatabase(stops) {
    let corrupted = 0;
    let migrated = 0;
    if (!stops || typeof stops !== 'object') return { corrupted, migrated };

    for (const id in stops) {
        const s = stops[id];
        if (!s) continue;

        s.lat = parseFloat(s.lat);
        s.lon = parseFloat(s.lon);
        
        const parsedRaw = parseInt(s.rawPopulation);
        s.rawPopulation = isNaN(parsedRaw) ? (parseInt(s.population) || 0) : parsedRaw;
        
        s.population = parseInt(s.population) || 0;
        s.residentialRatio = s.residentialRatio !== undefined ? s.residentialRatio : null;
        s.dataVersion = 0;
        if (!s.stopType) s.stopType = "bus";
        if (!s.populationSource) s.populationSource = "estimate";
        if (s.populationSource === "estimate" && !s.populationSourceReason) s.populationSourceReason = "unknown";
        if (!s.poisSource) s.poisSource = "estimate";

        if (s.pois !== undefined) {
            zeroPoiFields(s);
            delete s.pois;
            s.poisSource = 'migrated';
            migrated++;
        }

        if (s.pois_massive !== undefined || s.pois_food !== undefined) {
            zeroPoiFields(s);
            delete s.pois_massive;
            delete s.pois_food;
            s.poisSource = 'migrated';
            migrated++;
        }

        for (const cat of POI_CATEGORIES) {
            s['pois_' + cat] = parseInt(s['pois_' + cat]) || 0;
            s['pois_attraction_' + cat] = parseFloat(s['pois_attraction_' + cat]) || 0;
        }

        if (s.exclusivePopulation !== undefined && typeof s.exclusivePopulation !== 'number') {
            delete s.exclusivePopulation;
        }
        if (isNaN(s.lat) || isNaN(s.lon)) {
            delete stops[id];
            corrupted++;
        }
    }
    return { corrupted, migrated };
}

// ─────────────────────────────────────────────────────────────
// Schema migrations.
//
// Hard invariant: a persisted shape change gets a migration here. v5 did not
// change any field the app reads — it changed the storage envelope (plain JSON
// -> gzip+base64 in workspaceCodec.js), which is decoded before this function
// runs. The entry is still explicit so the version history stays honest and a
// future v5 -> v6 shape change has an obvious place to live.
const PAYLOAD_MIGRATIONS = {
    4: (payload) => payload
};

export function migrateWorkspacePayload(parsed) {
    if (!parsed || typeof parsed !== 'object') return parsed;
    let version = Number(parsed.schemaVersion) || 1;
    while (version < SCHEMA_VERSION && PAYLOAD_MIGRATIONS[version]) {
        parsed = PAYLOAD_MIGRATIONS[version](parsed) || parsed;
        version += 1;
    }
    parsed.schemaVersion = Math.max(version, Number(parsed.schemaVersion) || 1);
    return parsed;
}

export function runBeta0MigrationIfNeeded() {
    if (state._migratedBeta0_2_3_1) return;
    let hasRidership = false;
    for (const op in state.operators) {
        for (const rte in state.operators[op].routes) {
            if ((state.operators[op].routes[rte].annualRidership || 0) > 0) { hasRidership = true; break; }
        }
        if (hasRidership) break;
    }
    if (hasRidership) {
        try {
            const result = solveBeta0();
            if (result && typeof result.solved === 'number' && isFinite(result.solved)) {
                const clamped = Math.max(0.1, Math.min(10, result.solved));
                state.sliders.b0 = clamped;
                console.log(`v2.3.1 migration: β0 auto-solved to ${clamped.toFixed(2)} (${result.count} routes, ${result.servedPairs} place pairs).`);
            }
        } catch (e) { console.error("β0 migration failed:", e); }
    }
    state._migratedBeta0_2_3_1 = true;
    setTimeout(() => window.saveState?.(true), 100);
}

export function applyHydratedWorkspace(parsed) {
    parsed = migrateWorkspacePayload(parsed);
    if (parsed.operators) {
        for (let op in parsed.operators) {
            if (!parsed.operators[op].routes) parsed.operators[op].routes = {};
            for (let rte in parsed.operators[op].routes) {
                const route = parsed.operators[op].routes[rte];
                if (route.stopIds && Array.isArray(route.stopIds)) {
                    route.stopRefs = route.stopIds.map(id => ({ id: typeof id === 'string' ? id : id.id, isEndStop: false }));
                    delete route.stopIds;
                } else if (route.stopRefs && Array.isArray(route.stopRefs)) {
                    route.stopRefs = route.stopRefs.map(ref => (typeof ref === 'string' ? { id: ref, isEndStop: false } : ref));
                } else { route.stopRefs = []; }
                delete route.locked; delete route.actualRidership;
                if (route.annualRidership === undefined) route.annualRidership = 0;
            }
        }
    }

    state.stopDatabase = parsed.stopDatabase || {};
    state._cloudStopCount = Object.keys(state.stopDatabase).length;

    const migrationResult = migrateStopDatabase(state.stopDatabase);

    state.segmentCache = parsed.segmentCache || {};
    state.segmentOverrides = parsed.segmentOverrides || {};
    let migratedPaths = false;
    for (let id in state.stopDatabase) {
        const s = state.stopDatabase[id];
        if (s.pathFromPrev && Array.isArray(s.pathFromPrev) && s.pathFromPrev.length > 0 && s.pathPrevFromId) {
            const key = `${s.pathPrevFromId}||${id}`;
            if (!state.segmentCache[key]) { state.segmentCache[key] = s.pathFromPrev; migratedPaths = true; }
        }
        if (s.pathFromPrev !== undefined) { delete s.pathFromPrev; migratedPaths = true; }
        if (s.pathPrevFromId !== undefined) { delete s.pathPrevFromId; migratedPaths = true; }
    }
    if (migratedPaths) console.log("Phase 2.1: migrated legacy path data into segmentCache.");
    state.segmentCacheVersion = (state.segmentCacheVersion || 0) + 1;
    state.inventoryMode = parsed.inventoryMode || false;

    state.nextStopId = parsed.nextStopId || 1;

    if (!parsed.operators || Object.keys(parsed.operators).length === 0) {
        if (Object.keys(state.stopDatabase).length > 0) {
            const allStops = Object.keys(state.stopDatabase);
            state.operators = {
                "Recovered Operator": { visible: true, routes: { "Recovered Route": { stopRefs: allStops.map(id => ({ id, isEndStop: false })), visible: true, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", annualRidership: 0 } } }
            };
            state.activeRouteName = "Recovered Route"; state.activeOperatorName = "Recovered Operator";
        } else {
            state.operators = { "Default Operator": { visible: true, routes: { "Route 1": { stopRefs: [], visible: true, creator: state.currentUserEmail || "", category: "current", color: "#0d6efd", annualRidership: 0 } } } };
            state.activeRouteName = null; state.activeOperatorName = null;
        }
    } else {
        state.operators = parsed.operators;
        state.activeRouteName = parsed.activeRouteName || null; 
        state.activeOperatorName = parsed.activeOperatorName || null;
        if (state.activeRouteName && !state.activeOperatorName) {
            for (let op in state.operators) {
                if (state.operators[op].routes[state.activeRouteName]) { state.activeOperatorName = op; break; }
            }
        }
    }

    state.isWorkspaceLocked = parsed.isWorkspaceLocked || false; 
    state.globalColorMode = parsed.globalColorMode || 'flow'; 
    state.showCatchment = parsed.showCatchment || false;
    state.activeGridLayer = parsed.activeGridLayer || 'none';
    state.populationGridOffset = parsed.populationGridOffset || { x: 0, y: 0 };
    state.baselineGridOffset = parsed.baselineGridOffset || { x: 0, y: 0 };

    if (parsed.sliders) state.sliders = parsed.sliders;
    if (parsed.tripPenalty) state.tripPenalty = parsed.tripPenalty;
    if (parsed.modelConstants) state.modelConstants = parsed.modelConstants;

    if (parsed.weights) {
        const wn = (v, d) => {
            if (v === undefined || v === null || v === '') return d;
            const n = parseFloat(v);
            return isNaN(n) ? d : n;
        };
        state.weights = {
            office: wn(parsed.weights.office, 3.5), 
            retail: wn(parsed.weights.retail, 2.0), 
            factory: wn(parsed.weights.factory, 2.0),
            health: wn(parsed.weights.health, 3.0), 
            edu: wn(parsed.weights.edu, 4.0), 
            park: wn(parsed.weights.park, 1.0),
            culture: wn(parsed.weights.culture, 2.0), 
            transport: wn(parsed.weights.transport, 5.0)
        };
        let sum = 0;
        for (const k in state.weights) sum += state.weights[k];
        if (sum === 0) {
            state.weights = { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 };
        }
    } else {
        state.weights = { office: 3.5, retail: 2.0, factory: 2.0, health: 3.0, edu: 4.0, park: 1.0, culture: 2.0, transport: 5.0 };
    }
    state.ghostPopScale = typeof parsed.ghostPopScale === 'number' ? parsed.ghostPopScale : 200;
    state.placeNameOverrides = (parsed.placeNameOverrides && typeof parsed.placeNameOverrides === 'object') ? parsed.placeNameOverrides : {};
    state.allocationSensitivity = typeof parsed.allocationSensitivity === 'number' ? parsed.allocationSensitivity : 5;
    state._migratedBeta0_2_3_1 = !!parsed._migratedBeta0_2_3_1;

    state.allocatedCache = { sig: null, perRoute: {}, summary: null };
    state.placeCache = { result: null, sig: null };
    state.rawODCache = { result: null, sig: null };
    state.matrixView = 'allocated';
    state._legFilterRouteKey = null;
    state._manageStopsSig = null;
    state._legToggleSig = null;

    if(document.getElementById('colorModeSelect')) document.getElementById('colorModeSelect').value = state.globalColorMode;
    if(document.getElementById('catchmentToggle')) document.getElementById('catchmentToggle').checked = state.showCatchment;
    if(document.getElementById('inventoryToggle')) document.getElementById('inventoryToggle').checked = state.inventoryMode;
    if(document.getElementById('gridLayerSelect')) document.getElementById('gridLayerSelect').value = state.activeGridLayer;

    state.isHydrated = true;

    return {
        hasCorruptedStops: migrationResult.corrupted > 0,
        migratedCount: migrationResult.migrated,
        migratedPaths
    };
}