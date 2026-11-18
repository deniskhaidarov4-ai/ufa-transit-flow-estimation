// SUPERSEDED by stopDwell.js — kept only as a note, because the reasoning is worth keeping.
//
// v9 stored standing time as `state.layovers[routeId] = { start, end }`: two anonymous numbers for
// "each end" of a route. The owner's question (2026-02-19) showed why that shape was wrong:
//
//   "What about if we had shown specific end-stops of the route (if it has any, circular routes
//   don't!) and could assign the time to them. A route can have a single end-stop as well. Does this
//   logic blend with our end-stop markers?"
//
// It does, and it should have been built that way first. `stopRef.isEndStop` already exists — the
// planner marks end stops with 🛑 and allocation.js splits the route into LEGS at exactly those
// points — so "each end" was a guess at something the data already described. Two numbers per route
// cannot express a circular route with no end stops, a route with one, or a route with three.
//
// So standing time now lives on the route, keyed by the end stop that causes the pause
// (`route.stopDwell`), and this module has no importers. It is left in the tree rather than deleted
// only because removing a file needs an explicit go-ahead; nothing reads it, and the schema step
// v9 -> v10 migrates the old field onto real end stops.

export const SUPERSEDED_BY = 'stopDwell.js';
