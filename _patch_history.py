import pathlib

def load(p):
    raw = pathlib.Path(p).read_bytes().decode('utf-8')
    nl = '\r\n' if '\r\n' in raw else '\n'
    return raw.replace('\r\n', '\n'), nl

def save(p, text, nl):
    pathlib.Path(p).write_bytes(text.replace('\n', nl).encode('utf-8'))

def rep(text, old, new, label, count=None):
    n = text.count(old)
    print(label, 'found', n)
    if count is not None and n != count:
        raise SystemExit(f'FAIL {label}: expected {count}, found {n}')
    if n == 0:
        raise SystemExit(f'FAIL {label}: not found')
    return text.replace(old, new)

def insert_before_save(text, marker, code, label):
    i = text.index(marker)
    j = text.index('\n    saveState();', i)
    return text[:j+1] + '    ' + code + text[j+1:]

# ---------- tabs.js : rewrite renderHistoryUI ----------
t, nl = load('tabs.js')
start = t.index('export function renderHistoryUI() {')
end_marker = '// Restore one saved version.'
end = t.index(end_marker)
new_ui = '''export function renderHistoryUI() {
    if (typeof document === 'undefined') return;
    const host = document.getElementById('historyHost');
    if (!host) return;
    host.innerHTML = '';
    const entries = [...(state.workspaceHistory || [])]
        .sort((a, b) => ((b.timestamp || 0) - (a.timestamp || 0)) || ((b.seq || 0) - (a.seq || 0)))
        .slice(0, 50);
    if (!entries.length) {
        const note = document.createElement('div');
        note.className = 'view-note';
        note.textContent = 'No history yet. Save the workspace to start recording versions.';
        host.appendChild(note);
        return;
    }
    const legend = document.createElement('div');
    legend.className = 'view-note small';
    legend.textContent = 'Recent actions:';
    host.appendChild(legend);
    const list = document.createElement('div');
    for (const entry of entries) {
        const row = document.createElement('div');
        row.className = 'history-entry';
        row.dataset.seq = entry.seq;
        const when = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : 'unknown time';
        const label = historyEntryLabel(entry);
        const meta = document.createElement('div');
        meta.className = 'history-meta';
        meta.textContent = `${when} - ${label}`;
        const btn = document.createElement('button');
        btn.className = 'action-btn secondary';
        btn.textContent = 'Details';
        btn.title = 'Show details of this action';
        btn.addEventListener('click', () => showHistoryDetails(entry, label, when));
        row.appendChild(meta);
        row.appendChild(btn);
        if (entry.envelope) {
            const restoreBtn = document.createElement('button');
            restoreBtn.className = 'action-btn secondary';
            restoreBtn.textContent = 'Restore';
            restoreBtn.title = 'Restore the workspace to this save';
            restoreBtn.addEventListener('click', async () => {
                if (!confirm(`Restore the workspace to the save at ${when}? Current work will be replaced.`)) return;
                try { await restoreHistory(entry.seq, entry.timestamp); }
                catch (e) { alert(e && e.message ? e.message : String(e)); }
            });
            row.appendChild(restoreBtn);
        }
        list.appendChild(row);
    }
    host.appendChild(list);
}

function historyEntryLabel(entry) {
    const stop = entry.stopName || entry.stopId || 'a stop';
    const route = entry.routeKey || 'a route';
    switch (entry.id) {
        case 'stop_add': return `Added stop ${stop}`;
        case 'stop_add_to_route': return `Added stop ${stop} to route ${route}`;
        case 'stop_remove': return `Deleted stop ${stop}` + (entry.routeKey ? ` (was on route ${route})` : '');
        case 'stop_remove_from_route': return `Removed stop ${stop} from route ${route}`;
        case 'stop_rename': return `Renamed stop ${entry.stopId || 'a stop'} from "${entry.oldName || ''}" to "${entry.newName || ''}"`;
        case 'route_create': return `Created route ${route}` + (entry.operator ? ` (${entry.operator})` : '');
        case 'route_fork': return `Copied route ${entry.fromRoute || 'a route'} to ${route}`;
        case 'route_delete': return `Deleted route ${route}`;
        case 'route_clear_stops': return `Cleared all stops from route ${route}`;
        case 'operator_create': return `Created operator ${entry.operator || 'new operator'}`;
        case 'operator_delete': return `Deleted operator ${entry.operator || 'an operator'}`;
        case 'save': return 'Saved workspace';
        default:
            // Old save entries have no action id, only a time and a save code.
            // Show them as a plain save. Never print the raw entry.
            if (entry.envelopeSha || entry.envelope || entry.mode) return 'Saved workspace';
            return entry.id ? String(entry.id).replace(/_/g, ' ') : 'Saved workspace';
    }
}

function showHistoryDetails(entry, label, when) {
    const dlg = document.createElement('dialog');
    const dlgContent = document.createElement('div');
    dlgContent.className = 'view-note';
    const rows = [['What happened', label], ['Time', when]];
    if (entry.stopId) rows.push(['Stop', entry.stopName && entry.stopName !== entry.stopId ? `${entry.stopName} (${entry.stopId})` : entry.stopId]);
    if (entry.routeKey) rows.push(['Route', entry.routeKey]);
    if (entry.operator) rows.push(['Operator', entry.operator]);
    if (entry.oldName && entry.newName) rows.push(['Name change', `"${entry.oldName}" to "${entry.newName}"`]);
    if (entry.envelope) rows.push(['Restore', 'This save was kept. You can restore it from the list.']);
    else if (entry.envelopeSha || entry.mode) rows.push(['Restore', 'This save was not kept (the workspace was too large for a full copy), so it cannot be restored.']);
    dlgContent.innerHTML = rows.map(([k, v]) => `<p><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</p>`).join('');
    const closeBtn = document.createElement('button');
    closeBtn.className = 'action-btn secondary';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => dlg.close());
    dlgContent.appendChild(closeBtn);
    dlg.appendChild(dlgContent);
    document.body.appendChild(dlg);
    dlg.showModal();
}

'''
t = t[:start] + new_ui + t[end:]
save('tabs.js', t, nl)
print('tabs.js done')

