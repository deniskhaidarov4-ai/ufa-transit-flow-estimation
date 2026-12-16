// metroConfig.js — backend candidates for the Metro view.
//
// Default candidate order: local-a, local-b, cloud, client-snap.
// The Tailscale Funnel hostnames below are placeholders. Override them at
// runtime before the Metro view is first opened:
//   window.METRO_BACKENDS = [{ id, url, kind }, ...]
// or persist an override in localStorage under "metroBackends":
//   localStorage.setItem("metroBackends", JSON.stringify([...]))
// The cloud URL depends on the Space that serves this page. Each backend
// allows only its own Space origin, so the dev Space must not call the prod
// backend (and the reverse). Detection is by hostname — no flag to set.
//   prod Space  dhyder-ufa-transit-flow-estimation.static.hf.space
//     -> https://utfe-backend.onrender.com
//   dev Space   dhyder-ufa-transit-flow-estimation-dev.static.hf.space
//     -> https://utfe-backend-dev.onrender.com
// Any other host (localhost, a local file) defaults to the dev backend
// unless an explicit override is given before the Metro view first opens:
//   window.METRO_CLOUD_URL = 'https://...'
export const PROD_CLOUD_URL = 'https://utfe-backend.onrender.com';
export const DEV_CLOUD_URL = 'https://utfe-backend-dev.onrender.com';

export function cloudUrlForHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  // The dev host contains "-dev."; the prod host does not.
  if (host.includes('-dev.')) return DEV_CLOUD_URL;
  if (host.includes('static.hf.space')) return PROD_CLOUD_URL;
  return DEV_CLOUD_URL;
}

export const CLOUD_URL = cloudUrlForHost(
  typeof location !== 'undefined' ? location.hostname : '',
);

export const DEFAULT_BACKENDS = [
  {
    id: 'local-a',
    url: 'https://local-a.tailnet.ts.net',
    kind: 'local',
  },
  {
    id: 'local-b',
    url: 'https://local-b.tailnet.ts.net',
    kind: 'local',
  },
  {
    id: 'cloud',
    url: CLOUD_URL,
    kind: 'cloud',
  },
];

export const PROBE_TIMEOUTS_MS = {
  local: 2500,
  cloud: 45000,
};

export const POST_TIMEOUTS_MS = {
  localHealthy: 20000,
  localCold: 5000,
  cloudHealthy: 30000,
  cloudCold: 75000,
};

function validBackends(list) {
  if (!Array.isArray(list)) return null;
  const cleaned = list
    .filter((b) => b && typeof b === 'object' && typeof b.url === 'string' && b.url)
    .map((b, i) => ({
      id: String(b.id || `backend-${i}`),
      url: b.url.replace(/\/+$/, ''),
      kind: b.kind === 'local' ? 'local' : 'cloud',
    }));
  return cleaned.length ? cleaned : null;
}

export function getBackends() {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('metroBackends') : null;
    if (stored) {
      const parsed = validBackends(JSON.parse(stored));
      if (parsed) return parsed;
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined' && window.METRO_BACKENDS) {
      const parsed = validBackends(window.METRO_BACKENDS);
      if (parsed) return parsed;
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined' && window.METRO_CLOUD_URL) {
      const base = DEFAULT_BACKENDS.map((b) => ({ ...b }));
      const cloud = base.find((b) => b.kind === 'cloud');
      if (cloud) cloud.url = String(window.METRO_CLOUD_URL).replace(/\/+$/, '');
      return base;
    }
  } catch (_) {}
  return DEFAULT_BACKENDS.map((b) => ({ ...b }));
}

export const DEFAULT_LAYOUT_OPTIONS = { maxAggrDist: 10, geoPen: 5 };

const LAYOUT_OPTION_LIMITS = {
  maxAggrDist: [0, 1000],
  geoPen: [0, 100],
};

function applyLayoutOverrides(out, raw) {
  if (!raw || typeof raw !== 'object') return;
  for (const key of Object.keys(LAYOUT_OPTION_LIMITS)) {
    const value = raw[key];
    if (value === undefined || value === null || value === '') continue;
    const num = Number(value);
    if (!Number.isFinite(num)) continue;
    const [min, max] = LAYOUT_OPTION_LIMITS[key];
    out[key] = Math.max(min, Math.min(max, num));
  }
}

export function getLayoutOptions() {
  const out = { ...DEFAULT_LAYOUT_OPTIONS };
  try {
    if (typeof window !== 'undefined' && window.METRO_LAYOUT_OPTIONS) {
      applyLayoutOverrides(out, window.METRO_LAYOUT_OPTIONS);
    }
  } catch (_) {}
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('metroLayoutOptions') : null;
    if (stored) applyLayoutOverrides(out, JSON.parse(stored));
  } catch (_) {}
  return out;
}
