# Ufa Transit Flow Estimation — session memory

## Working rules (permanent — read before touching anything)

**Architecture and testing.** Browser-only static web app: no build step, no bundler, no
`package.json`. Handle all file reading, editing and testing yourself — including
`node dev/linkcheck.mjs` — and never ask the user to edit a code file by hand. When the Playwright
MCP browser tool is available, after any UI or model change start `node dev/serve.mjs` and check
`devtests.html` (plus `devtests-departures.html` / `devtests-animation-panel.html` if relevant) via
`window.__RESULT` and console errors, then stop the server before reporting done.

**Deployment pipeline (GitHub → Hugging Face).** `origin` is the GitHub repository. A push to
**`dev`** auto-deploys to the dev Hugging Face Space through `.github/workflows/sync-hf.yml`; a push
to **`main`** auto-deploys to production the same way (Space card `README.prod.md`). Never push
directly to a Hugging Face remote — always work through GitHub; the `dev` remote pointing straight at
`git@hf.co:spaces/...` is legacy, do not use it.

**Strict rules.**

- Never delete the `dev` branch, `.github/workflows/sync-hf.yml` or `README.prod.md`.
- Do normal development, commits and pushes on `dev` only.
- Touch `main` only when the user explicitly says "push to prod" (or "promote to prod"): merge `dev`
  into `main` on GitHub (or open a dev → main PR and merge it) so GitHub Actions deploys to
  production, then switch back to `dev`.

Read this first. It exists so a new thread starts already knowing the project.

**This file is current state and invariants only.** The decision log, the wave-by-wave history and
the session records were moved to **`AGENTS_HISTORY.md`** (2026-12-02), with their section numbers
intact (`§8` decision log, `§8b`, `§8c`, `§8e`, `§8f`, the pit stops), so older references still
resolve. Where history and this file disagree, this file wins.

## Current state (2026-12-24)

| Where | Commit | Schema |
|---|---|---|
| Production Space | from GitHub `main` `7418681` | 40 |
| dev Space (auto-deployed from GitHub `dev`) | the latest `dev` push — the Action redeploys it | 41 |
| GitHub `dev` / local `dev` | the latest `dev` push (Phase 3 refinement: small fixes, track editor map handles, scheme store v41, add/remove route, layout anchor, missing stops shelf, browser checks — NOT promoted) | 41 |
| GitHub `main` / local `main` | `7418681` | 40 — production deployment |

`SCHEMA_VERSION` lives in `state.js`. The last release tag is **`v2.4.2`** at `82eb4a1`; production
has run untagged builds since `d6ae36d`, so tagging is an owner decision that has not been taken.

**Gates on this tree.** Last recorded runs, 2026-12-24 (all re-run on this tree):

- `devtests.html` could not complete in this clone: **183 passed, 2 failed, harness stopped** at the
  first grid baseline read. `ufa_osm_baseline.json` and `ufa_population.json` are Git LFS pointer
  stubs here, not data. The last complete run on real data was 2026-12-13: **240/0**. This is still
  the authority for model behaviour, and it pins the golden accessor digests (including an overnight
  05:00-01:00 service day). Run it in a real browser before believing any count.
- `devtests-departures.html` **35/35**, `devtests-animation-panel.html` **12/12**, `devtests-routes.html` **6/6**.
- `dev/schemes-ui-check.html` **30/30** — scheme selector, saved edits, route colour, Sheet selects,
  add/remove route, layout anchor, missing stops shelf, drag + Undo/Redo, transfer links, export/import,
  and H-like/ring multi-row capsule outlines after rotation.
- `node dev/verify.mjs` **129/129 parsed · 118 linked · 11 browser-only · 0 broken** (this runs
  `dev/linkcheck.mjs` with the CDN stub and the VM modules flag; plain `node dev/linkcheck.mjs` cannot
  load the CDN imports or run its parse pass).
- `node --import ./dev/register.mjs dev/checks.mjs` **21/21** model invariants.
- `node --import ./dev/register.mjs dev/checks/modes.mjs` **11/11** route modes, route mode pill and schema v31–v33.
- `node --import ./dev/register.mjs dev/checks/track.mjs` **42/42** track editor.
- `node --import ./dev/register.mjs dev/checks/schemes.mjs` **95/95** scheme library, v41, offset shares,
  auto-place, anchor build/remove/add/place and missing-stop placement, connected capsule body
  and circular multi-row outline.
- `node --import ./dev/register.mjs dev/checks/metro.mjs` **41/41** Metro layout renderer and builder, including the connected multi-row capsule outline.
- `node --import ./dev/register.mjs dev/checks/animation.mjs` **9/9**, `dev/checks/animationPanel.mjs` **17/17**.
- `node --import ./dev/register.mjs dev/checks/i18n.mjs` **10/10** translation keys and phrases.
- `node --import ./dev/register.mjs dev/checks/validation.mjs` **14/14** payload validation.
- `node --import ./dev/register.mjs dev/checks/history.mjs` **5/5** — the Wave 13 history byte
  budget: retained envelopes share 200k chars, oldest loses its copy first, budget + shard
  threshold stays under `FIRESTORE_SAFE_BYTES`.
- `node --import ./dev/register.mjs dev/checks/observations.mjs` **10/10** — observed-loads rules
  and the v15→29 migration byte-identity (v23 boundary materialisation excepted).
- `node --import ./dev/register.mjs dev/checks/duties.mjs` **89/89** — the shift planner, including
  a typed day's own fleet (3 buses worked as 4+4+4, a fleet too small names the departures it
  cannot drive, a blank fleet stays derived), including
  the meal plan on the real 23-bus Route 39 day (no two crews eating at one stop inside one
  interval, the widest gap under the 89/104-min holes the midpoint rule left, no stop losing a
  departure, every duty legal and every block leaving from S), the staggered waves (a 3-bus 14-hour
  day; an 18-hour day at 40 and 50 buses, all worked, none
  spanning the day, every duty legal, no handover hole and the overlap tighter than the widest wave's
  own interval), the headway picture (median interval, the widest gap with its leg and window,
  every hole over 1.5× the interval, a branch read on its own leg, a garage run excluded from the
  departures), an overnight day
  whose post-midnight departures chain into legal duties and whose span survives a reload, including
  two checks against the whole baseline workspace, the default ONE bus naming the departures it
  cannot drive, the mid-run meal cut, the shift cut that takes the
  window leaving the least daytime service unserved (not the one nearest noon), the
  span-versus-shift-clock distinction (a 3-hour gap rest keeps a long span legal), the biggest
  daytime headway and the meal proposal, one rest between parts (a 200-min pause is two duties on
  either seat, a second long gap splits a duty), the refusal to leave a hole over 180 min as a gap
  rest, the panel path that asks for the cut, and the deal itself (2026-12-09): a soft delay of at
  most 15 min rescues a trip on a cloned trip without mutating the timetable, a trip no bus can
  legally reach is named `unserved` undelayed instead of overlapped onto a busy bus, a meal
  overlapped by more than 15 min of peak is not booked in the deal, and a 17-hour day at 23 buses
  deals every departure inside its wave window with its meals off the peak, and the panel path
  (`shiftCuts: true`) plans the same Route 39 day as the plain report.
- `node --import ./dev/register.mjs dev/checks/feasibility.mjs` **11/11** — the planner's one verdict:
  binding constraint and ranked escapes across fleet, service end and rules, the uncovered
  departures at scale, and the escapes re-planned so a dead one cannot be recommended.
- `node --import ./dev/register.mjs dev/checks/manualDuties.mjs` **22/22** — the precise duty model:
  time parsing, the union a duty set makes, mid-route slot conversion, and the copy of a generated
  day's duties (garage runs out, same minute from different stops kept, an exact repeat counted).
- `node --import ./dev/register.mjs dev/checks/timeline.mjs` **17/17** — the shift planner's bar:
  a run as wide as its travel time, legs green/blue, **only a cut run yellow**, stand kinds
  red/orange/amber, the engine's gap rest in its own colour and with a label, a lunch painted at most
  two hours with the rest of the stand amber, the `HH:MM–HH:MM` on both runs and stands, an editable
  stand length and kind, a stand too short for the rules keeping its own label instead of borrowing
  the meal's, the service-span clamp, and the two lanes (the draft takes the stored length and moves
  the runs after it; an inserted stand never enters the engine's lane).

**What production does NOT carry.** Production is one promotion behind. Dev-only, until the owner
names production: the Wave 13 history audit/restore log, the Wave 14 correspondence scatter, and
the Charts rebuild (seven per-request route charts with per-window solves, observed loads entered
from Calibration). Everything older — constrained reassignment (2.4.5), the scenario store
(2.5.1), schema 26, the shift planner's timeline, Basic/Precise, the exact-fleet path, the
derived end and the no-relief-handover rule — IS in production at `124bf57`. A brief that
depends on Wave 13/14 or the Charts rebuild has to run on dev.

**The shift planner, in one paragraph.** `dutyReport()` builds runs, assigns blocks at the exact
fleet, normalises boundaries, places meals, splits for service end and relief, renumbers densely and
builds duties. By default it **reports** what the statutory limits cannot cover; it never invents a relief point
or a shorter day. One repair is opt-in: `dutyReport(route, service, rules, { shiftCuts: true })`
(the duty panel, the route-capacity pane and the route-service pane ask for it) takes whole
out-and-back trips out of the middle of a day whose SHIFT clock is over the limit and leaves the
resulting gap as a stand at a rest stop, which the meal pass then fills. Which hole it takes is
chosen by cost, not geometry: `headwayAfterRemoval()` prices each eligible window by the widest
10:00–16:00 headway the day is **left** with at any one stop, between the departures that stay and
across every bus on the route (a stop another bus still calls at costs nothing), and the cheapest
wins. It is the resulting figure, not the extra gap the one hole opens: pricing the hole let a cut
that swallowed a stop's existing wide gap look cheap while the printed `daytimeHeadway` got worse
(110 → 150 min on the pinned 13-hour day). Equal prices go to the window that leaves the smaller
gap over the whole day — the printed figure drops departures outside 10:00–16:00, so without that
second key a hole at 09:30 or 10:00 would be free and the choice would drift to the window's edge
or the peak — and then to the nearest noon, as before. `dev/checks/duties.mjs` pins both halves:
the cut lands inside a second bus's cover (never at the geometric middle) and leaves the widest
daytime headway no worse than the uncut day's, and the 13-hour fixed-fleet day now reports 110 both
before and after the cut. It is a deliberate cut to
daytime service, not a violation: `report.shiftCuts`, `shiftCutMin`, `shiftCutStops`,
`shiftCutFrom`/`shiftCutTo` count it and `verdict.notes` says so. `dev/checks/duties.mjs` pins that
case at scale. "Accepted" means the owner took the engine, not that every route is legal.

**A generated day's duties can be taken over** (owner, 2026-12-11). A Basic (or headway/fleet)
timetable has duties as a RESULT. The Shifts panel shows a card with one action, "Edit these duties as
a precise timetable": it copies the plan's duties into the draft's manual duty list
(`manualDuties.js` `dutiesFromPlan()`), skips the garage runs (they carry no passenger), and keeps
every run's clock — a mid-route start becomes the slot at the route's first stop through the same
`departureSlotOf()` conversion the departure table uses. Nothing is written until Save, and Save then
stores a PRECISE timetable (`mode: 'timetable'`, `dutiesMode: true`) in the spec the day is running —
a day-type override when there is one, the base otherwise — dropping Basic's peak bands, bands and
open end. The plan below the list is built from the draft's duties once the copy is made, so the
panel never shows the old generated day under the new duty list, and the Save button says it now
writes the duties. **A departure is a RUN, not a minute** (owner, 2026-12-11): `recordsFromDuties()`
keys its dedupe on the minute AND the FROM and TO stops, so two buses that leave at the same minute
from different stops stay two departures. Keying on the minute alone dropped one of them, and a
copied generated day silently lost a service that way. Only an exact repeat of one run is one
departure, and the copy counts those and says so. `devtests.html` pins the whole path, including the
same-minute pair.

