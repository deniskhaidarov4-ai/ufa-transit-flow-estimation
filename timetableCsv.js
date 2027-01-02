// timetableCsv.js — the shared Excel CSV template and parser for precise timetables.
//
// Two template shapes share one run table and one parser:
//   * the whole-route template lists every duty and every run, with a Duty column;
//   * a single-duty template lists only one duty's runs, with its Duty value already filled.
// Stops are always listed as a reference block so a planner can fill names in Excel, then the same
// file comes back through parseTimetableCsv() without a second timetable parser.

import { timeToMinutes, minutesToTime } from './demandProfiles.js';
import { departureSlotOf, timeAtStopOf } from './serviceSchedule.js';

export function csvCell(value) {
    const text = String(value == null ? '' : value);
    return /[",\r\n;]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function csvHeaderKey(value) {
    return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const CSV_COLUMN_ALIASES = {
    duty: new Set(['duty', 'duty id', 'shift', 'shift id', 'run duty']),
    from: new Set(['from stop', 'from', 'start', 'start stop', 'from stop id', 'from stop name']),
    time: new Set(['leaves from', 'leaves', 'leave', 'departure', 'departure time', 'leaves from time', 'time']),
    to: new Set(['to stop', 'to', 'end', 'end stop', 'to stop id', 'to stop name'])
};

export function csvColumns(row) {
    const keys = (row || []).map(csvHeaderKey);
    const find = (aliases) => keys.findIndex(key => aliases.has(key));
    return {
        duty: find(CSV_COLUMN_ALIASES.duty),
        from: find(CSV_COLUMN_ALIASES.from),
        time: find(CSV_COLUMN_ALIASES.time),
        to: find(CSV_COLUMN_ALIASES.to)
    };
}

export function parseCsvTable(text, delimiter) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    const source = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quoted) {
            if (ch === '"' && source[i + 1] === '"') { cell += '"'; i += 1; }
            else if (ch === '"') quoted = false;
            else cell += ch;
        } else if (ch === '"' && cell === '') quoted = true;
        else if (ch === delimiter) { row.push(cell); cell = ''; }
        else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else if (ch === '\r') { if (source[i + 1] !== '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } }
        else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
}

export function detectCsvDelimiter(text) {
    const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 120);
    for (const line of lines) {
        if (!line.trim()) continue;
        for (const delimiter of [',', ';', '\t', '|']) {
            const columns = csvColumns(parseCsvTable(line, delimiter)[0] || []);
            if (columns.from >= 0 && columns.time >= 0 && columns.to >= 0) return delimiter;
        }
    }
    const first = lines.find(line => line.trim()) || '';
    if (first.includes('\t')) return '\t';
    if (first.includes(';') && !first.includes(',')) return ';';
    if (first.includes('|') && !first.includes(',')) return '|';
    return ',';
}

// Excel writes a time cell as HH:MM or HH:MM:SS. Seconds other than 00 are not a timetable minute.
export function parseCsvClock(text) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return NaN;
    if (t.indexOf(':') >= 0) {
        const m = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        if (!m) return NaN;
        if (m[3] != null && Number(m[3]) !== 0) return NaN;
        return timeToMinutes(m[1] + ':' + m[2]);
    }
    const digits = t.split('').filter(ch => ch >= '0' && ch <= '9').join('');
    if (digits.length !== t.length) return NaN;
    if (digits.length === 3) return timeToMinutes(digits.slice(0, 1) + ':' + digits.slice(1));
    if (digits.length === 4) return timeToMinutes(digits.slice(0, 2) + ':' + digits.slice(2));
    return NaN;
}

function csvOffset(choices, stopId, kind) {
    if (!choices || !choices.usable) return 0;
    const index = kind === 'end'
        ? choices.stopIds.lastIndexOf(stopId)
        : choices.stopIds.indexOf(stopId);
    if (index < 0) return 0;
    const offset = Number(choices.offsets && choices.offsets[index]);
    return Number.isFinite(offset) ? offset : 0;
}

function positionOf(choices, id, last) {
    if (!choices || !choices.stopIds) return 0;
    const at = last ? choices.stopIds.lastIndexOf(id) : choices.stopIds.indexOf(id);
    return at < 0 ? (last ? Number.MAX_SAFE_INTEGER : 0) : at;
}

