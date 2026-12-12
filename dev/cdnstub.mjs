// cdnstub.mjs — an ESM hook that lets Node evaluate browser modules.
//
// Two things the app relies on that Node cannot resolve on its own:
//   1. Firebase is imported straight from a CDN URL (https://www.gstatic.com/...). Node's module
//      loader only accepts file: and data: URLs, so every module that transitively touches Firebase
//      fails to evaluate — which is all of them.
//   2. Leaflet is a global `L`, and canvas/DOM exist only in a browser.
//
// (1) is handled here by resolving every https URL to one inert stub module. That is honest for a
// LINK check: the question is whether the app's own imports resolve and whether its modules evaluate,
// not whether the CDN is reachable. A stubbed Firebase export is a no-op function, so a module that
// calls it at import time may still fail — and should, loudly.
//
// Used by dev/linkcheck.mjs.

const FIREBASE_STUB = `
const noop = () => undefined;
const handler = {
    get: (target, prop) => {
        if (prop === 'then') return undefined;   // never look like a promise
        if (prop === '__esModule') return true;
        if (!(prop in target)) target[prop] = noop;
        return target[prop];
    }
};
const make = () => new Proxy({}, handler);

// Named exports the app imports from the CDN, all inert.
export const initializeApp = make;
export const getApp = make;
export const getAuth = make;
export const signInWithEmailAndPassword = async () => ({ user: null });
export const signInAnonymously = async () => ({ user: null });
export const createUserWithEmailAndPassword = async () => ({ user: null });
export const sendPasswordResetEmail = async () => undefined;
export const onAuthStateChanged = () => noop;
export const signOut = async () => undefined;
export const setPersistence = async () => undefined;
export const browserLocalPersistence = {};
export const connectAuthEmulator = noop;
export const getFirestore = make;
export const connectFirestoreEmulator = noop;
export const doc = make;
export const collection = make;
export const query = make;
export const where = make;
export const orderBy = make;
export const limit = make;
export const setDoc = make;
export const getDoc = make;
export const getDocs = make;
export const updateDoc = make;
export const deleteDoc = make;
export const onSnapshot = make;
export const writeBatch = make;
export const deleteField = noop;
export const serverTimestamp = make;
export const addDoc = make;
export default make();
`;

// Synchronous hooks on purpose: module.registerHooks() cannot consume a promise.
export function resolve(specifier, context, nextResolve) {
    if (/^https?:\/\//.test(specifier)) {
        return { url: 'stub:cdn', shortCircuit: true };
    }
    return nextResolve(specifier, context);
}

export function load(url, context, nextLoad) {
    if (url === 'stub:cdn') {
        return { format: 'module', shortCircuit: true, source: FIREBASE_STUB };
    }
    return nextLoad(url, context);
}
