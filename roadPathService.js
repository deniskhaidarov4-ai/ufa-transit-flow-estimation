// roadPathService.js — shared, DOM-free road-path fetch queue.
//
// All road geometry goes through one service instance in network.js. A key is
// fetched at most once at a time, requests are spaced for OSRM's rate limit,
// transient failures retry with backoff, and a newer stop position discards the
// stale answer. The delayed retry attempt count is kept separately from the
// timer entry, so it survives the timer firing and the backoff grows on each
// failed delayed cycle. It resets only on success or a fresh manual refresh.

export const DEFAULT_ROAD_PATH_TIMING = Object.freeze({
    spacingMs: 1100,
    retryDelaysMs: Object.freeze([600, 1600]),
    laterRetryDelaysMs: Object.freeze([5000, 15000, 60000])
});

export function isUsableRoadPath(path) {
    return Array.isArray(path) && path.length >= 2 && path.every(point =>
        Array.isArray(point) && point.length >= 2 &&
        Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])));
}

export function pinRoadPathEndpoints(path, endpoints) {
    if (!isUsableRoadPath(path)) return null;
    const copy = path.map(point => [point[0], point[1]]);
    copy[0] = [endpoints.from.lat, endpoints.from.lon];
    copy[copy.length - 1] = [endpoints.to.lat, endpoints.to.lon];
    return copy;
}

function sameRoadPoint(a, b) {
    return Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;
}

function timingArray(value, fallback) {
    if (!Array.isArray(value) || value.length === 0) return [...fallback];
    return value.map(v => Math.max(0, Number(v) || 0));
}