function stopListFor(route, choices) {
    if (choices && choices.stopIds && choices.stopIds.length) return choices;
    const ids = [];
    for (const ref of (Array.isArray(route && route.stopRefs) ? route.stopRefs : [])) {
        if (ref && ref.id && !ids.includes(String(ref.id))) ids.push(String(ref.id));
    }
    return {
        usable: false,
        firstId: ids[0] || null,
        lastId: ids[ids.length - 1] || null,
        stopIds: ids,
        offsets: [],
        startChoices: ids[0] ? [ids[0]] : [],
        endChoices: ids[ids.length - 1] ? [ids[ids.length - 1]] : []
    };
}

// Rows for a duty template: one row per run, with the clock at the run's own From stop.
export function rowsFromDuties(duties, choices) {
    const info = choices || { usable: false, stopIds: [], offsets: [] };
    const out = [];
    for (const duty of (Array.isArray(duties) ? duties : [])) {
        const runs = (Array.isArray(duty && duty.runs) ? duty.runs : []).slice().sort((a, b) =>
            Number(a.minute) - Number(b.minute)
            || positionOf(info, a.from || info.firstId, false) - positionOf(info, b.from || info.firstId, false)
            || positionOf(info, a.to || info.lastId, true) - positionOf(info, b.to || info.lastId, true));
        for (const run of runs) {
            const minute = Number(run.minute);
            if (!Number.isFinite(minute)) continue;
            const fromId = run.from || info.firstId || null;
            const toId = run.to || info.lastId || null;
            const clock = timeAtStopOf(minute, csvOffset(info, fromId, 'start'));
            out.push({
                dutyId: duty.id || '',
                minute,
                time: minutesToTime(clock == null ? minute : clock),
                fromId,
                toId
            });
        }
    }
    return out;
}

function resolveStop(text, role, route, choices, nameOf) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return { id: role === 'start' ? choices.firstId : choices.lastId };
    const allowed = new Set((role === 'start' ? choices.startChoices : choices.endChoices) || []);
    const routeIds = (Array.isArray(route && route.stopRefs) ? route.stopRefs : [])
        .filter(ref => ref && ref.id).map(ref => String(ref.id));
    const ids = [...new Set([...(choices.stopIds || []), ...routeIds])];
    const lower = raw.toLowerCase();
    let id = ids.find(candidate => candidate.toLowerCase() === lower) || null;
    if (!id) {
        // A repeated stop name is labelled "Name (id)" so the row is unambiguous.
        const suffix = raw.match(/^(.*?)\s*[\(\[]([^\)\]]+)[\)\]]\s*$/);
        if (suffix) {
            const suffixId = ids.find(candidate => candidate.toLowerCase() === suffix[2].trim().toLowerCase());
            if (suffixId && nameOf(suffixId).toLowerCase() === suffix[1].trim().toLowerCase()) id = suffixId;
        }
    }
    if (!id) {
        const byName = ids.filter(candidate => nameOf(candidate).toLowerCase() === lower);
        if (byName.length === 1) id = byName[0];
        else if (byName.length > 1) return { error: `"${raw}" is more than one stop; use its stop ID` };
    }
    if (!id) return { error: `"${raw}" is not a stop on this route` };
    if (!allowed.has(id)) {
        return { error: `"${raw}" is not a stop where a run can ${role === 'start' ? 'start' : 'end'} on this route` };
    }
    return { id };
}

function dutySummaries(rows, choices) {
    const map = new Map();
    for (const row of rows) {
        const id = String(row.dutyId || '').trim();
        if (!id) continue;
        if (!map.has(id)) map.set(id, { id, count: 0, first: '', last: '' });
        const summary = map.get(id);
        summary.count += 1;
        if (!summary.first) summary.first = row.time || '';
        if (row.time) {
            const arrival = Number.isFinite(Number(row.minute)) && row.toId
                ? timeAtStopOf(Number(row.minute), csvOffset(choices, row.toId, 'end'))
                : null;
            summary.last = minutesToTime(arrival == null ? row.minute : arrival);
        }
    }
    return [...map.values()];
}

