// firebase.js — the one file that decides which backend to use (v2.3.11.5).
//
// Both backends are imported normally: no dynamic import, no top-level await.
// That matters. firebase.js → map.js → math.js → places.js → firebase.js is a
// circular import, and a module inside that cycle must never *wait* for
// another module to evaluate, or the whole app deadlocks with no error and no
// console message. Choosing per call keeps the module graph identical to the
// shape it had before this seam existed.
//
// The routing rule lives in backendHost.js, shared with firebase.cloud.js so
// the two can never disagree about where they are running.

import * as cloud from './firebase.cloud.js';
import * as local from './firebase.local.js';
import { isDevHost, wantsCloudOverride, USE_LOCAL_BACKEND } from './backendHost.js';

export const backendName = USE_LOCAL_BACKEND ? 'local' : 'cloud';

const pick = () => (USE_LOCAL_BACKEND ? local : cloud);

console.log(`[backend] ${backendName}${USE_LOCAL_BACKEND ? ' — TEST MODE, cloud sync disabled' : ''}`);

// A dev host can force the cloud backend with ?cloud=1. Until Job 2 points
// that at a separate Firebase project, it means PRODUCTION — so say it where
// it cannot be missed, on the banner that is already reserved for warnings.
if (isDevHost() && wantsCloudOverride()) {
    const el = document.getElementById('devModeBanner');
    if (el) {
        el.style.display = 'block';
        el.style.background = '#8a2b00';
        el.textContent = '⚠️ ?cloud=1 — connected to the PRODUCTION Firebase project. Changes here are REAL.';
    }
    console.warn('[backend] ?cloud=1 on a dev host: writes go to the PRODUCTION Firebase project.');
}

export const auth = pick().auth;
export const db = pick().db;

export function fetchGlobalConfig() { return pick().fetchGlobalConfig(); }
export function saveGlobalConfigToDb(mirrors) { return pick().saveGlobalConfigToDb(mirrors); }
export function buildWorkspacePayload() { return pick().buildWorkspacePayload(); }
export function saveState(force = false) { return pick().saveState(force); }
export function setupRealtimeListener() { return pick().setupRealtimeListener(); }
export function initAuth() { return pick().initAuth(); }
export function loadWorkspaceList() { return pick().loadWorkspaceList(); }
export function migrateStopDatabase(dbData) { return pick().migrateStopDatabase(dbData); }
export function getWorkspaceDoc(id) { return pick().getWorkspaceDoc(id); }
export function setWorkspaceDoc(id, data) { return pick().setWorkspaceDoc(id, data); }
export function deleteWorkspaceDoc(id) { return pick().deleteWorkspaceDoc(id); }
