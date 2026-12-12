// rolesUsers.js — owner-only Roles & Users panel.
//
// Reads and writes state.currentWorkspaceAccess (a map keyed by uid or email
// to one of: owner, planner, editor, viewer). Saving calls window.saveState().
import { state } from './state.js';

const ROLES = ['owner', 'planner', 'editor', 'viewer'];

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
                <span id="ruStatus" class="view-note"></span>
            </div>
        </div>
    `;

    host.querySelectorAll('.ru-role').forEach((sel) => {
        sel.addEventListener('change', (e) => {
            const key = e.target.dataset.key;
            accessMap()[key] = e.target.value;
            syncEditors();
        });
    });
    host.querySelectorAll('.ru-remove').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            const key = e.target.dataset.key;
            delete accessMap()[key];
            syncEditors();
            renderRolesUsers();
        });
    });
    const addBtn = host.querySelector('#ruAddBtn');
    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const key = (host.querySelector('#ruNewKey')?.value || '').trim();
            const role = host.querySelector('#ruNewRole')?.value || 'viewer';
            if (!key) return;
            accessMap()[key] = role;
            syncEditors();
            renderRolesUsers();
        });
    }
    const saveBtn = host.querySelector('#ruSaveBtn');
    if (saveBtn) {
        saveBtn.addEventListener('click', () => {
            syncEditors();
            if (typeof window.saveState === 'function') window.saveState();
            const st = host.querySelector('#ruStatus');
            if (st) st.textContent = 'Saved.';
        });
    }
}