// The whole-route or single-duty template. `options.nameOf` maps a stop id to the planner's name.
export function timetableTemplateCsv(route, rows, choices, options = {}) {
    const info = stopListFor(route, choices);
    const nameOf = typeof options.nameOf === 'function' ? options.nameOf : (id) => String(id || '?');
    const ids = [];
    const add = (id) => { if (id && !ids.includes(id)) ids.push(id); };
    (info.stopIds || []).forEach(add);
    add(info.firstId);
    add(info.lastId);
    const nameCounts = new Map();
    for (const id of ids) {
        const name = nameOf(id);
        nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
    }
    const labelFor = (id) => {
        const name = nameOf(id);
        return (nameCounts.get(name) || 0) > 1 ? `${name} (${id})` : name;
    };
    const canStart = new Set(info.startChoices || []);
    const canEnd = new Set(info.endChoices || []);
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    const summaries = dutySummaries(list, info);
    const lines = [
        csvCell('DUTIES — reference list. Duty names group the runs below.'),
        ['Duty', 'Runs', 'First departs', 'Last arrives'].map(csvCell).join(',')
    ];
    if (summaries.length) {
        for (const summary of summaries) {
            lines.push([summary.id, summary.count, summary.first, summary.last].map(csvCell).join(','));
        }
    } else {
        lines.push(csvCell('No duties yet. Leave Duty blank for a plain timetable, or type a duty name (for example D1) on run rows.'));
    }
    lines.push('');
    lines.push(csvCell('STOPS — reference only. Use these stop names in the runs table below.'));
    lines.push(['Stop ID', 'Stop name', 'Can start', 'Can end'].map(csvCell).join(','));
    for (const id of ids) {
        lines.push([id, nameOf(id), canStart.has(id) ? 'yes' : 'no', canEnd.has(id) ? 'yes' : 'no'].map(csvCell).join(','));
    }
    lines.push('');
    lines.push(csvCell('RUNS — one row per run. Fill Duty, From stop, Leaves From (HH:MM) and To stop; save as CSV and import.'));
    lines.push(['Duty', 'From stop', 'Leaves From', 'To stop'].map(csvCell).join(','));
    if (!list.length) {
        const first = info.firstId ? labelFor(info.firstId) : '';
        const last = info.lastId ? labelFor(info.lastId) : '';
        lines.push([options.defaultDutyId || '', first, '', last].map(csvCell).join(','));
    } else {
        for (const row of list) {
            const startId = row.fromId || info.firstId || '';
            const endId = row.toId || info.lastId || '';
            lines.push([
                row.dutyId || '',
                startId ? labelFor(startId) : '',
                row.time || '',
                endId ? labelFor(endId) : ''
            ].map(csvCell).join(','));
        }
    }
    return lines.join('\r\n') + '\r\n';
}

