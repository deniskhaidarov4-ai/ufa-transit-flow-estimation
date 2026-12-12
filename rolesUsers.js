// rolesUsers.js — owner-only Roles & Users panel.
//
// Reads and writes state.currentWorkspaceAccess (a map keyed by uid or email
// to one of: owner, planner, editor, viewer). Saving calls window.saveState().
import { state } from './state.js';

const ROLES = ['owner', 'planner', 'editor', 'viewer'];

// Result of the last role write, shown in the panel. Kept outside the render so a
// snapshot that repaints the table cannot swallow the message.
let _status = '';

// Write the roles as soon as they change. "Add" used to change only the screen, so
// an owner who added a user and closed the tab had granted nothing — and the invited
// account stayed a viewer.
async function persistRoles() {
    syncEditors();
    if (!state.activeWorkspaceId || typeof window.writeWorkspaceRoles !== 'function') {
        _status = 'Not saved: no workspace is open.';
        renderRolesUsers();
        return false;
    }
    try {
        await window.writeWorkspaceRoles(state.activeWorkspaceId, state.currentWorkspaceAccess, state.currentWorkspaceEditors);
        _status = 'Saved.';
        renderRolesUsers();
        return true;
    } catch (e) {
        // Say the write failed. "Saved." over a denied write is how the role silently
        // stayed a viewer.
        _status = 'Not saved: ' + (e && e.message ? e.message : e);
        renderRolesUsers();
        return false;
    }
}

function accessMap() {
    if (!state.currentWorkspaceAccess || typeof state.currentWorkspaceAccess !== 'object' || Array.isArray(state.currentWorkspaceAccess)) {
        state.currentWorkspaceAccess = {};
    }
    return state.currentWorkspaceAccess;
}

function syncEditors() {
    const am = accessMap();
    const emails = Object.keys(am).filter((k) => k.includes('@') && am[k] !== 'viewer');
    state.currentWorkspaceEditors = emails;
}

// Roles granted before the access map existed live only in the Editors list. The
// panel reads the map, so such a user was invisible there — and saving after an edit
// rebuilt the Editors list from the map, which silently removed their grant. Fold the
// old email grants into the view so they are shown and kept. An explicit role in the
// map always wins over the legacy list.
export function mergeEditorsIntoAccess(access, editors) {
    const map = (access && typeof access === 'object' && !Array.isArray(access)) ? { ...access } : {};
    for (const email of (Array.isArray(editors) ? editors : [])) {
        if (typeof email === 'string' && email.includes('@') && !map[email]) map[email] = 'editor';
    }
    return Object.keys(map).length ? map : null;
}

function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderRolesUsers() {
    const host = document.getElementById('rolesUsersHost');
    if (!host) return;
    // A repaint must not erase an email the owner is still typing.
    const draftKey = host.querySelector('#ruNewKey')?.value || '';
    const draftRole = host.querySelector('#ruNewRole')?.value || 'viewer';
    const isOwner = state.currentUserRole === 'owner' && !state.isViewingShared;
    if (!isOwner) {
        host.innerHTML = '<div class="view-note">Roles & Users is available to the workspace owner only.</div>';
        return;
    }
    const am = accessMap();
    const rows = Object.keys(am).map((key) => {
        const role = ROLES.includes(am[key]) ? am[key] : 'viewer';
        return `<tr>
            <td>${escapeHtml(key)}</td>
            <td>
                <select class="ru-role" data-key="${escapeHtml(key)}">
                    ${ROLES.map((r) => `<option value="${r}" ${r === role ? 'selected' : ''}>${r}</option>`).join('')}
                </select>
            </td>
            <td><button class="mini-btn ru-remove" data-key="${escapeHtml(key)}">Remove</button></td>
        </tr>`;
    }).join('');
    host.innerHTML = `
        <div class="answers-page">
            <header class="view-head">
                <div>
                    <h2>Roles & Users</h2>
                    <div class="view-note">Assign a role per account (by email or uid). Only accounts listed here get a role: an account that is not listed can open a shared link but stays a read-only viewer. This list belongs to this workspace — it is not the list of Firebase accounts in the project. Changes save with the workspace.</div>
                </div>
            </header>
            <table class="ru-table" style="width:100%; border-collapse:collapse;">
                <thead><tr><th>User</th><th>Role</th><th></th></tr></thead>
                <tbody>${rows || '<tr><td colspan="3" class="view-note">No users yet.</td></tr>'}</tbody>
            </table>
            <div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <input id="ruNewKey" type="text" placeholder="email or uid" style="flex:1; min-width:180px;" />
                <select id="ruNewRole">${ROLES.map((r) => `<option value="${r}">${r}</option>`).join('')}</select>
                <button class="mini-btn" id="ruAddBtn">Add</button>
            </div>
            <div style="margin-top:10px;">
                <button class="mini-btn" id="ruSaveBtn">Save roles</button>
                <span id="ruStatus" class="view-note">${escapeHtml(_status)}</span>
            </div>
        </div>
    `;

    const keyInput = host.querySelector('#ruNewKey');
    if (keyInput) keyInput.value = draftKey;
    const roleInput = host.querySelector('#ruNewRole');
    if (roleInput) roleInput.value = draftRole;

    host.querySelectorAll('.ru-role').forEach((sel) => {
        sel.addEventListener('change', (e) => {
            accessMap()[e.target.dataset.key] = e.target.value;
            persistRoles();
        });
    });
    host.querySelectorAll('.ru-remove').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            delete accessMap()[e.target.dataset.key];
            persistRoles();
        });
    });
    const addBtn = host.querySelector('#ruAddBtn');
    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const key = (host.querySelector('#ruNewKey')?.value || '').trim();
            const role = host.querySelector('#ruNewRole')?.value || 'viewer';
            if (!key) { _status = 'Type an email or uid first.'; renderRolesUsers(); return; }
            if (key.includes('@') && key !== key.toLowerCase()) {
                // Firebase gives back the address as typed, but one stray capital is the
                // usual reason a grant never matches. Store the lower-case form.
                accessMap()[key.toLowerCase()] = role;
            } else {
                accessMap()[key] = role;
            }
            // Clear the draft only when the add succeeds; a failed write keeps the text.
            persistRoles().then((ok) => { if (ok) { const input = document.getElementById('ruNewKey'); if (input) input.value = ''; _status = 'Saved.'; } });
        });
    }
    const saveBtn = host.querySelector('#ruSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', () => { persistRoles(); });
}