**A precise day may name its own fleet** (owner, 2026-12-11). Precise mode has a **Vehicles** box.
Blank means DERIVED: the typed departures are chained and the plan works out how many buses they
need (`exactFleetSize: null`, the plain chaining path, unchanged). Set a number and the departure
list is DEALT across exactly that many buses by `dealTimetableToFleet()` (in `assignBlocks`, entered
from the report's `serviceMode: 'timetable'`): whole trips only, the bus standing at the stop with
the fewest runs so far takes the trip, so a fleet larger than the day needs is spread over all of it.
This deal never re-times a run, never books a meal and never staggers — it only decides which bus
drives what. A departure no bus can reach in time is named in `unservedTrips` and reported, exactly
as a generated day names an uncovered departure; it is never put on a bus that is already out. The
copy that takes over a generated day DROPS the old fleet, so the precise day is derived from its own
runs and is not re-dealt onto spare buses behind the planner's back.

**Pasting times in Precise mode ADDS them** (owner, 2026-12-11). The box holds the whole departure
list, so a paste used to replace the day with the clipboard. A paste now joins the departures
already there (same minute skipped, per-run From/To spans of the old runs kept). The box is still the
list: clearing it and saving takes times out, and the departures table deletes one run at a time.

**A generated service is planned around a FLEET** (owner, 2026-12-04). `buildRuns()` sets
`exactFleetSize` from the stored `fleetSize`, or to the default **ONE bus** when the route never had a
number — which is every route saved before Basic existed (`mode: 'headway'`, 07:00–23:00, no fleet).
`dealTripsToFleet()` hands each whole trip to a bus that is free at its departure AND standing at the
stop it leaves from; a trip no bus can take is returned as **unserved**, never overlapped onto a busy
bus and never given a spare vehicle. `report.unservedDepartures` lists the minutes, `basicWarnings`
says how many, when, and how many vehicles would drive the whole day, and the feasibility verdict
binds on `fleet/fleetSize` — "46 departures of the timetable have no bus at the default one-vehicle
fleet … 15 vehicles would serve the whole day". On the baseline workspace routes 9 and 10 (fleets of
2 and 1) plan every trip and bind on the driver rules, and the six routes with no fleet number report
their uncovered departures (route 74: 46 uncovered, 15 buses). A fixed fleet also means
`splitBlocksForRelief()` may not invent a spare bus. A fleet larger than the day's minimum is still
worked, not parked: `dealTripsToFleet()` gives the spare buses to the late-anchored windows and spreads
each window's trips over all of its buses, so 13 assigned buses plan 13 blocks (owner, 2026-12-06).

**A generated fleet day is planned as STAGGERED WAVES on ONE shared departure grid** (owner,
2026-12-06). A service day longer than one driver's day can no longer be "N buses at cycle / N all
day": that is one illegal day per bus, it left the evening trips with nobody left to drive, and it
reported 40 buses filling only 34. `staggeredFleetPlan()` (serviceSchedule.js) does not stagger when
a designated relief stop exists, when the fleet is ONE bus, or when the day fits ONE LEGAL SHIFT —
and the wave trigger is the shift WALL (`basicWallMinutes`, `maxShiftMin` + the meal it owes), not
the tighter daily driving limit, so a 600-min day that fits one shift keeps its uniform timetable.
Past that day the fleet is split into waves — one legal duty each — the first opening at the first
service minute and the last closing at the service end, each wave starting `length - cycle` so
consecutive waves OVERLAP by at least one cycle (the handover is never a hole). A wave's window is
the bus's WALL clock: `laps x cycle` (as many laps as `maxShiftMin` allows) PLUS the meals those
laps owe (`owedMealMinutes()`: one lunch past `lunchThresholdMin`, a second past
`secondLunchAfterMin` of driving, each at the stand the engine actually places,
`max(lunchMinMin, specialBreakMin)`), capped by the day itself. The shift CLOCK
a duty is judged on stays meal-excluded; only the window grows, because a 3-lap duty that is legal
on the clock still needs somewhere to eat. Route 74's real 05:00-00:43 day is why: 3 x 221 = 663
left the meals nowhere, so a 663 window forced a THIRD wave of 13/13/12 at a 17-min interval; the
723 min a 3-lap day needs makes two waves of 19 (81 departures on the meal-aware beat below, at
least 37 of 38 buses worked) and 0
violations. Removing the meals from the window silently reintroduces the three-wave regression. The fleet is dealt evenly across the waves (`evenSplit`: 40 buses over 3 waves is
14+13+13; 50 is 17+17+16). `staggeredDepartures()` then lays ONE grid over the whole day, starting at the first service minute,
and gives each slot to a free bus whose own wave window can hold the trip. **The step is the buses
able to work that minute** (owner, 2026-12-07): `cycle / the hands whose window still fits a whole
trip from here`, never longer than the band's own target and never shorter than `MIN_HEADWAY_MIN`.
So the overlap between two waves really runs at the interval both waves' buses can hold (Route 39,
23 buses over 12+11: 12.3 min outside the overlap, about 6 inside it) instead of leaving the second
wave paid but parked at the single-wave interval, and the tail relaxes back. A hand that could only
finish the leg is NOT counted, because it buys one departure and not a rotation, and pacing on it
starves the day a cycle later. **A wave may finish its last leg** (owner, 2026-12-07): a bus whose
window is closing takes a slot when its OWN WINDOW can hold the leg (`firstLegMinutes`, passed by
`buildRuns()` from the first end stop after the start, half a cycle when a caller does not know it),
and pulls in from the far terminus — `dealTripsToFleet()` deals that prefix of the trip, so the
outbound departure a passenger reads is kept instead of the whole trip being lost. Slots go to the
window that ends SOONEST first, then to the fewest turns, in both `staggeredDepartures()` and
`dealTripsToFleet()` — the two must agree or a departure comes back as unserved, and it is the early
wave's last cycle that pays for the overlap. The interval stays steady instead of bunching, and no
gap is wider than the widest wave's own interval.
`dealTripsToFleet()` deals whole trips inside those wave windows, balanced across them, never outside
the bus's own shift, and advances a bus's `freeAt` by the TURNAROUND it owes at the stop it arrived
at (`limits.turnaroundMin`, else the run's own), matching `assignBlocks()`. A window's bus count is
now measured by CONCURRENCY — how many trips (plus turnaround) are on the road at one moment — not
by dividing the cycle by the smallest departure gap, which broke on 2-3-min rounded gaps.
`report.fleetShifts`, `fleetShiftHoles` and each block's `shiftStart`/`shiftEnd` expose the answer.
`dev/checks/duties.mjs` pins a 3-bus 14-hour day as two overlapping waves with all three buses
worked, and an 18-hour day with 40 and 50 buses as 40/40 and 50/50 duties over three waves, every
duty legal (longest 505 min), no bus spanning the day, no handover hole (no gap wider than the widest
wave's own interval), the overlap tighter than that interval, and a block ending at the far terminus
because its wave was allowed to finish the leg.

**The deal itself** (owner, 2026-12-09 rewrite of `dealTripsToFleet()`, now exported so the node
checks can pin it directly). Macro allocation is still upstream — wave windows and buses per wave
from `staggeredFleetPlan`, the one shared grid from `staggeredDepartures` — and the deal only
assigns whole trips inside them. Within the deal: a greedily/staggered trip no bus can take on
time may be **soft-delayed by at most 15 min**, on the earliest-freeing bus standing at the trip's
start stop (and, staggered, whose window still fits the delayed trip at least through its first
leg); the delay clones the trip legs, so the dealt timetable is never mutated. A trip still
unreachable is returned **undelayed in `unserved`** — the old force-assign onto `hands[0]` (which
overlapped a busy bus and reported nothing) is gone from both paths; "force-assign in peak, drop
nothing" was rejected in favour of naming the departure, because a silently overlapped bus is a
second lie on top of the missing one. Peak meals use ONE predicate in both deal paths,
`mealHitsPeak`: a meal overlapped by **more than 15 min** of peak is not booked in the deal (the
meal pass later places or reports it; its own stand-recognition keeps the looser
`> targetStand/2` line, deliberately). Every return path — empty, chunk/greedy and staggered —
carries `meals: []` uniformly. `DEFAULT_DUTY_RULES.maxRestBetweenPartsMin` stays **180**, not the
brief's 300: the brief's figure is this 180 plus a lunch stand, which the shift clock excludes
separately, and the 180 cap is pinned by the split-shift checks.

**The panel path and the plain path plan the SAME day** (owner, 2026-12-09). The app's panes call
`dutyReport(..., { shiftCuts: true })`; the checks call it plain. On Route 39 those once diverged
by four runs (146 plain, 142 via the panel): in the cuts order the service-end trim runs before
the meal pass, later runs move, and the final `applyGeneratedBlockBoundaries()` then sliced the
trailing finishing outbound of four evening blocks because its last E-crossing sat in the previous
(return) run. The tail guard now keeps dealt legs that follow a finished E-crossing
(`tail.at >= crossingRun.stopTimes.length - 1`) in both orders; a mid-run E-crossing keeps the
existing garage-home/slice behaviour. `dev/checks/duties.mjs` pins the agreement (146 runs both
ways, `shiftCuts == 0` — the divergence was never a shift cut being taken). The companion
consequence lands in `boundaryShortfallMin`: keeping a wave's finishing leg makes that block end
off E mid-day, so the shortfall is now measured from the day's LAST arrival and only offenders
inside the final cycle (`built.cycleMinutes`) count — an early wave pulling in at the far
terminus no longer binds `serviceEnd` on a day whose last wave reaches E. The loop fixture pins
both halves (a 5-min-early offender in the final cycle still accepted within the worst gap; the
first-wave finish at 966 against an 1117 last arrival does not bind).

**The report says how even the day is, not just how wide its worst gap is** (owner, 2026-12-07).
`report.headway` (`headwayPicture()` in duties.js) carries the whole picture: the plan's OWN interval
(the median gap between successive departures — the rhythm it really runs at, not the one
the spec asked for), the widest gap with its LEG and both ends, every gap wider than 1.5× that
interval as a `hole`, `holeCount`, the `holeMinutes` of excess, and a per-leg list sorted worst
first. **A hole is a gap on a LEG, not at a stop** (owner, 2026-12-08): a leg is the stop pair a run
connects, keyed `fromStopId||toStopId` — the same unit the timeline colours a run by. A stop id alone
mixed departures that go to different places, so on branched route 39 a `stop_15 → stop_90` run was
read as service on the `stop_15 → stop_47` circuit: it hid a real gap and invented a 0-min one. Every
hole and the widest-gap figure now carry `legKey`, `fromStopId` and `toStopId`, and each run is read
on its own direction and branch. Nothing about the grid, the deal or the rules changed. Garage runs are not departures, and neither is a TRIMMED run (owner, 2026-12-09): a run cut short by the shift clock, a meal or the service end starts on the grid but stops mid-route, so its minute is a planning edge, not a headway the route promises. Route 39's four cut laps (986, 1286, 1298, 1310 from stop_15) used to form a leg of their own and read as a 300-min hole; a trimmed run now neither sets the interval nor opens, closes or fills a gap, and the meal planner's own price (`worstGapIfShifted()`) reads the same one-leg, service-only picture. A short turn and a typed partial run are real service and stay. `report.daytimeHeadway` stays the 10:00–16:00 figure the
feasibility verdict and the rule notes read; the two are different questions and are never
interchanged. The route-service pane's **Worst gap** stat reads the report (so the pane and the
shift plan cannot disagree about which stop lost its departures) and shows `N holes` beside the
figure, naming the four worst holes with stop and window in its tooltip.
Route 226 as a Basic 4-bus day: departures 05:15 to 19:19, every duty 418 min. A fleet that cannot
reach across the day leaves real `fleetShiftHoles`, named in the report, rather than a fabricated bus.

**A meal is time the fleet does not have, so the beat pays for it** (owner, 2026-12-09). A wave's
bus is off the road for the meals it owes, `M` minutes in `L` laps, which is `M / L` minutes in every
cycle. `staggeredDepartures()` and `staggeredFleetPlan().servedHeadway` lay the grid on that longer
cycle, so the interval they promise is one the fleet can drive WITH its meals: `cycle / buses`
assumed a bus that never eats, and a 12-min beat that ignores lunch turns every crew's meal into a
44-min hole and a 0-min pair. On the dev-branch workspace the real 23-bus Route 39 day now runs at
a 14-min plan interval (`worst 48, 7 holes, 170 min of excess` — the pinned picture in
`dev/checks/duties.mjs`), and Route 226's
bursts lose both 0-min pairs. Route 74's overnight fixture runs at 13.2 min instead of 11.6 and gives
81 departures, with at least 37 of its 38 buses worked — the meal-aware beat is 8 departures shorter
than a cycle-only one, and the price of a cadence
every crew can keep. The one-shift path and the feasibility verdict's `cycle / fleet` contract stay
as they were: that figure is a geometric fact about N vehicles and a C-min cycle, not a timetable
promise, and every rule note and escape is read off it. The wider beat does NOT by itself remove
every same-minute pair a meal boundary can create; that last step is `separateCollidingRuns()`
(below), which lengthens the later stand instead of re-dealing the day.

**A meal goes where the fleet has cover, and costs no stop a departure** (owner, 2026-12-08). The
lunch used to be pinned to the exact middle of each block, so every bus of a wave reached the same
clock minute at the same stop and the stop lost its beat for the length of the clump: Route 39's 23
lunches sat in two windows and left a 101-min hole at stop_15 17:14–18:55. The boundary is now chosen
inside the middle third of the block by the day it LEAVES: `planGeneratedBreaks()` prices every legal
candidate by the widest gap and the hole-minutes (gaps over 1.5× the plan's own interval, plus 12 min
per hole) the finished day would carry if that boundary took the meal — the same "price the resulting
figure, not the extra gap" rule `headwayAfterRemoval()` uses for a shift cut — and uses the departures
OTHER blocks make at that stop during the stand as the tie-break, before the distance to the middle.
So the meal is bought where another bus is already calling, which is what keeps the stop served while
a crew eats. Nothing is invented: the meal is still a stand this bus takes, never a relief crew, and a
handover is still only offered as an `escape` the planner must nominate. A candidate whose shift would
push the block's tail past the service end is skipped, because that tail is trimmed and the meal used
to vanish with it (two Route 39 duties were left owing a lunch before that guard). On the real 23-bus
Route 39 day: 25 meals, closest pair of stand starts at one stop 8 min apart (the half-interval the
overlap legitimately runs at is 7 min, measured on stand STARTS, because `atMinute` is the stand's
end); worst gap 101 → 48 min,
excess 368 → 170 min, 9 → 7 holes, and stop_15/stop_47 keep 75/71 departures — 146 runs, no run cut
for a meal, every duty legal, every block leaving from S. The midpoint rule is what `dev/checks/duties.mjs` compares against,
so a regression to "eat at the middle" shows up as the 89/104-min holes coming back.

**A service day may run past midnight** (owner, 2026-12-05). 05:00 to 01:00 is ONE day: the span is
STORED IN MINUTES PAST MIDNIGHT (`[300, 1500]`), an end earlier than the start is the next morning,
and the whole day is capped at 24 hours. `clampSpan()` wraps an earlier clock onto the next day and
never past `start + 1440`; `normalizeDepartureList()`, the departure records and `departureSlotOf()`
accept up to `MAX_SPAN_END` (two days) instead of 1440; `basicEffectiveSpan()` caps a derived end at
`start + 24 h`; `validateService()` refuses an end EQUAL to the start and a day over 24 hours using
the RAW values (normalization would otherwise swallow them); `waitWeight()` folds a post-midnight
departure back into the day's clock. The editor shows the end as the clock a passenger reads
(`clockOfDay()` in demandProfiles.js) with a `(+1d)` marker, the timetable box turns `00:15` after
`23:45` into 1455 instead of going backwards, and the service read-out says "00:32 next day". The
duty engine needs no change: 1440+ minutes are ordinary minutes, and a run at 1485 is an afternoon
run that ends at 25:xxx.

**A service day's periods are edited against the DRAFT array, never the normalized copy.** The peak
intervals panel draws its rows from `current.service.peakBands`; `normalizeService()` sorts and drops
invalid rows, so drawing those while the change handler wrote by index made a second period edit the
wrong band and ✕ delete the wrong row. "Add period" starts where the last one ended and never
creates a zero-length period.

**A block is NEVER split between duties without a relief stop** (owner, 2026-12-06, reversing the
same-day shared-driver reading). With no designated relief point, one block is one VEHICLE and one
DRIVER's day: `buildDuties()` will not open a SECOND duty on a block that already has one. The
rest-aware fallback keeps the run on that block's latest duty, so a long layover stays inside the same
driver's shift and the overrun is REPORTED (`maxDailyDrivingMin` / `maxShiftMin` in the verdict)
instead of being handed to another driver at a stop nobody nominated. The only legal repair is another
vehicle, which `splitBlocksForRelief()` decides before this pass and a fixed fleet may refuse. A
change of DRIVER still needs a designated relief stop and a stand of at least `lunchMinMin`, exactly as
before; `latestForBlock` keeps the bus's day a sequence, `rowsChain()` and `overlapsPlanned()` stop a
rebuild or a merge from giving one bus two overlapping drivers, and every driver change is named in
`verdict.notes`. `optimizeRest: false` (bulk/legacy readers) keeps the block-by-block report, which is
what the feasibility fixtures are about. On route 226 with a 13-bus fleet this is 13 duties on 13
blocks, one block and one driver each (two at 816 driving min, eleven at 612), and the verdict names
them as over the daily limit — not 28 duties at a stop no relief point authorises.

**A long day is repaired by ONE GAP REST of at most 180 min** (owner, 2026-12-05, replacing the
uncapped same-bus rest of 2026-12-04). A split shift takes one rest between its parts, of up to three
hours: a longer pause, or a SECOND long pause, is the next driver's day — on the same bus as much as
across a change of driver. Two purple gap rests in one duty were the reported bug; the cap and the
one-rest rule are what make it unreachable. `cutRunsForShiftClock()` now works on the SHIFTS inside
a bus's day (`shiftWindows()`: a gap over the cap, or a second gap over a lunch, ends a shift). A
window that is still over `maxShiftMin` may take ONE hole, and that hole grows from its smallest size
up to `maxRestBetweenPartsMin`, stopping at the first size that brings the clock under the limit; a
hole the timetable could only offer longer than the cap is not taken, and the day is reported as the
violation (or as two duties) it is. The cut's clock is the DUTY's own: a 10-minute stand is on duty
for both (`runsShiftMinutes()` counts a gap of exactly the reset length, matching `workedSpanMin =
span − (gaps > 10)`). The service-end trim runs BEFORE the cut (when the screen asks for cuts), so the
cut never removes work next to a last run the trim would delete. A cut is drawn on the timeline as a
**gap rest** in its own purple (`TIMELINE_KIND['shift-cut']`, `#6f42c1`), labelled and not editable,
with a legend entry; it is not painted as an ordinary stand.

**Lunches are at most two hours, and a shift under 480 min of DRIVING owes one.** `lunchMaxMin`
(120) is the longest a lunch is REPORTED; a longer stand hosts the meal for its first 120 min and the
timeline paints the rest of it amber as the stand it is (`buildDutyTimeline`'s `mealMax`, passed by
the panel), with a warning when a stored length exceeds it. The second lunch keys on driving
(`lunchesForSpan(span, limits, driving)`), not on a span built out of stands. `dev/checks/duties.mjs`
pins the rules: a 200-min pause is two duties on either seat, exactly 180 is one duty with a 400-min
clock, a second 140-min gap splits a duty, a 150-min stand still buys a 120-min lunch, and a hole
over 180 is never left as one shift's gap rest.

**S is a LAUNCH POINT, and the part before it is not service** (owner, 2026-12-09). A start boundary
is the stop closest to the garage, so a shift may begin mid-route: a run that would leave its previous
stop at 04:42 reaches S at 05:00, and the 18 minutes before the mark are shift work, not passenger
service. When S falls inside a block's first run, `applyGeneratedBlockBoundaries()` trims that run
forward to S (`startTrimmed`, yellow on the timeline, and out of the headway picture). Every stop time
the plan gave a rider stays exactly as it was; the only departure that disappears is the one before S,
and the block's first departure is the plan's own minute at S. THIS IS WHY A ROUTE CARRIES SEVERAL S
MARKS: the blocks of one wave launch at the same clock minute at different places on the route, so
their far-end departures differ too. (A first run that sits ENTIRELY before S keeps the garage run
described in the next paragraph, because there the mark would delete whole legs, not a few minutes.)
On the dev-branch workspace Route 74 launches 34 of its 46 service runs at `stop_215`, `stop_160` or
`stop_258` and keeps 12 whole laps, so the full-lap leg `stop_141||stop_141` reads its widest gap at
260 min: that is the leg-by-leg truth about loop departures from `stop_141`, not a lost departure.

**A meal sets the bus into a free slot** (owner, 2026-12-09). The stand a meal needs moves every later
run of the block by the minutes it is short, and that move does not know the beat: on Route 39 a stand
14 minutes short moved a departure from 916 to 930, the very minute a bus of the other wave already
leaves on the same leg. Two buses went out together, so the extra paid departure bought nothing and a
same-minute pair sat in the report. `separateCollidingRuns()` now reads the finished day by LEG (the
same key the report uses, trimmed and garage runs out) and, wherever two runs leave the same stop
within 3 minutes, lengthens the LATER one's last stand by the fewest minutes that clears it — a meal
when the meal sits there, so a meal may be a few minutes longer than the 45-min minimum. A lengthened
tail must not land one of the block's LATER meals inside another crew's meal at that stop (the beat is
read from the departures at the stop), and a repair that would run past the service end is left alone.
The lengthened stand ITSELF is checked end to end for the same reason: its end moves towards the next
crew's meal end, which is how two lunches came to sit 7 min apart at stop_15 while their starts stayed
a full beat apart.
Nothing is cut, added or dropped: the runs keep their legs, blocks and order. On the dev-branch
workspace Route 39 now has no same-minute pair and no gap under 3 min (worst 48 min, 7 holes, 170 min
of excess after the end-to-end meal check settled it), and its meals stay at 45-47 min.

**A block begins at S and ends at E, and neither mark may delete a departure.** A boundary belongs to
the bus's DAY, not to a run. `applyGeneratedBlockBoundaries()` (owner, 2026-12-07) sends a **garage
run** — a deadhead with no passengers, no timetable slot and no stop served — from S to wherever the
block's first departure leaves, and keeps every leg the fleet dealt that bus whole. Before this, the
first run was trimmed forward to S and every run before it was dropped, which on a bidirectional route
typed as a loop (terminus listed at index 0 AND last, S on the return half, E on the outbound half)
deleted one whole leg at each end of every block: on Route 39 that was 46 of the 180 legs the fleet was
dealt and the outbound leg of 23 departures, while `unservedDepartures` stayed empty because the TRIP
had been assigned. A crossing inside the block's own first run is still trimmed (nothing is lost but
the part before the mark), and a route that cannot be walked round from S keeps the plain trim. At the
tail the bus finishes its legs and drives home to E when that still lands inside the service end;
otherwise the last leg is cut at E, because the span ends at that call. Deadheads are reported rather
than buried — `report.deadheadKm`, `report.deadheadMin`, `report.revenueKm`,
`report.revenueDrivenHours`, and `deadheadKm`/`deadheadMin`/`revenueKm` on a duty — they count on the
shift and driving clocks, are kept out of the revenue figures, and paint grey (`TIMELINE_KIND.garage`)
on the timeline. **A generated day ends on an ENDING boundary, fleet or no fleet.** The service-end
trim's "any end stop" carve-out belongs to Basic alone (`allowAnyEndStop: serviceMode === 'basic'`).
Tying it to `exactFleetSize` let every legacy `headway` route — which now has a fleet by default —
finish at an internal end stop. On the baseline every block of every route ends on its E boundary.

