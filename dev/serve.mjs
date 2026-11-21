// serve.mjs — the local dev server, so a reload always means "read the file that is on disk".
//
//     node dev/serve.mjs            → http://localhost:8352/
//     node dev/serve.mjs 8400       → a different port
//
// Why this exists rather than `python -m http.server`: that one lets the browser reuse a cached copy
// of an ES module, so a page can keep running code that is no longer in the file. It cost a
// debugging session once — an export that WAS in the module reported as missing — so every response
// here carries `no-store`.
//
// Use `localhost`, not 127.0.0.1: they are different origins to the browser and therefore different
// module caches, so a page opened on one can happily run stale code while the other is correct.
//
// Tooling only. The app itself still runs entirely in the browser with no build step.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const PORT = Number(process.argv[2]) || 8352;
const ROOT = resolve(import.meta.dirname, '..');

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.geojson': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8'
};

const server = createServer(async (req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^([/\\])+/, '');
    const file = join(ROOT, rel);

    // Never serve outside the project.
    if (!file.startsWith(ROOT)) {
        res.writeHead(403).end('forbidden');
        return;
    }

    try {
        const info = await stat(file);
        if (info.isDirectory()) throw new Error('directory');
        const body = await readFile(file);
        const ext = extname(file).toLowerCase();
        const headers = {
            'Content-Type': TYPES[ext] || 'application/octet-stream',
            'Content-Length': body.length,
            'Cache-Control': 'no-store, must-revalidate',
            Pragma: 'no-cache',
            Expires: '0'
        };
        // no-store stops a NEW entry, but it cannot evict an entry some earlier server already
        // created: the browser may never even ask for the file, and then the page runs yesterday's
        // module while the file on disk is correct. That is not hypothetical — it cost a session
        // (an export that WAS in the module reported as missing). A page load wipes the cache for
        // this origin, so a reload cannot serve a module that predates the last edit.
        if (ext === '.html') headers['Clear-Site-Data'] = '"cache"';
        res.writeHead(200, headers);
        res.end(body);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('not found: ' + rel);
    }
});

// localhost and 127.0.0.1 must both work, and on a machine where localhost resolves to ::1 binding
// only to 127.0.0.1 produces a "connection refused" that looks like the server is down.
server.listen(PORT, () => {
    console.log('');
    console.log(`  serving ${ROOT}`);
    console.log(`  workspace   http://localhost:${PORT}/`);
    console.log(`  harness     http://localhost:${PORT}/devtests.html   (the full suite)`);
    console.log(`  link check  http://localhost:${PORT}/dev/linkcheck.html  (if present)`);
    console.log('');
    console.log('  Ctrl+C to stop. Nothing is cached, so a reload always reads the file on disk.');
});