# ---------- firebase.cloud.js ----------
t, nl = load('firebase.cloud.js')
t = rep(t, 'recordHistory(encoded, savedWorkspaceId);', 'recordHistorySave(encoded, savedWorkspaceId);', 'cloud call', 1)
start = t.index('export async function recordHistory(workspaceId, actionType, actionData = {}) {')
end = t.index('export function setupRealtimeListener() {')
new_cloud = '''let _pendingHistoryAction = null;

/** Queue the action that caused the next save. The save writes it with the
 *  snapshot fields in one entry, so the log can say both what changed and
 *  restore that save. The last queued action before a save wins. */
export function queueHistoryAction(actionType, actionData = {}) {
    if (!actionType) return;
    _pendingHistoryAction = { id: actionType, ...actionData };
}

/** Kept name for older callers: an action-only call now just queues the
 *  action for the next save to carry. */
export function recordHistory(workspaceId, actionType, actionData = {}) {
    queueHistoryAction(actionType, actionData);
}

export async function recordHistorySave(encoded, workspaceId) {
    try {
        if (!db || !workspaceId) return;
        const workspaceDoc = doc(db, 'workspaces', workspaceId);
        const snap = await getDoc(workspaceDoc);
        if (!snap.exists()) { console.warn('[history] workspace document not found:', workspaceId); return; }
        const docData = snap.data();
        let history = Array.isArray(docData.history) ? docData.history.slice() : [];
        // Adopt legacy entries from access.history once, then delete that key.
        const legacy = docData.access && Array.isArray(docData.access.history) ? docData.access.history : null;
        if (legacy && !history.length) history = legacy.slice();
        const now = Date.now();
        const keepEnvelope = Boolean(encoded && encoded.mode !== 'chunks' && encoded.envelope
            && (encoded.bytes || 0) <= 150000);
        const action = _pendingHistoryAction;
        _pendingHistoryAction = null;
        // Keep only the latest rename per stop; drop older ones.
        if (action && action.id === 'stop_rename' && action.stopId) {
            history = history.filter((e) => !(e.id === 'stop_rename' && e.stopId === action.stopId));
        }
        const entry = {
            ...(action || { id: 'save' }),
            seq: now * 100 + (_historySeq++ % 100),
            timestamp: now,
            mode: (encoded && encoded.mode) || 'single',
            envelopeSha: (encoded && encoded.sha256) || null,
            envelope: keepEnvelope ? encoded.envelope : null
        };
        history.unshift(entry);
        history = history.slice(0, 50);
        const fields = { history };
        if (legacy) {
            const access = { ...docData.access };
            delete access.history;
            fields.access = access;
        }
        await setDoc(workspaceDoc, fields, { merge: true });
        if (workspaceId === state.activeWorkspaceId) {
            state.workspaceHistory = history;
            try { window.refreshHistoryTab?.(); window.renderHistoryUI?.(); }
            catch (e) { console.error('History refresh after save failed:', e); }
        }
        console.log('[history] recorded save seq', entry.seq, 'for workspace', workspaceId);
    } catch (e) {
        console.warn('[history] cloud record failed:', e);
    }
}


'''
t = t[:start] + new_cloud + t[end:]
save('firebase.cloud.js', t, nl)
print('firebase.cloud.js done')

