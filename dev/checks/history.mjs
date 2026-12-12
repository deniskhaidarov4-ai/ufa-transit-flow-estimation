// history.mjs — the Wave 13 history byte budget, pinned without a browser.
//
//     node --import ./dev/register.mjs dev/checks/history.mjs
//
// History entries live on the workspace document itself, beside the payload
// they snapshot. Each retained envelope may be 150 KB and 50 entries are kept,
// so the entry COUNT alone never bounded the document: 50 copies could grow a
// single-document workspace past the 1 MiB cap and break the very save that
// wrote them. trimHistoryEnvelopes() (workspaceCodec.js, used by both
// backends) makes the retained copies share one budget, oldest first.

import '../env.mjs';
import assert from 'node:assert/strict';
import {
    trimHistoryEnvelopes, HISTORY_ENVELOPE_BUDGET_CHARS,
    SHARD_THRESHOLD_BYTES, FIRESTORE_SAFE_BYTES, FIRESTORE_DOC_LIMIT
} from '../../workspaceCodec.js';

const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        results.push({ name, ok: false, note: e.message });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
    }
}

const env = (n) => 'x'.repeat(n);
const entry = (envelope) => ({ envelope });

check('under budget, nothing moves', () => {
    const h = [entry(env(1000)), entry(env(2000)), entry(null)];
    trimHistoryEnvelopes(h);
    assert.equal(h[0].envelope.length, 1000);
    assert.equal(h[1].envelope.length, 2000);
    assert.equal(h[2].envelope, null);
    return '3 entries untouched';
});

check('over budget, the OLDEST copies lose their envelope first and entries stay', () => {
    const h = [entry(env(60000)), entry(env(80000)), entry(env(80000))]; // newest first, 220k total
    trimHistoryEnvelopes(h);
    assert.equal(h[0].envelope.length, 60000, 'newest copy kept');
    assert.equal(h[1].envelope.length, 80000, 'middle copy kept: 140k <= budget');
    assert.equal(h[2].envelope, null, 'oldest copy dropped');
    assert.equal(h.length, 3, 'entry itself stays — only the snapshot goes');
    return '220k -> 140k retained, restore lost for oldest only';
});

check('the pathological case: 50 near-threshold envelopes fit the budget', () => {
    const h = Array.from({ length: 50 }, () => entry(env(150000)));
    trimHistoryEnvelopes(h);
    const kept = h.filter((e) => e.envelope);
    const retained = kept.reduce((s, e) => s + e.envelope.length, 0);
    assert.ok(retained <= HISTORY_ENVELOPE_BUDGET_CHARS, `retained ${retained} > budget`);
    assert.equal(kept.length, 1, 'one 150k copy fits a 200k budget');
    assert.ok(h[0].envelope, 'the newest copy is the survivor');
    return `50 x 150k -> ${retained} chars retained`;
});

check('junk entries are tolerated and cost nothing', () => {
    const h = [null, {}, { envelope: 42 }, entry(env(10)), 'nope'];
    trimHistoryEnvelopes(h);
    assert.equal(h[3].envelope.length, 10);
    assert.equal(trimHistoryEnvelopes(undefined), undefined);
    assert.equal(trimHistoryEnvelopes(null), null);
    return 'non-array passes through, non-string envelopes ignored';
});

check('the budget plus the shard threshold stays under the safe byte line', () => {
    const worst = SHARD_THRESHOLD_BYTES + HISTORY_ENVELOPE_BUDGET_CHARS;
    assert.ok(worst <= FIRESTORE_SAFE_BYTES,
        `${worst} > safe ${FIRESTORE_SAFE_BYTES}: payload + history could breach the warn line`);
    assert.ok(worst < FIRESTORE_DOC_LIMIT);
    return `700k + 200k = ${worst} <= ${FIRESTORE_SAFE_BYTES} safe`;
});

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
