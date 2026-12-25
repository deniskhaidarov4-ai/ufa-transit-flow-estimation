// i18n.mjs — the dictionary gates, pinned without a browser.
//
//     node --import ./dev/register.mjs dev/checks/i18n.mjs
//
// A missing translation must fail here, before it reaches a screen that shows a raw key or an
// English sentence in the Russian UI. These checks read the real files:
//   * both dictionaries have the same keys and none is empty;
//   * every plural entry is well formed (en: one + other; ru: other; every form non-empty);
//   * every data-i18n* key in index.html exists in both dictionaries;
//   * every literal t('key') / tp('key') call in the JavaScript modules exists in both dictionaries;
//   * each key uses the same {placeholders} in English and in Russian;
//   * Intl.PluralRules really selects the Russian forms (1 маршрут, 2 маршрута, 5 маршрутов);
//   * missingKeys() reports a deleted translation.

import '../env.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
    DICTIONARY, LANGUAGES, t, tp, setLanguage, missingKeys, placeholdersOf, pluralCategory
} from '../../i18n.js';
import { UI_PAIRS } from '../../i18nUI.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const results = [];
function check(name, fn) {
    try {
        const note = fn();
        results.push({ name, ok: true, note });
        console.log(`  ok    ${name}${note ? '  — ' + note : ''}`);
    } catch (e) {
        results.push({ name, ok: false, note: e.message });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
    }
}

const isPlural = (entry) => entry !== null && typeof entry === 'object';
const formsOf = (entry) => (isPlural(entry) ? Object.values(entry) : [entry]);

check('both dictionaries have the same keys and none is empty', () => {
    const en = Object.keys(DICTIONARY.en);
    const ru = Object.keys(DICTIONARY.ru);
    assert.equal(en.length, ru.length, `en has ${en.length} keys, ru has ${ru.length}`);
    const missingRu = en.filter((k) => !(k in DICTIONARY.ru));
    const missingEn = ru.filter((k) => !(k in DICTIONARY.en));
    assert.deepEqual(missingRu, [], `missing in ru: ${missingRu.join(', ')}`);
    assert.deepEqual(missingEn, [], `missing in en: ${missingEn.join(', ')}`);
    const empty = [];
    for (const lang of LANGUAGES) {
        for (const [key, value] of Object.entries(DICTIONARY[lang])) {
            const forms = formsOf(value);
            if (typeof value === 'string' ? value === '' : !forms.length || forms.some((f) => typeof f !== 'string' || f === '')) {
                empty.push(`${lang}:${key}`);
            }
        }
    }
    assert.deepEqual(empty, [], `empty entries: ${empty.join(', ')}`);
    assert.deepEqual(missingKeys('ru'), [], 'missingKeys(ru) must be empty');
    assert.deepEqual(missingKeys('en'), [], 'missingKeys(en) must be empty');
    return `${en.length} keys, both languages complete`;
});

check('plural entries are well formed', () => {
    const problems = [];
    for (const [key, value] of Object.entries(DICTIONARY.en)) {
        if (!isPlural(value)) continue;
        if (typeof value.one !== 'string' || typeof value.other !== 'string') problems.push(`en:${key} needs one and other`);
    }
    for (const [key, value] of Object.entries(DICTIONARY.ru)) {
        if (!isPlural(value)) continue;
        if (typeof value.other !== 'string') problems.push(`ru:${key} needs other`);
        const ru = DICTIONARY.ru[key];
        if (isPlural(DICTIONARY.en[key]) && typeof ru.other !== 'string') problems.push(`ru:${key} is a plural entry without other`);
    }
    assert.deepEqual(problems, [], problems.join('; '));
    const plurals = Object.entries(DICTIONARY.en).filter(([, v]) => isPlural(v)).map(([k]) => k);
    return `${plurals.length} plural entries`;
});

