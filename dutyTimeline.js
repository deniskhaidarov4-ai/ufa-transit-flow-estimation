// dutyTimeline.js — the SHIFT PLANNER's horizontal timeline, as geometry and nothing else.
//
// A duty is a row of runs with stands between them. This module turns one duty into blocks a bar can
// draw: a block for every run, its width being the run's own travel time, and a block for every
// stand, lunch, special break or rest gap between them. It holds no DOM, imports nothing (invariant
// 14: a pure module never imports the hub), and it does not plan anything — `dutyReport()` is still
// the only thing that decides what a duty is.
//
// TWO LANES, ON PURPOSE (owner, 2026-12-03). The engine's plan and the planner's own stand lengths
// are different facts and are returned as different block lists:
//
//   * `blocks`      what the engine planned: a stand can only be as long as the gap the timetable
//                   leaves, and a stand the engine did not place does not exist at all;
//   * `draft.blocks` what the planner asked for: a stand takes its stored length, and any minute it
//                   needs beyond its gap PUSHES every later run by that much (`shiftedBy`). That is
//                   the "expand the lunch rather than end the service early" direction, made visible
//                   instead of silently applied.
//
// A stand can also be INSERTED where two runs leave no gap at all: the engine has nothing there, the
// draft does, and the runs after it move. Neither lane is ever presented as the other.
//
// COLOURS, from the owner's brief (2026-12-03, restated 2026-12-08):
//   * a run takes the colour of the LEG IT DRIVES — a leg is a direction of travel, identified by the
//     stops it connects. The same leg gets the same colour wherever it appears in the day, so two
//     identical complete circuits of a closed loop (route 74 is one circuit, stop_141 to stop_141)
//     are one colour, not green then blue by run order;
//   * a run the ENGINE SHORTENED is YELLOW: a boundary trim, a service-end cut, a meal cut, or a
//     deliberate peak short turn. A full generated leg keeps its leg colour even when it starts at
//     an end stop rather than at a declared S boundary — a loop's legs are whole runs;
//   * lunch RED, special break ORANGE, an ordinary stand or rest between parts AMBER, and a stand the
//     planner inserted is outlined rather than filled, because the timetable has no room for it.

