// modeDutyRules.js — which duty-rule block applies to a route's mode.
//
// v35: trolleybuses have their own duty rules, separate from buses. The workspace keeps
// `state.dutyRules` as the BUS table (schema 17-34 shape, so every existing reader and saved
// workspace stays valid) and `state.dutyRulesByMode[mode]` for every other mode. A non-bus mode
// reads ONLY its own block; it never falls back to the bus values. A mode with no saved block
// runs on the statutory defaults until a planner saves rules for that mode.
import { normalizeMode } from './transitModes.js';

// Non-bus modes that may carry their own rules block. Bus stays in `dutyRules`.
export const MODE_DUTY_RULE_MODES = ['trolleybus', 'tram', 'railroad', 'subway', 'ferry'];

export function dutyRulesForMode(rawBusRules, rawByMode, mode) {
    const wanted = normalizeMode(mode);
    if (wanted === 'bus') {
        return rawBusRules && typeof rawBusRules === 'object' && !Array.isArray(rawBusRules) ? rawBusRules : null;
    }
    const by = rawByMode && typeof rawByMode === 'object' && !Array.isArray(rawByMode) ? rawByMode : {};
    const own = by[wanted];
    return own && typeof own === 'object' && !Array.isArray(own) ? own : null;
}