# ---------- firebase.local.js ----------
t, nl = load('firebase.local.js')
t = rep(t, 'let _historySeq = 0;\nfunction recordHistoryLocal(encoded, workspaceId) {',
"""let _historySeq = 0;
let _pendingHistoryAction = null;

/** Queue the action that caused the next save (same contract as cloud). */
export function queueHistoryAction(actionType, actionData = {}) {
    if (!actionType) return;
    _pendingHistoryAction = { id: actionType, ...actionData };
}

function recordHistoryLocal(encoded, workspaceId) {""", 'local queue', 1)
t = rep(t, '        const now = Date.now();\n        const keepEnvelope',
"""        const now = Date.now();
        const action = _pendingHistoryAction;
        _pendingHistoryAction = null;
        if (action && action.id === 'stop_rename' && action.stopId) {
            currentHistory = currentHistory.filter((e) => !(e.id === 'stop_rename' && e.stopId === action.stopId));
        }
        const keepEnvelope""", 'local consume', 1)
t = rep(t, '        const newEntry = {\n            seq: now * 100 + (_historySeq++ % 100),',
"""        const newEntry = {
            ...(action || { id: 'save' }),
            seq: now * 100 + (_historySeq++ % 100),""", 'local entry', 1)
save('firebase.local.js', t, nl)
print('firebase.local.js done')

# ---------- firebase.js wrapper ----------
t, nl = load('firebase.js')
t = rep(t, 'export function saveState(force = false) { return pick().saveState(force); }',
"""export function saveState(force = false) { return pick().saveState(force); }
export function queueHistoryAction(actionType, actionData = {}) { return pick().queueHistoryAction(actionType, actionData); }""", 'wrapper', 1)
save('firebase.js', t, nl)
print('firebase.js done')

# ---------- stops.js ----------
t, nl = load('stops.js')
t = rep(t, "import { saveState } from './firebase.js';",
        "import { saveState, queueHistoryAction } from './firebase.js';", 'stops import', 1)
# addStopToActiveRoute: 3 immediate branches share this pattern
old_pat = 'saveState(); drawAllRoutes(); recalculateModel(); window.updateRoutePaths(); map.closePopup();'
seg_start = t.index('window.addStopToActiveRoute = function(stopId) {')
seg_end = t.index('window.confirmAddStopWithWaypoints = function')
seg = t[seg_start:seg_end]
print('add branch pattern in segment:', seg.count(old_pat))
seg = seg.replace(old_pat,
  "queueHistoryAction('stop_add_to_route', { stopId, stopName: (stop && stop.name) || stopId, routeKey: state.activeRouteName });\n            " + old_pat)