export function createRoadPathService(deps = {}, timing = {}) {
    const getEndpoints = deps.getEndpoints || (() => null);
    const hasOverride = deps.hasOverride || (() => false);
    const hasCachedPath = deps.hasCachedPath || (() => false);
    const fetchPath = deps.fetchPath;
    if (typeof fetchPath !== 'function') throw new TypeError('createRoadPathService needs fetchPath');
    const storePath = deps.storePath || (() => {});
    const onChanged = deps.onChanged || (() => {});
    const onRetryScheduled = deps.onRetryScheduled || (() => {});
    const onBusyChange = deps.onBusyChange || (() => {});
    const onFailure = deps.onFailure || (() => {});

    const spacingMs = Number.isFinite(Number(timing.spacingMs))
        ? Math.max(0, Number(timing.spacingMs))
        : DEFAULT_ROAD_PATH_TIMING.spacingMs;
    const retryDelaysMs = timingArray(timing.retryDelaysMs, DEFAULT_ROAD_PATH_TIMING.retryDelaysMs);
    const laterRetryDelaysMs = timingArray(timing.laterRetryDelaysMs, DEFAULT_ROAD_PATH_TIMING.laterRetryDelaysMs);

    const queue = new Map();
    const failedTimers = new Map();     // key -> { timer }
    const laterRetryCounts = new Map(); // key -> number of delayed retries already scheduled
    let workerRunning = false;
    let lastFetchAt = 0;
    let activeKey = null;
    let activeController = null;

    function settleItem(item, value) {
        const waiters = item.waiters || [];
        item.waiters = [];
        for (const resolve of waiters) resolve(value);
    }

    function makeItem(key, force) {
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        return { key, force: !!force, attempts: 0, notBefore: 0, waiters: [resolve], promise };
    }

    function clearFailedTimer(key) {
        const entry = failedTimers.get(key);
        if (!entry) return;
        if (entry.timer) clearTimeout(entry.timer);
        failedTimers.delete(key);
    }

    function clearBackoff(key) {
        clearFailedTimer(key);
        laterRetryCounts.delete(key);
    }

    function pathStillWanted(key, item) {
        if (hasOverride(key)) return false;
        if (!item.force && hasCachedPath(key)) return false;
        return true;
    }

    function scheduleLaterRetry(key) {
        const prev = failedTimers.get(key);
        if (prev?.timer) clearTimeout(prev.timer);
        const tries = laterRetryCounts.get(key) || 0;
        const delay = laterRetryDelaysMs[Math.min(tries, laterRetryDelaysMs.length - 1)];
        // Keep the attempt count separate from the timer entry. The timer is
        // removed before its retry starts, but the count must survive so the
        // next failed cycle uses the next, longer delay.
        laterRetryCounts.set(key, tries + 1);
        const timer = setTimeout(() => {
            const entry = failedTimers.get(key);
            if (!entry || entry.timer !== timer) return;
            failedTimers.delete(key);
            if (hasOverride(key) || !getEndpoints(key)) {
                laterRetryCounts.delete(key);
                return;
            }
            request(key, { force: true });
        }, delay);
        failedTimers.set(key, { timer });
        onRetryScheduled(key, delay, tries + 1);
    }

    function request(key, options = {}) {
        const force = !!options.force;
        if (!getEndpoints(key)) return Promise.resolve(false);
        clearFailedTimer(key);
        if (options.resetBackoff) laterRetryCounts.delete(key);
        if (!force && hasCachedPath(key)) {
            laterRetryCounts.delete(key);
            return Promise.resolve(true);
        }
        const existing = queue.get(key);
        if (existing && !force) return existing.promise;
        if (existing) {
            settleItem(existing, false);
            if (activeKey === key && activeController) activeController.abort();
        }
        const item = makeItem(key, force);
        queue.set(key, item);
        kickWorker();
        return item.promise;
    }

    function kickWorker() {
        if (workerRunning || queue.size === 0) return;
        void runWorker();
    }

    async function runWorker() {
        if (workerRunning) return;
        workerRunning = true;
        onBusyChange(true);
        try {
            while (queue.size > 0) {
                const now = Date.now();
                let nextItem = null;
                let nextReadyAt = Infinity;
                for (const [key, item] of queue) {
                    if (!pathStillWanted(key, item)) {
                        queue.delete(key);
                        laterRetryCounts.delete(key);
                        settleItem(item, true);
                        continue;
                    }
                    if (item.notBefore > now) {
                        if (item.notBefore < nextReadyAt) nextReadyAt = item.notBefore;
                        continue;
                    }
                    if (!nextItem) nextItem = item;
                }
                if (!nextItem) {
                    if (queue.size === 0) break;
                    await new Promise(resolve => setTimeout(resolve, Math.max(1, nextReadyAt - Date.now())));
                    continue;
                }
                const waitForSpacing = spacingMs - (Date.now() - lastFetchAt);
                if (lastFetchAt > 0 && waitForSpacing > 0) {
                    await new Promise(resolve => setTimeout(resolve, waitForSpacing));
                    continue;
                }
                if (queue.get(nextItem.key) !== nextItem) continue;
                if (!pathStillWanted(nextItem.key, nextItem)) continue;
                const endpoints = getEndpoints(nextItem.key);
                if (!endpoints) {
                    queue.delete(nextItem.key);
                    settleItem(nextItem, false);
                    continue;
                }
                const controller = typeof AbortController === 'function' ? new AbortController() : null;
                activeKey = nextItem.key;
                activeController = controller;
                lastFetchAt = Date.now();
                let path = null;
                try {
                    path = await fetchPath(endpoints.from, endpoints.to, controller ? controller.signal : null);
                } catch (error) {
                    path = null;
                }
                if (activeController === controller) {
                    activeKey = null;
                    activeController = null;
                }
                // A newer move/request replaced this item: discard the stale answer.
                if (queue.get(nextItem.key) !== nextItem) continue;
                const latest = getEndpoints(nextItem.key);
                if (!latest || !sameRoadPoint(endpoints.from, latest.from) || !sameRoadPoint(endpoints.to, latest.to)) {
                    nextItem.notBefore = 0;
                    nextItem.attempts = 0;
                    continue;
                }
                if (isUsableRoadPath(path)) {
                    storePath(nextItem.key, path);
                    clearBackoff(nextItem.key);
                    queue.delete(nextItem.key);
                    settleItem(nextItem, true);
                    onChanged(nextItem.key);
                } else {
                    nextItem.attempts += 1;
                    if (nextItem.attempts > retryDelaysMs.length) {
                        queue.delete(nextItem.key);
                        settleItem(nextItem, false);
                        // Keep any pinned path only in the non-persisted fallback cache and
                        // try again later; it must never become a saved normal cache entry.
                        scheduleLaterRetry(nextItem.key);
                        onFailure(nextItem.key, nextItem.attempts);
                    } else {
                        nextItem.notBefore = Date.now() + retryDelaysMs[nextItem.attempts - 1];
                    }
                }
            }
        } catch (error) {
            console.error('Road path worker failed:', error);
            for (const item of queue.values()) settleItem(item, false);
            queue.clear();
        } finally {
            workerRunning = false;
            activeKey = null;
            activeController = null;
            onBusyChange(false);
        }
    }

    function retryFailedNow() {
        const keys = [...failedTimers.keys()];
        if (keys.length === 0) return;
        for (const key of keys) {
            clearFailedTimer(key);
            if (hasOverride(key) || !getEndpoints(key)) {
                laterRetryCounts.delete(key);
                continue;
            }
            request(key, { force: true });
        }
    }

    return { request, retryFailedNow };
}
