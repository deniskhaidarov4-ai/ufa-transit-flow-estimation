// hash.js — small pure string hash helpers shared by Metro identity and scheme route ids.

export function fnv1a(str, seed = 0x811c9dc5) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

export function hashString(str) {
    const a = fnv1a(str).toString(16).padStart(8, '0');
    const b = fnv1a(str, 0x9e3779b9).toString(16).padStart(8, '0');
    return `${a}${b}`;
}
