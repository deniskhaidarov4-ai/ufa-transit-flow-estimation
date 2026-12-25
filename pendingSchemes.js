// Synchronous crash journal for the scheme library.
//
// The real workspace save stringifies synchronously, gzips asynchronously and then waits up to a
// second to coalesce writes. A user who creates or edits a scheme and reloads right away could
// unload the page before the write reached Firestore, so the last scheme edits disappeared. The
// schemes block is recorded here synchronously before the page leaves (or on a structural scheme
// action); hydration applies this overlay to the decoded payload and a successful write that
// captured this revision clears it.
//
// This is a crash journal, not a second source of truth: it is namespaced per workspace, holds
// only the schemes block, and is removed as soon as the workspace record that contains it is
// written.

const PREFIX = 'ufa_pending_schemes_v1:';

function keyFor(workspaceId) {
    return PREFIX + String(workspaceId || '');
}

export function rememberSchemes(workspaceId, schemes, at) {
    if (!workspaceId || !schemes || typeof schemes !== 'object' || Array.isArray(schemes)) return;
    try {
        const when = Number.isFinite(Number(at)) && Number(at) > 0 ? Number(at) : Date.now();
        localStorage.setItem(keyFor(workspaceId), JSON.stringify({ at: when, schemes }));
    } catch (e) {
        // Quota or privacy mode: the ordinary asynchronous save is still attempted.
        console.warn('[save] could not record the pending schemes', e);
    }
}

export function readPendingSchemes(workspaceId) {
    if (!workspaceId) return null;
    try {
        const raw = localStorage.getItem(keyFor(workspaceId));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && parsed.schemes && typeof parsed.schemes === 'object' && !Array.isArray(parsed.schemes)
            ? parsed.schemes : null;
    } catch (e) {
        return null;
    }
}

// Clear only when no newer scheme change was recorded after the saved payload was captured.
export function clearPendingSchemesIfOlder(workspaceId, capturedAt) {
    if (!workspaceId) return;
    try {
        const raw = localStorage.getItem(keyFor(workspaceId));
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || !(Number(parsed.at) > Number(capturedAt))) {
            localStorage.removeItem(keyFor(workspaceId));
        }
    } catch (e) {
        try { localStorage.removeItem(keyFor(workspaceId)); } catch (_) { /* ignore */ }
    }
}

export function clearPendingSchemes(workspaceId) {
    if (!workspaceId) return;
    try { localStorage.removeItem(keyFor(workspaceId)); } catch (e) { /* ignore */ }
}
