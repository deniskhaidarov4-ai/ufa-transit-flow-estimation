// firebase.local.js — dev backend. Served ONLY to non-production hosts.
//
// Same export surface as firebase.cloud.js, so every module that says
// `import ... from './firebase.js'` works identically. Differences:
//   • no Firebase, no auth, no network
//   • one fixed workspace, persisted in localStorage
//   • a permanent red banner so this can never be mistaken for the real app
//
// It deliberately duplicates the cloud module's post-hydration sequence
// instead of importing it: importing firebase.cloud.js would run
// initializeApp() and open a real connection, which is exactly what this
// file exists to avoid. If the cloud hydration sequence changes (v2.3.11.4's
// computeEffectiveGrids await order), mirror the change here.
//
// This file is dev tooling. It is committed so the dev Space (Tier 3) can
// use it too, but it is unreachable from the production host.

import { state, SCHEMA_VERSION } from './state.js';
import { initLayerGroups, updateAllLayerVisibilities } from './map.js';
import { applyHydratedWorkspace, migrateStopDatabase, runBeta0MigrationIfNeeded } from './hydration.js';
import { computeEffectiveGrids } from './baseline.js';
import { buildWorkspacePayload } from './workspacePayload.js';
import { encodeWorkspaceData, decodeWorkspaceData, byteLength } from './workspaceCodec.js';

export { migrateStopDatabase, buildWorkspacePayload };

export const auth = null;
export const db = null;

const WS_ID = 'ws_local';
const KEY_WS = 'dev_workspaces';
const KEY_CONFIG = 'dev_global_config';
const KEY_BACKUP = 'dev_backup';
const DEV_USER = 'dev-local';
const DEV_EMAIL = 'dev@localhost';

// ── tiny localStorage "database" ─────────────────────────────────
function readStore() {
    try { return JSON.parse(localStorage.getItem(KEY_WS) || '{}'); } catch (e) { return {}; }
}
function writeStore(obj) {
    localStorage.setItem(KEY_WS, JSON.stringify(obj));
}

// Snapshot-shaped results, matching what the Firebase SDK returns, so
// call sites in workspace.js need no other changes.
export async function getWorkspaceDoc(id) {
    const docData = readStore()[id];
    return { id, exists: () => !!docData, data: () => docData };
}

export async function setWorkspaceDoc(id, data) {
    const store = readStore();
    store[id] = data;
    writeStore(store);
}

export async function deleteWorkspaceDoc(id) {
    const store = readStore();
    delete store[id];
    writeStore(store);
}

// ── global config (Overpass mirrors) ────────────────────────────
export async function fetchGlobalConfig() {
    try {
        const raw = localStorage.getItem(KEY_CONFIG);
        if (!raw) return;
        const cfg = JSON.parse(raw);
        if (Array.isArray(cfg.overpassMirrors)) state.globalMirrors = cfg.overpassMirrors;
    } catch (e) { console.warn('[dev] global config read failed', e); }
}

export async function saveGlobalConfigToDb(mirrors) {
    localStorage.setItem(KEY_CONFIG, JSON.stringify({ overpassMirrors: mirrors }));
    return true;
}

// ── banner ──────────────────────────────────────────────────────
function banner(text) {
    const el = document.getElementById('devModeBanner');
    if (!el) return;
    el.style.display = 'block';
    if (text) el.innerText = text;
}

const BANNER_TEXT = '🧪 TEST MODE — cloud sync disabled. Nothing here reaches your real workspaces.';

// ── workspace lifecycle ─────────────────────────────────────────
function blankPayload(name) {
    return {
        schemaVersion: SCHEMA_VERSION,
        workspaceName: name,
        operators: {
            "Default Operator": {
                visible: true,
                routes: {
                    "Route 1": {
                        stopRefs: [], visible: true, creator: DEV_EMAIL,
                        category: 'current', color: '#0d6efd', annualRidership: 0
                    }
                }
            }
        },
        stopDatabase: {},
        segmentCache: {},
        segmentOverrides: {},
        inventoryMode: false
    };
}

