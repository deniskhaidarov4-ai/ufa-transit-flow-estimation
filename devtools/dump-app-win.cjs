const fs = require('fs');
const { execSync } = require('child_process');

const T = process.env.TEMP || require('os').tmpdir();
const profile = T + '/profile-planner-node';
fs.rmSync(profile, { recursive: true, force: true });

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const url = 'http://localhost:8352/';

const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    '--virtual-time-budget=120000',
    '--dump-dom', url
];
const cmd = `"${chrome}" ${args.join(' ')}`;

let dom;
try {
    dom = execSync(cmd, { encoding: 'utf8', timeout: 120000 });
} catch (e) {
    console.log('chrome failed:', e.status || e.signal, String(e.stdout || '').slice(0, 800), String(e.stderr || '').slice(0, 800));
    process.exit(1);
}

function label(name, needle) {
    const i = dom.indexOf(needle);
    if (i < 0) return name + ': NOT FOUND';
    const chunk = dom.slice(i, i + 260);
    const text = chunk.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return name + ': ' + text;
}

console.log(label('title', '<title>'));
console.log(label('routes-button', 'button[title="Routes"]'));
console.log(label('load-file-button', 'button[data-act="load-file"]'));
console.log(label('route-list-first', 'li[data-route-key]'));

const hasUncaught = dom.includes('Uncaught');
const hasError = dom.includes('Error');
console.log('console-ok:', !hasUncaught && !hasError, '| uncaught:', hasUncaught, '| error-text:', hasError);
console.log('dom-length:', dom.length);
