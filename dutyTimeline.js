// dutyTimeline.js — the SHIFT PLANNER's horizontal timeline, as geometry and nothing else.
//
// A duty is a row of runs with stands between them. This module turns one duty into blocks a bar can
// draw: a block for every run, its width being the run's own travel time, and a block for every
// stand, lunch, special break or rest gap between them. It holds no DOM, imports nothing (invariant
// 14: a pure module never imports the hub), and it does not plan anything — `dutyReport()` is still
// the only thing that decides what a duty is.
//
// WHAT AN EDIT MEANS HERE. The engine derives a duty from the timetable and the rules; there is no
// stored duty to edit. So a manual change is expressed as a length for one stand, and this module
// reports what that length does to the shift clock and whether the timetable has room for it: a
// stand can only grow into the gap that already exists before the next departure. Nothing is
// invented, and `fits:false` says the planner is asking the bus to leave late.
//
// COLOURS, from the owner's brief (2026-12-03):
//   * a run is GREEN on one leg and BLUE on the next — a leg is a direction of travel, and on a
//     closed loop (every run starts and ends at the same stop) the legs are the successive trips, so
//     the bar alternates and a reader can count circuits;
//   * a run that does not run from a declared S boundary to a declared E boundary is YELLOW: it is a
//     short-turn or a run the boundaries shortened, and it is the one shape a planner must be able
//     to see at a glance;
//   * lunch RED, special break ORANGE, an ordinary stand or rest between parts AMBER.

export const TIMELINE_KIND = Object.freeze({
    run: { label: 'run', colour: 'leg' },
    lunch: { label: 'lunch', colour: '#dc3545' },
    special: { label: 'special break', colour: '#fd7e14' },
    rest: { label: 'rest between parts', colour: '#c98a1b' },
    stand: { label: 'stand', colour: '#c98a1b' }
});

export const LEG_COLOURS = Object.freeze({ out: '#198754', back: '#0d6efd' });
export const TRIMMED_COLOUR = '#ffc107';

const num = (value, fallback = 0) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
};

function stopPositions(route) {
    const order = new Map();
    for (const ref of Array.isArray(route && route.stopRefs) ? route.stopRefs : []) {
        const id = ref && ref.id ? String(ref.id) : '';
        if (id && !order.has(id)) order.set(id, order.size);
    }
    return order;
}

function boundarySets(route) {
    const starts = new Set((Array.isArray(route && route.startBoundaries) ? route.startBoundaries : []).map(String));
    const ends = new Set((Array.isArray(route && route.endBoundaries) ? route.endBoundaries : []).map(String));
    return { starts, ends };
}

/**
 * One duty -> blocks.
 *
 * `duty` is a `dutyReport().duties[]` entry. `options`:
 *   spanStart / spanEnd  the route's service span, in minutes; the bar is CLAMPED to it (a duty can
 *                        never show time the route does not run, and a block that would run past it
 *                        is marked `outside` instead of being drawn wider than the day);
 *   route                for the stop order and the declared S/E boundaries;
 *   manual               { [atMinute]: minutes } — a planner's stand lengths, by the minute the
 *                        stand begins. 0 removes the stand from the bar;
 *   runs                 optional map/array of the report's runs, for the trip index that names the
 *                        leg on a closed loop.
 *
 * Returns { start, end, spanStart, spanEnd, blocks, totals, outside, warnings }.
 * Every block: { kind, row, start, end, minutes, leftPct, widthPct, colour, label, ... }.
 */