**The manual timeline.** Selecting a duty paints **two lanes** above the runs table, and they are
never presented as one. The **engine's plan** (solid): every run as wide as its travel time,
green/blue by the leg it DRIVES — a leg is the stop pair it connects, so identical complete circuits of a
closed loop (route 74 is one circuit, `stop_141` to `stop_141`) share one colour instead of
alternating by run order (owner, 2026-12-08) — stands in red (lunch), orange
(special break) or amber (stand / rest between parts), clamped to the route's service span with any
run outside it named. Every run and every stand carries its own `HH:MM–HH:MM`.

**Yellow means CUT, not shape.** A run is yellow only when the ENGINE actually shortened it: a
trim at the declared S/E boundary, a cut at the service end, a meal cut, a peak short turn, or a
part of a hand-written timetable run. That is carried by `startTrimmed` / `endTrimmed` /
`shortTurn` / `partial` on the block, never by asking "does this run go from S to E?" — on a loop
whose `startBoundaries` and `endBoundaries` are both the same stop every generated leg failed that
question and an entire duty painted yellow (owner's screenshot, 2026-12-03). A full generated
out-and-back leg stays green or blue. The **planner's draft** (dashed): the stand lengths saved with the workspace, with
every later run drawn where those lengths push it and by how much (`Run R16 +15′`).

A length is stored, and still a draft. `dutyRules.manualStands` (schema 28) is a per-route map of
`{ atMinute, minutes, stopId, kind }` keyed by the minute the stand BEGINS (`kind` is
`stand`/`rest`/`lunch`/`special`, added by migration 27 and optional: an entry that omits it is a
bare length, and the engine's own kind wins over it), written by the panel's own Save
and read back on open; 0 is stored, because "take this stand out" is an answer. The engine ignores
the block — `dutyReport()` derives the duty and its legality from the timetable — so a length can
exceed its gap: the engine's lane keeps the gap, the draft lane takes the length and the runs after
it move, with a warning naming the departure that would leave late. A stand the engine did not place
can be **inserted** at a boundary where two runs meet (a run cut at a relief stop leaves its parts
back to back) or where a stand was removed — which is also how ✕ stays reversible, since removing a
stand removes its own ↺ with it. The insert offers all three kinds (a 10-min rest, a lunch at
`lunchMinMin`, a special break at `specialBreakMin`), and ✕ / ＋ / − are one minute each so a stand
the timetable does not really leave room for is visible in its own `(only N min fit)` note. An
insert takes the default length **or the gap it lands in, whichever is shorter** (a zero gap keeps
the default, because there the stand is meant to push the runs after it).

**A short stand cannot borrow a meal's label.** The panel passes the rules' `lunchMinMin` and
`specialBreakMin` to the timeline as `mealMin` / `specialMin`; a stand the planner typed as a lunch
but shorter than that floor is drawn as what it is (amber stand) and the bar says the lunch is
**still owed** — the same thing the engine already concludes, since `duties.js` counts a stand
as a meal only from `lunchMinMin` up. Without those options the kind stays a plain label, which is
what an older caller gets.
`dev/checks/timeline.mjs` pins the geometry, both lanes, the labels and the insert (14/14).

**A meal's length is a rule, not a label** (owner, 2026-12-04). The union note prints the biggest
daytime headway (`report.daytimeHeadway`, 10:00–16:00, widest gap between two departures at one stop)
instead of the number of runs a cut removed, and a duty whose meal is still owed carries a
`mealProposal` naming the stand that could be grown to `lunchMinMin` and how many minutes the runs
after it would move. It is a proposal: nothing is applied, because moving a departure is the
planner's decision.

The period note prints ONE number — what the window's own solve cost (`periodSelector.js`). It used
to print "(whole day N ms)" beside it, but the day was already in `state.allocatedCache` when it was
timed, so it read ~1 ms against a cold period solve of seconds.

**Which stop may hold which stand** (owner, 2026-12-02). An END stop is a place a bus can park, reset
the ticket machines and turn around, so it can hold a regular turnaround stand, a reset stand and a
special break — but it may have no meal accommodation at all. A LUNCH is therefore gated on the REST
stops (`restStopsInForce()`), whose default is the route's end stops, so narrowing the list really
does take meals away; a rest stop that is not an end stop may host a lunch or a special break at a
stand the timetable already leaves there, which is what makes a circular route with no end stops
plannable. A refusal now says which of the two it is: "every 30-120-min stand inside it is at X,
which is not a designated rest stop", not "no stand exists".

**A rest stop the bus only PASSES through is cut, not skipped.** When a block owes a meal and no
stand at any rest stop exists, `planGeneratedBreaks()` splits the run at the rest stop nearest the
meal in the day (`splitRunForMeal()`), stands the bus there for the shortfall only (a dwell the
timetable already gives is counted), and moves every later run of the block by those minutes. The
result is two runs of the SAME trip, neither of which goes from a declared S boundary to a declared
E boundary, so the existing rule paints both halves yellow — a shortened run, no second colour
scheme. The cut is reported, never silent: `report.mealCuts` and `report.mealCutStops` count it and
name the stop, and `verdict.notes` says the run was cut and where. A stop nobody nominated is never
cut, and the meal stays an unplaced violation instead. `dev/checks/duties.mjs` pins all three cases
(cut, no cut when the bus already stands there, no cut without a nomination). On the baseline
workspace the change is inert — every route uses the default rest list, so 210 lunches still sit at
rest stops, 57 special breaks at end/rest stops, every block runs S to E, and `mealCuts` is 0.

**One verdict instead of a cascade.** `report.feasibility` (prototype, 2026-12-02) names the single
binding constraint — `fleet`, `rules` or `serviceEnd`, in that order — with the limit, tolerance,
worst figure and excess, keeps every other breach in `also`, and offers ranked `escapes` (a relief
stop costs no vehicle, another vehicle costs one, relaxing a statutory limit ranks last).

**An escape is a candidate until it is re-planned.** `buildFeasibility()` is pure and never builds a
hypothetical day, so an escape carries no `works` flag by default. `verifyEscapes()` (opt-in, one
plan per escape; the duty panel asks for it) applies each `change`, re-plans and marks it: `works`
true only when nothing binds afterwards, plus the drivers/buses delta and, when another limit takes
over, its name. Working escapes are ranked first; the failures keep their place, marked. The list
also never offers a change the engine would clamp (raising the shift clock past 600/720) or a knob
the mode does not have ("add a vehicle" on a headway day, whose fleet is a result).
`dev/checks/feasibility.mjs` pins the verdict and the named constraint on the three dimensions, the
clamp rule, and that applying an escape actually flips it.

**Reading a workspace across builds.** A file saved at a newer schema than the running app logs
`Import: file schema vN is newer than this app` and **loads anyway** (`workspace.js`), so a
schema-26 workspace is **not** read-only on production — features it needs may simply misbehave.
Export from the build you mean to load.

---

## 1. What this is

Browser-based gravity-model tool for estimating public-transport flows in Ufa (Russia). Static site:
vanilla ES modules, no build step, no bundler, no framework, no `package.json`. 100 modules in the
repository root, 89 of them reachable from the entry point.

Deployed as HF Space `dhyder/ufa-transit-flow-estimation` (`sdk: static`), live at
`https://dhyder-ufa-transit-flow-estimation.static.hf.space`; every push rebuilds. The dev Space is
`dhyder/ufa-transit-flow-estimation-dev`. Entry point `index.html` → `<script type="module"
src="app.js">`.

Run locally with `node dev/serve.mjs`, then open `http://localhost:8352/` — **`localhost`, not
`127.0.0.1`**: they are different origins to the browser, with separate module caches.

Gates, in order of authority: `devtests.html` in a real browser (the authority; it can see a check
that throws, the node run cannot), the three node commands above as the fast filter, and the
9–10 point smoke suite in §7 before a push.

**Remotes are SSH** (`git@hf.co:spaces/...`): no tokens, no credential store. `origin` is production,
`dev` is the dev Space. Never put a token in a remote URL — `.git/config` is public in the Space.

**Migration chain is schema 5 → 29**, keys 4–28 in `PAYLOAD_MIGRATIONS`, each step documented as
arithmetic-neutral and pinned by a harness check. A schema bump updates three things in the **same
commit**: `SCHEMA_VERSION`, the `schema v10` migration-list pin in `devtests.html`, and — when the
new field is a MODEL constant — `withoutModelConstantAdditions()`, the stripper the older migration
gates compare through. A bump that leaves the stripper alone makes every earlier gate fail on a
payload that is correct. A `dutyRules`-only field (v24 `restStops`, v27 `manualStands`, v28 its
`kind`) needs no
stripper change, but it DOES need the exact-shape literals in `devtests.html` ("the v21 block must be
written in one shape") extended in the same commit — a key the shape pin does not know is a failing
gate, not a silent extra.

**Storage.** Workspaces are gzip+base64. Below ~700 KB of envelope (~1,700 stops) a workspace is one
Firestore document; above it, a manifest plus `workspaces/{id}/chunks/{seq}` parts written in one
atomic batch under the same sha256. Parts are 600,000 base64 chars (~600 KB), so the 1 MiB cap
applies **per document, not per workspace** — measured ~410 envelope bytes per stop, ~1,460 stops per
chunk. Two ceilings, and the rules-derived one is lower than the write one: the atomic batch tops out
at 400 chunks, but every chunk write resolves its parent with `get()`, so a sharded save issues one
parent lookup per chunk and Firestore's documented multi-document cap is 20 document-access calls.
Measured single-document capacity, worst case (every stop a distinct Cyrillic name): 1,000/1,400/
2,000/2,400/2,800 stops → 400/576/811/988/1,149 KB → 38/55/77/94/110% of 1 MiB. Verified at size:
3,200 stops / 229 routes = 7.47 MB JSON → 1,312,098 B in 3 chunks, sha256 equal in and out,
export→import byte-identical, shrink-back leaves no orphan chunks. What binds instead, measured
1,400 → 3,200 stops: cold allocation 3.0 → 5.5 s, warm 256 → 593 ms, grids ~2 s (grid-bound,
constant). The sidebar meter reports a one-document workspace as `469 KB · 46% of 1 MiB` (amber past
900 KB) and a chunked one as `0.9 MB · 2 chunks`, **never** as over a limit; keep that distinction,
a meter that cries wolf is worse than none.

**Goldens are `120dccab` (population) and `ce8eb676` (baseline).** Recapture only on a never-used
port, and only after proving the code path changed.

---

## 2. Collaboration protocol

History: these rules were invented for a chat-only workflow where every change had to be
pasted back by hand. Two of them no longer fit, and are restated below.

- **Propose before changing.** Keep analysis as the default mode. Say what you intend to
  change and why before touching a file.
- **"Green whistle" is now a push gate, not a code gate.** The old rule blocked writing
  code because code meant manual pasting. The risk now sits at the live site, so: edit
  the local clone freely, and require the go-ahead before `git push` to `main`.
- **"Complete files, never diffs" is retired.** It existed to make pasting safe. With
  in-place edits the file on disk is always complete, so the intent is satisfied for
  free — and whole-file replacement is precisely how silent regressions entered. Show
  the diff of what actually changed; the file on disk remains the complete file.
- **No silent schema changes.** Anything touching persisted `state` shape needs a
  SCHEMA_VERSION bump and a `hydration.js` migration path.
- **Smoke suite before push** (section 7). Serve the clone locally and exercise the change.

---

## 3. Architecture (verified import graph)

    state.js      Hub — imported by 13 files. SCHEMA_VERSION=41, POI_CATEGORIES,
                  getAttractionMass(stop), stopPoiCount, copyPoiFields, zeroPoiFields.
                  v41 adds route `uid` and the optional workspace `schemes` block:
                  `master` (mode, settings, edits) and `items` (`id`, `name`, `mode`,
                  `routeRefs` [{uid, key, op, name}], `view`, optional `anchor`
                  {nodes: {id: [lon, lat]}, edges: [{id, from, to, routes: [uid]}]}, `edits`).
                  Old routes get a uid from operator and route key; absent `schemes` stays absent.
                  v6 also owns the per-category ghost/attraction scale: DEFAULT_GHOST_POP_SCALE,
                  defaultGhostPopScale(), normalizeGhostPopScale() (the only safe way to load
                  the field), ghostScaleFor(category) (the only safe way to read one divisor),
                  ghostScaleSignature() (shared by the grid and zone cache keys).
                  Ends with `window.state = state`.
    attractionMath.js
                  Pure attraction arithmetic: localAttraction(), neighbourAttraction().
                  The main thread uses it; gridworker.js cannot import it (deliberately a
                  classic worker) so it carries the identical expression — the Tier 1
                  golden is what pins the two together. v6 applies the divisor per category
                  here; with eight equal divisors it is bit-identical to the pre-v6 formula.
    workspaceMigrations.js
                  Pure payload migrations (migrateWorkspacePayload). Split out of hydration.js
                  in v6 so the migration gate is testable in Tier 1 without a Leaflet map.
    app.js        Entry point. Imports ~19 modules; some purely for side effects
                  (network, mirrors, gridoffset, routes, stops, workspace, drawing).
                  Bridges functions onto `window.*` for the HTML's inline handlers.
                  Import order matters — do not reorder casually.
    geo.js        Geodesic math and grid indexing. Data accessors use
                  getCellIndexAtLinear() / getCellRowFloatLinear() because the JSON rows
                  are linearly spaced in latitude. getCellIndexAt() / getCellRowFloat()
                  remain the Mercator projection helpers. getPaintedCellIndexAt()
                  resolves a click through its canvas pixel and then to the painted
                  source row; the inspector and any future grid editor must use it.
                  cellAreaKm2(meta) is the one true cell-area source — grids are NOT
                  square (population cells are 55 × 95.5 m, baseline ~200 m), so any /km²
                  figure must divide by this rather than by a constant.
                  forEachCellWithin400m backs all three data accessors; the
                  Mercator-vs-linear drift audit is also here.
    grid.js       Loads ufa_population.json → getRawJSONPopulation(lat,lon).
    baseline.js   Loads ufa_osm_baseline.json. computeEffectiveGrids() is ASYNC
                  (worker-first, _computeEffectiveGridsSync fallback). Produces
                  effectivePopGrid, rawPoiGrid[8], attractionPoiGrid[8].
                  getBaselineData(lat,lon), getEffectivePopulation(lat,lon).
    gridworker.js Web Worker: init/init_ack/init_error, compute/progress/done/error.
                  Fetches its own JSON copies from browser cache; posts three
                  Float32Arrays back via transferables. Serialized, one compute at a
                  time; concurrent callers queue and re-check signature. No mid-compute
                  cancel — debounce + serialization bound the total work.
    math.js       Gravity core: recalculateModel, solveBeta0.
    allocation.js Demand-primary assignment over the streamed tour matrix.
                  computeAllocationSig includes the demand signature; getAllocationSource
                  exposes demand vs legacy coverage; getNetworkSummary reports unserved
                  split (no route / one direction); getProposedMaximalDemand.
    allocationMath.js Pure logit/weight partition helpers asserted by Tier 1.
    api.js        fetchStopDataBatch; in-bbox → baseline, out-of-bbox → Overpass.
                  parseStopOSMData is multi-label (Set-based), matching
                  generate_osm_baseline.py::classify_poi. Abort preserves cached results.
    map.js        Public map façade (C1). Re-exports the old API so consumers do not
                  change; loads mapInteraction for click handling.
    mapLayers.js  Leaflet rendering: markers, catchments, grid/zone overlays, polylines.
                  drawAllRoutes(), drawActiveGridLayer(), layer groups. Demand zones
                  expose origin, destination, and total quantile views.
    mapInspector.js Grid and demand-zone popups (C4); uses the linear
                  getCellIndexAtLinear, because painting resamples rows to the
                  projection, so the pixel under the cursor holds the cell at that
                  latitude.
    mapInteraction.js Map click handling only (C1): drawing, inspect, add-stop fetch.
    layerKeys.js  Pure route/grid layer-key and layer-family helpers (C3).
    interactionMode.js Interaction-mode store and subscribers (C7); A10 auto-layer
                  selection is a subscriber in app.js.
    leaflet.js    Canonical map instance.
    drawing.js    Manual segment editor: 2 red endpoints on first edit, blue interior
                  vertices, cascading override updates, keyboard undo/save/cancel,
                  cross-route propagation via updateRoutePaths(op, rte).
    network.js    updateRoutePaths(op, rte) with FIFO queue; backfillPopulationFromJSON
                  is diff-update on 21 tracked fields, logs [Backfill] scanned/updated/unchanged.
    places.js     POIs and the Coverage Potential modal
                  (openCoveragePotentialModal; legacy openNetworkDemandModal alias).
    demandzones.js  Derived demand block layer (3.2 km parents, four nested tiers)
                  from baseline/effective grids. Read-only; route edits do not move it.
    demandmodel.js  Pure demand core: Option B rate, tour productions, per-origin
                  production-constrained gravity, eligibility/pruning split.
    demandwiring.js Zone → two-ended multi-stop access adapter; demand allocation is primary,
                  legacy coverage is available only with ?legacy=1. Accumulates
                  zoneAttractionToursAll for latent destination density and
                  zoneAttractionTours (eligible) for the matrix. No schema change.
    diagnostics.js  Read-only demand diagnostics ladder (coverage → assigned → observed),
                  zone-layer summary, and same-place / short-trip exclusions.
    stops.js / routes.js / gridoffset.js / voronoi.js / geometry.js
                  Stop and route layers, grid alignment modal, catchment tessellation.
    backendHost.js
                  Single routing rule, shared by firebase.js and firebase.cloud.js
                  so they cannot disagree. Production host always wins.
    firebase.js   Backend selector (v2.3.11.5). Statically imports BOTH backends and
                  dispatches per call. Dev host → local backend; anything else →
                  cloud. `?cloud=1` forces cloud on a dev host (banner + warning).
    firebase.cloud.js
                  Auth + Firestore persistence. Does NOT initialize Firebase when
                  hosted on localhost/127.0.0.1 (IS_DEV_HOST guard at module top).
                  saveState serializes SYNCHRONOUSLY. _hydrationGeneration guard,
                  4 references; isHydrated only true after post-hydration async work.
                  Also exports getWorkspaceDoc/setWorkspaceDoc/deleteWorkspaceDoc —
                  workspace.js routes ALL Firestore access through these now.
    firebase.local.js
                  Dev backend: fake user, localStorage persistence, no network.
    workspacePayload.js
                  Single definition of the serialized workspace shape, shared by
                  both backends. Add new persisted fields HERE.
    workspaceCodec.js
                  Storage layer (2.3.13/2.3.13.1): one gzip + one sha256, then
                  either a single document envelope or a manifest plus chunk parts
                  (2.3.13.1). decode() returns legacy plain-JSON payloads
                  unchanged. Also owns `describeStorageUsage()` for the size meter.
                  Description-only for storage; the in-memory state shape is
                  untouched, so no SCHEMA_VERSION change is involved.
    storageMeter.js
                  Paints the sidebar "Workspace size" readout from the byte count
                  the backends hand it after a save or load. No state, no saving.
    hydration.js  migrateStopDatabase, applyHydratedWorkspace (resets active
                  route/operator with `|| null`).
    workspace.js  Import/export/fork/delete, sharing, lock state.
    mirrors.js    Workspace mirroring/sharing links (state.globalMirrors /
                  state.localMirrors). NOT a map layer. ADMIN_EMAIL placeholder lives here.
    matrix.js / render.js / ui.js   OD matrix modal, presentation, calibration UI.
    busy.js       Global busy/spinner state.
    overpass.js   Overpass API calls (fallback path only).

    -- 2.4/2.5 subsystems (added to this list 2026-12-02; the 45 modules below
       shipped after the pre-2.4 architecture above was written) --

    Pure model / demand core (no state import, no DOM — Tier 1 testable):
    poiCategories.js  The eight POI categories, extracted from state.js in v7 so pure
                      modules can share the list without importing the hub (cycle rule).
    demandProfiles.js Working day as blocks on a 96-slot grid; block (planner's, 1..16
                      per category/direction) vs slot (calc, 15 min) kept distinct (D2/D7).
    demandPeriods.js  How a day's trips spread over reporting periods; the day is solved
                      ONCE, periods only re-time each leg by the DESTINATION's profile.
    demandBins.js     Bin edges + colours for the demand heatmaps (pure; heavy-tailed).
    demandLevels.js   The department's 1-5 + "5+" occupancy scale and the capacity maths
                      (seats + standing = area × 3). ONE mapping, never duplicated.
    cellAddress.js    The per-place timing-override key: exactly the model's 200 m
                      north-based cell with the workspace grid offset applied (pure).
    capacityLoads.js  Per departure per stop: head count, level, and who did not fit (2.4.3).
    dwellModel.js     Dwell = boarding + alighting time, three fare-collection settings.
    routeProfile.js   One place that turns a route into link travel times (planner typed
                      time → segment override → length ÷ speed), shared by editor + preview.
    segmentTimes.js   Per-link typed times, keyed `fromStopId||toStopId`, shared across routes.
    routeShape.js     Reads a route's leg shape from its stop list (end-stop flags); a route
                      with one flag is one leg, and cross-half candidates are handled honestly.
    serviceSchedule.js Three service descriptions (simple / band headways / timetable) →
                      ONE departure list; every downstream number computed one way (D5).
    dutyTimeline.js   The shift planner's bar, as geometry only (2.5.0 UI, 2026-12-03): one duty's
                      runs at true travel-time width, stands by kind, clamped to the service span.
                      Pure — no state, no DOM — and the only place the bar's geometry is computed.
    operatingModel.js Defaults + normalisers for the persisted v7 operating data (pure).
    operatingCost.js  Cost per vehicle-km + fare per passenger → route cost/revenue (2.4.4) + CASK (cost ÷ total places × vehicle-km, null without a vehicle).
    loadValidation.js Joins each observed row to the model prediction for the same
                      route/leg/stop/departure and reports agreement (2.4.4, pure/inert).
    scenarioStore.js  Pure half of scenario mode (2.5.1): one `scenarioBase` + per-scenario
                      diffs of top-level inputs, never a full workspace copy.
    scenarioZero.js   Baseline rate band: re-solves the plan at low/central/high rates,
                      read-only, rate restored in a finally block.
    schemeLibrary.js  Pure scheme library and layout anchor helpers (C1/C4/D3–D5): route
                      uid refs, item normalisation, editor-work merge/diff, anchor build,
                      add/remove route, place missing stop, rebuild GeoJSON. No state/DOM.
    vehiclePositions.js  THE position engine (2.4.6): track = geometry + run schedule, a
                      minute is an index into it; no DOM/map/app import.
    simulationBuses.js   Where every bus of every shown route is at a given minute (pure).
    vehicleLoads.js   The only join between a position and a load (routeCapacity table).
    busKinematics.js  Route geometry + fleet arithmetic ONLY; the old second position
                      engine was deleted after Wave 4B measured it disagreeing everywhere.
    busStyle.js       The colour rule (levels 1-3 green, 4 amber, 5 red; seats-only 1-2-5),
                      pure so Tier 1 can pin it without a map.
    animationLayer.js The ONE canvas layer vehicles are drawn on (circles, never markers).
    demandModel wiring: placeCells.js (place → model cell bridge), desireLines.js (place
                      partnership from the production-directed matrix; no more spaghetti).

    State-holding / UI (import state, DOM, or the live map):
    state.js (hub) · operatingModel consumers —
    dayTypeEditor.js  Which categories run and which pattern each uses per day type (D4).
    pulseEditor.js    Draw a category's day in blocks; refuses save until each direction
                      sums to 100% (D2).
    scheduleEditor.js Route service as frequency/span/timetable with live consequences.
    departureEditor.js The departure-time table as a real row editor (2.4.7, R14).
    dutyEditor.js     Shift rules + the engine's own plan (2.5.0 visible half).
    vehicleEditor.js  The fleet: seats + planned capacity; standing derived, never stored.
    observationEditor.js The department's observed loads (2.4.4a), level 1..5 or "5+".
    editorShell.js    Shared modal plumbing (draft copy, validation banner, Cancel/Save).
    tabEditors.js     Mounts the four editors that now live inside a tab view (2.4.7).
    tabs.js           The 2.4.7 shell: seven tabs over one stage, existing views moved in.
    periodSelector.js "Which slice of the day am I looking at?" (2.4.2 last piece).
    simulationClock.js The one "what time is it?" the whole screen agrees on.
    simulationPanel.js The bus layer of the one playback surface + sidebar controls.
    animationPanel.js   2.4.6 scrubber/clock/filter; paints no vehicle of its own.
    busLayer.js       Buses as circles on the actual map (filled by load level).
    busPreview.js     Schedule QA (does the timetable move buses sensibly?), not a result.
    routeCapacity.js  Assembly for the route-insights panel (service + vehicle + dwell →
                      capacityLoads); "vehicles needed" is derived here, not re-counted.
    placesLayer.js    Paints the destination set (one tile per candidate place).
    pendingDutyRules.js Synchronous safety net so a just-edited relief rule survives reload.
    scenarios.js      The scenario bar (2.5.1); disabled in shared/locked views.

---

## 4. Hard invariants — breaking these causes subtle bugs

1. **Linear latitude indexing for data.** Data arrays are linearly spaced in latitude,
   so all three grid accessors use `getCellIndexAtLinear()`. The canvas is painted in
   projected space with row resampling, so **click-to-cell lookup must use
   `getPaintedCellIndexAt()`**, which resolves the clicked canvas pixel first and then
   its painted source data row. Using the raw linear row directly can return the
   neighbouring cell near a canvas-pixel boundary. The old data lookup used Mercator and
   shifted the 400 m window by up to ~5 population cells; that was replaced on
   2026-02-11.
2. **computeEffectiveGrids is async.** Every caller MUST await before reading
   effectivePopGrid / rawPoiGrid / attractionPoiGrid. Current awaiters, exactly five:
   app.js bootstrap, app.js triggerGridUpdate, firebase.js setupRealtimeListener,
   workspace.js importWorkspace, gridoffset.js applyGridOffset. Any new reader of these
   grids must join this list.
3. **saveState: synchronous JSON.stringify, then schedule the Firestore write.** Never
   defer serialization into the setTimeout. This prevents Firebase snapshot reference
   reassignment from corrupting in-flight writes.
4. **segmentOverrides is keyed `${fromId}||${toId}`, not by route.** Route 1 and Route 2
   sharing A→W1→B render the same override. Moving a red endpoint cascades to every
   override touching that stop, updating only its first/last vertex (interior vertices
   preserved verbatim). Adjacent automatic segments across ALL routes get their
   segmentCache entries deleted, and the affected `op||rte` keys are refetched.
5. **Diff-backfill.** Strict `===` on all 21 tracked fields; equal → skip write, skip
   bumpStopVersion, skip cache invalidation. This is the dominant calibration path.
6. **gridsVersion invalidation.** computeEffectiveGrids bumps state.gridsVersion;
   drawActiveGridLayer caches on it. New overlay readers must respect it.
7. **Async grid readers must not run against stale grids**: await before backfill,
   drawAllRoutes, and saveState.
8. **Workspace storage goes through `workspaceCodec.js`, in one of two shapes.**
   Small workspaces store a single envelope in `data`
   (`{schemaVersion, encoding:'gzip+base64', sha256, payload}`). Above
   `SHARD_THRESHOLD_BYTES` (700 KB) the same envelope is split:
   `workspaces/{id}` holds `{ownerId, editors, name, manifest}` and
   `workspaces/{id}/chunks/{seq}` holds `{seq, part}`. Both carry the **same sha256 of
   the same payload**, so the round-trip gate is identical. Rules:
   - Decode BEFORE `applyHydratedWorkspace`; keep the legacy plain-JSON path. An existing
     workspace must still load, or it becomes data loss on the next autosave.
   - The **manifest is the only authority** on how many chunks exist. Never infer a chunk
     count from what is in the subcollection.
   - Chunks + manifest are written in one atomic batch. Do not "write chunks, then the
     manifest later" without the batch: a reader would see a new manifest over old chunks.
   - A missing/reordered/tampered chunk must fail the load, never load partially.
   - `state._chunkCount` mirrors the stored count so a shrunk workspace can delete its
     unused tail chunks after the commit (garbage, not data).
   - **Export/import are storage-shape agnostic and must stay that way.** Export writes
     `buildWorkspacePayload()` as JSON (the payload, never the envelope, never the
     manifest); Import reads payload JSON and ends in `saveState(true)`, so a big import
     shards itself. Never make either end depend on `data`/`manifest` — that is what broke
     `__devExport()` for chunked workspaces (it returned "null" until 2.3.13.1).
9. **saveState captures state synchronously, then encodes.** `JSON.stringify` still
   happens at save time (invariant 3); gzip is the async step. A sequence guard means
   only the newest capture may reach storage. Never await the encode before capturing
   a payload from state.
10. **Any user- or data-supplied text goes into HTML through `escapeHtml()` (utils.js).**
   Stop names, place names and route names are text people typed or OSM supplied; they
   may contain `&`, `<`, quotes or Cyrillic. Escape at the interpolation site, never in
   `state` (payload bytes, digests and exports must keep the literal text), never in the
   model layer, and never with `innerText` inside a template string. Places where names
   are interpolated into HTML are exactly: `render.js` stop list / segments table /
   sub-segment rows, `places.js` coverage table cells, `mapLayers.js` popup and polyline
   tooltips. A `state`-layer escape would make `rename → save → reload` disagree, so it
   is not an option.
11. **The chunk path exists in BOTH rules files, and its permissions come from the
   parent.** `firestore.rules` and `firestore.dev.rules` must both contain
   `match /chunks/{chunkId}` under `/workspaces/{workspaceId}`; a chunk's write/delete
   rule resolves the parent with `get()` and compares against the STORED `ownerId` /
   `editors`. Without that `get()` any signed-in stranger could write into any
   workspace's chunks. Publishing rules to one project and not the other is the failure
   mode this invariant exists to prevent.
12. **A limit shown in the UI must belong to the storage shape actually in use.** The 1 MiB
   cap is per Firestore document, so comparing total bytes against it is only meaningful on
   the single-document path. `describeStorageUsage(bytes, {mode, chunks})` therefore has two
   regimes, and `mode: 'chunks'` may never return level `over` — a workspace that is
   saving successfully must never be labelled as failing. Every caller passes the mode it
   actually wrote or read (`encoded.mode` on save, `manifest` presence on load). This cost
   one release (2.3.13.2) to learn; a meter that cries wolf trains people to ignore it.
13. **The two copies of the attraction computation must agree to the last bit, and
   `Math.fround()` in the sync fallback is load-bearing.** `gridworker.js` hands its input
   through `Float32Array`, so it reads every baseline column at 32-bit precision; the
   residential-share column (index 8) is fractional and that rounding propagates into
   attraction. `_computeEffectiveGridsSync()` in `baseline.js` therefore reads the baseline
   data through `Math.fround()` at all three read sites (the residential share, the POI
   counts, and the neighbour-proportion helper). Removing those calls looks like harmless
   tidying and is not: it restores a divergence of up to 3.9e-8 in attraction on 2 of the 96
   golden samples, which shows up as a red `baseline accessor` golden on whichever path did
   not produce the stored fingerprint. This is what the `4b1a5878` mystery of 2026-02-11
   actually was — not a stale-module-cache artefact (see the decision log, 2026-02-18). The
   golden check is now the cross-path parity pin, and it must pass on BOTH paths. Any
   2.4 change to the attraction formula must land in both copies with the same rounding, or
    the eight per-category divisors will silently inherit a split between the two paths.
14. **A pure module never imports `state.js`.** `state.js` imports the pure modules for its
    defaults, so a pure module importing the hub forms a cycle — this project has already
    deadlocked once (every module downloaded, nothing ran). Shared constants live in
    `poiCategories.js` / `demandLevels.js`, not the hub. Tier 1 tests the pure modules
    without a map or a live app for exactly this reason.
15. **The 1-5 + "5+" load scale and the capacity maths live in `demandLevels.js` alone.**
    Seats + standing (area × 3) → total; the level bands partition `[0, T]` with no gap or
    overlap; a seats-only vehicle (`area = 0`) uses the 1-2-5 scale. A second copy of these
    boundaries is how one screen reads level 3 and another level 4 — never duplicate them.
16. **The day is solved ONCE; periods and profiles only re-time, never create or destroy.**
    `Σ periods = daily` and the daily total must not change when profiles are switched on
    (D10). `demandPeriods.js` times each leg by the DESTINATION's profile, never the home's.
    Blocks snap to the 96-slot grid at entry, so the editor shows exactly what is computed.
17. **Vehicle positions come from `vehiclePositions.js` only; loads join via `vehicleLoads.js`.**
    `busKinematics.js` must never place a vehicle (its second engine was deleted after Wave 4B
    measured it disagreeing on every route). A minute with no data is drawn hollow/grey, never
    green — green reads as "there is room". Scenario mode stores ONE `scenarioBase` plus
    top-level diffs (`scenarioStore.js`), never a full workspace copy per scenario, and is
    disabled in shared/locked views.

---

## 5. Data environment

- bbox shared by both datasets: north 55.4012, south 54.1960, west 54.4106, east 57.8418
- `ufa_osm_baseline.json` — 1101×671 cells, 9 values/cell (8 POI cats + residential
  share), row-from-south, 13.4 MB
- `ufa_population.json` — 4000×1405 cells, row-from-north, 11.3 MB
- **Never load these into a conversation.** Use jq/python for keys, counts, samples.
- Python env: pyarrow<26, geopandas>=1.0; ufa_osm.pbf (~400 MB) cached in ./cache/
- Ghost population: GHSL pop distributed to OSM cells; residential share splits effective
  vs ghost; ghost distributed to POIs by weight, falling back to a 3×3 neighbourhood,
  then dropped (no fake rural attraction). `state.ghostPopScale` is **eight divisors, one
  per POI category** (v6, 2026-02-11; was a single global 200 before v6). Read through
  `ghostScaleFor(category)`, write through `normalizeGhostPopScale()` on load — never index
  the object directly. See `AGENTS_HISTORY.md` §8 for the v6 migration checklist.
- Known asymmetry: Overpass fallback stops do NOT get ghost-pop distribution
  (raw × weight only). Baseline stops do. Documented in api.js.

---

## 6. Model defaults (state.js)

    weights: office 3.5, retail 2.0, factory 2.0, health 3.0,
             edu 4.0, park 1.0, culture 2.0, transport 5.0
    sliders: { b0: 1.5, b1: 1.0, b2: 1.3 }
    modelConstants: { speedKmH: 18.0, waitTimeMin: 1.5, gravityScale: 0.01,
                      observedTripKm: null, walkAccessKm: null }
                      (the last two are v14 additive/inert; null = "never measured",
                       read via walkAccessKmInForce() in demandwiring.js)
    ghostPopScale: eight divisors, one per POI category, each defaulting to 200 (v6)
    tripPenalty: { minKm: 0.4, fullKm: 1.0 }
    allocationSensitivity: 5      period: 'daily' (exists already — see open questions)

---

## 7. Smoke suite (run before every push)

This is the manual suite the browser harness cannot cover — behaviour a person has to look at.
Its last recorded full run was 2026-02-11, at the v2.3.12 release, against the 126-stop / 7-route
baseline export in TEST MODE: all ten checks passed, and 4, 6 and 7 were confirmed by the owner.
Run it before a push that touches the surfaces below; the harness counts are in the current-state
block at the top of this file.

1. Office weight 3.5 → 4.0, reload tab → persists. (Verified: UI and stored payload.)
2. Weight change with Office Attraction layer active → `[Grid overlay] Redrew poi_office (vN)`
   **and** a visible colour change. The message was lost in the map.js split and restored
   in 68b0176+; it only logs on a real repaint. Verify by comparing the overlay image, not
   just the message — the message proves the code ran, the image proves it painted.
3. Population inspector → reads `raw × resShare × 100`. Pick a point with a non-zero
   residential share; on a 0% cell the check is vacuous (it did read 0 in the last run).
4. Rename route with existing polylines → old key gone, polylines track new name.
5. Inspect Grid with "None" layer → toast `🔍 Inspect Grid — auto-selected Population
   layer` (id `_modeToast`, self-removes after 3 s) + layer auto-selects Population.
6. Segment editor via ✏️ → 2 red endpoints, no blue, green line.
7. Edit `A||W1` in Route 1 with W1 moved → Route 2's `W1||B` starts at new W1 and refetches.
8. Backfill is incremental. **Read the numbers correctly:** a weight or convention change
   legitimately invalidates every stop, so `N scanned, N updated, 0 unchanged` is a pass
   on the first run after a data/convention change. The incremental path is proven by a
   *second* run showing `N scanned, 0 updated, N unchanged`. After the linear-latitude
   switch (596d5bf) the first run rewrote all 118 stops.
9. Cold load → "Computing grids (X%)" busy label, UI responsive throughout. (Label
   verified; responsiveness not measured.)
10. Each of the three demand layers (Trip origins / Trip destinations / Trip density)
    renders an overlay with its own legend and quantile bins, and the zone inspector
    reports origins, destinations and total. Origins must work without the demand
    matrix; destinations and total require it.

---

## 7b. Local testing (Tier 1 and Tier 2)

Serve the clone — ES modules do not load from `file://`:

    cd ufa && python -m http.server 8000
    # http://127.0.0.1:8000/index.html    → app in TEST MODE
    # http://127.0.0.1:8000/devtests.html → logic tests

**Backend selector.** `firebase.js` imports both backends statically and dispatches
per call: `localhost`, any `127.x.x.x`, `0.0.0.0`, `[::1]`, or `*.localhost` →
`firebase.local.js`; any other host → `firebase.cloud.js`. Unknown hosts default to cloud, so a future deployment cannot
silently run on fake data. `?cloud=1` forces cloud on a dev host, for deliberately
testing real sharing/permissions against a throwaway workspace.

**Hard invariant (learned the hard way).** Never put a top-level `await` in a module
that participates in the import cycle `firebase.js → map.js → math.js → places.js →
firebase.js`. An earlier version used `await import(...)` to choose a backend and the
whole app deadlocked: every module downloaded, nothing ran, no error. Choose per call,
not per module.

**Tier 1 harness** (`devtests.html`) covers geo.js math (including the painted-cell lookup),
the population accessor, the baseline accessor, the workspace storage codec and its chunked
reassembly, name escaping, and the storage meter, plus the cell-geometry pins — **46
checks**, currently all passing. The
golden snapshot lives at
`dev/golden-accessors.json` and stores a 32-bit FNV-1a digest plus sums over a
96-point lattice (12×8, 0.37 nudge) spanning the real bbox, not the raw values: small
enough to review in a diff, still fails loudly if any sample moves.

Capture:  devtests.html?capture=1   → writes via dev/serve.py, else exposes window.__GOLDEN
Compare:  devtests.html             → 53 checks; a golden mismatch reports the sums
(The harness runs in the BROWSER, which stays the authority. Node is available since the owner
installed it on 2026-02-19 and is used only from `dev/` to link-check modules and run model
invariants before a commit — see §8g. The app itself still has no build step and never runs under Node.)

Full sampled values stay on `window.__CAPTURE` for diagnosis; results on `window.__RESULT`.
**This is the C2 gate**: refactor the accessors, re-run, and the digest must be unchanged.

`dev/serve.py` is an optional dev server that adds a `POST /__capture/...` endpoint so
the harness can persist goldens itself. Plain `python -m http.server 8000` works for
everything else. Note: Windows reserves some port ranges (8001 was refused with
WinError 10013), so pick a port that is actually free.

**Scale fixtures and measurement (2.3.13).** `dev/make_scale_workspace.py` generates
`dev/workspace_synthetic_1400_100.json` (1,400 stops / 100 routes) by cloning a real export
with offsets; the filename matches the `workspace_*.json` ignore rule, so it cannot be
committed. It clones `workspace_Baseline_model_2026-11-19.json` at the repo root by default
and takes `--base PATH` for another export — the baseline is user data, so on a fresh clone
the tool exits with that instruction rather than a traceback. `--names named` / `--names unique` write real-style Cyrillic names instead of
`Stop N` (`_named` / `_named_unique` suffixes, same ignore rule) — use those when measuring
anything that depends on names, because the default fixture is short ASCII. `--stops N`
scales the fixture (routes default to N/14) and writes `workspace_synthetic_<stops>_<routes>…`;
the 1,400 / 100 default keeps the old filename. Capacity numbers come from running that
through `dev/roundtrip.html?file=…` — a reproducible encode path — not from the live app's
autosave, which races hydration under headless virtual time (measured: sometimes it re-saves
post-backfill, sometimes not).
Dev pages: `dev/scale-lab.html` (payload / gzip / base64 / localStorage),
`dev/seed-local.html` (write a generated workspace into TEST MODE storage, `?file=` to use
another), `dev/scale-bench.html` (timings for grids, allocation and the full-size
save round trip), `dev/roundtrip.html` (calls the real `saveState`, reads the stored
envelope back and compares sha256; `?file=` selects another fixture, e.g.
`?file=dev/workspace_synthetic_1400_100_named.json`). `scale-bench.html` takes
`?file=` too, and `?sync=1` forces the synchronous grid path — headless Chrome with
`--virtual-time-budget` never schedules `gridworker.js`, so without `?sync=1` the bench
stops at the grid stage and reports nothing. `?sync=1` numbers are single-threaded upper
bounds, not the app's timings.

**Tier 2 caveats.** The local workspace is `ws_local`, seeded from `dev-fixture.json`
if present (export one from the live app and drop it in), else a blank template.
Console helpers: `__devStatus()`, `__devExport()`, `__devReset()`. The dev backend
duplicates the cloud post-hydration sequence by design — importing
`firebase.cloud.js` would open a real Firebase connection. **If the cloud hydration
order changes, mirror it in `firebase.local.js`.**

**Tier 3 — Job 1 (deploy verification).** A second Space named
`ufa-transit-flow-estimation-dev` produces the host
`dhyder-ufa-transit-flow-estimation-dev.static.hf.space`, which matches
`DEV_SPACE_PATTERN` in backendHost.js and therefore runs the LOCAL backend — safe by
default, no Firebase involved. The code is identical on both Spaces (routing is by
hostname), so there is no dev branch to keep in sync: push the same `main` to a second
remote. A differently named Space still works via `?dev=1`, which can never affect the
production host.

Rule to preserve: `isProductionHost` is checked FIRST and returns false for dev, so no
query parameter or pattern can make the live site serve local data.

**Publishing to a Space (verified 2026-02-10; remote renamed 2026-02-20).** Remotes: `origin` =
production, `dev` = the dev Space (was `staging`). Three gotchas, all hit and solved once:

1. Git Credential Manager (bundled with the app) overrides any stored credential, and
   `hf auth login --add-to-git-credential` does NOT write `~/.git-credentials`. Pass the
   credential at push time instead — this reads HF's own token file, so no secret ever
   appears in a command or a log:

       git -c credential.helper= \
           -c credential.helper='!f() { echo "username=dhyder"; echo "password=$(cat "$HOME/.cache/huggingface/token")"; }; f' \
           push dev main

2. **LFS history.** A fresh clone fetches LFS objects only for the checked-out revision,
   so pushing the branch fails with `(missing) ufa_osm_baseline.json`. Run
   `git lfs fetch --all origin` first (it pulled 104 MB / 7 objects).
3. **Unrelated histories.** A brand-new Space's template commit is not an ancestor, so a
   normal push is rejected. `--force-with-lease=<ref>:<expected-sha>` replaces it safely.

After the first push, later dev pushes are ordinary fast-forwards — `git push dev main`.
Production pushes are always a separate, explicitly authorised action.

**Tier 3 — Job 2 (cloud verification), DONE 2026-02-10.** A second Firebase project
(`ufa-transit-estimator-dev`) is selected by hostname via `firebaseProject.js`:
production host → prod project, everything else → dev project. `?cloud=1` on a dev host
therefore exercises the DEV project (green banner); without it the dev Space stays on
the local backend (red banner). Verified end to end: real login, workspace
auto-creation, and a save round-trip that was confirmed in Firestore via REST.

**Firestore rules.** Two files, **one policy.** `firestore.rules` = production,
`firestore.dev.rules` = the dev project's copy; they are behaviourally identical (verified
by diffing with comments stripped — only comments differ). Both now contain the 2.3.13.1
chunk rules, so the dev Space is a truthful rehearsal of production rather than a stricter
or looser variant. The set is the pre-2026-02-11 production rules plus 4 defect fixes, 2
hardening changes and the chunk rules; `dev/rules-test.py` proves behaviourally (11/11 base
checks + 6 chunk checks), including the two that were broken in production (invited editor
could never save; any signed-in user could seize any workspace). Rules live in the Firebase
console; they cannot be applied from here (no firebase-tools), so applying them is a
manual paste into each project — and a Space push never touches them, so a stale published
copy is always possible. **When editing one file, edit the other in the same breath.**

---

## 8. Known issues (live)

The resolved ones and the full decision log are in `AGENTS_HISTORY.md` §8. What is still true:

- **BUG-5 Overpass attraction parity** — an intentional design difference; it can surface in the
  stop popup.
- **BUG-8** — `ADMIN_EMAIL` is still a placeholder in `mirrors.js` (the rules reference
  `deniskhaidarov4@gmail.com`), and the Sortable CDN is pinned to `@latest`.
- **The "cloud workspace is empty, restore local backup?" confirm** fires for any workspace with
  zero stops, even when the save succeeded — it treats a legitimately empty workspace as data loss.
- **Gate (b) is open by design**: the department's observed `5+` rows are not in the repo, so unmet
  demand against real pass-ups has never been checked. No synthetic row may be substituted; the
  observation editor and the department's data are the prerequisites.
- **Route 74 cannot be covered** by the statutory limits on the baseline workspace (10 duties at
  648 min against 540+60). Named, never silently repaired — see the current-state block.
- **Calibration is out of 2.x** (owner: "we can't calibrate on a half-baked model"), so provenance
  badges are permanent, not scaffolding, and `uncalibrated` is the honest state of every magnitude.
- **The data-scavenging pipelines disagree about grid geometry** and must be revisited together, not
  patched in the app: the baseline pipeline cos-corrects its column count to ~200 m cells, the
  population pipeline uses uniform degree steps (55 × 95.5 m, 0.00526 km²). The app handles it
  correctly everywhere; the upstream inconsistency is a versioned data release when it is picked up.
- The 🐢 emoji is the Space's own emoji, not a status indicator.

---

## 8d. 2.4 design decisions — locked 2026-02-18

Agreed with the owner during the 2.4 planning conversation. **These are decisions, not options.**
Implement them; reopen one only with the owner, in writing, with a reason. The measured numbers
here are from this session and are reproducible (see the 2026-02-18 decision-log entries).

### D1. Every place both produces AND attracts, through the day  *(model upgrade, approved)*
Today only homes generate trips; every other land use is a passive magnet. 2.4 reverses that:
**every place type carries a daily profile of outgoing and incoming shares**, so an office
receives in the morning and empties in the evening, a home does the opposite, a park lives on
Sunday and is irrelevant on Tuesday. The shape of the day then falls out of the model instead
of being imposed by hand, and AM/PM come out *mirrored but not identical* for free.

*The trap this must not fall into:* a tour is ONE trip with two legs. Homes already produce the
morning leg and the office will now "produce" the evening leg — adding those together invents
a journey. The profiles **re-time** existing trips; they do not create new ones. Enforcement:
**the daily total must not change when profiles are switched on** (D10).

### D2. Time profiles are PULSES, not fixed increments  *(amended 2026-02-18: count is per-category)*
The editor assigns 100% of a category's outgoing and incoming trips to time blocks, like a
university timetable — not to 96 quarter-hour sliders.

**Pulse count is per category and adjustable, 1 to 16** (default 8). Some categories are
genuinely flat and need one block; some need fine structure. A uniform cap was the wrong shape.

**A "flat" category is ONE block, not a second data type.** There is deliberately no stored
`flat: true` flag: storage stays one list of blocks per category per direction, so there is one
code path, one editor, one validator and no migration to keep two shapes in sync. "Flat" is a
UI shortcut that writes a single block spanning a window, plus a button to make a category flat
over the service day. The label shown is "1 block, 07:00–23:00", not a bare "flat", so the
window is always visible.

**The window is the thing that must never be implicit.** A category spread evenly over 16 hours
(07:00–23:00) contributes 1/16 = **6.25%** of its day in the 08:00 hour; evenly over 24 hours it
contributes 1/24 = **4.17%** — a 50% difference in the peak-hour input, from a toggle that *looks*
cosmetic. So a flat block always carries an explicit start and end, and the editor displays the
resulting share for a chosen hour. There is no universal answer: a hospital or a three-shift plant
is flat over 24 h, retail is flat only over opening hours, a park only over daylight.
**Default flat window: 07:00–23:00 (16 h), decided by the owner 2026-02-18**, editable per category
and per day type, marked unsourced (D12).

**Minimum block length is 15 minutes** (one lattice slot, see D7). With non-overlapping blocks of
at least one slot, 16 blocks still cannot collapse into each other at the compute resolution.

The cap is a **capability, not a target**: the UI defaults to few blocks, because inventing 16
steps where the department knows only "morning / midday / evening" is false precision (D12).

### D3. Pulse timing can be set per CELL, inheriting by default
One university releases at 8:00, another at 8:50 — real, and currently unrepresentable. Every
cell **inherits its category profile**; individual cells can be overridden where reality
differs. The override pattern already exists in this project (`segmentOverrides`,
`placeNameOverrides`), so it is not new machinery. Cheap because the city is mostly empty:
**only 4,468 of 738,771 baseline cells contain any POI at all** (office 733, retail 2,454,
factory 1,472, health 739, edu 63, park 773, culture 329, transport 46).
*Planner value:* staggered opening times are one of the few transport levers that costs no
vehicles. "If the two universities start 50 minutes apart, does the peak flatten?" becomes
answerable, and is unanswerable in a model that treats a category as one block.

### D4. Day types are user-defined presets, and an overlay — never an edit
There is no fixed season × weekday matrix. A preset is a named bundle (which categories run,
their pulse shapes, what service runs, where the numbers came from) that the department creates,
saves, duplicates and deletes. A season and a day-of-week are the same thing to this model: a
named bundle of assumptions.
**Loading a preset must never overwrite the tuned weights or scales.** It sits on top for that
run. Otherwise a convenience feature silently erases the tuning that D11 says is the product.

### D5. Service: three modes per route, freely mixed, per day type
1. *Simple circulation* — one headway (whole day, or per band). The default.
2. *Band headways* — different headway in AM peak / interpeak / PM peak / night. How most real
   "simplistic" operations are actually described.
3. *Full timetable* — explicit departures, optionally per direction, for the routes the
   department has schedules for.
The owner has detailed schedules for **some** routes and headway rules for the rest, so mixing
is the normal case and must be supported from the start. All three expand into the SAME internal
departure list, so every downstream number (wait, capacity, span, vehicles needed) is computed
one way regardless of how the route was entered. Divergence between the cheap path and the
detailed path is the classic rot in tools like this; a single expansion is the defence.

### D6. Vehicle library, referenced by routes
A department-maintained list (name, capacity, optional seated/standing, note). Routes point at a
vehicle rather than carrying a bare number, so "we replaced the small buses on route 12" is one
edit affecting every route that uses it. `vehicleCapacity` per route was the 2.4.0 plan; a
library plus a reference supersedes it and should be built that way from the start.

### D7. Compute: the route split does not depend on demand volume — verified
Measured in `allocation.js`: the split is `logitShares(competitors.map(c => c.T), beta)` —
**in-vehicle time only**; the volume is multiplied in afterwards. So the expensive part (route /
stop-pair structure, journey times, choice shares) does NOT change during the day and is
computed once; applying N time slices is a multiply-accumulate per place pair. Therefore
**15-minute resolution does not cost 96×**. The one genuine multiplier is time-varying journey
time (congestion), which is handled with a handful of **congestion windows (≈4)** rather than 96
recomputations. Do not loop periods naively over the OD matrix.
**Two different things, two different words — do not conflate them.**
- A **block** (a pulse) is what the planner draws: "07:30–09:00 carries 60% of the outgoing trips".
  Blocks have arbitrary length and a per-category count of 1–16.
- A **slot** is the calculation grid: the 24-hour day cut into **96 equal 15-minute ticks**
  (24 × 60 / 15 = 96), "00:00–00:15", "00:15–00:30", … "23:45–24:00".

Blocks snap to slot boundaries **at the moment of entry**, and the editor displays the snapped
value, so what the planner sees is exactly what the model computes. (Storing exact minutes and
silently rounding later would recreate the display-vs-calculation divergence this project has
already been burned by — v6 and the painted-cell work both exist because of that class of bug.)
8:50 becomes 8:45; 8:00 and 8:50 remain distinct, and 8:50 and 8:55 collide.

Why 96 slots: every category, cell and day type is expressed on the **same** grid, so the model
can add them up and know exactly which slots the picture changes in. That is what bounds the
number of demand states at 96 regardless of how many blocks or per-cell overrides exist.
**This grid applies to DEMAND PROFILES ONLY.** Schedules are per-minute and exact (see D5):
1,440 departure slots, cost-free because they are arithmetic over routes rather than over the
origin-destination matrix. The owner's original "by a minute" requirement lives there, where it
changes a real number (waiting time from the actual departure list), not in the demand shares,
which no one can measure to a minute anyway.

Slot size is a **single constant**, so it is revisable: 5-minute slots (288) would allow finer
demand structure at up to 3× the state ceiling. Not adopted by default because demand data is
not that precise and the ceiling is what costs compute.

**Raising the block count does not raise the compute ceiling — the grid does.**
The number of distinct demand states is the number of lattice slots where at least one category's
rate changes, so it is capped at **96 by the lattice itself**, whatever the per-category block
count. Going from 8 to 16 blocks per category cannot make the day cost more than 96 states; it
only lets the day be *described* more finely inside that ceiling.

**Cost tracks blocks actually USED, not the cap.** This is the owner's "simplify the calculation"
instinct, and it is exactly right, but the lever is usage:
- a **flat** category is constant across every state → fold it into a scalar applied once, and it
  contributes **no boundaries at all**;
- a category **switched off** for a day type (D4) → skipped entirely;
- a 2-block category adds ~2 boundaries; only a genuinely busy 16-block category costs 16.
So a network where most categories are flat or 2-block costs a small multiple of a few states,
not 96. Heterogeneous per-category limits are **self-limiting for compute** — which is why leaving
the cap adjustable is cheaper than forcing a uniform 16.

### D8. Storage is not a constraint — measured
The whole 2.4 feature set costs roughly **50 KB compressed** into a workspace that is 66 KB at 126
stops and 988 KB at 2,400 stops (chunks already exist above 700 KB):

| Data | Compressed |
|---|---|
| 8 scales instead of 1 | < 0.1 KB |
| one category day profile, 96 values × in/out (continuous form) | 4.7 KB |
| **same profile as pulses (≤8/8) — the chosen form** | **0.6 KB** |
| 20 saved presets (pulse form) | ~12 KB |
| per-cell times for **every** POI cell in the city | ~17 KB |
| 40 vehicles + 20 service patterns | ~0.5 KB |
| full timetables for all 171 routes | ~2 KB |

### D9. Unmet demand is a first-class output, and a LOWER BOUND until reassignment
Capacity becomes real supply: departures in the band × vehicle capacity × target load factor.
Waiting time is **computed from the actual departure pattern**, not assumed: for a passenger
arriving at a random moment, expected wait = `Σ(gap²) / (2 × span)` over the band's departures.
That equals headway ÷ 2 for regular service and is *worse* for bunched/irregular service, which
a headway-only model cannot see.
Excess over capacity is reported as unmet demand per route, per direction, per band. Because
route choice and reassignment are deferred (owner: "routing choice will be addressed at some
point"), the leftover is labelled a **lower bound** — in reality some of those people would
divert rather than give up. Do not present it as a refusal count until reassignment lands.

### D10. Conservation is the gate on the whole day model
Switching time profiles on must **not change the day's total**. Periods redistribute trips;
they never create or destroy them. `Σ periods = daily`, and the daily figure must equal today's.
This is the single check that separates modelling from invention.

### D11. Calibration is phase 4+, not 2.3.14
Owner, 2026-02-18: the department wants **a tool it can tune itself**, not a pre-calibrated
product. So both the eight weights and the eight scales stay user-facing and free (see §8, the
design question is answered), and 2.3.14's purpose shifts from "produce calibrated numbers" to
"make every parameter tunable, traceable and honest about provenance".

### D12. Sourcing discipline — no invented data, ever
Temporal profiles, headways, span, vehicle capacities, per-route speeds and staggered opening
times are **department data, not code**. Anything the department has not sourced is exposed as an
explicit **placeholder with a provenance marker** in the UI, exactly as the trip rate already
carries `rateSource`/`rateDate`. Do not invent plausible-looking shapes and present them as
data; a 15-minute chart of guessed values is worse than four labelled assumptions, because it
looks measured.
Per-route speed in particular: ship the field **empty by default**, falling back to the global
18 km/h, unless there is a source.

### D13. Per-minute day animation — real positions, derived boardings  *(owner request 2026-02-18)*
The owner asked for a quasi-animation: snapshots of bus positions and boardings minute by minute.
Two halves, two different levels of truth. Keep them separate in the UI.

**Bus positions — REAL and cheap.** Once service exists (D5) a route has actual departure times,
a stop sequence and segment distances, so a vehicle's position at any minute is pure kinematics
(departure + cumulative travel time + dwell). It needs no demand model, no capacity, and no
per-minute recomputation of anything expensive. It is also the **best possible QA for schedule
entry**: if the buses do not move sensibly, the timetables were entered wrong. That is why a
position-only preview belongs in **2.4.1** with the editor, before any behaviour change.

**Boardings, loads and unmet demand — DERIVED, and must say so.** The model knows flows per
**block/state**, not per minute. A per-minute boarding figure is a block total spread across the
departures inside that block, i.e. a uniform-arrival assumption. That is legitimate but it is
interpolation, and an animation of 1,440 frames will look like 1,440 observations. Therefore:
- the transport control, the frame label and any export call it *derived from block totals*;
- the **scrubber carries tick marks at the block boundaries**, so the reader can see which moments
the model actually knows something at and which are interpolated;
- it ships **after 2.4.3**, because until loads exist there is nothing to animate.

**Rendering constraint.** Moving vehicles must go on ONE shared canvas layer with a cap and a
route/corridor filter, never as `divIcon`s — the 2,400-stop map is already at the canvas limit
(`CANVAS_MARKER_LIMIT = 300`) and per-frame marker churn is the worst case for it. Measure frame
rate at the 2,400-stop fixture before shipping; if it does not hold, thin the vehicles rather
than the stops.

**Free diagnostic.** The animation makes the global speed and dwell constants *visible*. Today
every hop adds `waitTimeMin` (1.5 min) as dwell, so a 30-stop route accumulates ~45 minutes of
standing time — defensible or not, nobody has looked at it. A moving-bus view shows immediately
whether that is plausible, which is worth having before 2.4.4 validates loads against observed
ridership.

### D14. Load is measured and reported on the department's 5-point scale  *(owner 2026-02-18)*
**The department's primary load data is categorical, not a passenger count.** That settles how
load must be *reported* and how validation must work. Use their scale; do not invent a parallel
one.

Given by the owner, with `S` = seats and `T` = total capacity (seated + standing):

| Level | Owner's wording | Band (proposed partition of `[0, T]`) |
|---|---|---|
| 1 | up to 1/3 of seats occupied | `0 ≤ L ≤ S/3` |
| 2 | between 1/3 and 2/3 of seats occupied | `S/3 < L ≤ 2S/3` |
| 3 | all seats are occupied | `2S/3 < L ≤ S` |
| 4 | all seats + about half of standing occupied | `S < L ≤ S + (T−S)/2` |
| 5 | maximal capacity | `S + (T−S)/2 < L ≤ T` |

**Bands CONFIRMED by the owner 2026-02-18** (the four questions are answered, do not re-ask):
1. **Level 3 = the band `2S/3 → S`**; **level 5 = the band `S + (T−S)/2 → T`**. The table above is
exactly the department's definition — the scale partitions `[0, T]` with no gaps or points.
2. **Standing capacity is derived at 3 persons/m²**, which is the department's standard. The vehicle
library therefore stores **seated count + standing floor area in m²**, not a standing headcount:
`standing = area × 3`, `T = S + standing`. The 3 pax/m² standard is one documented constant with
provenance (not a magic number buried per vehicle), so a future change to the standard is one edit.
A vehicle with `area = 0` (e.g. a coach) has `standing = 0` and can never exceed level 3.
3. **A level is observed on one specific segment**, and the segment is recorded with it. The model
reports **per segment**, so the comparison is like-for-like.
4. **Observations are per direction, per individual bus, per stop, at the moment of departure from
that stop.** That is the finest and most useful granularity available, and the model must match it
(see “validation granularity” below), not aggregate it away.

**The model's native unit is HEAD COUNTS. The level is a projection.** Owner's instruction: the
5-level values exist for **calibration and validation**, while **the model computes head counts**.
So the pipeline is always passenger count → level, never the reverse. Consequences:
- store and stream loads as passengers per segment per departure; derive the level for display,
  validation and the cap check;
- an observed level is therefore a **band constraint on a head count**, not a number: calibrating
  against it is fitting to inequalities, and a level-5 observation constrains the load only from
  below (`L ≥` the level-5 floor, true value unknown). This is the same censoring the roadmap
  already flags for annual ridership, now available per departure.

**A sixth observed value: `5+`.** The owner asked for it, and it is the single most valuable entry
in the whole dataset: **`5+` = the bus arrived already at capacity and people were left at the
stop** (as opposed to level 5, where it was full but boardable). So:
- level 5 and `5+` are *different observations*: 5 is a **load** state, `5+` is a **service
  outcome** — it is the only direct field observation of **unmet demand**;
- the model must therefore emit, per departure per stop, the **head count on arrival** and whether
  **unmet demand > 0**, so it can reproduce both 5 and `5+`;
- `5+` is a censored observation (head count ≥ T, unknown how far above), so it is a **lower bound**
  in calibration and never an equality target;
- this closes the loop the roadmap described as "pass-up / refusal counts at the worst stops, the
  only observable path to latent demand": the department already collects it, in categorical form.

**Validation granularity (2.4.4) must match the observation, not the period average.** Because an
observation is one bus at one stop, the comparison is per observation: for each recorded
(route, direction, stop, departure time) find the modelled departure nearest in time and compare
levels. This avoids aggregation bias entirely and makes the most informative diagnostic available:
**the load profile along a route for a single bus**, model against observation. If the modelled
peak sits at the wrong stops, the attraction/weight geography is misplaced, and no route-level
total would ever reveal that.

**Requirements this places on the data model (all in 2.4.1 / v7):**
- The vehicle library stores **seats + standing floor area (m²)**, with `standing = area × 3` and
  `T` derived. A single `vehicleCapacity` number cannot express this scale.
- The band boundaries are **their standard, not our magic numbers**: defined once in a pure module
  with a provenance note, shared by the report, the editor and validation, and pinned by Tier 1
  (bands must partition `[0, T]` with no gap or overlap, and a seats-only vehicle must never emit
  level 3 or 4 — **E4 superseded "caps at level 3" with the 1-2-5 scale, 2026-02-19**).
- `targetLoadFactor` (a 0–1 fraction nobody in a transport department thinks in) is replaced by
  **`targetLevel` (1–5)** as the user-facing planning threshold. A numeric load factor stays
  internal for the later vehicle-km and cost work.

**Three concepts the scale lets us keep separate — do not conflate them:**
- **Physical capacity = level 5.** Beyond it people cannot physically board. **Unmet demand is
  defined here and only here**, and `5+` is its observation.
- **Target level = policy** (e.g. "we accept up to level 3"). Above it the service is
  unacceptable but people still board. This drives **vehicles needed**, not unmet demand.
- **Observed level = the department's calibration data.** This is the validation target.
Conflating the second and third would overstate unmet demand (counting "crowded but boarded" as
"left behind"); conflating the first and second would hide the difference between a service
quality failure and an operational one.

**What this does to validation (2.4.4).** A categorical observation cannot support a percentage
error or a regression. The honest comparison is:
- **level agreement** (predicted level = observed level) as the headline number, computed **per
  observation**, not per period;
- **±1 level agreement** as the tolerance band, because "about half of standing" means field
  observation is itself approximate;
- **`5+` agreement reported separately**: did the model refuse people at the same stops and
  departures where the department observed pass-ups? This is the strongest available test of the
  capacity regime;
- a **confusion matrix with band widths shown**, so a level-4 match (a ~37-passenger band) is not
  mistaken for the precision of a level-3 match (~8 passengers);
- **saturation detection**: the fraction of departures the model puts at level 4–5 and at `5+`,
  compared with observation. Per ROADMAP 2.4.4, this is the gate that decides whether reassignment
  work is premature.
**The 2.4.4 gate is therefore restated:** the model must reproduce the *observed level* on
unsaturated routes to within ±1, reproduce **`5+`** where the department observed pass-ups, and
correctly identify the routes known to be saturated without systematically under-predicting them.

**Cross-check the data gives us for free.** An observed level ≥ 4 is impossible without standing
room, so a route observed at level 4–5 or `5+` whose assigned vehicle has `area = 0` is a data or
assignment error. Surface it as a diagnostic rather than silently mapping it to level 5. Also:
if most routes come in at level 5, that independently confirms the saturation/censoring caveat
(observed ridership is clipped by the fleet, so annual totals are a weak demand target).

**Honesty caveat.** A level rendered to 3 significant figures would imply precision the model does
not have until calibration (phase 4+). Always show the level **next to the underlying passenger
number**, and mark the pair as uncalibrated.

---

## 9. Open questions

Live as of the 2026-12-13 audit. Answered questions and the 2.4 brief that used to sit here are in
`AGENTS_HISTORY.md` (Part H).

- **Whole-day solve time `M`** — never read out. It is needed to replace the 6.6x per-period cost
  claim, which describes code that no longer exists. The per-window figures are measured:
  185 / 174 / 170 / 165 ms.
- **Citywide moved-vs-potential share** — the popup prints it per cell; nobody has totalled it on
  the real workspace.
- **Factory attraction is data-starved, not weight-starved** — measured at the motor works: 63
  factory POI units against 1,461 retail within 2 km, so factory is 6.8% of local attraction even at
  weight 9; a weight of ~90 reaches parity. The structural fix is an industrial-AREA channel in the
  data pipeline, which is a versioned data release, not an app tweak.
- **Route 74's coverage** — needs a designated relief stop or another vehicle. An owner decision,
  not a code defect (see the current-state block).
- **Gate (b)** — the department's observed `5+` rows. The observation editor exists; the rows do
  not, and none may be invented.
- **Parity** — production `124bf57` (schema 29) against dev (schema 29, 17+ commits ahead:
  Wave 13/14, Charts rebuild, audit fixes). Both schemas match; the gap is features, not
  shape. Promoting production is a separate owner act that needs its own sentence; a worker
  brief that depends on Wave 13/14 or the Charts rebuild has to run on dev.

---

## 10. Where the rest lives

- **`AGENTS_HISTORY.md`** — the `§8` decision log (newest first), the `§8b`/`§8c` storage and
  inspection records, the `§8e`/`§8f` session logs for 2.4.1–2.4.3, the wave logs and pit stops, and
  the pre-2026-02-24 status narrative. Append new decisions **there**, not here: this file states
  what is true now, and history is what it took to get here.
- **`ROADMAP.md`** — what the software has to become, version by version, plus the current-builds
  table and the cross-version gates.
- **`DEMAND_MODEL.md`** — the design and implementation note for everything that produces a number
  a planner will quote: units, the demand model, periods/waiting/dwell, baselines and acceptance
  gates. Read it before changing any of those.
- **`README.md`** — the front door: what the tool does, how to run and check it, and the status of
  the two builds.

