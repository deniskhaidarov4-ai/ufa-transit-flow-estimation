// register.mjs — install the CDN stub before any app module loads.
//
// Node 22+ has registerHooks (synchronous, no deprecation warning); fall back to register() on older
// runtimes so the check still works on a machine that has not been updated.
import * as mod from 'node:module';
import { pathToFileURL } from 'node:url';

const target = pathToFileURL(new URL('./cdnstub.mjs', import.meta.url).pathname).href;

if (typeof mod.registerHooks === 'function') {
    mod.registerHooks(await import('./cdnstub.mjs'));
} else {
    mod.register(target, import.meta.url);
}
