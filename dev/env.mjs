// env.mjs — the browser globals the app expects, for running its modules under Node.
//
// The app is written for a page: `leaflet.js` needs a global `L`, spreadsheets of code assign
// `window.state`, Firebase arrives over a CDN. None of that is a build step, so Node can evaluate
// the same files as long as these globals exist. Import this module FIRST, before any app module.
//
// This is a scaffold for checking, not a simulation: nothing here renders, and a module that needs
// a real layout, canvas or event loop will still fail. That is what devtests.html is for.

const noop = () => {};
const stubEl = () => {
    const el = {
        style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        children: [], innerHTML: '', textContent: '', value: '', checked: false,
        appendChild: (c) => c, removeChild: noop, insertBefore: (c) => c,
        setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
        addEventListener: noop, removeEventListener: noop, dispatchEvent: noop,
        querySelector: () => null, querySelectorAll: () => [], closest: () => null,
        focus: noop, blur: noop, click: noop, getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0 }),
        getContext: () => null, toDataURL: () => 'data:,', width: 0, height: 0
    };
    return el;
};

globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => stubEl(),
    createElementNS: () => stubEl(),
    addEventListener: noop,
    removeEventListener: noop,
    body: stubEl(),
    documentElement: stubEl(),
    head: stubEl(),
    readyState: 'complete',
    cookie: ''
};
globalThis.localStorage = {
    _v: new Map(),
    getItem(k) { return this._v.has(k) ? this._v.get(k) : null; },
    setItem(k, v) { this._v.set(k, String(v)); },
    removeItem(k) { this._v.delete(k); },
    clear() { this._v.clear(); },
    get length() { return this._v.size; },
    key() { return null; }
};
globalThis.sessionStorage = globalThis.localStorage;
// navigator exists and is read-only in Node; patch the pieces instead of replacing it.
try {
    Object.defineProperty(globalThis.navigator, 'userAgent', { value: 'node-linkcheck', configurable: true });
    Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
} catch (e) { /* not fatal: only used by feature sniffing */ }
globalThis.location = {
    origin: 'http://localhost', href: 'http://localhost/', search: '', hash: '', pathname: '/',
    protocol: 'http:', hostname: 'localhost', host: 'localhost', port: '', assign: noop, reload: noop
};
globalThis.history = { replaceState: noop, pushState: noop };
globalThis.fetch = async () => ({ ok: false, status: 0, json: async () => ({}), text: async () => '' });
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop });
globalThis.performance = globalThis.performance || { now: () => Date.now() };
globalThis.alert = noop;
globalThis.confirm = () => false;
globalThis.prompt = () => null;
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.dispatchEvent = () => true;
if (typeof globalThis.Event !== 'function') {
    globalThis.Event = class Event { constructor(type) { this.type = type; } };
}
if (typeof globalThis.CustomEvent !== 'function') {
    globalThis.CustomEvent = class CustomEvent extends globalThis.Event {
        constructor(type, init) { super(type); this.detail = init && init.detail; }
    };
}
// Some modules fire work at import time (a store hydrate). Its failure is not a LINK failure and
// must not be reported as one, so it is caught and printed apart from the module report.
export const asyncNoise = [];
process.on('uncaughtException', (e) => asyncNoise.push(e));
process.on('unhandledRejection', (e) => asyncNoise.push(e));
globalThis.Firebase = undefined;

// Leaflet is a global `L` from a CDN script tag. A self-returning proxy is enough to let a module
// that builds a layer at import time evaluate: every property is callable and returns the proxy.
const LCHAIN = new Proxy(function () {}, {
    get: () => LCHAIN,
    apply: () => LCHAIN,
    construct: () => LCHAIN,
    has: () => true
});
globalThis.L = LCHAIN;


export const NOOP = noop;
