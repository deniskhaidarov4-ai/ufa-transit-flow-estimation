// Headless UI checks for the Shifts panel and the roster-first validator.
//
//   cd dev/ui && npx playwright test
//
// The page is the REAL app served by dev/serve.mjs. Each test installs a small workspace in
// `window.state`, opens the real modal with `window.openDutyEditor()`, and asserts the DOM.

import { test, expect } from '@playwright/test';

const STOPS = {
  a: { lat: 54.70, lon: 55.90, name: 'Terminus A' },
  b: { lat: 54.74, lon: 55.97, name: 'Terminus B' },
  c: { lat: 54.78, lon: 56.02, name: 'Terminus C' }
};

// A-B-C-B-A: one complete out-and-back, so a bus can work a whole day.
function routeWith(service) {
  return {
    stopRefs: [
      { id: 'a', isEndStop: true },
      { id: 'b' },
      { id: 'c', isEndStop: true },
      { id: 'b' },
      { id: 'a', isEndStop: true }
    ],
    stopDwell: { a: 5, c: 5 },
    speedKmH: 18,
    startBoundaries: ['a'],
    endBoundaries: ['a'],
    service: { base: service, byDayType: {} },
    fareCollection: 'exit'
  };
}

async function boot(page, service, options = {}) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.state && window.openDutyEditor), null, { timeout: 30000 });
  return page.evaluate(({ stops, service, options }) => {
    const state = window.state;
    state.stopDatabase = stops;
    state.segmentTimes = {};
    for (const [from, to] of [['a', 'b'], ['b', 'c'], ['c', 'b'], ['b', 'a']]) {
      state.segmentTimes[from + '||' + to] = options.linkMinutes || 12;
    }
    state.dutyRules = options.dutyRules || null;
    state.activeOperatorName = 'Op';
    state.activeRouteName = 'R';
    state.activeDayTypeId = 'default';
    state.period = 'daily';
    state.operators = { Op: { routes: { R: {
      stopRefs: [
        { id: 'a', isEndStop: true },
        { id: 'b' },
        { id: 'c', isEndStop: true },
        { id: 'b' },
        { id: 'a', isEndStop: true }
      ],
      stopDwell: options.dwell || { a: 5, c: 5 },
      speedKmH: 18,
      startBoundaries: ['a'],
      endBoundaries: ['a'],
      service: { base: service, byDayType: {} },
      fareCollection: 'exit'
    } } } };
    document.querySelectorAll('.editor-overlay, .modal-overlay').forEach(node => node.remove());
    window.__dutyEditor = window.openDutyEditor();
    return Boolean(window.__dutyEditor);
  }, { stops: STOPS, service, options });
}

const BASIC = (overrides = {}) => ({
  mode: 'basic',
  fleetSize: 1,
  span: [420, 900],
  spanEndOpen: false,
  peakBands: [],
  vehicleId: null,
  ...overrides
});

test('peak bands are drawn behind the timeline lanes', async ({ page }) => {
  await boot(page, BASIC({ peakBands: [{ from: 420, to: 480, headwayMin: 10 }] }));
  await page.locator('#dutyPlanHost tr[data-duty-id]').first().click();
  await expect(page.locator('.tl-peak').first()).toBeVisible();
  const count = await page.locator('.tl-peak').count();
  // One shaded band in each of the two lanes.
  expect(count).toBe(2);
});

test('rests outside the peak carry the off-peak class', async ({ page }) => {
  await boot(page, BASIC({ peakBands: [{ from: 420, to: 480, headwayMin: 10 }] }));
  await page.locator('#dutyPlanHost tr[data-duty-id]').first().click();
  await expect(page.locator('.off-peak-rest').first()).toBeVisible();
  const outline = await page.locator('.off-peak-rest').first().evaluate(node => getComputedStyle(node).boxShadow);
  expect(outline).toContain('rgb(32, 201, 151)');
});

test('the verdict panel is green for a legal day and shows the score', async ({ page }) => {
  await boot(page, BASIC());
  const panel = page.locator('.shift-validation');
  await expect(panel).toHaveClass(/shift-validation-ok/);
  await expect(panel).toContainText('Break score');
});

test('an over-long duty turns the verdict panel red', async ({ page }) => {
  // A hand-written timetable with one departure on a route that takes 13 h. The planner builds the
  // run; the validator must refuse it as SHIFT_TOO_LONG.
  const service = {
    mode: 'timetable',
    span: [420, 1260],
    departures: [420],
    departuresReturn: [],
    vehicleId: null
  };
  await boot(page, service, { linkMinutes: 195 });
  const panel = page.locator('.shift-validation');
  await expect(panel).toHaveClass(/shift-validation-error/);
  await expect(panel).toContainText('SHIFT_TOO_LONG');
});