check('every data-i18n key in index.html exists in both dictionaries', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    const used = new Set();
    const re = /data-i18n(?:-html|-title|-placeholder|-aria-label|-label)?="([^"]+)"/g;
    let m;
    while ((m = re.exec(html))) used.add(m[1]);
    assert.ok(used.size > 0, 'no data-i18n attributes found — the scan is broken');
    const missing = [...used].filter((k) => !(k in DICTIONARY.en) || !(k in DICTIONARY.ru));
    assert.deepEqual(missing, [], `missing from a dictionary: ${missing.join(', ')}`);
    return `${used.size} keys used in the markup`;
});

check('every literal t() / tp() key in the JavaScript modules exists in both dictionaries', () => {
    const files = readdirSync(root).filter((f) => f.endsWith('.js'));
    const used = new Map();
    const re = /\b(?:tp?|tp)\(\s*'([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)'/g;
    for (const file of files) {
        const src = readFileSync(join(root, file), 'utf8');
        let m;
        while ((m = re.exec(src))) used.set(m[1], file);
    }
    assert.ok(used.size > 0, 'no t() calls found — the scan is broken');
    const missing = [...used.entries()].filter(([k]) => !(k in DICTIONARY.en) || !(k in DICTIONARY.ru));
    assert.deepEqual(missing.map(([k, f]) => `${k} (${f})`), [], `missing from a dictionary: ${missing.map(([k, f]) => `${k} (${f})`).join(', ')}`);
    return `${used.size} keys called from code`;
});

check('each key uses the same placeholders in both languages', () => {
    const problems = [];
    for (const key of Object.keys(DICTIONARY.en)) {
        if (!(key in DICTIONARY.ru)) continue;
        const en = placeholdersOf(DICTIONARY.en[key]).join(',');
        const ru = placeholdersOf(DICTIONARY.ru[key]).join(',');
        if (en !== ru) problems.push(`${key}: en {${en}} vs ru {${ru}}`);
    }
    assert.deepEqual(problems, [], problems.join('; '));
    return 'placeholder sets agree';
});

check('Intl.PluralRules selects the Russian forms', () => {
    try {
        assert.equal(pluralCategory('ru', 1), 'one');
        assert.equal(pluralCategory('ru', 2), 'few');
        assert.equal(pluralCategory('ru', 5), 'many');
        assert.equal(pluralCategory('ru', 11), 'many');
        assert.equal(pluralCategory('ru', 21), 'one');
        assert.equal(pluralCategory('ru', 1.5), 'other');
        setLanguage('ru');
        const cases = [[1, '1 маршрут'], [2, '2 маршрута'], [5, '5 маршрутов'], [11, '11 маршрутов'], [21, '21 маршрут'], [22, '22 маршрута']];
        for (const [n, expected] of cases) {
            assert.equal(tp('sim.routesCount', n), expected, `ru ${n} must read "${expected}"`);
        }
        setLanguage('en');
        assert.equal(tp('sim.routesCount', 1), '1 route');
        assert.equal(tp('sim.routesCount', 2), '2 routes');
        setLanguage('ru');
        assert.equal(t('does.not.exist'), 'does.not.exist', 'a missing key returns the key, never undefined');
        return 'ru: 1/2/5/11/21 forms, en: 1/2 forms';
    } finally {
        setLanguage('en');
    }
});

check('UI_PAIRS has unique keys and unique English phrases', () => {
    const keys = new Set();
    const phrases = new Map();
    const problems = [];
    for (const [key, en, ru] of UI_PAIRS) {
        if (!key || !en || !ru) problems.push(`empty entry: ${key || '(no key)'}`);
        if (keys.has(key)) problems.push(`duplicate key: ${key}`);
        keys.add(key);
        if (phrases.has(en)) problems.push(`"${en}" is both ${phrases.get(en)} and ${key}`);
        phrases.set(en, key);
    }
    assert.deepEqual(problems, [], problems.join('; '));
    return `${UI_PAIRS.length} pairs, one owner for each phrase`;
});

check('sheet size and orientation labels are translated', () => {
    const expected = {
        'ui.schemes.sheet': ['Sheet', 'Лист'],
        'ui.schemes.sheetSize': ['Sheet size', 'Размер листа'],
        'ui.schemes.sheetOrientation': ['Orientation', 'Ориентация'],
        'ui.schemes.sheetLandscape': ['Landscape', 'Альбомная'],
        'ui.schemes.sheetPortrait': ['Portrait', 'Книжная'],
    };
    for (const [key, [en, ru]] of Object.entries(expected)) {
        assert.equal(DICTIONARY.en[key], en, `en ${key} must be "${en}"`);
        assert.equal(DICTIONARY.ru[key], ru, `ru ${key} must be "${ru}"`);
    }
    return `${Object.keys(expected).length} sheet labels`;
});

check('track modal labels and scheme editor hints are translated', () => {
    const expected = {
        'ui.geom.toolConnectors': ['Connectors', 'Соединения'],
        'ui.geom.doubleTrackLabel': ['Double track (two parallel tracks; open ends allowed)', 'Два пути (две параллельные линии; открытые концы разрешены)'],
        'ui.geom.crossovers': ['Crossovers:', 'Съезды:'],
        'ui.geom.addCrossover': ['Add crossover', 'Добавить съезд'],
        'ui.geom.connectorToolHint': ['Click a line end to turn its end loop on or off. Click the line to add a crossover. Click an existing loop or crossover to remove it.', 'Нажмите на конец линии, чтобы включить или выключить петлю на конце. Нажмите на линию, чтобы добавить съезд. Нажмите на существующую петлю или съезд, чтобы удалить их.'],
        'ui.schemes.toolWaypointHint': ['Click a line segment to add one shared waypoint for all routes.', 'Нажмите на отрезок линии, чтобы добавить одну общую путевую точку для всех маршрутов.'],
        'ui.schemes.status15': ['Waypoint addition mode. Click a line segment to add a waypoint.', 'Режим добавления путевых точек. Кликните по отрезку линии, чтобы добавить путевую точку.'],
        'ui.schemes.status62': ['Transfer link style changed to {label}.', 'Стиль пересадочной связи изменён: {label}.'],
    };
    for (const [key, [en, ru]] of Object.entries(expected)) {
        assert.equal(DICTIONARY.en[key], en, `en ${key} must be "${en}"`);
        assert.equal(DICTIONARY.ru[key], ru, `ru ${key} must be "${ru}"`);
    }
    return `${Object.keys(expected).length} labels`;
});

check('network graph summary names one route and one link in the singular', () => {
    const summary = (routes, links) => t('ui.red.networkSummary', {
        routes, routeWord: tp('ui.routesCountWord', routes),
        links, linkWord: tp('ui.linksCountWord', links)
    });
    const noLinks = (routes) => t('ui.red.networkNoLinks', {
        routes, routeWord: tp('ui.routesCountWord', routes)
    });
    try {
        setLanguage('en');
        assert.equal(noLinks(1), '1 route; no two routes share a Place.');
        assert.equal(summary(2, 1), '2 routes, 1 link through common Places.');
        assert.equal(summary(2, 3), '2 routes, 3 links through common Places.');
        setLanguage('ru');
        assert.equal(noLinks(1), '1 маршрут; ни у одного маршрута нет общего места с другим.');
        assert.equal(summary(2, 1), '2 маршрута, 1 связь через общие места.');
        assert.equal(summary(5, 2), '5 маршрутов, 2 связи через общие места.');
        return 'en 1 route / 1 link · ru 1 маршрут, 2 маршрута, 5 маршрутов, 1 связь';
    } finally {
        setLanguage('en');
    }
});

check('missingKeys() reports a deleted translation', () => {
    const saved = DICTIONARY.ru['tab.map'];
    try {
        delete DICTIONARY.ru['tab.map'];
        const reported = missingKeys('ru');
        assert.ok(reported.includes('tab.map'), 'a key removed from ru must be reported');
        assert.ok(!missingKeys('en').includes('tab.map'), 'en still has the key');
    } finally {
        DICTIONARY.ru['tab.map'] = saved;
    }
    assert.deepEqual(missingKeys('ru'), []);
    return 'a gap in ru is reported';
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
