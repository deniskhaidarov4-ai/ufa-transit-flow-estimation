// rolesUsers.js — the Roles & Users panel, in two tiers.
//
// Tier 1: global roles (config/roles). The app-wide default for an account that a
// workspace does not name. Only a global roles admin may edit them.
// Tier 2: this workspace's roles (ownerId, the access map, the editors list). Only
// the workspace's owner may edit them. A global planner sees the tab and this table
// read-only on a workspace they do not own.
//
// Every change writes at once and reports "Saved." or "Not saved: <reason>".
import { state } from './state.js';
import { ROLES, globalRoleFor, sourceLabel } from './globalRoles.js';

let _status = '';
let _rosterRequested = false;
let _rosterLoading = false;
let _rosterError = '';

function accessMap() {
    if (!state.currentWorkspaceAccess || typeof state.currentWorkspaceAccess !== 'object' || Array.isArray(state.currentWorkspaceAccess)) {
        state.currentWorkspaceAccess = {};
    }
    return state.currentWorkspaceAccess;
}

function globalMap() {
    if (!state.globalRoles || typeof state.globalRoles !== 'object' || Array.isArray(state.globalRoles)) {
        state.globalRoles = {};
    }
    return state.globalRoles;
}

function syncEditors() {
    const am = accessMap();
    const emails = Object.keys(am).filter((k) => k.includes('@') && am[k] !== 'viewer');
    state.currentWorkspaceEditors = emails;
}

// Roles granted before the access map existed live only in the Editors list. The
// panel reads the map, so such a user was invisible there — and saving after an edit
// rebuilt the Editors list from the map and silently removed their grant. Fold the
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

// Who may see what. The app-wide user registry shows every account's email and
// uid, and the global-role column shows an app-wide grant, so neither is offered to
// a planner reading someone else's workspace or to any viewer.
export function panelVisibility({ canSee = false, isGlobalAdmin = false, canManageWorkspace = false } = {}) {
    return {
        canSee: !!canSee,
        seeGlobalSection: !!isGlobalAdmin,
        seeGlobalColumn: !!(canManageWorkspace || isGlobalAdmin),
        seeRoster: !!isGlobalAdmin,
        seeAdmins: !!isGlobalAdmin
    };
}

function roleOptions(selected) {
    return ROLES.map((r) => `<option value="${r}" ${r === selected ? 'selected' : ''}>${r}</option>`).join('');
}

async function persistWorkspaceRoles() {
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
        _status = 'Not saved: ' + (e && e.message ? e.message : e);
        renderRolesUsers();
        return false;
    }
}

async function persistGlobalRoles() {
    if (!state.isGlobalAdmin || typeof window.writeGlobalRoles !== 'function') {
        _status = 'Not saved: you are not a global roles admin.';
        renderRolesUsers();
        return false;
    }
    // Seed the admin list on the first save, so the next admin is not locked out.
    const email = state.currentUserEmail;
    if (email && !state.globalRolesAdmins.some(a => String(a).toLowerCase() === email.toLowerCase())) {
        state.globalRolesAdmins = [...state.globalRolesAdmins, email];
    }
    try {
        await window.writeGlobalRoles(state.globalRoles, state.globalRolesAdmins);
        _status = 'Saved.';
        renderRolesUsers();
        return true;
    } catch (e) {
        _status = 'Not saved: ' + (e && e.message ? e.message : e);
        renderRolesUsers();
        return false;
    }
}

function fetchRosterOnce() {
    if (_rosterRequested || _rosterLoading || typeof window.fetchUserRoster !== 'function') return;
    _rosterRequested = true;
    _rosterLoading = true;
    window.fetchUserRoster()
        .then((rows) => {
            if (Array.isArray(rows)) {
                state.userRoster = rows;
                _rosterError = '';
            } else {
                _rosterError = 'The user list needs the updated security rules (a /users collection).';
            }
        })
        .catch((e) => { _rosterError = 'Could not read the user list: ' + (e && e.message ? e.message : e); })
        .finally(() => {
            _rosterLoading = false;
            // Re-render only while the panel is still the active tab.
            if (document.getElementById('tabBtn-roles')?.classList.contains('is-active')) renderRolesUsers();
        });
}