t = t[:seg_start] + seg + t[seg_end:]
# confirmAddStopWithWaypoints
t = insert_before_save(t, 'window.confirmAddStopWithWaypoints = function(selectedPathIndex) {',
    "queueHistoryAction('stop_add_to_route', { stopId: pending.toId, stopName: (state.stopDatabase[pending.toId] && state.stopDatabase[pending.toId].name) || pending.toId, routeKey: pending.rte });", 'confirm')
# removeStopFromRoute
t = insert_before_save(t, 'window.removeStopFromRoute = function(stopId) {',
    "queueHistoryAction('stop_remove_from_route', { stopId, stopName: (state.stopDatabase[stopId] && state.stopDatabase[stopId].name) || stopId, routeKey: state.activeRouteName });", 'remove from route')
# deleteStopGlobally
ds = t.index('window.deleteStopGlobally = function(stopId) {')
seg_end = t.index('window.renameStop = function', ds)
seg = t[ds:seg_end]
seg = seg.replace('for (let op in state.operators) {', 'let affectedRoute = null;\n    for (let op in state.operators) {', 1)
seg = seg.replace('if (idx > -1) refs.splice(idx, 1);',
                  'if (idx > -1) { refs.splice(idx, 1); if (!affectedRoute) affectedRoute = rte; }', 1)
seg = seg.replace('delete state.stopDatabase[stopId];',
"""const deletedStop = { stopId, stopName: (state.stopDatabase[stopId] && state.stopDatabase[stopId].name) || stopId };
    if (affectedRoute) deletedStop.routeKey = affectedRoute;
    queueHistoryAction('stop_remove', deletedStop);
    delete state.stopDatabase[stopId];""", 1)
t = t[:ds] + seg + t[seg_end:]
# renameStop
t = rep(t, 'stop.name = newName.trim();',
"""const oldName = stop.name;
    stop.name = newName.trim();
    queueHistoryAction('stop_rename', { stopId, stopName: stop.name, oldName, newName: stop.name });""", 'rename', 1)
save('stops.js', t, nl)
print('stops.js done')

# ---------- routes.js ----------
t, nl = load('routes.js')
t = rep(t, "import { saveState } from './firebase.js';",
        "import { saveState, queueHistoryAction } from './firebase.js';", 'routes import', 1)
t = insert_before_save(t, 'window.forkRoute = function(op, rte) {',
    "queueHistoryAction('route_fork', { routeKey: newName, fromRoute: rte, operator: op });", 'fork')
t = insert_before_save(t, 'window.deleteRoute = function(op, rte) {',
    "queueHistoryAction('route_delete', { routeKey: rte, operator: op });", 'delete route')
t = insert_before_save(t, 'window.clearRouteStops = function(op, rte) {',
    "queueHistoryAction('route_clear_stops', { routeKey: rte, operator: op });", 'clear stops')
t = insert_before_save(t, 'window.createNewRoute = function() {',
    "queueHistoryAction('route_create', { routeKey: newName, operator: targetOp });", 'create route')
t = insert_before_save(t, 'window.createNewOperator = function() {',
    "queueHistoryAction('operator_create', { operator: newName });", 'create operator')
t = insert_before_save(t, 'window.deleteOperator = function(op) {',
    "queueHistoryAction('operator_delete', { operator: op });", 'delete operator')
save('routes.js', t, nl)
print('routes.js done')

# ---------- mapInteraction.js ----------
t, nl = load('mapInteraction.js')
t = rep(t, "import { getInteractionMode } from './interactionMode.js';",
"""import { getInteractionMode } from './interactionMode.js';
import { queueHistoryAction } from './firebase.js';""", 'map import', 1)
t = rep(t, 'zeroPoiFields(state.stopDatabase[newId]);',
"""zeroPoiFields(state.stopDatabase[newId]);
    queueHistoryAction('stop_add', { stopId: newId, stopName: state.stopDatabase[newId].name });""", 'map add', 1)
save('mapInteraction.js', t, nl)
print('mapInteraction.js done')
