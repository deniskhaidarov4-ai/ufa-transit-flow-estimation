// schemesTab.js — the Schemes tab UI: Thermometer / Geographic / Topological
// (45°/90°) SVG schemes with route and stop-focused selection, an optional OSM tile
// background (stitched client-side, never a Leaflet screenshot), fonts,
// manual stop marks, pan/zoom preview and .svg/.png download.
// 
// Session-only by design (see the plan, 2026-12-12): nothing here writes to
// `state`, so no schema bump and no saveState dirtying. The pure builders live
// in routeSchematic.js; this module is the impure adapter (state routes,
// profiles, places, tile fetching, canvas).
import { state } from './state.js';
import { normalizeDeterrence } from './demandmodel.js';
import { getInteractionMode, onInteractionModeChange } from './interactionMode.js';
import './busy.js';
import { map, drawAllRoutes } from './map.js';
import { recalculateModel, solveBeta0 } from './math.js';
import { initTabs, refreshRolesTab, refreshHistoryTab } from './tabs.js';
import { workspaceHref } from './workspaceUrl.js';
import { renderRolesUsers } from './rolesUsers.js';
import {
    buildThermometer, buildGeographic, buildMetro, legsForStop, osmTilePlan,
} from './routeSchematic.new.js';