// globalRoles.js — two tiers of access, resolved in one place.
//
// Tier 1, the WORKSPACE grant: `ownerId`, the `access` map, and the legacy
// `editors` list on the workspace document. It is the owner's own answer and it
// wins.
// Tier 2, the GLOBAL grant: `config/roles.access`, an app-wide default for an
// account that the workspace does not name. A global `owner` is treated as
// `planner` on purpose: it says "may plan anywhere", never "owns everything".
//
// The answer carries the SOURCE, because the Roles & Users panel and the banner
// must say which tier gave the role.
export const ROLES = ['owner', 'planner', 'editor', 'viewer'];
const EDIT_ROLES = ['owner', 'planner', 'editor'];

function normalizeRole(value) {
    return ROLES.includes(value) ? value : null;
}

/** Look a uid key up first, then an email key, ignoring email case. */
export function lookupRole(map, uid, email) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    if (uid && normalizeRole(map[uid])) return normalizeRole(map[uid]);
    if (!email) return null;
    const lower = String(email).toLowerCase();
    for (const key of Object.keys(map)) {
        if (key.toLowerCase() !== lower) continue;
        const role = normalizeRole(map[key]);
        if (role) return role;
    }
    return null;
}

/** The app-wide role, clamped so no global grant can own a workspace. */
export function globalRoleFor(globalRoles, uid, email) {
    const role = lookupRole(globalRoles, uid, email);
    return role === 'owner' ? 'planner' : role;
}

/** The role this workspace's own document grants, or null when it names nobody. */
export function workspaceRoleFrom(doc, uid, email) {
    if (!doc) return null;
    if (doc.ownerId && uid && doc.ownerId === uid) return 'owner';
    const fromMap = lookupRole(doc.access, uid, email);
    if (fromMap) return fromMap;
    if (email) {
        const lower = String(email).toLowerCase();
        const editors = Array.isArray(doc.editors) ? doc.editors : [];
        if (editors.some((e) => String(e).toLowerCase() === lower)) return 'editor';
    }
    return null;
}

/**
 * Resolve one role and its source.
 * `source` is 'workspace', 'global', 'guest' (anonymous, named nowhere) or 'default'.
 */
export function resolveRole({ doc, globalRoles, uid, email, isGuest } = {}) {
    const fromWorkspace = workspaceRoleFrom(doc, uid, email);
    if (fromWorkspace) return { role: fromWorkspace, source: 'workspace' };
    const fromGlobal = globalRoleFor(globalRoles, uid, email);
    if (fromGlobal) return { role: fromGlobal, source: 'global' };
    if (!email) return { role: 'viewer', source: 'guest' };
    return { role: 'viewer', source: 'default' };
}

/** True when this role may change a workspace's plan (not its roles). */
export function canEditRole(role) {
    return EDIT_ROLES.includes(role);
}

/** Human label for the source of a role, used by the panel and the banner. */
export function sourceLabel(source) {
    if (source === 'workspace') return 'this workspace';
    if (source === 'global') return 'your global role';
    if (source === 'guest') return 'guest';
    return 'no grant (read-only)';
}
