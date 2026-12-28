// asyncPlan.js — shared runner for generator plans.
//
// A plan yields a task function, or a bare value to pause for a slice. The synchronous runner
// finishes the plan in one task; the async runner yields to the browser before each step and
// awaits a task that returns a promise. Both callers advance the same generator, so their output
// cannot drift apart.

export function yieldToMainThread() {
    return new Promise((resolve) => {
        if (typeof globalThis.scheduler?.yield === 'function') {
            globalThis.scheduler.yield().then(resolve, () => setTimeout(resolve, 0));
        } else {
            setTimeout(resolve, 0);
        }
    });
}

export function runPlanSync(plan) {
    let step = plan.next();
    while (!step.done) {
        const task = step.value;
        step = plan.next(typeof task === 'function' ? task() : task);
    }
    return step.value;
}

export async function runPlanAsync(plan) {
    let step = plan.next();
    while (!step.done) {
        await yieldToMainThread();
        const task = step.value;
        const produced = typeof task === 'function' ? task() : task;
        const value = produced && typeof produced.then === 'function' ? await produced : produced;
        step = plan.next(value);
    }
    return step.value;
}