function waitForGrids(timeoutMs = 20000) {
    return new Promise(resolve => {
        const started = Date.now();
        const tick = () => {
            if (window.populationGrid || Date.now() - started > timeoutMs) return resolve();
            setTimeout(tick, 100);
        };
        tick();
    });
}

let _hydrationGeneration = 0;
let _saveSeq = 0;

async function hydrateFromStore() {
    const snap = await getWorkspaceDoc(WS_ID);
    if (!snap.exists()) return;

    const myGen = ++_hydrationGeneration;
    state.isHydrated = false;

    let parsed;
    let decodeMs = 0;
    try {
        const decodeStarted = performance.now();
        parsed = await decodeWorkspaceData(snap.data().data);
        decodeMs = performance.now() - decodeStarted;
    } catch (e) {
        console.error('[dev] workspace payload could not be decoded', e);
        state.isHydrated = true;
        banner(BANNER_TEXT + '  ·  workspace could not be decoded: ' + e.message);
        return;
    }

    const incomingSchema = parsed.schemaVersion || 1;
    if (incomingSchema > SCHEMA_VERSION) {
        console.warn(`[dev] workspace schema v${incomingSchema} is newer than this app (v${SCHEMA_VERSION}).`);
    }

    try {
        applyHydratedWorkspace(parsed);
        state.isHydrated = false;

        await waitForGrids();
        if (myGen !== _hydrationGeneration) return;

        try { await computeEffectiveGrids(); }
        catch (e) { console.warn('[dev] computeEffectiveGrids failed', e); }
        if (myGen !== _hydrationGeneration) return;

        initLayerGroups();
        window.updateUI?.();
        updateAllLayerVisibilities();
        window.dispatchEvent(new Event('stateUpdated'));

        setTimeout(() => {
            if (state.activeRouteName && state.activeOperatorName) window.updateRoutePaths?.();
        }, 500);
        setTimeout(() => { window.backfillPopulationFromJSON?.(); }, 150);
        setTimeout(() => { runBeta0MigrationIfNeeded(); }, 1500);

        console.log(`[dev] hydrated "${parsed.workspaceName || 'workspace'}" — ${Object.keys(parsed.stopDatabase || {}).length} stops`);
        window.__hydrationTimings = {
            decodeMs,
            totalToUsableMs: performance.now(),
            stops: Object.keys(state.stopDatabase).length,
            routes: Object.values(state.operators || {}).reduce((n, op) => n + Object.keys(op.routes || {}).length, 0),
            backend: 'local'
        };
    } finally {
        if (myGen === _hydrationGeneration) state.isHydrated = true;
    }
}

export async function loadWorkspaceList() {
    const select = document.getElementById('workspaceSelect');
    const store = readStore();

    if (!store[WS_ID]) {
        let data = null;
        try {
            const resp = await fetch('dev-fixture.json', { cache: 'no-store' });
            if (resp.ok) data = await resp.text();
        } catch (e) { /* no fixture — fall back to blank */ }
        store[WS_ID] = {
            ownerId: DEV_USER,
            editors: [],
            data: data || JSON.stringify(blankPayload('Local Dev Workspace'))
        };
        writeStore(store);
        console.log(`[dev] seeded workspace from ${data ? 'dev-fixture.json' : 'blank template'}`);
    }

    let name = 'Local Dev Workspace';
    try { name = (await decodeWorkspaceData(store[WS_ID].data)).workspaceName || name; } catch (e) {}

    state.allMyWorkspaces = [{ id: WS_ID, name, role: 'owner' }];
    state.activeWorkspaceId = WS_ID;
    state.currentWorkspaceOwnerId = DEV_USER;
    state.currentWorkspaceEditors = [];
    state.isViewingShared = false;
    state.isFirebaseReady = true;
    localStorage.setItem('myWorkspaceId', WS_ID);

    if (select) {
        select.innerHTML = '';
        const opt = document.createElement('option');
        opt.value = WS_ID;
        opt.innerText = name;
        select.appendChild(opt);
        select.value = WS_ID;
    }

    await hydrateFromStore();
}

