// backendHost.js — "where is this build running?" asked once, answered once.
//
// Both firebase.js (which backend to call) and firebase.cloud.js (whether to
// initialize Firebase at all) must agree, or a dev deployment could open a
// connection to production. Keeping the rule in one file makes disagreement
// impossible.
//
// Safety direction, stated once: the production hostname ALWAYS gets the
// production cloud backend. Nothing — no query parameter, no pattern — can
// make the live site serve local data or a different Firebase project.

export const PRODUCTION_HOSTS = [
    "dhyder-ufa-transit-flow-estimation.static.hf.space"
];

// Loopback addresses. 127.0.0.1 and [::1] are what `python -m http.server`
// actually serves under; "localhost" covers manual typing and some browsers.
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

// A second Space, e.g. dhyder-ufa-transit-flow-estimation-dev.static.hf.space.
// Anchored and owner/name-specific, so an unrelated Space cannot match.
const DEV_SPACE_PATTERN = /^dhyder-ufa-transit-flow-estimation-[a-z0-9-]+\.static\.hf\.space$/;

export function isProductionHost(hostname = location.hostname) {
    return PRODUCTION_HOSTS.includes(hostname);
}

export function isDevHost(hostname = location.hostname) {
    // Production wins first, unconditionally.
    if (isProductionHost(hostname)) return false;
    if (LOCAL_HOSTS.includes(hostname)) return true;
    if (DEV_SPACE_PATTERN.test(hostname)) return true;
    // Escape hatch for a differently named Space, never for production.
    return new URLSearchParams(location.search).get('dev') === '1';
}

// ?cloud=1 on a dev host deliberately exercises the real cloud path.
// (Job 2 will retarget this at a dev Firebase project; until then it points
// at production, so firebase.js warns loudly when it is used.)
export function wantsCloudOverride() {
    return new URLSearchParams(location.search).get('cloud') === '1';
}

export const USE_LOCAL_BACKEND = isDevHost() && !wantsCloudOverride();
