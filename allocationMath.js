// allocationMath.js — pure partitioning helpers for route allocation.
//
// A trip must be counted once. These helpers are the only places that turn
// route costs or stop-pair weights into shares, so Tier 1 can assert the
// partition without booting the app state.

export function logitShares(costs, beta) {
    if (!Array.isArray(costs) || costs.length === 0) return [];
    const b = Number(beta);
    if (!Number.isFinite(b)) return costs.map(() => 1 / costs.length);
    const utils = costs.map(c => -b * Number(c));
    const maxU = Math.max(...utils);
    const exps = utils.map(u => Math.exp(u - maxU));
    const sum = exps.reduce((a, e) => a + e, 0);
    if (!(sum > 0) || !Number.isFinite(sum)) return costs.map(() => 1 / costs.length);
    return exps.map(e => e / sum);
}

export function proportionalShares(weights) {
    if (!Array.isArray(weights) || weights.length === 0) return [];
    const total = weights.reduce((a, w) => a + (Number(w) || 0), 0);
    if (!(total > 0) || !Number.isFinite(total)) return weights.map(() => 1 / weights.length);
    return weights.map(w => (Number(w) || 0) / total);
}
