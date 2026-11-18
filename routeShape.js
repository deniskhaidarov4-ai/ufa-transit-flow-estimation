// routeShape.js — what kind of journey a route actually is, and what that implies.
//
// Owner, 2026-02-19: *"our routes are either closed loops (with 1 or more end-stops) or they are
// one-directional. Where do the return trips render from? Which data?"*
//
// They were right to ask, because the answer was: from no data. The schedule editor offered
// "leave the incoming times blank to mirror outgoing", and the preview and the map then drew a
// second set of vehicles travelling the same road backwards. On a closed loop that vehicle does not
// exist — the same bus simply carries on round. On a one-directional route it does not exist
// either, because there is no return road in our data. Drawing it was a claim about the network
// that nothing in the workspace supported.
//
// So a route now declares its shape, and every consumer reads it:
//
//   loop      the vehicle carries on round the loop; one direction of travel, no return leg.
//             Recognised in the data when the route ends where it started.
//   oneway    the vehicle runs from the first stop to the last and stops. No return leg.
//   return    out and back along the same road, so a return leg exists and can be scheduled.
//             NEVER inferred: it is a claim that the street is travelled both ways, which we
//             cannot know from a list of stops. It has to be chosen.
//
// Inference is deliberately one-way: we will infer a loop from the data (first stop == last stop,
// which the rest of the codebase already treats as a closed loop — see matrix.js), and we will
// default everything else to oneway, because that draws LESS than the truth rather than more.
// Under-drawing a return leg is a missing picture; over-drawing one is an invented bus.

export const ROUTE_SHAPES = ['loop', 'oneway', 'return'];
export const DEFAULT_ROUTE_SHAPE = 'oneway';

export const ROUTE_SHAPE_LABELS = {
    loop: 'Closed loop',
    oneway: 'One direction only',
    return: 'There and back'
};

export const ROUTE_SHAPE_NOTES = {
    loop: 'The vehicle carries on round the loop. There is no return leg, so no return vehicles are drawn.',
    oneway: 'The vehicle runs from the first stop to the last. There is no return leg in this data.',
    return: 'The vehicle comes back along the same road, so a return leg can be scheduled and drawn.'
};

export function normalizeRouteShape(raw) {
    const value = String(raw == null ? '' : raw).trim().toLowerCase();
    return ROUTE_SHAPES.includes(value) ? value : null;
}

// Does the stop list close on itself? This is the same signal the matrix code uses to collapse the
// closure duplicate, so the two cannot disagree about what a loop is.
export function stopListCloses(route) {
    const refs = Array.isArray(route && route.stopRefs) ? route.stopRefs : [];
    const ids = refs.map(r => r && r.id).filter(Boolean);
    if (ids.length < 2) return false;
    return ids[0] === ids[ids.length - 1];
}

// An explicit shape always wins. Otherwise infer a loop from the data and assume one direction —
// the conservative reading, because it draws less rather than more.
export function routeShape(route) {
    const explicit = normalizeRouteShape(route && route.shape);
    if (explicit) return explicit;
    return stopListCloses(route) ? 'loop' : DEFAULT_ROUTE_SHAPE;
}

export function shapeIsInferred(route) {
    return normalizeRouteShape(route && route.shape) === null;
}

// The single question the drawing and the fleet code ask.
export function drawsReturnLeg(route) {
    return routeShape(route) === 'return';
}

// A loop whose stop list does not close is a loop only by assertion: the geometry ends somewhere
// else, so a vehicle wrapping from the end back to the start would teleport. Reported, not fixed
// silently.
export function shapeProblem(route) {
    const shape = routeShape(route);
    if (shape === 'loop' && !stopListCloses(route)) {
        return 'This route is marked as a closed loop but does not end where it starts, so vehicles cannot continue round it.';
    }
    return null;
}

export function describeRouteShape(route) {
    const shape = routeShape(route);
    return {
        shape,
        label: ROUTE_SHAPE_LABELS[shape],
        note: ROUTE_SHAPE_NOTES[shape],
        inferred: shapeIsInferred(route),
        problem: shapeProblem(route)
    };
}