export function setupRealtimeListener() {
    // No cloud, no snapshots. Hydration is driven explicitly by
    // loadWorkspaceList() above.
}

export async function saveState(force = false) {
    if (state.isViewingShared || !state.isFirebaseReady || !state.activeWorkspaceId) return;
    if (!force && !window.canEditWorkspace?.()) return;
    if (!state.isHydrated) { console.warn('[dev] Save blocked: workspace is not hydrated yet.'); return; }

    // Same synchronous-serialization invariant as the cloud backend.
    const payloadStr = JSON.stringify(buildWorkspacePayload());
    const schemaVersion = SCHEMA_VERSION;
    const seq = ++_saveSeq;

    state._isSavingDebounced = true;
    clearTimeout(window.saveTimeout);

    let envelope;
    try {
        envelope = await encodeWorkspaceData(payloadStr, schemaVersion);
    } catch (e) {
        console.error('[dev] save aborted: encoding failed', e);
        state._isSavingDebounced = false;
        return;
    }
    if (seq !== _saveSeq) return;

    try {
        localStorage.setItem(KEY_BACKUP, envelope);
    } catch (e) {
        console.warn('[dev] backup could not be written (quota?)', e);
    }

    window.saveTimeout = setTimeout(async () => {
        if (seq !== _saveSeq) return;
        try {
            // Keep the stored name in step with a rename.
            const store = readStore();
            const existing = store[WS_ID];
            store[WS_ID] = {
                ownerId: DEV_USER,
                editors: [],
                data: envelope
            };
            writeStore(store);
            state._cloudStopCount = Object.keys(state.stopDatabase).length;
            banner(BANNER_TEXT + '  ·  saved ' + new Date().toLocaleTimeString() + '  ·  ' + (byteLength(envelope) / 1024).toFixed(0) + ' KiB');
            setTimeout(() => banner(BANNER_TEXT), 1200);
            if (!existing) console.warn('[dev] saved into a workspace that had vanished; recreated it');
        } catch (e) {
            console.error('[dev] save failed', e);
            if (/quota/i.test(e.name + ' ' + e.message)) {
                banner('⚠️ TEST MODE save failed: localStorage quota exceeded. Export the workspace to JSON to avoid losing it.');
            }
        } finally {
            setTimeout(() => { state._isSavingDebounced = false; }, 2000);
        }
    }, 1000);
}

export function initAuth() {
    banner(BANNER_TEXT);
    console.log('%c[DEV] local backend active — no Firebase, no writes to production.',
        'background:#7a2630;color:#fff;padding:2px 6px;border-radius:3px');

    state.currentUserId = DEV_USER;
    state.currentUserEmail = DEV_EMAIL;
    state.isFirebaseReady = true;

    document.getElementById('authModal')?.classList.remove('show');
    document.getElementById('userStatusBar')?.style && (document.getElementById('userStatusBar').style.display = 'flex');
    document.getElementById('inviteBtn')?.style && (document.getElementById('inviteBtn').style.display = 'inline-block');

    loadWorkspaceList();
}

// Dev conveniences, for the console during local testing.
window.__devReset = async function () {
    localStorage.removeItem(KEY_WS);
    localStorage.removeItem(KEY_BACKUP);
    localStorage.removeItem('myWorkspaceId');
    console.log('[dev] workspace store cleared — reloading');
    location.reload();
};

window.__devExport = function () {
    const raw = readStore()[WS_ID]?.data || 'null';
    console.log('[dev] current stored payload:');
    return raw;
};

window.__devStatus = function () {
    console.table({
        backend: 'local',
        workspace: state.activeWorkspaceId,
        hydrated: state.isHydrated,
        stops: Object.keys(state.stopDatabase || {}).length,
        backups: localStorage.getItem(KEY_BACKUP) ? 'present' : 'none'
    });
};