export function renderRolesUsers() {
    const host = document.getElementById('rolesUsersHost');
    if (!host) return;
    if (!state || state.isViewingShared) {
        host.innerHTML = '<div class="view-note">Roles &amp; Users is available to the workspace owner and to app-wide planners.</div>';
        return;
    }
    const canManageWorkspace = state.currentUserRole === 'owner' && state.roleSource === 'workspace';
    const canManageGlobal = !!state.isGlobalAdmin;
    // An owner or any planner may read the panel; only the owner edits this workspace's
    // rows and only a global admin edits the app-wide ones.
    const canSee = canManageWorkspace || canManageGlobal
        || state.currentUserRole === 'owner' || state.currentUserRole === 'planner';
    const vis = panelVisibility({ canSee, isGlobalAdmin: canManageGlobal, canManageWorkspace });
    if (!canSee) {
        host.innerHTML = '<div class="view-note">Roles &amp; Users is available to the workspace owner and to app-wide planners.</div>';
        return;
    }
    // A repaint must not erase an email the owner is still typing.
    const draftKey = host.querySelector('#ruNewKey')?.value || '';
    const draftRole = host.querySelector('#ruNewRole')?.value || 'viewer';
    const draftGlobalKey = host.querySelector('#ruNewGlobalKey')?.value || '';
    const draftGlobalRole = host.querySelector('#ruNewGlobalRole')?.value || 'planner';

    const am = accessMap();
    const gm = globalMap();
    // The registry is read only by a global roles admin; the rules deny everyone else.
    const roster = vis.seeRoster && Array.isArray(state.userRoster) ? state.userRoster : [];
    if (vis.seeRoster) fetchRosterOnce();

    const known = new Set();
    const knownOptions = [];
    const pushKnown = (key, label) => {
        if (!key || known.has(String(key).toLowerCase())) return;
        known.add(String(key).toLowerCase());
        knownOptions.push(`<option value="${escapeHtml(key)}">${escapeHtml(label || key)}</option>`);
    };
    for (const r of roster) { if (r.email) pushKnown(r.email, `${r.email} · uid ${r.uid}`); }
    for (const k of Object.keys(am)) pushKnown(k);
    for (const k of Object.keys(gm)) pushKnown(k);
    const datalist = `<datalist id="ruKnownUsers">${knownOptions.join('')}</datalist>`;

    const workspaceRows = Object.keys(am).map((key) => {
        const role = ROLES.includes(am[key]) ? am[key] : 'viewer';
        const g = globalRoleFor(gm, key, key.includes('@') ? key : null);
        return `<tr>
            <td>${escapeHtml(key)}</td>
            ${vis.seeGlobalColumn ? `<td>${g ? escapeHtml(g) : '—'}</td>` : ''}
            <td>${canManageWorkspace
                ? `<select class="ru-role" data-key="${escapeHtml(key)}">${roleOptions(role)}</select>`
                : escapeHtml(role)}</td>
            <td>${canManageWorkspace ? `<button class="mini-btn ru-remove" data-key="${escapeHtml(key)}">Remove</button>` : ''}</td>
        </tr>`;
    }).join('');

    const globalRows = Object.keys(gm).map((key) => {
        const role = ROLES.includes(gm[key]) ? gm[key] : 'viewer';
        return `<tr>
            <td>${escapeHtml(key)}</td>
            <td>${canManageGlobal
                ? `<select class="ru-global-role" data-key="${escapeHtml(key)}">${roleOptions(role)}</select>`
                : escapeHtml(role)}</td>
            <td>${canManageGlobal ? `<button class="mini-btn ru-global-remove" data-key="${escapeHtml(key)}">Remove</button>` : ''}</td>
        </tr>`;
    }).join('');

    const rosterRows = roster.map((r) => `<tr>
            <td>${escapeHtml(r.email || '—')}</td>
            <td><code>${escapeHtml(r.uid || '')}</code></td>
            <td>${r.lastSeen ? new Date(Number(r.lastSeen)).toLocaleDateString() : '—'}</td>
        </tr>`).join('');

    // The registry is for a global roles admin only: it shows every account's email
    // and uid, so a workspace owner who is not a global admin does not get it either.
    const rosterSection = vis.seeRoster ? `
            <h3 style="margin-top:22px;">Known users</h3>
            <div class="view-note">Accounts that have signed in to this app and recorded themselves. The browser cannot list the Firebase Authentication accounts directly; this registry is the app's own record, with the uid and the email. Only a global roles admin can read it.</div>
            ${_rosterError ? `<div class="view-note">${escapeHtml(_rosterError)}</div>` : ''}
            ${_rosterLoading ? '<div class="view-note">Loading the user list…</div>' : `
            <table class="ru-table" style="width:100%; border-collapse:collapse;">
                <thead><tr><th>Email</th><th>UID</th><th>Last seen</th></tr></thead>
                <tbody>${rosterRows || '<tr><td colspan="3" class="view-note">No accounts recorded yet.</td></tr>'}</tbody>
            </table>`}` : '';

    const adminRows = (Array.isArray(state.globalRolesAdmins) ? state.globalRolesAdmins : []).map((email) => `<tr>
            <td>${escapeHtml(email)}</td>
            <td><button class="mini-btn ru-admin-remove" data-email="${escapeHtml(email)}">Remove</button></td>
        </tr>`).join('');
    const adminsSection = vis.seeAdmins ? `
            <h3 style="margin-top:22px;">Global roles admin</h3>
            <div class="view-note">An admin may edit the app-wide roles and this list. The project owner address (deniskhaidarov4@gmail.com) always keeps the right, so the list can never be emptied by mistake.</div>
            ${adminRows ? `<table class="ru-table" style="width:100%; border-collapse:collapse;">
                <thead><tr><th>Admin email</th><th></th></tr></thead>
                <tbody>${adminRows}</tbody>
            </table>` : '<div class="view-note">No extra admins yet.</div>'}
            <div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <input id="ruNewAdmin" type="email" placeholder="new admin email" style="flex:1; min-width:180px;" />
                <button class="mini-btn" id="ruAddAdminBtn">Add admin</button>
            </div>` : '';

    host.innerHTML = `
        <div class="answers-page">
            <header class="view-head">
                <div>
                    <h2>Roles &amp; Users</h2>
                    <div class="view-note">
                        You are <strong>${escapeHtml(state.currentUserRole)}</strong> — from ${escapeHtml(sourceLabel(state.roleSource))}.
                        A role set on this workspace wins. A global role is the default for every workspace that does not name the account.
                        A global owner is treated as a planner, so no global grant can take ownership of a workspace.
                    </div>
                </div>
            </header>

            ${canManageGlobal ? `
            <h3>Global roles (app-wide)</h3>
            <div class="view-note">Applies to every workspace that does not name the account. You are a global roles admin, so you can edit these. A global owner is treated as a planner.</div>
            <table class="ru-table" style="width:100%; border-collapse:collapse;">
                <thead><tr><th>Account</th><th>Global role</th><th></th></tr></thead>
                <tbody>${globalRows || '<tr><td colspan="3" class="view-note">No global roles yet.</td></tr>'}</tbody>
            </table>
            <div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <input id="ruNewGlobalKey" list="ruKnownUsers" type="text" placeholder="email or uid" style="flex:1; min-width:180px;" />
                <select id="ruNewGlobalRole">${roleOptions(draftGlobalRole)}</select>
                <button class="mini-btn" id="ruAddGlobalBtn">Add global role</button>
            </div>` : ''}

            <h3 style="margin-top:22px;">This workspace</h3>
            <div class="view-note">
                ${canManageWorkspace
                    ? 'You own this workspace, so you can change its roles.'
                    : 'The workspace owner sets these. You can read them, not change them.'}
                An account that is named in neither tier can open a shared link but stays a read-only viewer.
                This list is the workspace's roles, not the project's Firebase accounts.
            </div>
            <table class="ru-table" style="width:100%; border-collapse:collapse;">
                <thead><tr><th>Account</th>${vis.seeGlobalColumn ? '<th>Global role</th>' : ''}<th>Workspace role</th><th></th></tr></thead>
                <tbody>${workspaceRows || `<tr><td colspan="${vis.seeGlobalColumn ? 4 : 3}" class="view-note">No workspace roles yet.</td></tr>`}</tbody>
            </table>
            ${canManageWorkspace ? `<div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <input id="ruNewKey" list="ruKnownUsers" type="text" placeholder="email or uid" style="flex:1; min-width:180px;" />
                <select id="ruNewRole">${roleOptions(draftRole)}</select>
                <button class="mini-btn" id="ruAddBtn">Add</button>
                <button class="mini-btn" id="ruSaveBtn">Save roles</button>
            </div>` : ''}

            ${rosterSection}
            ${adminsSection}
            <div id="ruStatus" class="view-note" style="margin-top:12px;">${escapeHtml(_status)}</div>
            ${datalist}
        </div>
    `;

    const keyInput = host.querySelector('#ruNewKey');
    if (keyInput) keyInput.value = draftKey;
    const roleInput = host.querySelector('#ruNewRole');
    if (roleInput) roleInput.value = draftRole;

    host.querySelectorAll('.ru-role').forEach((sel) => {
        sel.addEventListener('change', (e) => {
            accessMap()[e.target.dataset.key] = e.target.value;
            persistWorkspaceRoles();
        });
    });
    host.querySelectorAll('.ru-remove').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            delete accessMap()[e.target.dataset.key];
            persistWorkspaceRoles();
        });
    });
    host.querySelectorAll('.ru-global-role').forEach((sel) => {
        sel.addEventListener('change', (e) => {
            globalMap()[e.target.dataset.key] = e.target.value;
            persistGlobalRoles();
        });
    });
    host.querySelectorAll('.ru-global-remove').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            delete globalMap()[e.target.dataset.key];
            persistGlobalRoles();
        });
    });

    const addBtn = host.querySelector('#ruAddBtn');
    if (addBtn) {
        addBtn.addEventListener('click', () => {
            const key = (host.querySelector('#ruNewKey')?.value || '').trim();
            const role = host.querySelector('#ruNewRole')?.value || 'viewer';
            if (!key) { _status = 'Type an email or uid first.'; renderRolesUsers(); return; }
            accessMap()[key.includes('@') ? key.toLowerCase() : key] = role;
            persistWorkspaceRoles().then((ok) => {
                if (ok) { const input = document.getElementById('ruNewKey'); if (input) input.value = ''; }
            });
        });
    }
    const addGlobalBtn = host.querySelector('#ruAddGlobalBtn');
    if (addGlobalBtn) {
        addGlobalBtn.addEventListener('click', () => {
            const key = (host.querySelector('#ruNewGlobalKey')?.value || '').trim();
            const role = host.querySelector('#ruNewGlobalRole')?.value || 'planner';
            if (!key) { _status = 'Type an email or uid first.'; renderRolesUsers(); return; }
            globalMap()[key.includes('@') ? key.toLowerCase() : key] = role;
            persistGlobalRoles().then((ok) => {
                if (ok) { const input = document.getElementById('ruNewGlobalKey'); if (input) input.value = ''; }
            });
        });
    }
    const saveBtn = host.querySelector('#ruSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', () => { persistWorkspaceRoles(); });

    const addAdminBtn = host.querySelector('#ruAddAdminBtn');
    if (addAdminBtn) {
        addAdminBtn.addEventListener('click', () => {
            const email = (host.querySelector('#ruNewAdmin')?.value || '').trim().toLowerCase();
            if (!email || !email.includes('@')) { _status = 'Type an admin email first.'; renderRolesUsers(); return; }
            if (!state.globalRolesAdmins.some(a => String(a).toLowerCase() === email)) {
                state.globalRolesAdmins = [...state.globalRolesAdmins, email];
            }
            persistGlobalRoles().then((ok) => {
                if (ok) { const input = document.getElementById('ruNewAdmin'); if (input) input.value = ''; }
            });
        });
    }
    host.querySelectorAll('.ru-admin-remove').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            const email = String(e.target.dataset.email || '').toLowerCase();
            state.globalRolesAdmins = state.globalRolesAdmins.filter(a => String(a).toLowerCase() !== email);
            persistGlobalRoles();
        });
    });
}
