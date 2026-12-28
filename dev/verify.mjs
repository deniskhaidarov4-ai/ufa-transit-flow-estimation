// verify.mjs — one command for the checks that need no browser.
//
//     node dev/verify.mjs
//
// Runs, in order:
//   1. linkcheck.mjs — does every module evaluate and does every import exist?
//   2. checks.mjs    — the model invariants that do not need Leaflet, canvas or storage.
//
// It does NOT replace devtests.html, which runs the full harness inside a real page and remains the
// authority (116 checks, DOM, canvas, storage, migrations). This is the pre-commit loop that catches
// the class of failure a page-only harness reports too late: a missing export, a broken import, a
// changed invariant in a module nobody opened yet.
//
// Exit code 0 = both green.
import { registerHooks } from 'node:module';
import { spawnSync } from 'node:child_process';

// The parse pass needs vm.SourceTextModule, which lives behind a flag. Re-run self with it rather
// than making the caller remember: one command has to be enough, or nobody runs the checks.
if (!process.execArgv.includes('--experimental-vm-modules')) {
    const run = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', ...process.argv.slice(1)], { stdio: 'inherit' });
    process.exit(run.status == null ? 1 : run.status);
}

const stub = await import('./cdnstub.mjs');
registerHooks(stub);

await import('./linkcheck.mjs');
console.log('--- model checks ---');
await import('./checks.mjs');
console.log('--- mode checks ---');
await import('./checks/modes.mjs');
console.log('--- track checks ---');
await import('./checks/track.mjs');
console.log('--- schemes checks ---');
await import('./checks/schemes.mjs');
console.log('--- metro checks ---');
await import('./checks/metro.mjs');
console.log('--- redundancy checks ---');
await import('./checks/redundancy.mjs');

if (process.exitCode) {
    console.log('\nFAILED — do not commit.');
} else {
    console.log('\nBoth node checks are green. The browser harness (devtests.html) is still the authority.');
}
