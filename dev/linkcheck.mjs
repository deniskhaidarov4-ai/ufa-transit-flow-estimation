// linkcheck.mjs — does every module load, and does every import actually exist?
//
// This is the check the last three commits needed and could not have: no build step, no bundler,
// no browser automation, so a missing export or a typo'd import was only ever found by a human
// opening a page. Node can evaluate the same ES modules, so it can answer the question directly.
//
// It does NOT replace devtests.html. The harness asserts model behaviour inside a real browser
// (Leaflet, canvas, storage); this only proves the module graph LINKS. Two different questions:
// one is "is the arithmetic right", the other is "will the page even start".
//
// Usage:  node dev/verify.mjs   (runs this and checks.mjs)
// Exit code 0 = every module linked. 1 = something is broken (the report says which).

// Browser globals must exist before the first app module is imported.
import { asyncNoise } from './env.mjs';
const { readdirSync } = await import('node:fs');
const { dirname, resolve } = await import('node:path');
const { fileURLToPath, pathToFileURL } = await import('node:url');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Modules that talk to a real Leaflet map or canvas at import time. They are listed rather than
// silently skipped, so the report never implies more coverage than it has.
const NEEDS_BROWSER = new Set([
    'leaflet.js', 'map.js', 'mapLayers.js', 'mapInspector.js', 'overlays.js', 'drawing.js',
    'simulationBuses.js', 'matrix.js', 'heatmap.js', 'storage.js',
    'voronoi.js', 'firebase.js', 'auth.js', 'persistence.js', 'busPreview.js'
]);

// Modules live in the project root, one level up from this script. Resolving from the script's own
// directory would look for them inside dev/, which is exactly the mistake this check exists to catch.
const ORDER = readdirSync(ROOT)
    .filter(f => f.endsWith('.js'))
    .sort();

// First: PARSE every module as ESM, including the browser-only ones this script cannot execute.
// Skipping a module means its imports are untested, and an unparsed file is worse — a syntax error in
// mapLayers.js would take the page down while this check reported nothing. vm.SourceTextModule parses
// without evaluating, so it costs nothing and needs no DOM.
const parseFailures = [];
let parseChecked = 0;
try {
    const vm = await import('node:vm');
    const { readFileSync } = await import('node:fs');
    // SourceTextModule exists only behind a flag. Without it there is no parser to use, and a check
    // that silently reports success while parsing nothing is worse than no check at all.
    if (typeof vm.SourceTextModule !== 'function') throw new Error('SourceTextModule is not available');
    for (const file of ORDER) {
        try {
            new vm.SourceTextModule(readFileSync(resolve(ROOT, file), 'utf8'), { identifier: file });
            parseChecked++;
        } catch (e) {
            parseChecked++;
            parseFailures.push({ file, error: `${e.name}: ${e.message}` });
        }
    }
} catch (e) {
    console.log(`  ! parse pass SKIPPED (${e.message}) — run through dev/verify.mjs, which enables it`);
}
if (parseFailures.length) {
    for (const f of parseFailures) console.log(`  PARSE   ${f.file}
          ${f.error}`);
    console.log('');
}

const results = [];
for (const file of ORDER) {
    if (NEEDS_BROWSER.has(file)) {
        results.push({ file, status: 'browser' });
        continue;
    }
    try {
        const mod = await import(pathToFileURL(resolve(ROOT, file)).href);
        results.push({ file, status: 'ok', exports: Object.keys(mod).length });
    } catch (e) {
        results.push({ file, status: 'FAIL', error: `${e.name}: ${e.message}` });
    }
}

const failed = results.filter(r => r.status === 'FAIL');
const ok = results.filter(r => r.status === 'ok');
const browser = results.filter(r => r.status === 'browser');

for (const r of results) {
    if (r.status === 'ok') console.log(`  ok      ${r.file}  (${r.exports} exports)`);
    else if (r.status === 'browser') console.log(`  skip    ${r.file}  (needs a real browser)`);
    else console.log(`  FAIL    ${r.file}\n          ${r.error}`);
}

console.log('');
const parseNote = parseChecked
    ? `${parseChecked - parseFailures.length}/${parseChecked} parsed`
    : `parse pass SKIPPED`;
console.log(`${parseNote} · ${ok.length} linked · ${browser.length} browser-only · ${failed.length} broken`);
if (asyncNoise.length) {
    console.log(`
${asyncNoise.length} background task(s) failed while loading (not a link failure):`);
    for (const e of asyncNoise.slice(0, 3)) console.log(`  ${e && e.message ? e.message : e}`);
}
if (failed.length || parseFailures.length) {
    if (failed.length) console.log('A module that cannot link will break the page on load, whatever the harness says.');
    if (parseFailures.length) console.log('A module that cannot even be parsed takes the page down silently.');
    process.exitCode = 1;
}
if (!parseChecked) {
    // A skipped check must never look like a passing one.
    console.log('The parse pass did not run: syntax errors in browser-only modules would be invisible here.');
    process.exitCode = 1;
}