test('a break inside the peak turns the verdict panel yellow', async ({ page }) => {
  // Two buses leave real stands between runs, and the peaks cover the whole day, so every break
  // sits in a peak. That is legal but scores badly, which is exactly the yellow case.
  // A 40-min stand at the far terminus is where the planner puts the meal; the peaks cover the
  // whole day, so the meal sits in a peak. The day is legal, so this is the yellow case.
  await boot(page, BASIC({ span: [420, 900], peakBands: [{ from: 420, to: 900, headwayMin: 10 }] }),
    { dwell: { a: 5, c: 40 } });
  const panel = page.locator('.shift-validation');
  await expect(panel).toHaveClass(/shift-validation-warning/);
  await expect(panel).toContainText('BREAKS_IN_PEAK_PERIOD');
});

// A 2-hour stand at the far terminus gives the authoring controls room: a 60-min split and the
// planner's meal both fit inside it, so the 12-hour day stays 12 hours.
const SPLIT_FIXTURE = { dutyRules: { allow12hUrban: true, maxShiftMin: 720 }, dwell: { a: 5, c: 120 } };

test('a legal 12 h split shift is authored, shown green and saved', async ({ page }) => {
  await boot(page, BASIC({ span: [420, 1140] }), SPLIT_FIXTURE);
  await page.locator('#dutyPlanHost tr[data-duty-id]').first().click();

  const splitButton = page.locator('button[data-tl="split"]');
  await expect(splitButton).toBeVisible();
  await splitButton.click();

  // The split break is its own kind, in its own colour, in the timeline.
  const splitBlock = page.locator('.tl-split').first();
  await expect(splitBlock).toBeVisible();
  const colour = await splitBlock.evaluate(node => getComputedStyle(node).backgroundColor);
  expect(colour).toBe('rgb(13, 202, 240)');

  // A legal 12 h day with a 60-min split break: the panel stays green.
  await expect(page.locator('.shift-validation')).toHaveClass(/shift-validation-ok/);

  // Save through the panel's own commit, then read the persisted entry.
  const saved = await page.evaluate(() => {
    window.__dutyEditor.commit();
    const rules = window.state.dutyRules || {};
    const key = Object.keys(rules.manualStands || {})[0];
    return { key, list: (rules.manualStands || {})[key] || [] };
  });
  const split = saved.list.find(entry => entry.kind === 'split');
  expect(split, JSON.stringify(saved)).toBeTruthy();
  expect(split.minutes).toBe(60);
});

test('a split break that starts too late is a SPLIT_SHIFT_BREAK_TOO_LATE error', async ({ page }) => {
  await boot(page, BASIC({ span: [420, 1140] }), SPLIT_FIXTURE);
  await page.locator('#dutyPlanHost tr[data-duty-id]').first().click();
  await page.locator('button[data-tl="split"]').first().click();

  // Move the break to 13:00, more than 5 h after the 07:00 start.
  const move = page.locator('input[data-tl="move"]').first();
  // The panel repaints on `input`, so the node is replaced after the fill; do not blur it.
  await move.fill('13:00');

  const panel = page.locator('.shift-validation');
  await expect(panel).toHaveClass(/shift-validation-error/);
  await expect(panel).toContainText('SPLIT_SHIFT_BREAK_TOO_LATE');
  // The banner counts DUTIES, not findings: one duty with several errors is one duty.
  await expect(panel).toContainText('1 duty breaks the shift rules');
  // The RULES cell must name every code the banner lists, not just the first one.
  const cell = await page.locator('#dutyPlanHost tr[data-duty-id]').first().locator('td').last().innerText();
  const bannerCodes = new Set((await panel.innerText()).match(/\b[A-Z][A-Z_]{5,}\b/g) || []);
  for (const code of bannerCodes) expect(cell, code).toContain(code);
});

test('the legacy harness runs with zero failures', async ({ page }) => {
  await page.goto('/devtests.html');
  await page.waitForFunction(() => window.__RESULT, null, { timeout: 120000 });
  const result = await page.evaluate(() => window.__RESULT);
  expect(result.mode, JSON.stringify(result)).not.toBe('boot-error');
  expect(result.mode, JSON.stringify(result)).not.toBe('error');
  expect(result.fail, JSON.stringify(result)).toBe(0);
  expect(result.pass).toBeGreaterThan(0);
});