export function buildDutyTimeline(duty, options = {}) {
    const spanStart = Number.isFinite(Number(options.spanStart)) ? Math.round(Number(options.spanStart)) : null;
    const spanEnd = Number.isFinite(Number(options.spanEnd)) ? Math.round(Number(options.spanEnd)) : null;
    const route = options.route || null;
    const positions = stopPositions(route);
    const { starts, ends } = boundarySets(route);
    const manual = options.manual && typeof options.manual === 'object' ? options.manual : {};
    const parts = Array.isArray(duty && duty.parts) ? duty.parts.slice() : [];
    const warnings = [];

    if (!parts.length) {
        return {
            start: 0, end: 0, spanStart, spanEnd, blocks: [], outside: [],
            totals: { runMinutes: 0, breakMinutes: 0, shiftMin: 0, drivingMin: 0 },
            warnings: ['this duty has no runs to draw']
        };
    }

    const runsById = new Map();
    const runList = options.runs instanceof Map ? [...options.runs.values()] : (Array.isArray(options.runs) ? options.runs : []);
    for (const run of runList) if (run && run.id) runsById.set(String(run.id), run);

    const firstStart = Math.min(...parts.map(part => num(part.startMinute)));
    const lastEnd = Math.max(...parts.map(part => num(part.endMinute)));
    // The bar's own window. A duty that starts before the day or finishes after it is clamped, not
    // stretched: the planner asked for the service span, and the bar may not claim more than that.
    const start = spanStart == null ? firstStart : Math.max(spanStart, firstStart);
    const end = spanEnd == null ? lastEnd : Math.min(spanEnd, lastEnd);
    const window = Math.max(1, end - start);

    const blocks = [];
    const outside = [];
    const pct = (minute) => Math.max(0, Math.min(100, ((num(minute) - start) / window) * 100));
    const trimmedAt = (fromStopId, toStopId) => {
        const from = String(fromStopId || '');
        const to = String(toStopId || '');
        const badStart = starts.size > 0 && !starts.has(from);
        const badEnd = ends.size > 0 && !ends.has(to);
        return badStart || badEnd;
    };

    let legTurn = 0;
    let tripTurn = 0;
    parts.forEach((part, index) => {
        const from = String(part.fromStopId || '');
        const to = String(part.toStopId || '');
        const partStart = num(part.startMinute);
        const partEnd = num(part.endMinute);
        const minutes = Math.max(0, partEnd - partStart);
        const trimmed = trimmedAt(from, to);
        // A leg is a direction. On a closed loop both ends are the same stop, so direction cannot be
        // read from the stop order and the legs ARE the successive trips: alternate per part.
        const sameStop = from === to || positions.get(from) === positions.get(to);
        const run = runsById.get(String(part.runId || ''));
        const legKey = sameStop
            ? (tripTurn++ % 2 === 0 ? 'out' : 'back')
            : (positions.get(from) < positions.get(to) ? 'out' : 'back');
        const colour = trimmed ? TRIMMED_COLOUR : (LEG_COLOURS[legKey] || LEG_COLOURS.out);
        const block = {
            kind: 'run',
            row: 0,
            id: `run:${part.runId || index}`,
            runId: part.runId || null,
            start: partStart,
            end: partEnd,
            minutes,
            leftPct: pct(partStart),
            widthPct: Math.max(0.4, ((partEnd - partStart) / window) * 100),
            colour,
            leg: legKey,
            trimmed,
            label: `Run ${part.runId || index + 1} · ${minutes} min`,
            fromStopId: from,
            toStopId: to,
            tripIndex: run && run.tripIndex != null ? run.tripIndex : null,
            editable: false
        };
        blocks.push(block);
        if (spanStart != null && partStart < spanStart) outside.push({ block: block.id, why: 'starts before the service span' });
        if (spanEnd != null && partEnd > spanEnd) outside.push({ block: block.id, why: 'ends after the service span' });
        legTurn += 1;

        // The stand between this run and the next one. It is the gap the timetable already gives;
        // the engine's own `breaks` say what KIND it is (lunch / special / rest between parts).
        const next = parts[index + 1];
        if (!next) return;
        const gapStart = partEnd;
        const gapEnd = num(next.startMinute);
        const gap = Math.max(0, gapEnd - gapStart);
        if (gap <= 0) return;
        const declared = (Array.isArray(duty.breaks) ? duty.breaks : [])
            .find(entry => num(entry.atMinute) >= gapStart && num(entry.atMinute) <= gapEnd);
        const kind = declared ? (TIMELINE_KIND[declared.kind] ? declared.kind : 'stand') : 'stand';
        const asked = manual[String(declared ? declared.atMinute : gapStart)];
        const manualMinutes = asked === undefined ? null : Math.max(0, num(asked));
        const standMinutes = manualMinutes == null ? gap : manualMinutes;
        if (standMinutes === 0) return;            // removed from the bar by the planner
        const fits = standMinutes <= gap;
        // The bar never draws past the next departure: an over-long stand is shown as the gap it can
        // actually fill, and the warning below says what was asked for. Drawing it wider would paint
        // a red block over the run that follows, which reads as a timetable that does not exist.
        const shown = Math.min(standMinutes, gap);
        if (!fits) {
            warnings.push('the ' + TIMELINE_KIND[kind].label + ' at ' + clockText(gapStart) + ' is '
                + standMinutes + ' min but the timetable leaves ' + gap + ' min before the '
                + clockText(gapEnd) + ' departure; the bus would leave late');
        }
        const blockStand = {
            kind,
            row: 1,
            id: `break:${declared ? declared.atMinute : gapStart}`,
            atMinute: declared ? num(declared.atMinute) : gapStart,
            stopId: (declared && declared.afterStopId) || part.toStopId || '',
            start: gapStart,
            end: gapStart + shown,
            minutes: shown,
            requested: standMinutes,
            gap,
            fits,
            manual: manualMinutes != null,
            leftPct: pct(gapStart),
            widthPct: Math.max(0.4, (shown / window) * 100),
            colour: TIMELINE_KIND[kind].colour,
            label: TIMELINE_KIND[kind].label + ' ' + shown + ' min',
            editable: true
        };
        blocks.push(blockStand);
    });

    // The totals are re-read from the blocks, so a manual stand is reflected immediately. Only what
    // the bar itself knows is reported: minutes driven, minutes stood, and the span the duty covers.
    // The SHIFT CLOCK is deliberately not re-derived here — `dutyReport()` owns that figure (it
    // excludes the lunch and treats a rest gap differently from a stand), and a second version of it
    // in the bar is exactly the kind of duplicate this project keeps deleting.
    const runMinutes = blocks.filter(b => b.kind === 'run').reduce((sum, b) => sum + b.minutes, 0);
    const breakMinutes = blocks.filter(b => b.kind !== 'run').reduce((sum, b) => sum + b.minutes, 0);
    const covered = blocks.length
        ? Math.max(...blocks.map(b => b.end)) - Math.min(...blocks.map(b => b.start))
        : 0;
    return {
        start,
        end,
        spanStart,
        spanEnd,
        blocks,
        outside,
        warnings,
        totals: {
            runMinutes,
            breakMinutes,
            drivingMin: runMinutes,
            covered,
            // How much of the listed stands the planner moved by hand, so the panel can say whether
            // what it paints is still the engine's plan.
            manualMinutes: blocks.filter(b => b.kind !== 'run' && b.manual)
                .reduce((sum, b) => sum + b.minutes, 0)
        }
    };
}

function clockText(minute) {
    const m = Math.round(Number(minute) || 0);
    const hours = Math.floor(m / 60);
    const minutes = ((m % 60) + 60) % 60;
    return String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
}
