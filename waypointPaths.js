// waypointPaths.js — find existing routes that connect two stops through consecutive waypoints.
// Pure helpers: callers pass stopDatabase and operators, so both the map and stop actions share
// the same chain rule without a module cycle.

// All unique waypoint chains that directly connect fromId to toId in any existing route.
export function findWaypointPaths(stopDatabase, operators, fromId, toId) {
    const fromStop = stopDatabase[fromId];
    const toStop = stopDatabase[toId];
    if (!fromStop || fromStop.isWaypoint || !toStop || toStop.isWaypoint) return [];

    const uniquePaths = new Map();
    for (const op of Object.values(operators || {})) {
        for (const route of Object.values((op && op.routes) || {})) {
            const refs = route && route.stopRefs;
            if (!Array.isArray(refs)) continue;
            for (let i = 0; i < refs.length; i++) {
                if (!refs[i] || refs[i].id !== fromId) continue;
                const path = [];
                let j = i + 1;
                while (j < refs.length && stopDatabase[refs[j].id]?.isWaypoint) {
                    path.push(refs[j].id);
                    j++;
                }
                if (j < refs.length && refs[j].id === toId && path.length > 0) {
                    const key = path.join('|');
                    if (!uniquePaths.has(key)) uniquePaths.set(key, path);
                }
            }
        }
    }
    return Array.from(uniquePaths.values());
}

// Insert a stop (with any chosen waypoint chain) right after anchorIdx in routeRefs.
// Returns the old last stop id for boundary defaults and the index of the newly added stop,
// which becomes the next insertion anchor.
export function insertStopRefsAfter(routeRefs, anchorIdx, stopId, chain) {
    const previousLastId = routeRefs.length ? routeRefs[routeRefs.length - 1].id : null;
    const insertAt = anchorIdx + 1;
    const added = [];
    for (const wId of (chain || [])) added.push({ id: wId, isEndStop: false });
    added.push({ id: stopId, isEndStop: false });
    routeRefs.splice(insertAt, 0, ...added);
    return { previousLastId, stopIndex: insertAt + added.length - 1 };
}

// All stop ids reachable from fromId through at least one waypoint on an existing route.
// These are the stops a planner can append with shared waypoint geometry.
export function findWaypointPathTargets(stopDatabase, operators, fromId) {
    const targets = new Set();
    const fromStop = stopDatabase[fromId];
    if (!fromStop || fromStop.isWaypoint) return targets;

    for (const op of Object.values(operators || {})) {
        for (const route of Object.values((op && op.routes) || {})) {
            const refs = route && route.stopRefs;
            if (!Array.isArray(refs)) continue;
            for (let i = 0; i < refs.length; i++) {
                if (!refs[i] || refs[i].id !== fromId) continue;
                let j = i + 1;
                while (j < refs.length && stopDatabase[refs[j].id]?.isWaypoint) j++;
                if (j > i + 1 && j < refs.length) {
                    const target = stopDatabase[refs[j].id];
                    if (target && !target.isWaypoint) targets.add(refs[j].id);
                }
            }
        }
    }
    return targets;
}
