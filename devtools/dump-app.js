#!/usr/bin/env node
'use strict';
const fs = require('fs');
const { execSync } = require('child_process');
const T = process.env.TEMP || (() => { const os=require('os'); return os.tmpdir(); })();

const profile = T + '/profile-planner';
fs.rmSync(profile, { recursive: true, force: true });

const chrome = process.platform === 'win32'
    ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    : 'google-chrome';

const url = 'http://localhost:8352/';
const cmd = `${chrome} --headless=new --disable-gpu --no-first-run --user-data-dir="${profile}" --virtual-time-budget=120000 --dump-dom "${url}"`;

let dom;
try {
    dom = execSync(cmd, { timeout: 120000 }).toString();
} catch (e) {
    console.log('chrome failed / no dom:', e.status || e.signal, String(e.stdout || '').slice(0, 800), String(e.stderr || '').slice(0, 800));
    process.exit(1);
}

const label = (name, needle) => {
    const i = dom.indexOf(needle);
    if (i < 0) return name + ': NOT FOUND';
    const chunk = dom.slice(i, i + 260);
    const text = chunk.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return name + ': ' + text;
};

console.log(label('title', '<title>'));
console.log(label('routes-button', 'button[title="Routes"]'));
console.log(label('load-file-button', 'button[data-act="load-file"]'));
console.log(label('route-list-first', 'li[data-route-key]'));

const hasUncaught = dom.includes('Uncaught');
const hasError = dom.includes('Error');
const consoleOk = !hasUncaught && !hasError;
console.log('console-ok:', consoleOk, '| uncaught:', hasUncaught, '| error-text:', hasError);
console.log('dom-length:', dom.length);