// Parse the run table of an Excel CSV. All errors are returned together and no rows are returned
// when any row is wrong, so an import never applies half a timetable.
export function parseTimetableCsv(text, route, options = {}) {
    const info = stopListFor(route, options.choices);
    const nameOf = typeof options.nameOf === 'function' ? options.nameOf : (id) => String(id || '?');
    const fixedDutyId = options.fixedDutyId ? String(options.fixedDutyId).trim() : null;
    const delimiter = detectCsvDelimiter(text);
    const table = parseCsvTable(text, delimiter);
    let headerAt = -1;
    let columns = null;
    for (let i = 0; i < table.length; i++) {
        const found = csvColumns(table[i]);
        if (found.from >= 0 && found.time >= 0 && found.to >= 0) {
            headerAt = i;
            columns = found;
            break;
        }
    }
    if (headerAt < 0) {
        return { ok: false, rows: [], duties: null, hasDuty: false, errors: ['no run table found: the header needs From stop, Leaves From and To stop columns'] };
    }
    const errors = [];
    const fileOrder = [];
    const missingDutyRows = [];
    let namedDuty = false;
    for (let i = headerAt + 1; i < table.length; i++) {
        const row = table[i] || [];
        const fromText = String(row[columns.from] == null ? '' : row[columns.from]).trim();
        const timeText = String(row[columns.time] == null ? '' : row[columns.time]).trim();
        const toText = String(row[columns.to] == null ? '' : row[columns.to]).trim();
        const dutyText = columns.duty >= 0 ? String(row[columns.duty] == null ? '' : row[columns.duty]).trim() : '';
        if (!fromText && !timeText && !toText && !dutyText) continue;
        const rowNumber = i + 1;
        if (dutyText) namedDuty = true;
        let dutyId = null;
        if (fixedDutyId) {
            if (dutyText && dutyText.toLowerCase() !== fixedDutyId.toLowerCase()) {
                errors.push(`row ${rowNumber}: duty "${dutyText}" does not match ${fixedDutyId}`);
                continue;
            }
            dutyId = fixedDutyId;
        } else if (dutyText) {
            dutyId = dutyText;
        } else if (columns.duty >= 0) {
            missingDutyRows.push(rowNumber);
        }
        const minutes = parseCsvClock(timeText);
        if (!Number.isFinite(minutes)) {
            errors.push(`row ${rowNumber}: "${timeText}" is not a time (use HH:MM)`);
            continue;
        }
        const from = resolveStop(fromText, 'start', route, info, nameOf);
        if (from.error) { errors.push(`row ${rowNumber}: ${from.error}`); continue; }
        const to = resolveStop(toText, 'end', route, info, nameOf);
        if (to.error) { errors.push(`row ${rowNumber}: ${to.error}`); continue; }
        if (info.usable) {
            const fromAt = info.stopIds.indexOf(from.id);
            const toAt = info.stopIds.lastIndexOf(to.id);
            if (fromAt >= 0 && toAt >= 0 && toAt <= fromAt) {
                errors.push(`row ${rowNumber}: the run ends at ${nameOf(to.id)} before it starts at ${nameOf(from.id)}`);
                continue;
            }
        }
        const offset = csvOffset(info, from.id, 'start');
        const minute = departureSlotOf(minutes, offset);
        if (minute == null) {
            errors.push(`row ${rowNumber}: "${timeText}" cannot be placed at ${nameOf(from.id)}`);
            continue;
        }
        fileOrder.push({
            minute,
            start: from.id === info.firstId ? null : from.id,
            end: to.id === info.lastId ? null : to.id,
            fromId: from.id,
            toId: to.id,
            rowNumber,
            dutyId
        });
    }
    if (errors.length) return { ok: false, rows: [], duties: null, hasDuty: false, errors };
    if (!fixedDutyId && namedDuty && missingDutyRows.length) {
        return {
            ok: false, rows: [], duties: null, hasDuty: false,
            errors: [`row ${missingDutyRows[0]}: Duty is blank; every run needs a duty when any row names one`]
        };
    }
    if (!fileOrder.length) return { ok: false, rows: [], duties: null, hasDuty: false, errors: ['no run rows found below the table header'] };
    const usingDuties = Boolean(fixedDutyId) || namedDuty;
    let duties = null;
    if (usingDuties) {
        const byId = new Map();
        for (const row of fileOrder) {
            const id = fixedDutyId || row.dutyId;
            if (!byId.has(id)) byId.set(id, { id, runs: [] });
            byId.get(id).runs.push(row);
        }
        duties = [...byId.values()].map((duty) => {
            duty.runs.sort((a, b) => a.minute - b.minute
                || positionOf(info, a.fromId, false) - positionOf(info, b.fromId, false)
                || positionOf(info, a.toId, true) - positionOf(info, b.toId, true)
                || a.rowNumber - b.rowNumber);
            return { id: duty.id, runs: duty.runs.map(run => ({ minute: run.minute, from: run.start, to: run.end })) };
        });
    }
    const rows = fileOrder.slice().sort((a, b) => a.minute - b.minute
        || positionOf(info, a.fromId, false) - positionOf(info, b.fromId, false)
        || positionOf(info, a.toId, true) - positionOf(info, b.toId, true)
        || a.rowNumber - b.rowNumber);
    return { ok: true, rows, duties, hasDuty: usingDuties, errors: [] };
}

export function csvSafeFilename(raw, suffix = '') {
    const base = String(raw || 'route').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'route';
    const tail = String(suffix || '').replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '');
    return `${base}${tail ? '_' + tail : ''}.csv`;
}

export function downloadCsvFile(csv, filename) {
    if (typeof document === 'undefined' || !csv || !csv.trim()) return false;
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
}