export const TIMELINE_KIND = Object.freeze({
    run: { label: 'run', colour: 'leg' },
    lunch: { label: 'lunch', colour: '#dc3545' },
    special: { label: 'special break', colour: '#fd7e14' },
    rest: { label: 'rest between parts', colour: '#c98a1b' },
    stand: { label: 'stand', colour: '#c98a1b' },
    'shift-cut': { label: 'gap rest', colour: '#6f42c1' },
    // Non-revenue: the bus going between the depot and the route. Not a cut, not a passenger leg.
    garage: { label: 'garage run', colour: '#6c757d' }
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

function clockText(minute) {
    const m = Math.round(Number(minute) || 0);
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(((m % 60) + 60) % 60).padStart(2, '0');
}

/**
 * One duty -> two lanes of blocks.
 *
 * `duty` is a `dutyReport().duties[]` entry. `options`:
 *   spanStart / spanEnd  the route's service span, in minutes; the bar is CLAMPED to it;
 *   route                for the stop order and the declared S/E boundaries;
 *   manual               { [atMinute]: minutes } or { [atMinute]: { minutes, kind } } — the planner's
 *                        stored stand lengths, keyed by the minute the stand begins. 0 means "take it
 *                        out"; a key at a minute where two runs leave no gap INSERTS a stand there.
 *                        `kind` ('rest' | 'lunch' | 'special') re-labels the stand the planner chose;
 *   runs                 optional map/array of the report's runs, for the trip index.
 *
 * Returns { start, end, spanStart, spanEnd, blocks, draft, totals, draftTotals, outside, warnings }.
 */
export function buildDutyTimeline(duty, options = {}) {
    const spanStart = Number.isFinite(Number(options.spanStart)) ? Math.round(Number(options.spanStart)) : null;
    const spanEnd = Number.isFinite(Number(options.spanEnd)) ? Math.round(Number(options.spanEnd)) : null;
    const route = options.route || null;
    const positions = stopPositions(route);
    const manual = options.manual && typeof options.manual === 'object' ? options.manual : {};
    // The RULE'S OWN MINIMUM for a meal or a special break, so a short stand cannot borrow the label.
    // A 5-minute gap is a stand; calling it a lunch would tell a reader the meal is covered when it is
    // not, and the MEAL pass (duties.js) counts a stand only from `lunchMinMin` up.
    const kindFloor = {
        lunch: Math.max(0, num(options.mealMin)),
        special: Math.max(0, num(options.specialMin))
    };
    // A stored length may carry a KIND ("make this one a lunch"), and a bare number is the older
    // shape: accept both, because a workspace saved before the kind existed must still load.
    const manualEntry = (key) => {
        const raw = manual[String(key)];
        if (raw === undefined || raw === null) return null;
        if (typeof raw === 'object') {
            return {
                minutes: Math.max(0, num(raw.minutes)),
                kind: TIMELINE_KIND[raw.kind] ? raw.kind : null
            };
        }
        return { minutes: Math.max(0, num(raw)), kind: null };
    };
    const parts = Array.isArray(duty && duty.parts) ? duty.parts.slice() : [];
    const declaredBreaks = Array.isArray(duty && duty.breaks) ? duty.breaks : [];
    // Shift-cut rests come from cutRunsForShiftClock via buildDuties
    const shiftCutRests = Array.isArray(duty && duty.rests) ? duty.rests.filter(r => r && r.kind === 'shift-cut') : [];
    const warnings = [];
    // Does the DUTY still owe a meal? A stand that cannot be a lunch only leaves the meal owed when
    // the day has not got one elsewhere; otherwise the honest note is "this is not a lunch".
    const mealsRequired = Math.max(0, num(duty && duty.lunchRequired));
    const mealsPlaced = Array.isArray(duty && duty.lunches) ? duty.lunches.length : 0;
    const mealStillOwed = mealsRequired > mealsPlaced;
    const specialPlaced = (Array.isArray(duty && duty.breaks) ? duty.breaks : []).some(entry =>
        entry && entry.kind === 'special'
        && num(entry.minutes) >= Math.max(1, num(options.specialMin)));

    if (!parts.length) {
        return {
            start: 0, end: 0, spanStart, spanEnd,
            blocks: [], draft: { blocks: [], shiftedBy: 0, inserted: 0 },
            totals: { runMinutes: 0, breakMinutes: 0, drivingMin: 0, covered: 0, manualMinutes: 0 },
            draftTotals: { runMinutes: 0, breakMinutes: 0, covered: 0 },
            outside: [], warnings: ['this duty has no runs to draw']
        };
    }

    const runsById = new Map();
    const runList = options.runs instanceof Map ? [...options.runs.values()] : (Array.isArray(options.runs) ? options.runs : []);
    for (const run of runList) if (run && run.id) runsById.set(String(run.id), run);

    const firstStart = Math.min(...parts.map(part => num(part.startMinute)));
    const lastEnd = Math.max(...parts.map(part => num(part.endMinute)));
    const start = spanStart == null ? firstStart : Math.max(spanStart, firstStart);
    const end = spanEnd == null ? lastEnd : Math.min(spanEnd, lastEnd);
    const window = Math.max(1, end - start);
    const pct = (minute) => Math.max(0, Math.min(100, ((num(minute) - start) / window) * 100));
    // YELLOW MEANS CUT, NOT SHAPE (owner, 2026-12-04). A run is shortened only when the engine
    // actually cut it: a boundary trim, a service-end cut, a meal cut, or a deliberate peak short
    // turn / partial hand-written run. A generated leg that starts at an end stop instead of S is a
    // WHOLE run of the route and keeps its leg colour — painting every leg of a loop yellow was the
    // bug this replaces.

    const engineBlocks = [];
    const draftBlocks = [];
    const outside = [];
    let shift = 0;              // minutes the draft has pushed the day so far
    let inserted = 0;

    parts.forEach((part, index) => {
        const from = String(part.fromStopId || '');
        const to = String(part.toStopId || '');
        const partStart = num(part.startMinute);
        const partEnd = num(part.endMinute);
        const minutes = Math.max(0, partEnd - partStart);
        const sameStop = from === to || positions.get(from) === positions.get(to);
        const run = runsById.get(String(part.runId || ''));
        const garage = Boolean((run && run.garage === true) || part.garage === true);
        const trimmed = Boolean(part.startTrimmed === true || part.endTrimmed === true
            || part.shortTurn === true || part.partial === true
            || (run && (run.startTrimmed === true || run.endTrimmed === true
                || run.shortTurn === true || run.partial === true)));
        // A RUN IS COLOURED BY THE LEG IT DRIVES, NOT BY ITS TURN (owner, 2026-12-08). The bar used
        // to alternate green/blue whenever a run started and ended at the same stop, so on route 74
        // — one circuit, stop_141 to stop_141 all day — two identical complete circuits in one duty
        // were painted in two colours, and the first run of every duty was green whatever it drove.
        // A leg is the stop pair it connects: the same pair is the same colour wherever it sits.
        const legKey = sameStop
            ? 'out'
            : (positions.get(from) < positions.get(to) ? 'out' : 'back');
        const colour = garage
            ? TIMELINE_KIND.garage.colour
            : (trimmed ? TRIMMED_COLOUR : (LEG_COLOURS[legKey] || LEG_COLOURS.out));
        const baseRun = {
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
            garage,
            label: garage
                ? `Garage ${part.runId || index + 1} · ${minutes} min`
                : `Run ${part.runId || index + 1} · ${minutes} min`,
            spanText: clockText(partStart) + '–' + clockText(partEnd),
            fromStopId: from,
            toStopId: to,
            tripIndex: run && run.tripIndex != null ? run.tripIndex : null,
            editable: false
        };
        engineBlocks.push(baseRun);
        // A garage run is expected to sit just outside the service span: the bus leaves before the
        // first departure and gets home after the last arrival. Only passenger work is named.
        if (!garage && spanStart != null && partStart < spanStart) outside.push({ block: baseRun.id, why: 'starts before the service span' });
        if (!garage && spanEnd != null && partEnd > spanEnd) outside.push({ block: baseRun.id, why: 'ends after the service span' });

        // The same run in the planner's lane: it sits later by however much the stands before it
        // pushed the day.
        draftBlocks.push({
            ...baseRun,
            id: `draft:${baseRun.id}`,
            engineStart: partStart,
            start: partStart + shift,
            end: partEnd + shift,
            leftPct: pct(partStart + shift),
            pushedBy: shift
        });

        const next = parts[index + 1];
        if (!next) return;
        const gapStart = partEnd;
        const gapEnd = num(next.startMinute);
        const gap = Math.max(0, gapEnd - gapStart);
        const declared = declaredBreaks.find(entry => num(entry.atMinute) >= gapStart && num(entry.atMinute) <= gapEnd);
        const shiftCut = shiftCutRests.find(entry => num(entry.atMinute) >= gapStart && num(entry.atMinute) <= gapEnd);
        // A stand is keyed by the minute it BEGINS — the run's arrival — not by the minute the engine
        // recorded it (which can be the next departure). The engine's own minute is still accepted so a
        // length saved before this rule existed is not silently dropped.
        const atMinute = gapStart;
        const stopId = (shiftCut && shiftCut.afterStopId) || (declared && declared.afterStopId) || part.toStopId || '';
        
        let requested = gap;
        let kind;
        let manualMinutes = null;
        let isShiftCut = false;
        
        if (shiftCut) {
            // Shift-cut rests come from the engine's shift-clock cut — they have fixed kind and length
            kind = 'shift-cut';
            requested = num(shiftCut.minutes) || 0;
            manualMinutes = requested;  // treat as manual so it's not editable
            isShiftCut = true;
        } else {
            const askedAt = manualEntry(gapStart)
                || (declared ? manualEntry(num(declared.atMinute)) : null);
            manualMinutes = askedAt ? askedAt.minutes : null;
            requested = manualMinutes == null ? gap : manualMinutes;
            // A kind the planner chose wins over the engine's own; a bare length keeps the engine's. A
            // kind whose length is below the rule's floor is NOT honoured: the stand is drawn as what it
            // really is, and the bar says the meal is still owed.
            const askedKind = askedAt ? askedAt.kind : null;
            const floor = askedKind ? (kindFloor[askedKind] || 0) : 0;
            const tooShortForKind = Boolean(askedKind) && floor > 0 && requested < floor;
            kind = (!tooShortForKind && askedKind)
                || (declared && TIMELINE_KIND[declared.kind] ? declared.kind : 'stand');
            if (tooShortForKind) {
                const askedLabel = askedKind === 'lunch' ? 'lunch' : 'special break';
                warnings.push('the ' + askedLabel + ' asked for at ' + clockText(atMinute)
                    + ' is ' + requested + ' min, under the ' + floor + '-min minimum in the shift rules, so it'
                    + ' is a ' + TIMELINE_KIND[kind].label + ', not a ' + askedLabel
                    + (askedKind === 'lunch'
                        ? (mealStillOwed ? ': the lunch is STILL OWED' : ': the duty\'s meal is elsewhere in the day')
                        : (specialPlaced ? ': the duty\'s special break is elsewhere in the day'
                            : ': the special break is STILL OWED')));
            }
        }

        // NOTHING THERE IN THE ENGINE. A gap of zero has no stand and no width; the planner may still
        // put one in, and that is the whole point of the insert control. It exists only in the draft.
        if (gap <= 0) {
            if (requested > 0) {
                inserted += 1;
                draftBlocks.push({
                    kind,
                    row: 1,
                    id: `draft-break:${atMinute}`,
                    atMinute,
                    stopId,
                    engineMinutes: 0,
                    start: partEnd + shift,
                    end: partEnd + shift + requested,
                    minutes: requested,
                    requested,
                    gap: 0,
                    fits: false,
                    inserted: true,
                    manual: true,
                    leftPct: pct(partEnd + shift),
                    widthPct: Math.max(0.4, (requested / window) * 100),
                    colour: TIMELINE_KIND[kind].colour,
                    spanText: clockText(partEnd + shift) + '–' + clockText(partEnd + shift + requested),
                    label: TIMELINE_KIND[kind].label + ' ' + requested + ' min (inserted)'
                });
                warnings.push('the ' + TIMELINE_KIND[kind].label + ' inserted at ' + clockText(atMinute)
                    + ' has no gap to sit in: the draft moves the ' + clockText(gapEnd)
                    + ' departure ' + requested + ' min later');
                shift += requested;
            }
            return;
        }

        if (manualMinutes === 0) return;   // the planner took the engine's stand out

        if (isShiftCut) {
            // Shift-cut: engine already made this cut, show full length in both lanes, no overhang
            engineBlocks.push({
                kind,
                row: 1,
                id: `break:${atMinute}`,
                atMinute,
                stopId,
                start: gapStart,
                end: gapStart + requested,
                minutes: requested,
                requested,
                gap,
                fits: true,
                manual: true,
                inserted: false,
                leftPct: pct(gapStart),
                widthPct: Math.max(0.4, (requested / window) * 100),
                colour: TIMELINE_KIND[kind].colour,
                spanText: clockText(gapStart) + '–' + clockText(gapStart + requested),
                label: TIMELINE_KIND[kind].label + ' ' + requested + ' min',
                editable: false
            });
            draftBlocks.push({
                kind,
                row: 1,
                id: `draft-break:${atMinute}`,
                atMinute,
                stopId,
                engineMinutes: gap,
                start: partEnd + shift,
                end: partEnd + shift + requested,
                minutes: requested,
                requested,
                gap,
                fits: true,
                inserted: false,
                manual: true,
                leftPct: pct(partEnd + shift),
                widthPct: Math.max(0.4, (requested / window) * 100),
                colour: TIMELINE_KIND[kind].colour,
                spanText: clockText(partEnd + shift) + '–' + clockText(partEnd + shift + requested),
                label: TIMELINE_KIND[kind].label + ' ' + requested + ' min'
            });
        } else {
            const engineShown = Math.min(requested, gap);
            engineBlocks.push({
                kind,
                row: 1,
                id: `break:${atMinute}`,
                atMinute,
                stopId,
                start: gapStart,
                end: gapStart + engineShown,
                minutes: engineShown,
                requested,
                gap,
                fits: requested <= gap,
                manual: manualMinutes != null,
                inserted: false,
                leftPct: pct(gapStart),
                widthPct: Math.max(0.4, (engineShown / window) * 100),
                colour: TIMELINE_KIND[kind].colour,
                spanText: clockText(gapStart) + '–' + clockText(gapStart + engineShown),
                label: TIMELINE_KIND[kind].label + ' ' + engineShown + ' min',
                editable: true
            });
            // …and in the planner's lane the stand takes the length asked for, come what may.
            const overhang = Math.max(0, requested - gap);
            draftBlocks.push({
                kind,
                row: 1,
                id: `draft-break:${atMinute}`,
                atMinute,
                stopId,
                engineMinutes: gap,
                start: partEnd + shift,
                end: partEnd + shift + requested,
                minutes: requested,
                requested,
                gap,
                fits: overhang === 0,
                inserted: false,
                manual: manualMinutes != null,
                leftPct: pct(partEnd + shift),
                widthPct: Math.max(0.4, (requested / window) * 100),
                colour: TIMELINE_KIND[kind].colour,
                spanText: clockText(partEnd + shift) + '–' + clockText(partEnd + shift + requested),
                label: TIMELINE_KIND[kind].label + ' ' + requested + ' min'
            });
            if (overhang > 0) {
                warnings.push('the ' + TIMELINE_KIND[kind].label + ' at ' + clockText(atMinute) + ' is ' + requested
                    + ' min but the timetable leaves ' + gap + ' min: the draft moves the ' + clockText(gapEnd)
                    + ' departure ' + overhang + ' min later');
            }
            shift += overhang;
        }
    });

    // A LUNCH IS AT MOST TWO HOURS (owner, 2026-12-05). The engine records the meal's own length
    // (`duty.breaks[].minutes`) inside a longer stand, and a planner can store a longer one; the bar
    // never paints more than the rule's maximum red. The rest of that stand is drawn as the stand it
    // is, so a 150-min stand with a 120-min lunch reads as 120 lunch + 30 stand, not as a 2.5-hour
    // meal. `mealMax` is the rules' lunchMaxMin, passed by the panel.
    const mealMax = Math.max(0, num(options.mealMax));
    let cappedLunch = 0;
    const capMeals = (list) => {
        if (!(mealMax > 0)) return list;
        const out = [];
        for (const block of list) {
            if (block.kind !== 'lunch' || block.minutes <= mealMax) { out.push(block); continue; }
            cappedLunch = Math.max(cappedLunch, block.minutes);
            const rest = block.minutes - mealMax;
            out.push({
                ...block,
                minutes: mealMax,
                end: block.start + mealMax,
                widthPct: Math.max(0.4, (mealMax / window) * 100),
                spanText: clockText(block.start) + '–' + clockText(block.start + mealMax),
                label: TIMELINE_KIND.lunch.label + ' ' + mealMax + ' min'
            });
            out.push({
                ...block,
                kind: 'stand',
                id: block.id + ':stand',
                start: block.start + mealMax,
                end: block.end,
                minutes: rest,
                leftPct: pct(block.start + mealMax),
                widthPct: Math.max(0.4, (rest / window) * 100),
                colour: TIMELINE_KIND.stand.colour,
                spanText: clockText(block.start + mealMax) + '–' + clockText(block.end),
                label: TIMELINE_KIND.stand.label + ' ' + rest + ' min',
                editable: false
            });
        }
        return out;
    };
    const engineOut = capMeals(engineBlocks);
    const draftOut = capMeals(draftBlocks);
    if (cappedLunch > mealMax) {
        warnings.push('a lunch is at most ' + mealMax + ' min in the shift rules: the ' + cappedLunch
            + '-min stand is painted as a ' + mealMax + '-min lunch and the rest of it as a stand');
    }

    const totalsOf = (blocks) => {
        const runMinutes = blocks.filter(b => b.kind === 'run').reduce((sum, b) => sum + b.minutes, 0);
        const breakBlocks = blocks.filter(b => b.kind !== 'run');
        const breakMinutes = breakBlocks.reduce((sum, b) => sum + b.minutes, 0);
        const covered = blocks.length
            ? Math.max(...blocks.map(b => b.end)) - Math.min(...blocks.map(b => b.start))
            : 0;
        return { runMinutes, breakMinutes, drivingMin: runMinutes, covered };
    };

    return {
        start,
        end,
        spanStart,
        spanEnd,
        blocks: engineOut,
        draft: { blocks: draftOut, shiftedBy: shift, inserted },
        outside,
        warnings,
        totals: {
            ...totalsOf(engineOut),
            // How much of the listed stands the planner moved by hand, so the panel can say whether
            // what it paints is still the engine's plan.
            manualMinutes: engineOut.filter(b => b.kind !== 'run' && b.manual)
                .reduce((sum, b) => sum + b.minutes, 0)
        },
        draftTotals: totalsOf(draftOut)
    };
}

// ── Time–stop diagram ───────────────────────────────────────────────
// The same duty, drawn in the reference stringline orientation: TIME runs LEFT TO RIGHT and the
// route's stops run TOP TO BOTTOM in ROUTE ORDER (never by distance). Each run is a polyline
// through the stops it calls at; a stand is a horizontal hold along one stop's row. The vertical
// axis is the order of calls, not distance on the ground. Geometry only, like the bar above:
// no DOM, no second plan.

function diagramStopName(id, stopName) {
    const key = String(id == null ? '' : id);
    if (!key) return '';
    if (typeof stopName !== 'function') return key;
    try {
        const named = stopName(key);
        return named ? String(named) : key;
    } catch (_) {
        return key;
    }
}

function diagramTickStep(duration) {
    const span = Math.max(1, duration);
    if (span <= 90) return 10;
    if (span <= 200) return 15;
    if (span <= 420) return 30;
    if (span <= 1200) return 60;
    return 120;
}

function finishTimeStopDiagram(baseStops, lanes, options = {}) {
    const stopName = options.stopName;
    const isWaypoint = typeof options.isWaypoint === 'function' ? options.isWaypoint : () => false;
    const stops = [];
    // Every stop owns one row (`diagramStopOrderFromSequence`). A waypoint is a shape point on the
    // route, not a stop the timetable keeps, so it gets no row.
    const stopIndex = new Map();
    const addStop = (id) => {
        const key = String(id == null ? '' : id);
        if (!key || stopIndex.has(key) || isWaypoint(key)) return;
        stopIndex.set(key, stops.length);
        stops.push({ id: key, name: diagramStopName(key, stopName), index: stops.length });
    };
    (Array.isArray(baseStops) ? baseStops : []).forEach((entry) => {
        addStop(entry && typeof entry === 'object' ? entry.id : entry);
    });
    const laneNames = Object.keys(lanes || {});
    for (const laneName of laneNames) {
        const lane = lanes[laneName];
        for (const run of lane.runs) for (const point of run.points) addStop(point.stopId);
        for (const hold of lane.holds) addStop(hold.stopId);
    }
    let rawMin = Infinity;
    let rawMax = -Infinity;
    for (const laneName of laneNames) {
        const lane = lanes[laneName];
        lane.runs = lane.runs.filter(run => Array.isArray(run.points) && run.points.length >= 2);
        for (const run of lane.runs) {
            // A waypoint also loses its point, so the line runs straight from the stop before it to
            // the stop after it instead of bending to a row it does not have.
            run.points = run.points.filter((point) => !isWaypoint(String(point && point.stopId == null ? '' : point.stopId)));
        }
        lane.runs = lane.runs.filter(run => run.points.length >= 2);
        for (const run of lane.runs) {
            for (const point of run.points) {
                point.stopId = String(point.stopId == null ? '' : point.stopId);
                point.stopIndex = stopIndex.get(point.stopId);
                point.minute = num(point.minute);
                if (point.minute < rawMin) rawMin = point.minute;
                if (point.minute > rawMax) rawMax = point.minute;
            }
            if (run.start == null) run.start = run.points[0].minute;
            if (run.end == null) run.end = run.points[run.points.length - 1].minute;
        }
        lane.holds = lane.holds.filter((hold) => {
            hold.stopId = String(hold.stopId == null ? '' : hold.stopId);
            if (!hold.stopId || !stopIndex.has(hold.stopId)) return false;
            hold.start = num(hold.start);
            hold.end = num(hold.end);
            return hold.end > hold.start;
        });
        for (const hold of lane.holds) {
            hold.stopIndex = stopIndex.get(hold.stopId);
            if (hold.start < rawMin) rawMin = hold.start;
            if (hold.end > rawMax) rawMax = hold.end;
        }
    }
    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
        return { stops, start: 0, end: 60, ticks: [0, 60], lanes };
    }
    if (!(rawMax > rawMin)) rawMax = rawMin + 1;
    const step = diagramTickStep(rawMax - rawMin);
    const start = Math.floor(rawMin / step) * step;
    let end = Math.ceil(rawMax / step) * step;
    if (!(end > start)) end = start + step;
    const ticks = [];
    for (let minute = start; minute <= end + 1e-9; minute += step) ticks.push(Math.round(minute));
    return { stops, start, end, ticks, lanes };
}

/**
 * Turn a route's stop sequence and end-stop ids into the diagram's top-to-bottom row order.
 *
 * Every stop keeps ONE row, arranged so no leg of a trip ever moves backwards:
 *   * a one-way route (last stop differs from the first) keeps its unique stops in travel order;
 *   * a route that comes back to its first stop puts the stop at stopRefs 1 and n on the top row,
 *     and the OTHER end stop on the bottom row. If there is no other declared end stop (the route
 *     has only that one end stop, or is a circle loop with none), the stop halfway along the list
 *     is the bottom bound;
 *   * below the top the rows alternate: the first outbound stop after the top (stopRefs 2), then
 *     the last return stop before the shared stop (stopRefs n-1), then stopRefs 3, then n-2, and
 *     so on. A leg's line thus skips the rows that belong to the other leg, but never turns round.
 * When one leg has more stops than the other, its extra stops follow in travel order next to the
 * bottom end stop, so the line stays monotone: outbound only moves down and return only moves up.
 * Waypoints are not listed at all: `diagramStopOrder` drops them before this function sees them.
 */
export function diagramStopOrderFromSequence(sequence, endIds = []) {
    const raw = (Array.isArray(sequence) ? sequence : [])
        .map(id => String(id == null ? '' : id)).filter(Boolean);
    // Two identical stop refs in a row are one call at that stop.
    const seq = [];
    for (const id of raw) if (!seq.length || seq[seq.length - 1] !== id) seq.push(id);
    const unique = [];
    const seen = new Set();
    for (const id of seq) if (!seen.has(id)) { seen.add(id); unique.push(id); }
    if (unique.length <= 2) return unique;
    // A one-way route never turns round: travel order is already monotone.
    if (seq[0] !== seq[seq.length - 1]) return unique;
    // Closed route: shared start/finish stop at the top, the turnaround stop at the bottom.
    const shared = seq[0];
    const ends = (Array.isArray(endIds) ? endIds : [])
        .map(id => String(id == null ? '' : id)).filter(Boolean);
    let turnAt = -1;
    for (const id of ends) {
        if (id === shared) continue;
        const at = seq.indexOf(id);
        if (at > 0 && at < seq.length - 1) { turnAt = at; break; }
    }
    // No other declared end stop: the stop halfway along the list is the bottom bound.
    if (turnAt < 0) turnAt = Math.floor((seq.length - 1) / 2);
    const outMid = seq.slice(1, turnAt);
    const retMid = seq.slice(turnAt + 1, seq.length - 1);
    const retRev = retMid.slice().reverse();
    const rows = [];
    const placed = new Set();
    const add = (id) => {
        if (id && !placed.has(id)) { placed.add(id); rows.push(id); }
    };
    add(shared);
    const pairs = Math.max(outMid.length, retRev.length);
    for (let k = 0; k < pairs; k++) {
        if (k < outMid.length) add(outMid[k]);
        if (k < retRev.length) add(retRev[k]);
    }
    add(seq[turnAt]);
    // Safety net: a stop that a repeated id hid in the middle still gets its row.
    for (const id of unique) add(id);
    return rows;
}

/** The diagram row order for a route object, read from its stopRefs and end-stop marks.
 * `isWaypoint` (optional) names the route's shape points: those refs get no row. */
export function diagramStopOrder(route, isWaypoint = null) {
    const skip = typeof isWaypoint === 'function' ? isWaypoint : () => false;
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    const sequence = [];
    const endIds = [];
    const seenEnd = new Set();
    for (const ref of refs) {
        const id = ref && ref.id != null ? String(ref.id) : '';
        if (!id || skip(id)) continue;
        sequence.push(id);
        if (ref.isEndStop && !seenEnd.has(id)) { seenEnd.add(id); endIds.push(id); }
    }
    return diagramStopOrderFromSequence(sequence, endIds);
}

function engineRunPoints(part, run, block, shift) {
    const times = Array.isArray(run && run.stopTimes) ? run.stopTimes : [];
    const fromId = String((part && part.fromStopId) || (block && block.fromStopId) || '');
    const toId = String((part && part.toStopId) || (block && block.toStopId) || '');
    const requestedFrom = Number.isFinite(Number(part && part.fromIndex)) ? Number(part.fromIndex) : 0;
    const requestedTo = Number.isFinite(Number(part && part.toIndex)) ? Number(part.toIndex) : times.length - 1;
    let slice = [];
    if (times.length >= 2 && requestedFrom >= 0 && requestedTo > requestedFrom && requestedTo < times.length) {
        const candidate = times.slice(requestedFrom, requestedTo + 1);
        const firstOk = !fromId || String(candidate[0] && candidate[0].stopId) === fromId;
        const lastOk = !toId || String(candidate[candidate.length - 1] && candidate[candidate.length - 1].stopId) === toId;
        if (firstOk && lastOk) slice = candidate;
    }
    if (!slice.length && times.length >= 2) {
        let startAt = fromId ? times.findIndex(entry => String(entry && entry.stopId) === fromId) : 0;
        if (startAt < 0) startAt = 0;
        let endAt = -1;
        if (toId) {
            for (let i = times.length - 1; i >= startAt; i--) {
                if (String(times[i] && times[i].stopId) === toId) { endAt = i; break; }
            }
        }
        if (endAt <= startAt) endAt = Math.min(times.length - 1, startAt + Math.max(1, requestedTo - requestedFrom));
        if (endAt > startAt) slice = times.slice(startAt, endAt + 1);
    }
    if (slice.length >= 2) {
        const points = [];
        for (let i = 0; i < slice.length; i++) {
            const entry = slice[i] || {};
            const stopId = String(entry.stopId || '');
            if (i === 0) {
                points.push({ stopId, minute: block.start, kind: 'start' });
            } else if (i === slice.length - 1) {
                points.push({ stopId, minute: block.end, kind: 'end' });
            } else {
                const arrive = num(entry.arriveMinute, num(entry.departMinute));
                const depart = entry.departMinute == null ? arrive : num(entry.departMinute, arrive);
                points.push({ stopId, minute: arrive + shift, kind: 'arrive' });
                if (depart > arrive) points.push({ stopId, minute: depart + shift, kind: 'dwell' });
            }
        }
        return points;
    }
    return [
        { stopId: fromId, minute: block.start, kind: 'start' },
        { stopId: toId, minute: block.end, kind: 'end' }
    ];
}

/**
 * One engine duty -> a time–stop diagram model with the engine's lane and the planner's draft.
 * `options` are buildDutyTimeline()'s options plus:
 *   timeline   an already-built buildDutyTimeline() result (avoids building it twice);
 *   stopName   (stopId) -> display name, read from the workspace by the caller;
 *   titleFor   (kind, block, lane) -> tooltip text ('run' | 'hold', lane: 'engine' | 'draft').
 *
 * Returns { stops, start, end, ticks, lanes: { engine: { runs, holds }, draft: { runs, holds } } }.
 * Both lanes share one time scale and one stop axis, so the draft can be read against the engine.
 */
export function buildTimeStopDiagram(duty, options = {}) {
    const timeline = options.timeline || buildDutyTimeline(duty, options);
    const route = options.route || null;
    const titleFor = typeof options.titleFor === 'function' ? options.titleFor : null;
    const parts = Array.isArray(duty && duty.parts) ? duty.parts.slice() : [];
    const runsById = new Map();
    const runList = options.runs instanceof Map ? [...options.runs.values()] : (Array.isArray(options.runs) ? options.runs : []);
    for (const run of runList) if (run && run.id) runsById.set(String(run.id), run);
    const baseStops = diagramStopOrder(route, options.isWaypoint);
    const fallbackTitle = (kind, block, lane) => {
        const text = block && block.label ? String(block.label) : '';
        const span = block && block.spanText ? String(block.spanText) : '';
        return [lane === 'draft' ? 'draft' : '', text, span].filter(Boolean).join(' · ');
    };
    const runTitle = (block, lane) => (titleFor ? titleFor('run', block, lane) : fallbackTitle('run', block, lane));
    const holdTitle = (block, lane) => (titleFor ? titleFor('hold', block, lane) : fallbackTitle('hold', block, lane));

    const laneOf = (blocks, lane) => {
        const runBlocks = blocks.filter(block => block.kind === 'run');
        const runs = [];
        runBlocks.forEach((block, index) => {
            const part = parts[index] || {};
            const run = runsById.get(String(part.runId || block.runId || ''));
            const partStart = num(part.startMinute, num(block.start));
            const shift = num(block.start) - partStart;
            const points = engineRunPoints(part, run, block, shift);
            runs.push({
                kind: 'run',
                id: String(block.id || ('run:' + index)).replace(/^draft:/, ''),
                runId: block.runId || null,
                shortLabel: String(block.runId || ''),
                colour: block.colour,
                leg: block.leg,
                trimmed: Boolean(block.trimmed),
                garage: Boolean(block.garage),
                start: num(block.start),
                end: num(block.end),
                minutes: num(block.minutes),
                fromStopId: block.fromStopId || '',
                toStopId: block.toStopId || '',
                spanText: block.spanText || '',
                pushedBy: num(block.pushedBy),
                points,
                title: runTitle(block, lane)
            });
        });
        const holds = blocks.filter(block => block.kind !== 'run').map((block, index) => ({
            kind: block.kind,
            id: String(block.id || ('hold:' + index)).replace(/^draft:/, ''),
            stopId: String(block.stopId || ''),
            start: num(block.start),
            end: num(block.end),
            minutes: num(block.minutes),
            requested: block.requested == null ? num(block.minutes) : num(block.requested),
            colour: block.colour,
            label: block.label || '',
            inserted: Boolean(block.inserted),
            fits: block.fits !== false,
            manual: Boolean(block.manual),
            title: holdTitle(block, lane)
        }));
        return { runs, holds };
    };

    const lanes = {
        engine: laneOf(timeline.blocks, 'engine'),
        draft: laneOf(timeline.draft.blocks, 'draft')
    };
    return finishTimeStopDiagram(baseStops, lanes, { stopName: options.stopName, isWaypoint: options.isWaypoint });
}

/**
 * One hand-written (precise mode) duty -> a time–stop diagram model. The manual duty only stores
 * its FROM/TO stops and clock times, so each run is a polyline through the route's stop order
 * between those two calls; a stand is a horizontal hold on the stop where it happens.
 * `options`: stops (route stop ids in order), firstId, lastId, stopName, titleFor(kind, item, i).
 */
export function buildManualTimeStopDiagram(geometry, options = {}) {
    const runs = Array.isArray(geometry && geometry.runs) ? geometry.runs : [];
    const gaps = Array.isArray(geometry && geometry.gaps) ? geometry.gaps : [];
    const isWaypoint = typeof options.isWaypoint === 'function' ? options.isWaypoint : () => false;
    const stops = Array.isArray(options.stops)
        ? options.stops.map(id => String(id)).filter(id => id && !isWaypoint(id))
        : [];
    const firstId = String(options.firstId || stops[0] || '');
    const lastId = String(options.lastId || stops[stops.length - 1] || '');
    const titleFor = typeof options.titleFor === 'function' ? options.titleFor : () => '';
    const colour = options.runColour || LEG_COLOURS.out;
    // The display rows follow the same end-stop-aware order as the engine charts, while the line
    // itself still passes through the route's real stop sequence between FROM and TO.
    const displayStops = Array.isArray(options.displayStops)
        ? options.displayStops.map(id => String(id))
        : (Array.isArray(options.endStopIds) && options.endStopIds.length
            ? diagramStopOrderFromSequence(stops, options.endStopIds)
            : stops.map(id => String(id)));
    // The manual duty stores only FROM, TO and two clock times. Its line still follows the route's
    // stop order between those two calls (an out-and-back run D -> C -> B -> A on [A,B,C,D,C,B,A],
    // or a loop D -> E -> F -> G -> A on [A,B,C,D,E,F,G,A]); intermediate minutes are interpolated
    // along the way, never claimed to be a second timetable.
    const fullOrder = stops.map(id => String(id));
    const stopSequence = (fromId, toId) => {
        const startAt = fullOrder.indexOf(fromId);
        if (startAt < 0) return [fromId, toId];
        let endAt = -1;
        for (let i = fullOrder.length - 1; i > startAt; i--) {
            if (fullOrder[i] === toId) { endAt = i; break; }
        }
        return endAt > startAt ? fullOrder.slice(startAt, endAt + 1) : [fromId, toId];
    };
    const diagramRuns = runs.map((run, index) => {
        const fromId = String(run.from || firstId || '');
        const toId = String(run.to || lastId || '');
        const sequence = stopSequence(fromId, toId);
        const startMinute = num(run.start);
        const endMinute = num(run.end);
        const points = sequence.map((stopId, i) => ({
            stopId,
            minute: i === 0 ? startMinute : (i === sequence.length - 1 ? endMinute : startMinute + (endMinute - startMinute) * (i / (sequence.length - 1))),
            kind: i === 0 ? 'start' : (i === sequence.length - 1 ? 'end' : 'pass')
        }));
        return {
            kind: 'run',
            id: `run:${index}`,
            shortLabel: String(index + 1),
            colour,
            start: startMinute,
            end: endMinute,
            minutes: num(run.minutes),
            fromStopId: fromId,
            toStopId: toId,
            points,
            title: titleFor('run', run, index)
        };
    });
    const holds = [];
    gaps.forEach((gap, index) => {
        const prev = runs[index];
        const next = runs[index + 1];
        if (!prev || !next) return;
        const overlap = gap.level === 'bad' || num(gap.minutes) < 0;
        const stopId = String((overlap ? (next.from || firstId) : (prev.to || next.from || firstId)) || '');
        const start = overlap ? Math.min(num(next.start), num(prev.end)) : num(prev.end);
        const end = overlap ? Math.max(num(next.start), num(prev.end)) : num(next.start);
        if (!stopId || !(end > start)) return;
        const holdColour = overlap ? '#dc3545' : ((TIMELINE_KIND[gap.kind] && TIMELINE_KIND[gap.kind].colour) || TIMELINE_KIND.stand.colour);
        holds.push({
            kind: overlap ? 'overlap' : gap.kind,
            id: `hold:${index}`,
            stopId,
            start,
            end,
            minutes: Math.abs(num(gap.minutes)),
            colour: holdColour,
            label: overlap ? 'overlap ' + Math.round(Math.abs(num(gap.minutes))) + ' min' : Math.round(num(gap.minutes)) + ' min',
            title: titleFor('hold', gap, index)
        });
    });
    return finishTimeStopDiagram(displayStops, { engine: { runs: diagramRuns, holds } }, { stopName: options.stopName, isWaypoint: options.isWaypoint });
}

// Duty colours on the complete schedule graph: a smooth hue wheel with a slow lightness and
// saturation drift, so a busy day gets a different, readable colour for every duty instead of
// cycling through a short list. The pill on every line repeats the duty id, so colour is a
// reading aid, never the only way to tell two duties apart.
export function dutyColour(index, total = 0) {
    const i = Math.max(0, Math.floor(Number(index) || 0));
    const count = Math.max(0, Math.floor(Number(total) || 0));
    const step = count > 1 ? 360 / count : 24;
    const hue = (i * step + 205) % 360;
    const lightness = 34 + (i % 3) * 5;
    const saturation = 58 + (i % 2) * 10;
    return `hsl(${Math.round(hue)}, ${saturation}%, ${lightness}%)`;
}

export const DUTY_COLOURS = Object.freeze(Array.from({ length: 24 }, (_, i) => dutyColour(i, 24)));

/**
 * The complete schedule for one route -> one time–stop diagram with every duty's runs together.
 * `report` is dutyReport()'s output (the same plan the Shifts tab shows); every revenue part of
 * every duty becomes one line, coloured by duty, with `shortLabel` set to the duty id so the chart
 * can put a small pill on the line. Garage movements are not passenger runs and stay out.
 * `options`: route, stopName(id), titleFor(run) -> tooltip.
 *
 * Returns { stops, start, end, ticks, duties, lanes: { schedule: { runs, holds } } }.
 */
export function buildScheduleDiagram(report, options = {}) {
    const route = options.route || null;
    const duties = Array.isArray(report && report.duties) ? report.duties : [];
    const runList = Array.isArray(report && report.runs) ? report.runs : [];
    const runsById = new Map();
    for (const run of runList) if (run && run.id) runsById.set(String(run.id), run);
    const titleFor = typeof options.titleFor === 'function' ? options.titleFor : null;
    const baseStops = diagramStopOrder(route, options.isWaypoint);
    const runs = [];
    const dutyLegend = [];
    duties.forEach((duty, dutyIndex) => {
        const colour = dutyColour(dutyIndex, duties.length);
        const parts = Array.isArray(duty && duty.parts) ? duty.parts : [];
        let runCount = 0;
        let firstStart = Infinity;
        let lastEnd = -Infinity;
        parts.forEach((part, partIndex) => {
            const run = runsById.get(String(part.runId || ''));
            if ((run && run.garage === true) || part.garage === true) return;
            const start = num(part.startMinute);
            const end = num(part.endMinute);
            const block = { start, end, fromStopId: part.fromStopId || '', toStopId: part.toStopId || '' };
            const points = engineRunPoints(part, run, block, 0);
            if (!points.length) return;
            const entry = {
                kind: 'run',
                id: String(part.runId || ('run:' + (partIndex + 1))),
                runId: part.runId || null,
                dutyId: String(duty.id || ('D' + (dutyIndex + 1))),
                dutyIndex,
                shortLabel: String(duty.id || ('D' + (dutyIndex + 1))),
                colour,
                trimmed: Boolean(part.startTrimmed === true || part.endTrimmed === true
                    || part.shortTurn === true || part.partial === true
                    || (run && (run.startTrimmed === true || run.endTrimmed === true
                        || run.shortTurn === true || run.partial === true))),
                garage: false,
                start,
                end,
                minutes: Math.max(0, end - start),
                fromStopId: block.fromStopId,
                toStopId: block.toStopId,
                spanText: clockText(start) + '–' + clockText(end),
                points,
                title: ''
            };
            entry.title = titleFor ? titleFor(entry) : `${entry.dutyId} · ${entry.runId || entry.id} · ${entry.spanText}`;
            runs.push(entry);
            runCount += 1;
            if (start < firstStart) firstStart = start;
            if (end > lastEnd) lastEnd = end;
        });
        if (runCount > 0) {
            dutyLegend.push({ id: String(duty.id || ('D' + (dutyIndex + 1))), colour, runs: runCount, start: firstStart, end: lastEnd });
        }
    });
    const diagram = finishTimeStopDiagram(baseStops, { schedule: { runs, holds: [] } }, { stopName: options.stopName, isWaypoint: options.isWaypoint });
    diagram.duties = dutyLegend;
    return diagram;
}
