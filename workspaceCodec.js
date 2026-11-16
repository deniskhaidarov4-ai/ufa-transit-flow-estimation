// workspaceCodec.js — storage envelope for a workspace payload.
//
// Why this exists (2.3.13): a workspace is one Firestore document, capped at
// 1 MiB. The 1,400-stop export is 3.08 MiB as JSON, so it cannot be stored
// directly. Measured on the real polyline geometry of that export, gzip is
// 8.1x smaller: 3,229,143 B -> 398,273 B -> 531,032 B as base64, which is
// 50.6% of the 1 MiB limit. That is enough headroom, and unlike sharding it
// needs no new Firestore path, no rules change, and keeps every save atomic
// in one document.
//
// Envelope (stored in the existing `data` string field):
//
//   {"schemaVersion":5,"encoding":"gzip+base64",
//    "sha256":"…","payload":"H4sI…"}
//
// Anything without `encoding` is a legacy plain-JSON payload and decodes to
// itself, so no existing workspace loses the ability to load. `sha256` is the
// digest of the exact JSON string before compression; decode recomputes it and
// refuses a mismatch, which is the round-trip gate made operational rather
// than a test-only claim.
//
// Browser support: CompressionStream('gzip') / DecompressionStream('gzip').
// If a browser lacks them, encode falls back to encoding:'identity' (still
// loadable, but large workspaces will hit the Firestore limit) and decode
// still handles gzip envelopes only if the API exists.

export const WORKSPACE_ENCODING = 'gzip+base64';
export const IDENTITY_ENCODING = 'identity';

// Firestore's hard per-document cap. Keep a margin: the document also carries
// ownerId/editors, and Firestore counts field names and its own overhead.
export const FIRESTORE_DOC_LIMIT = 1048576;
export const FIRESTORE_SAFE_BYTES = 900000;

const hasCompression = typeof CompressionStream !== 'undefined';
const hasDecompression = typeof DecompressionStream !== 'undefined';

export function utf8Bytes(str) {
    return new TextEncoder().encode(str);
}

export function byteLength(str) {
    return utf8Bytes(str).length;
}

function toBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function fromBase64(str) {
    const binary = atob(str);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

async function gzip(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function sha256Hex(str) {
    if (!globalThis.crypto?.subtle) return null;
    const digest = await crypto.subtle.digest('SHA-256', utf8Bytes(str));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

// Cheap shape test used by callers that only want to know whether a stored
// string is an envelope. Never throws.
export function isWorkspaceEnvelope(raw) {
    if (typeof raw !== 'string' || raw.charCodeAt(0) !== 123 /* { */) return false;
    try {
        const parsed = JSON.parse(raw);
        return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            && typeof parsed.encoding === 'string';
    } catch (e) {
        return false;
    }
}

/**
 * Encode an already-serialized payload into the stored envelope string.
 * Callers must JSON.stringify synchronously at save time (hard invariant 3);
 * this function only transforms that captured string.
 */
export async function encodeWorkspaceData(payloadStr, schemaVersion) {
    const sha256 = await sha256Hex(payloadStr);
    if (!hasCompression) {
        console.warn('[workspaceCodec] CompressionStream unavailable — storing the payload uncompressed. Large workspaces may exceed the Firestore document limit.');
        return JSON.stringify({
            schemaVersion,
            encoding: IDENTITY_ENCODING,
            sha256,
            rawBytes: byteLength(payloadStr),
            payload: payloadStr
        });
    }
    const gz = await gzip(utf8Bytes(payloadStr));
    return JSON.stringify({
        schemaVersion,
        encoding: WORKSPACE_ENCODING,
        sha256,
        rawBytes: byteLength(payloadStr),
        payload: toBase64(gz)
    });
}

/**
 * Decode a stored `data` string into a parsed payload object.
 *
 * - envelope with encoding gzip+base64  -> verify hash, gunzip, parse
 * - envelope with encoding identity      -> verify hash, parse
 * - anything else (legacy plain JSON)    -> JSON.parse as before
 *
 * Throws on an envelope this build cannot read. That is deliberate: silently
 * treating an unreadable envelope as an empty workspace is how data gets
 * overwritten by the next autosave.
 */
export async function decodeWorkspaceData(raw) {
    if (typeof raw !== 'string') {
        if (raw && typeof raw === 'object') return raw;
        throw new Error('Workspace data is missing or not a string.');
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (e) {
        throw new Error('Workspace data is not valid JSON: ' + e.message);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Workspace data is not a JSON object.');
    }
    const encoding = parsed.encoding;
    if (encoding === undefined) return parsed; // legacy plain payload

    let payloadStr;
    if (encoding === WORKSPACE_ENCODING) {
        if (!hasDecompression) throw new Error('This browser cannot decompress a gzip workspace (DecompressionStream unavailable).');
        if (typeof parsed.payload !== 'string') throw new Error('Workspace envelope has no payload.');
        payloadStr = new TextDecoder().decode(await gunzip(fromBase64(parsed.payload)));
    } else if (encoding === IDENTITY_ENCODING) {
        if (typeof parsed.payload !== 'string') throw new Error('Workspace envelope has no payload.');
        payloadStr = parsed.payload;
    } else {
        throw new Error(`Unknown workspace encoding "${encoding}" — this workspace was saved by a newer app version.`);
    }

    if (parsed.sha256) {
        const actual = await sha256Hex(payloadStr);
        if (actual && actual !== parsed.sha256) {
            throw new Error('Workspace payload failed its integrity check (sha256 mismatch). Nothing was loaded.');
        }
    }

    const inner = JSON.parse(payloadStr);
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) {
        throw new Error('Workspace payload is not a JSON object.');
    }
    return inner;
}

// Diagnostics: what a stored envelope costs before it reaches Firestore.
export function describeWorkspaceEnvelope(envelopeStr) {
    const bytes = byteLength(envelopeStr);
    return {
        bytes,
        limit: FIRESTORE_DOC_LIMIT,
        fraction: bytes / FIRESTORE_DOC_LIMIT,
        safe: bytes <= FIRESTORE_SAFE_BYTES
    };
}
