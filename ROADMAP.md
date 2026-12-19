# Roadmap

What the software must become, version by version. Housekeeping and current
invariants live in AGENTS.md.

---

# Part 1 — What this tool has to become

Five questions, in dependency order. Each is worthless until the one before it holds.

**1. "Is this the right kind of number?"** ✅ *Answered by 2.3.12.* The model used to compute
coverage potential — how much trip opportunity a route could serve — and present it as
demand. It now counts person-trips, conserves them, and partitions them across routes. The
old measure survives only as a labelled accessibility output.

**2. "Can it hold our actual network?"** ← *2.3.13, next.* ~100 routes, ~1,400 stops. Today
the workspace is a single Firestore document capped at 1 MiB, which breaks at about 470
stops. No amount of modelling matters until this holds.

**3. "Is the magnitude right?"** *Deliberately last — at 2.3.14.* Weights and
`ghostPopScale` are defaults, and most routes run at capacity so observed ridership is
censored by the fleet. Calibration needs the real network loaded first. Until it lands,
report magnitudes as uncalibrated, because they are.

**4. "What does it cost to serve?"** Peak directional load per route per period against
vehicle capacity: vehicles needed, and the routes that are under- or over-resourced.

**5. "What changes if we do X?"** Move a route, add a vehicle, shift a headway, see the
delta. Scenario comparison is what turns a picture into a decision aid.

Everything else — dashboards, localisation, publishing — is downstream of these.

---

# Part 2 — The next five versions

## 2.3.11.6 — Structure for time  ✅ **SHIPPED in v2.3.12**
*No new visible feature. This is what makes 2.4.0 possible without a rewrite.*

**Must contain**
- C2: the three grid accessors go through `getCellIndexAt` for the centre cell, then
  iterate the 400 m ring. This is a *prerequisite* for period-aware grids, not tidying.
- C1: `map.js` split into layers / interaction, so period rendering can add overlays
  without touching 38 KB of mixed concerns.
- C3, C4, C7: layer-key helpers, inspector formatting, and the interaction-mode store that
  A10's auto-layer-select becomes a subscriber of.

**Done when** the 25 logic checks pass with an unchanged or deliberately recaptured
golden digest, all 9 smoke tests pass, and the behaviour change is documented. C2 ships
before C1 — it is narrow and gated; C1 is the risky half.

**Status 2026-02-11:** C2 complete. The three accessors share
`geo.forEachCellWithin400m`. The spatial audit measured a worst-case **5.19 population-
cell / 2.48 baseline-cell** Mercator-vs-linear row drift (≈0.50 km) at lat 54.7429,
larger than the 400 m access radius. The audit led to switching data accessors and the
population→baseline mapping to **linear latitude** rows. Golden recaptured (`120dccab` /
`ce8eb676`) and both baselines re-recorded.

C1/C3/C4/C7 also landed on 2026-02-11: `map.js` is now a façade over `mapLayers.js`,
`mapInspector.js`, and `mapInteraction.js`; layer keys live in `layerKeys.js`; the
interaction-mode store lives in `interactionMode.js` with A10 auto-layer-select as a
subscriber. Tier 1 is **25 checks**. The structure work and the 2.3.12 code-side work
are committed together as **`596d5bf`**. A fresh local boot hydrates and renders the
demand layer; the full 9-test smoke run is still the pre-production gate. The commit
is pushed to the dev Space (`staging/main` = `68b0176`); production remains `1b4f978`
and waits for a separate, explicitly authorised promotion.

## 2.3.12 — What the model actually counts  ✅ **SHIPPED 2026-02-11**
*The most consequential release on this list, because everything downstream inherits the
definition of the quantity being computed.*

**What shipped.** Conservation identity asserted (productions = population × rate, matrix
rows conserve origin tours, shares partition to 1); production-constrained tour core; demand
zone layer with origins / destinations / total views; ``?legacy=1`` keeps coverage as a
developer comparison; coverage relabelled everywhere. Tier 1 went 12 → 29 checks.

**Two things this release taught, worth keeping:** the Mercator row convention survived in
*three* separate places (data accessors, painting, zone construction) and each one had to be
hunted down separately; and anything computed inline and untested is where it hides. Both
new mappings are now exported pure functions with harness checks.

**The problem, stated plainly.** The model currently computes *possible trips by route* —
how much trip potential a route could serve — and presents it as demand. Those are
different quantities, and the mismatch is structural, not a tuning error:

- Potential is accumulated per route, so a trip opportunity served by three routes is
  counted three times. Real demand counts the person once.
- Nothing anchors the total to the population, so the sum grows with network density rather
  than with how many trips people actually make.
- The result is inflated to the point where capacity analysis is meaningless: add a
  capacity model to inflated demand and every route is over capacity, which describes the
  arithmetic rather than the city.

**Must contain**
- A named, single definition of the quantity being computed: **person-trips per day** — and
  a separate, clearly labelled *coverage potential* metric if the old number is kept (it is
  a legitimate accessibility output; it is just not ridership).
- A **conservation identity**: Σ OD demand = population × trip rate, per period. The model
  must be unable to produce demand out of nothing.
- A **constraint regime**, chosen deliberately: production-constrained (trip ends fixed,
  attractions scaled) or doubly-constrained (productions and attractions balanced by
  iterative scaling). Doubly-constrained is the standard choice for a city with known
  attraction sizes; say which and why.
- **Assignment that partitions rather than accumulates**: for each origin-destination pair,
  route shares from the logit must sum to 1. A trip is assigned to exactly one route.
- Spatial audit: measure Mercator-vs-linear row drift. **Done 2026-02-11** — BUG-1 closed
  by switching to linear latitude indexing, with the golden and baselines re-recorded.

**Gate (new, and cheap to enforce)**
- Σ route ridership ≤ population × trip rate, always, and ≥ that figure once unserved
  demand is added back.
- Per OD pair, assigned shares sum to 1 within tolerance.
- These belong in the Tier 1 harness as assertions on the allocation module.

**Done when** the totals reconcile against population × trip rate, the old inflated figure
is either gone or renamed, and no output anywhere is called "demand" unless it is one.

**External input needed:** the anchor for the conservation identity — a trip rate (trips
per resident per day) or a total daily person-trip figure.

**The trip rate is a parameter with a range, not a constant.** Several conflicting estimates
is the normal state of this number, not a data-quality failure. Handle it as follows:

- **Scale invariance is the escape hatch.** The trip rate multiplies every flow uniformly.
  Route rankings, relative load, and the shape of the network are unaffected by it. Only
  absolute magnitudes move. So the model is usable for relative questions before this is
  settled, and the roadmap must not block on it.
- **Never report a single absolute figure.** Report a band: low / central / high trip rate,
  with the outputs that depend on it shown across that band. A point estimate here is
  indefensible under questioning.
- **On a saturated network, observed ridership cannot settle this.** Served trips are capped
  by the fleet, so annual totals measure supply, not demand. Conflicting trip-rate estimates
  are the expected consequence — nobody can observe latent demand directly.
- **The one identity that can settle it:** `served + refused = latent demand`. Even partial
  pass-up counts at the worst stops bound the trip rate from below. This is the highest-value
  data acquisition in the project.

**Status 2026-02-11:** code-side complete and committed as `596d5bf`. Demand is the
primary allocation, coverage is labelled as coverage, conservation balances, and
route/stop-pair shares are now pure partition helpers with Tier 1 assertions. The
coverage modal IDs were renamed. The demand-zone heatmap now exposes three latent views:
origins (production), destinations (attraction), and total trip density; one attracted
tour contributes an arrival and a return departure at the attraction end. Destination
density uses all demand-core destination shares before access filtering; the eligible
subset feeds the matrix and diagnostics. The only open
item is external: a sourced trip-rate / anchor band. Current test count is **25**.

## 2.3.13 — Scale readiness  ✅ **SHIPPED to production 2026-02-11 (tag `v2.3.13.1`)**
*One release, not four: storage, chunking, meter, click fix and harness shipped together.*

**Status: released to production (tag `v2.3.13.1` on `64dcdf0`; both remotes now at
`5db4a36`, which adds only the documentation and rules-comment corrections after it),
verified on the live production URL (46/46, goldens `120dccab`/`ce8eb676`, `__firebaseInfo`
cloud/prod, no TEST MODE banner). The Firebase rules are published on BOTH projects and are
behaviourally identical — dev validated them first (six chunk checks + one real sharded
save/reload), then the owner published the same set to production. Nothing is left
unpublished. Outstanding only: `dev/rules-test.py` re-run with a fresh password after the
stale `rules-test-*` accounts are deleted.**

**The blocker, measured.** A workspace is one Firestore document, and the limit is 1 MiB.
From the 126-stop export: 729 B per stop, 868 B per segment, with `segmentCache` at 63% of
the payload.

```
 126 stops -> 0.27 MiB   fits
 500 stops -> 1.08 MiB   already over
1400 stops -> 3.03 MiB   ~3x over
```

Save breaks somewhere around **470 stops**. Local TEST MODE does not rescue it either: it
keeps the workspace *and* a rolling backup in `localStorage` (~5 MB per origin), so the full
dataset cannot even be rehearsed locally at ~6 MB.

**Must contain**
- Storage that survives ~1,400 stops and ~100 routes. Two routes: compress the payload
  (gzip + base64, ~4–5×, one function each way, needs a schema bump and migration) or shard
  into a chunk subcollection (no ceiling, but rules changes and multiple round trips).
  Compression fits at ~800 KB base64 for 3 MB raw — workable but tight. Decide with numbers.
- A bulk load path. 1,400 stops cannot be typed: generate a workspace JSON from the Python
  pipeline and Import it, tested at full size.
- Measured performance at size: cold load, save latency, allocation with 100 routes.
  Nothing is currently measured beyond 126 stops.

**Done when** a 1,400-stop / 100-route workspace saves, reloads and computes without hitting
any limit, with timings recorded rather than estimated.

**Status 2026-02-11 — implemented and measured locally; cloud write still unverified.**
Measured on `dev/workspace_synthetic_1400_100.json`, generated from the real export by
cloning it 11× with offsets (real polylines, 1,400 stops, 100 routes, 2,323 segments):
3,229,143 B raw → 398,273 B gzip → 531,032 B gzip+base64 (50.6% of 1 MiB). The app's own
payload saved as a **536,880 B** envelope (51.2%), and full-size save→read→decode plus
stored→hydrate→payload both matched by sha256 (`da235f9b…`) and were byte-identical.
Timings: encode 67 ms, decode 37 ms, save 1,177 ms wall (incl. the 1,000 ms debounce),
cold load 8,099 ms (126-stop control 4,584 ms), grids 2,008 ms, allocation 3,606 ms cold /
321–339 ms warm. Tier 1 is 32/32 with goldens unchanged.

Storage decision: **single-document gzip+base64**, because the measured envelope is half the
limit and sharding would add a rules path for no byte benefit. A real dev-Firebase write is
the one remaining check; the browser tooling available to this session denied cloud calls and
no dev credentials were available. Local commit **`55f1a85`**; the dev-Space push was also
refused by tooling, so neither Space has this yet. Bulk load was verified: Import accepted
the 3,229,143 B JSON and hydrated 1,400 stops / 100 routes.

**Stop names, measured 2026-02-11 (same day, follow-up).** The fixture above uses short ASCII
names (`Stop 1 (synth 3)`); real OSM names are Cyrillic, longer and shared between
opposing-direction stops. `dev/make_scale_workspace.py --names named|unique` generates both
cases, measured through the app path:

| names | app payload | stored envelope | % of 1 MiB | round trip |
|---|---|---|---|---|
| ASCII, today | 3,229,098 B | 536,880 B | 51.2% | sha256 equal, byte-identical |
| Cyrillic, shared | 3,259,393 B | 568,780 B | 54.2% | sha256 equal, byte-identical |
| Cyrillic, all distinct | 3,271,152 B | 576,072 B | 54.9% | sha256 equal, byte-identical |

So names cost ~3% of the envelope and the design holds; the limit is only reached at ~320
average characters per name, which is 450 KB of names alone.

**Capacity, measured (worst case: every stop a distinct Cyrillic name).**
`--stops N` scales the fixture; envelope through the app's encode path:

| stops | routes | envelope | of 1 MiB |
|---|---|---|---|
| 1,000 | 71 | 400 KB | 38% |
| 1,400 | 100 | 576 KB | 55% |
| 2,000 | 143 | 811 KB | 77% |
| 2,400 | 171 | 988 KB | 94% |
| 2,800 | 200 | 1,149 KB | 110% (over) |

~400 B per stop in the envelope => **hard ceiling ~2,550 stops / ~180 routes**, safe line
(900 KB) at ~2,180 stops, i.e. the 1,400-stop target sits 1.8x inside the cap. A real load
saves smaller than the fixture (post-load backfill recomputes floats finely): 449,552 B
(43%) at 1,400 stops, so the ceiling above is conservative.

**The budget is now visible in the app.** A `Workspace size` meter sits under the workspace
selector (`storageMeter.js` + `describeStorageUsage()`), showing bytes, percentage of the
1 MiB document cap and remaining headroom; amber past 900 KB, red at the cap. Wired to both
backends on save and on load.

**Export/import were checked against the chunked shape (2.3.13.1).** Export writes the
payload JSON, not the envelope, so it never contains chunks: at 3,200 stops / 229 routes it
produced a 15.3 MB (pretty) / 7.47 MB (compact) file whose compact hash equals the stored
manifest hash, and re-importing that exact text rebuilt a **byte-identical** payload that
re-saved as 3 chunks. Shrinking back to an empty workspace returns to one document and leaves
no orphan chunks. `__devExport()` was returning the raw `data` field and produced "null" for
chunked workspaces; it now returns the payload.

**Storage ceiling removed (2.3.13.1).** A workspace above 700 KB of envelope is now split
across `workspaces/{id}/chunks/{seq}` (manifest on the workspace document, one atomic batch,
same sha256 gate), so the 1 MiB cap applies per *chunk*, not per workspace. Measured through
the app's save path: **3,200 stops / 229 routes = 1,312,098 B in 3 chunks**, sha256 equal and
byte-identical in and out, hydrate-from-stored equal. Parts are 600 KB, so the cap is per
document: at the measured ~410 envelope bytes per stop, **one part ≈ 1,460 stops**, and the
400-chunk atomic-batch guard (≈580,000 stops) is the only structural ceiling left. There is
no practical workspace size limit. What binds instead, measured 1,400 → 3,200 stops: cold
allocation 3.0 → 5.5 s (7,936 → 11,064 place pairs), warm 256 → 593 ms, grids ~2 s
(grid-bound, constant), parse 18 → 37 ms. TEST MODE is the tighter local
path: it keeps the backup envelope *and* the chunks in localStorage, so a 5 MB-quota browser
tops out near ~2,800-3,000 stops even though the cloud has no ceiling (arithmetic from the
two writes, not measured on a 5 MB browser). The sidebar meter says `1.6 MB · 3 chunks` for a
sharded workspace and only warns past 100 chunks (load cost) — it can no longer report a
healthy chunked workspace as "over the limit" (2.3.13.2). **Chunk rules are published on BOTH
projects** and are behaviourally identical; dev exercised them first (six chunk cases plus one
real sharded save/reload), production followed on the owner's deploy. The one number here that
has not been measured is the 20-document-access cap on a very large sharded save (every chunk
write resolves its parent with `get()`); it only becomes reachable past ~20 chunks, so test it
before quoting a ceiling. Names did expose a real display
bug: they were going into `innerHTML` unescaped, which is now fixed with `escapeHtml()`
(invariant 10 in AGENTS.md). Tier 1 is **42/42** (the 35 at the time of the escaping work,
plus 5 chunk reassembly checks from 2.3.13.1 and 2 meter checks from 2.3.13.2). The
`golden / baseline accessor` digest that was failing was a stale snapshot — but NOT in the way
that passage once claimed. The recapture to `4b1a5878` was wrong and was reverted before
shipping (`8fa3193`): the baseline path is byte-identical between `bf51abd` and the tip, two
fresh captures on a clean port both give `ce8eb676`, and the live production harness now
reports `ce8eb676`. The old "the 400 m ring change moved the attraction floats" story does not
reproduce. **Solved 2026-02-18:** it was never a stale module cache — `4b1a5878` is exactly
what the main-thread sync fallback computes, because that path read the residential-share
column at float64 while the worker reads it at float32 (2 of 96 samples, max delta 3.9e-8).
Both captures were real; they were taken on different compute paths. Fixed in `baseline.js`
by matching the worker's rounding, with the golden left untouched (`46/46`). Golden is
`ce8eb676`.

## 2.3.14 — Numbers you'd defend  *(DEFERRED TO PHASE 3/4 — owner, 2026-02-19)*
*Calibration. Deferred by decision, not by accident: it needs the real network loaded. Until
it lands, every magnitude the tool reports is uncalibrated — defensible in structure, not in
scale. Say so before quoting a figure.*

**Owner, 2026-02-19: "Calibration is deferred to phase 3 or 4, we can't calibrate on a half-baked
model."** That is the ruling in force, and it is stronger than the 02-18 note below because it names
the reason: tuning weights against a model that is still missing capacity, unmet demand and
reassignment would fit parameters to a structure that is about to change. Consequence for everything
before it: **provenance badges are permanent, not scaffolding** — "uncalibrated" is the honest state
of every magnitude for the whole of 2.4 and 2.5, and the 2.4.7 tabs must carry it, not hide it.
Validating against observed LOADS (2.4.4) is unaffected: that checks levels against what the
department measured, which is not calibration and does not need the model to be finished.

**Correction 2026-02-18 (owner):** calibration is **phase 4+, not 2.3.14**. The department wants
a tool it can tune itself rather than a pre-calibrated product, so this version's purpose shifts
from "produce calibrated numbers" to "make every parameter tunable, traceable and honest about
its provenance". Nothing below is wrong about *how* to calibrate; it is wrong about *when*.

**Must contain**
- Calibrate category weights and `ghostPopScale` against observed annual ridership.
  **Censoring caveat:** most routes run at or near capacity, so observed ridership is
  clipped by the fleet, not by demand. Fitting to those figures pulls the model *down* — it
  would reproduce crowding instead of latent demand. Calibrate on unsaturated routes and
  treat saturated ones as lower bounds (`observed >= capacity`), never as targets.
- Temporal profile **data only** — `{ am, midday, pm, evening }` per category, and
  `getAttractionMass(stop, period = 'daily')` returning today's value exactly for 'daily'.

**Done when** predicted vs observed annual ridership agree within an agreed tolerance on the
*unsaturated* routes, saturated routes are only ever improved on (never under-predicted),
and the period argument is in place but changes nothing.

**External input needed:** defensible temporal profiles per category. `{ am: 0.1, midday:
0.4, … }` are planning assumptions, not code — they need a source. Ducking this turns 2.4.x
into guesswork with a UI.

## 2.4 delivery plan — agreed 2026-02-18

2.4 is too large to ship as one release, so it is split by *what a slice can be verified on*,
not by theme. Two patterns already paid for themselves here and are reused: a **persisted-shape
slice** (schema first, behaviour unchanged, backwards compatibility as the gate) followed by a
**behaviour slice** (measured before/after). v6 and the 2.3.13 storage work both shipped that way
with no surprises.

| # | Slice | Persisted shape | The gate that must pass |
|---|---|---|---|
| 2.4.0 | **Per-category ghost scale** ✅ shipped | **v6** | old workspace loads identical; both goldens unchanged; 53/53 |
| 2.4.1 | **Day + service data model and its editors** ✅ **shipped to the dev Space 2026-02-11 (`83370e6`), verified there**: pulses, day-type switches over a named pattern library, **per-place timing overrides** (cell stagger), **vehicle library (seats + total capacity; standing is derived, never stored)**, per-route service (**3 modes**: headway, full timetable, and **fleet-derived** added 2026-02-19 in `a000978` — the depot states its bus count and the headway is `cycle / buses`, derived on every read, never stored; schema **v11**), **per-segment travel times** shared across routes, **turnaround time at each terminus**, and the fleet a frequency needs (both directions). **No model behaviour change.** Includes a **bus-position preview** (schedule + kinematics only) as entry QA. **Patch 2.4.1.2 (commit `2afc3a2`, local only, not pushed)** follows it with five defect fixes — spoon-route ridership, editor cursor, heatmap tail contrast, stop icons, desire lines; see the `AGENTS_HISTORY.md` decision log | **v7 → v8 → v9 → v10** (one bump per added field group) | old workspace loads identical; the editor round-trips every mode; **no model number moves**; entered schedules visibly produce sensible vehicle movement. **Owner click-through found three real defects, all fixed and pinned**: the cycle was doubled, return trips were invented, and the departure end stop's standing time was dropped (corrected again: both ends now count once). Bus markers made larger than stops/waypoints |
| 2.4.1.2 | **Owner-reported patch + fleet-derived service** ✅ **shipped in v2.4.1.3 (production)**: five reported defects (spoon-route ridership, editor cursor, heatmap tail contrast, stop icons with inventory off, desire lines), blocks listed in time order with the non-overlap rule stated, and a third service mode where the BUSES are the input and the headway follows from the route's own cycle (headway = cycle ÷ fleet). | **v11** (one additive field) | old service round-trips unchanged; departure list byte-identical across the bump; the fleet headway follows a link-time or terminus-dwell edit |
| 2.4.2 | **The day reaches the model** — ✅ **SHIPPED in `v2.4.2` (production + dev, `82eb4a1`, schema 14) 2026-02-19.** Landed: the period clock and per-period split (`4288db9`, `c34f68c`); departures believable at the window edge (`1ef9bc0`); **per-period ROUTE choice** — waiting is the exact weight `E[exp(-β·wait)]` from each route's own departures inside the window, a route with no reachable departure leaves that window's choice set, and the allocation cache signature now includes the services (`207ebbb`); **dwell from the riders at each stop** — per run, per stop, split by the route's fare-collection mode, applied as one refinement pass (more riders → longer dwell → fewer riders is self-limiting), terminus dwell additive to the operator's standing time (`04f080a` v12, `48c8aa7`); the **period selector** (`e4a873d`); the **coverage/captured/riders ladder** with the demand on/off toggle removed (`38b3148`); the **partner view** as its own layer rather than a fourth heatmap mode (`632895d`); and the travel-time decay slider finally reaching the demand model (`4e0cf04`, inert at its default). **Still outstanding: (1) a RIDER-scale before/after for period route choice — the shifts are measured on the coverage matrix, whose shares and ordering transfer but whose absolute figures do not; (2) the per-period cost re-measured against the new behaviour, which now does TWO solves per window (dwell refinement) and a third for the coverage rung, so the earlier 6.6× baseline no longer describes the code.** | **v11 → v12** (dwell: `fareCollection` per route + the dwell fields; migration is a pass-through plus the shared normaliser, departure list byte-identical) | **daily total unchanged** ✅ (periods sum back to the day, worst cell error 0; goldens `120dccab` / `ce8eb676` unmoved); AM/PM volumes still need the department's profiles, while route PREFERENCE now differs by period as §8d(4) required |
| 2.4.2 (gate) | **VERIFIED 2026-02-19** — owner click-through on the dev Space passed ("Looks ok"), and the owner measured the per-period solve cost: **185 ms morning, 174 daytime, 170 evening, 165 night**, flat across the day as it should be | | | earlier gate: owner-run `devtests.html`: **119 passed, 0 failed**, goldens unchanged (`popDigest 120dccab` / `baseDigest ce8eb676`); `node dev/verify.mjs`: 67 modules link, 5/5 invariants |
| 2.4.3 | **Service reaches allocation — ON THE DEV SPACE 2026-02-19, commits `74e9e9c` + review fix `417f7b6` + per-stop In/Out follow-up `62eeaaa` + row-arithmetic fix `4785167` + per-stop clock `44dcd01` + every stop shown `512ae65` + riders alight where they boarded `6ded4b5` + no-service routes leave the choice set `4f3b1ff` + loop stops counted once `8a31a69` + the day type named in the no-service refusal `56679ed` + the integration review's clock-rule fix `ceff180` (**pushed to the dev Space 2026-02-20 `417f7b6..ceff180`; dev and local are level**). Production still `v2.4.2`.** The Places layer had already landed (`4816a2c`); this slice closes the gap the row named: **capacity is an input and unmet demand is an output per departure per stop**. `capacityLoads.js` (pure) turns a window's stop flows into a head count per departure per stop, the department's level, and the passengers refused — lower bound, with reassignment still 2.4.5; `allocation.js` hands the solver's own window and departures to it; `routeCapacity.js` takes capacity from the vehicle library and the fleet from the existing `routeFleet()`; the figures are published in the **existing route-insights panel** with an `uncalibrated` badge. **No schema bump (stays 14), no solver change, no number moved.** Integration review re-ran everything and fixed one defect: the panel printed "Whole day" over a peak window because the window name came from an optional argument the panel never passed (`417f7b6`); it is now derived beside the numbers. Full record in `AGENTS_HISTORY.md` §8f | **—** (no persisted shape changed) | **(a) PASS** — 10 vs 80 min headway at equal 60-min ride: **87.0% / 13.0%** (time-only control 50.0/50.0). **(c) PASS** — 72 vehicles / 8,906 head counts: bands tile `[0,T]`, seats-only never emits level 3 or 4 (E4's 1-2-5 scale). **(d) PASS** — suite **135/135** after the follow-ups, and served = assigned exactly across the ladder after `4f3b1ff`, goldens `120dccab` / `ce8eb676` unmoved, four windows' boardings equal the daily float exactly. **(b) NOT SHIPPED** — the department's observed `5+` rows are **not in the repo**; the owner must supply them, and no synthetic check was substituted. **Post-release gate to report (production since 2026-02-20):** the model saturates 39/74/75 in the morning peak (**48.8–55.4% left behind**, re-measured on `8a31a69`; the first build's 22.7–27.5% was flattered by riders alighting who had been refused upstream, and 74's figures were inflated by a loop leg counting its stops twice) and not 226 (2.5%), but whether those match the department's known-crowded routes is department data and must be checked per observation before 2.4.4 proceeds. Route 3 is undescribed in **both** workspaces (the owner's own `workspace_My_First_Workspace_2026-11-22.json` carries `service: null` for it too), and the 🕐 Route service dialog opens such a route on a full default draft, so it reads as filled — a Save there would describe every route in the list at 15 minutes, which is invented service; open for 2.4.4 (`56679ed`) |
| **2.4.3.1** | **Patch — the six things the owner found on the dev build (2026-02-20).** (1) **Stops are icons again**: the bulk canvas inventory drew plain circles (`774dae9`'s lag fix) and they were confusable with waypoints; the canvas now paints the SAME bus/tram SVG as the divIcon (one artwork, two renderers) and is still one canvas above 300 stops. (2) **Segment loads are carried riders**: the column is the head count the buses actually carry across each link, summed over the window's departures (tooltip shows the assigned demand), not the capacity-free allocation. (3) **Load Flow is a load level**: the map paints each segment by the AVERAGE on-board level over the window, using the vehicle's own 1–5 bands and the same colours as the bus markers; no bus in the window is grey dashed, never green. (4) **Share is computed from floats**: the OD matrix divided two independently rounded integers, so a real 0.5–2% share showed 0 and some cells exceeded 100% (then clamped); on a 3-route pair the shares now read 97.5 / 0.4 / 2.0 and sum to 100 (11,860 cells checked, 0 above 100). (5) **Default decay is the peaked form at 15 min** (owner): peak 15 replaces the 20-minute placeholder; `power` stays selectable and bit-identical, and the URL records `?deterrence=power` so a shared link cannot silently show the other form. (6) **Layout**: Compare Catchments / O-D Matrix moved above the capacity table; Default/Add stop/Inspect grid moved directly under the map options. | — (schema stays 14) | suite **135/135** (assertions extended, no new check), node **82/82 · 71 linked · 0 broken**, **13/13**, goldens `120dccab` / `ce8eb676` unmoved; the canvas glyph was verified by image decode (`naturalWidth` 24) on a 335-stop imported workspace and a 400-stop grid, after the missing SVG namespace was found; the share fix was measured on the owner's workspace; the only model default that moved is the decay form, on purpose |
| **2.4.3.2** | **Three allocation defects the owner found on the 2.4.3.1 build (2026-02-20, local).** (1) **Fleet-derived service had no departures in the allocation**: `expandDepartures()` was called without a cycle, so a fleet route expanded to nothing, got an `Infinity` wait and dropped out of the choice set while the capacity panel (own cycle) showed buses. Allocation now derives the cycle from the route profile + standing, the same figures the panel uses; new routes open on **fleet-derived service with 1 bus**. Verified on route 9 in fleet mode: 146-min cycle, 14 departures, 2,427 riders. (2) **A stop visited twice got a negative journey time**: the per-leg time map was keyed by stop id, so a loop's closing visit overwrote the opening one (route 74: terminus → next stop = −291.9 min), making 74 infinitely fast from its own terminus and starving 167п to a 6e-20 share — the OD row read 0. Times are now kept **by position**; 167п's row rose 117 → 273 trips/day and the first pair is shared 0.20 vs 0.15 instead of 0 vs 0.64. (3) **The first departure of a window carried nobody**: a bus at the window start had a zero-length interval. It now borrows the following gap as a lead interval, and the weights still tile once (74's 07:00 bus 0 → 305; 167п's 0 → 319). Per-departure loads are still UNIFORM within a window, so the 08:00 school arrival does not make a peak departure — that is the queued time-profile/shift work. | — (schema stays 14) | Page **135/135** (one check body extended), node **82/82 · 71 linked · 0 broken**, **13/13**, goldens `120dccab` / `ce8eb676` unmoved. Numbers moved on purpose: morning peak now 39 **42.1%**, 74 **44.1%**, 75 **25.6%**, 226 **4.1%** left behind, 167п **26.6%** — the negative cost had been inflating 74. **Follow-on the owner queued:** group standalone departures into whole SHIFTS, with a shift allowed to start or end at any stop; that is where per-departure demand becomes time-profiled (the 08:00 school arrival) instead of uniform within a window |
| **2.4.3.4** | **The decay form becomes workspace data (schema 15).** The owner reversed the session-switch decision: an export must reproduce the same numbers for another user in another session. `deterrence: { form, peakMin, decay }` is now saved, with `peakMin: null` meaning "follow the measured trip length, else the 15-minute placeholder" (deterministic because `observedTripKm` is stored too). An older payload has no opinion: the migration does not invent the key, it loads with the active setting and pins it on the next save. A loaded workspace wins over the URL; the URL is rewritten to match for sharing. | schema **14 -> 15**, migration in `workspaceMigrations.js` + `hydration.js` | Page **136/136** (new v15 check), node **14/14**, migrations 4..14 with no holes, goldens unmoved |
| **2.4.3.3** | **The decay peak did not survive a reload (2026-02-20, dev).** The peak was stored in `localStorage`, but `STORED_DETERRENCE_KEY` was declared after the module-initialisation call that read it: the `const` was in its temporal dead zone, the read threw, and `storedDeterrence()` reported nothing on every boot, so a clean load always fell back to the 15 placeholder. The URL path hid it. The key is declared before the first call; the preference is written on every `setDeterrence`, an explicit `?deterrence=` (and a shared power link) still wins, and switching the form no longer blanks the peak input. Preference only — no workspace field, no schema change (14). Verified: set 25, URL reload 25, clean URL 25, power link power. | — (schema 14) | Page **135/135**, node **82/82 · 71 linked · 0 broken**, **13/13**, goldens unmoved |
| **2.4.4a** | **Observation entry — the department's own data gets a place in the app** *(owner, 2026-02-20: "we need an explicit UI element that allows us to set this data… ALL calibration and verification will be done only once we have a tool ready for use")*. Nothing in 2.4.4 can be measured without it: gate (b) and the level-agreement gate are defined **per observation** (route × direction × stop × departure), and today no surface can hold one — `annualRidership` is a single route total, and `parseObservedLevel()` exists with no caller. **Shape:** a modal editor (editors stay modals under 2.4.7's rule), launched from the existing route-insights panel, one row per observation — route/leg, stop, departure time, and the department's label (`1`–`5` or `5+`), provenance `observed`, optional observed boardings/alightings. A coverage line says how many observations exist and which routes they cover; paste/import rides on the same store later. **Refuses** an address the route's service does not have, with the reason, rather than silently dropping it. No synthesis, no defaults, no sample rows. | **v16** (additive: observations keyed by route/leg/stop/departure; v15 went to `deterrence` in 2.4.3.4) | old workspaces load byte-identical and no model number moves while the table is empty; every entered observation resolves to a real route/stop/departure; `5+` is stored as the pass-up outcome, never as level 5; the round-trip preserves entered rows and Cancel is free; goldens unchanged |
| 2.4.4 | **Its gate cannot run until `2.4.4a` ships and the observations are entered through it.** **Partly built locally 2026-02-19 (`560ece1`, `e339834`, schema v13, not deployed): the deterrence form is selectable and the observed trip length has a persisted home.** `power` stays the default and is bit-identical; `peaked` is `c^α·exp(-decay·c)` with α = peak·decay, reachable only by `window.setDeterrence` or `?deterrence=peaked`, never persisted. Measured both forms: allocated 818,916 → 804,040, implied trip length 3.53 → 5.94 km, unreachable pairs 18.6% → 28.4% (DEMAND_MODEL.md §11.2–11.3, with the owner's §11.3a caveat). **Where its numbers are published (owner, 2026-02-19):** in the **existing route-insights panel** — the sidebar block that already shows a route's boardings, distance and segment table — and the per-route confusion matrix **as a modal for now**. This replaces an earlier plan to pull the whole tab shell forward: the insights panel is already the Route view's home, so the numbers go where they will live and the 2.4.7 tab re-uses the same functions. **Observed-load validation + operating cost** (old 2.4.5 + 2.4.6), compared **per observation** (route, direction, stop, departure time), not per period average | — | **level agreement** with the observed 1–5 data (exact on unsaturated, ±1 overall, confusion matrix with band widths), **`5+` agreement** at the stops and departures where pass-ups were observed, and correct identification of the routes known to be saturated — never systematically under-predicting them |
| 2.4.5 | **Constrained reassignment** (old 2.4.2) — **built and committed `25e41bf`, follow-up `a7afacb`, on the dev Space 2026-02-24, from the owner's `1A / proportional / 3A` answers**. `allocation.js:constrainAllocations` extracts each route's final refusal once, pools it by **origin place → destination place pair**, offers it only to other routes serving that same pair, and rejects what is left. Tail riders after the last departure are offered to later same-pair departures and rejected only if none exists, never put on an earlier bus. `capacityLoads.js` supplies the later-departure queue, `unmetByStop` and `spillByStop`; `rejectedByPair` is exposed in the allocation summary and printed by Diagnostics as **Rejected demand by place pair**. The route panel no longer calls the result a lower bound. Each placement re-reads the candidate's load before the next one, so two pooled chunks cannot claim the same spare seat. Coverage capture runs with capacity constraints off, so its `captured` rung stays competition-only; refusals with no named place pair are exposed separately as `unattributed` and excluded from the per-pair total. — | — | converges, with a visible "did not converge" state; **conservation** `boarded + rejected + unserved = demand`; every rejected rider has a place pair; same-pair-only escape set; tail rejections counted; **devtests 218/0** including the new 2.4.5 checks |
| 2.4.6 | **Day animation**: per-minute vehicle positions from the real schedule, plus boardings / loads / unmet demand shown as **derived** oversampling of block totals | — | positions honest (schedule + kinematics); derived figures labelled as such and the scrubber marks block boundaries; frame rate holds at the 2,400-stop fixture |
| **2.4.7** | **One surface — every tab, one stage** *(owner's call, 2026-02-19: all tabs in a single version rather than an Answers table now and the rest at 3.1.x)*. A tab shell with **Map · Answers · Diagnostics · Report**, and the modal sprawl resolved by it: Coverage Potential, Diagnostics and Ridership Calibration are *views* and become tabs; calibration, route settings and network settings are *editors* and stay modals launched from the sidebar. **Answers splits three ways** (owner, 2026-02-19): **Stop** (per stop × period — boardings, alightings, load passing, unmet), **Route** (per route × period: riders, boardings, peak load, load factor, **unmet demand**, vehicles needed, cost) and **Pivot** (ad-hoc cross-queries: route × period × direction, stop × hour, whatever the question is). The exact split and contents are to be refined when 2.4.7 is worked; the third exists because the first two can never anticipate the question a planner brings. **Report** prints *the same functions' numbers*, not a second implementation, so screen and paper cannot disagree. Every figure carries its provenance — measured, assumed or uncalibrated — with the tab badge saying which (2.3.14 is deferred, so most of it is the last of those). The day-animation scrubber from 2.4.6 moves into the Map tab here; that is a re-framing, not new work. | — | **one number, one function, one mutator**: each figure in every tab and in Report resolves to the same call (asserted by a check), and **editing a stop from its map popup or from a tab runs the same mutation and re-renders from state** — no synchronisation code, no "saved in one place, stale in the other", because there is nothing to synchronise; no *output* remains reachable only by opening a modal; goldens unchanged (no model code touched); the 2,400-stop fixture still holds the frame budget 2.4.6 set |
| 2.5.0 | **Duty and shift planning** (owner, 2026-02-19) — see below. Vehicle blocks (which bus works which runs), driver duties, shift length and rest limits. **Where a one-directional run's vehicle goes next belongs here, not in the render**: a one-way run is a standalone shift, so the bus simply disappears from the map when the run ends | — | every run belongs to exactly one block; no block exceeds the shift limit; the reported fleet equals the blocks used; a schedule that cannot be covered by legal shifts is refused with the reason |
| 2.5.1–2.5.3 | **Scenarios**, with a permanent **Baseline** and the trip-rate band as its reference | — | Baseline is always selectable, never deletable, and renders the band as a comparison rather than a hidden assumption |

## Wave plan after Wave 3 — proposed 2026-02-20

Baseline: local and dev `df5851b` (Wave 8 remainder, Wave 9 and its review corrections built at `df5851b` on top of `d386c8b` / `a7afacb`; Wave 4 complete: the six-tab shell and the one vehicle engine; Wave 5: the duty/shift engine with its two-clock relief rules, one cycle function, and the departure editor; 2.4.5 reassignment committed on dev; 2.5.1 scenario store built; Wave 9 review corrections committed), schema 26. Phase 2 is code-complete except
2.5.2-2.5.3 comparison and export; 2.4.4 and 2.5.0 are built but their acceptance gates need the department's data.
Waves below are delivery units, not new scope. A wave ends in something clickable; a **pit stop**
is the owner's review of that surface plus the decisions the next wave needs. Waves with no UI are
bundled into the next UI wave, never reviewed alone. At most two workers per wave; one schema lease
per wave; workers leave changes uncommitted and integration commits, merges and pushes dev.

| Wave | Tracks (max 2) | Schema | UI at the end | Pit stop / decision |
|---|---|---|---|---|
| **P3 — CLOSED 2026-02-20** | none (review only) | — | Wave 2/3 surfaces: tabs, cost, validation, animation, duties | **Done.** The owner's report produced rulings R1–R14, recorded in AGENTS.md before Wave 4 launched. It did NOT decide the 2.4.5 choice set, the `5+` tolerance, or the shift-limit figures — those are still open, and Wave 6 waits on the first. |
| **4 — CLOSED 2026-02-20** | A tab shell rework + **per-route cost/fare (schema v18)**; B one vehicle-position engine + loads on the markers. Merged `746be75` (A) and `0eda903` (B), README `8e9dba1`, pushed to dev | **v18** (lease: track A; it also pre-allocates Wave 5's duty fields) | Map · Routes · Stops · Stats · Calibration · Demand distribution; sidebar keeps Manage stops + the segment editor | **Pit stop 4:** click every tab; price two routes differently and confirm they persist; confirm the two animation position sources no longer disagree |
| **5 — CLOSED 2026-02-20** | worktree `w5-duties` (`feat/2.5.0-duties-rules`, cut at `8e9dba1`). A duties/shifts rework (continuous driving, breaks that force stands, gapped shifts, relief stands, block endpoints anywhere). **Defect found in review and sent back:** a relief stop inside a run is never used while `breakMin > 0` (the default 30), so R12's "any stop" is false in arithmetic — measured 55 duties / 98 violations / 0 starting mid-run against 194 / 0 / 139 with `breakMin 0`. **Fixed and merged `59a9d94`/`ea07795`:** `reliefStopInsideRun()` + `cutInsideRun()` place the handover strictly inside a run and never leave a head without its tail; the relief checklist now offers every stop of the route (the restricted-list pin was replaced by a stronger one); measured on route 226, defaults with a declared mid-run stop give 110 duties / 4 violations / 55 splits there against the 55 / 98 / 0 refusal path, and `maxSpreadMin 240` gives 194 / 6 / 0 forced with 139 splits. Schema untouched; gates on merged main `devtests.html` 180/0, `devtests-departures.html` 19/19, verify 95/95·84·0, checks 14/14. **B merged as `4e3a73f`** (worktree `w5-schedule`): `routeCycleMinutes()` is now the only cycle (two derivations diverged on all 14 routes, max 5.66 min) and `departureEditor.js` replaces the text field; carries forward that `routeFleet()` still prints its own cycle as `FULL CYCLE` (103 vs 97.34 on route 3). **R11 corrected the same day, `1f307c7`** (owner): the engine had the two clocks the wrong way round — "max driving" accumulated across stands (so it was really break-after) and `breakAfterMin` forced nothing, only flagging 44 duties. Measured on route 226 with both engines in one probe: switching break-after off still forced 133 stands / 3167 min, max driving off forced **0**, and with no limits the old engine called a driver's day 1020 min of "continuous" driving. Now max driving is the longest stretch **between stands** (105 min, not 204, and a stand can never answer it) and break-after is the clock that does not reset at stands (it raises a short stand, hands over, or reports the minutes). Five pins rewritten, one added; gates on the corrected tree `devtests.html` **181/0**, departures 19/19, verify 95/95·84·0, checks 14/14; the four limit figures are still uncalibrated placeholders | — (v18 already carries `maxGapMin`, `reliefStandMin`) | the Routes > Shifts pane and a departure editor that is not a text field | **Pit stop 5:** a lunch-period schedule the rules refuse, and the reason on screen; a fleet-derived route whose ridership updates with its headway |
| **6 — the Routes tab obeys the planner; tables stop scrolling twice** | A duty/shift model: two separate stop selectors (relief = the route's designated end stops only; block start/end = any stop), **`maxBlockMin` (default 180) and `maxDutyMin` replacing max driving and max spread**, duties of one or two blocks joined only through `maxGapMin`, a route selector in each of the four Routes sub-tabs that is sticky and persisted, the `Start point` fix in Departures, the cost-assumption fallback saved (**v19**), sortable Capacity & demand with proposed routes hideable. B reading surfaces: one scroll per tab, sortable tables (Routes, Stops, Stats), passing buses per stop per day and in the peak hour, the `Places` tab from Coverage Potential, Vehicles as the fourth Calibration sub-tab, the sidebar de-duplicated. | **v19** (lease: A — the cost-assumption fallback and the sticky route selection) | Routes with four sub-tabs and four selectors; Stops and Stats sortable and single-scrolling; Places; Calibration › Vehicles; a shorter sidebar | **Pit stop 6:** switch sub-tabs without re-picking a route; build a legal two-block duty; sort the stops table and read a stop's peak-hour buses; reload and see nothing lost |
| **7 — one animation, one day** | A the two animation paths become one: load-coloured circles, precise manual time, no floating window above the map, playable without a frame-cost regression. B Trip timing and Days merge into one editor, and a category switched OFF keeps its blocks editable (off is a multiplier, not an erased profile). | **v20** only if B cannot stay additive (lease: B; **stop and report before bumping**) | Map (play and scrub the day); Demand distribution (one Days editor) | **Pit stop 7:** play a day and scrub it; switch a category off, edit its timing, switch it back on |
| **8 — reassignment** | **BUILT 2026-02-24: engine `25e41bf`/`a7afacb`, then the UI remainder (per-stop moved/abandoned, convergence) on top.** 2.4.5 engine then UI (one track, sequential). Carries forward from Wave 5: `routeFleet()` still derives its own cycle for the Route-service summary (`FULL CYCLE 103 min` on route 3) while headway and the departure table divide by `routeCycleMinutes()` (97.34) — `routeCapacity.js:314`, `scheduleEditor.js:325` and `busPreview.js:99` all still call `routeFleet()`; and the spread-cut head duty whose own `spreadMin` is not re-checked when it is split | — | reassigned / waiting / abandoned per stop and departure, convergence state | **Pit stop 8:** does a full bus move riders the way the department expects, and is the refusal visible? Still needs the 2.4.5 choice set |
| **9 — scenarios store** | **BUILT 2026-02-24 as `47c35a4`, on dev; review corrections built on top:** 2.5.1 sparse base + patch store + scenario bar; permanent **Baseline**; Stats deltas; trip-rate band; review corrections make peak bands focus the BEST-served segment, derive a blank end to the first E-boundary after the latest band, keep relief/rest selectors outside Shift rules, force one duty per block when no relief stop exists, and restore Basic route-insight boardings | **v26** (v25 was additive; v26 persists the Baseline stats snapshot) | save / switch / delete / rollback a named scenario; Baseline cannot be deleted and survives a rollback | **Pit stop 9:** create two scenarios, switch, reload, roll back to Baseline |
| **10 — scenarios compare** | **BUILT 2026-12-11 (`e871ab7`..`eaab547`):** 2.5.2 comparison table in the Report (Baseline vs saved scenarios, deltas), CSV export in the Report, and a small CSV button in every table's corner; plus period matching, Baseline note, and `scenarioStatsBase` restore on import. Schema 29 | — | side-by-side unmet / load factor / vehicles / cost per carried passenger | **Pit stop 10 = Phase 2 code complete** (owner verification still open) |
| **11 — the department's numbers** | no code unless a gate fails; enter rows and rules, run 2.4.3(b), 2.4.4, 2.5.0 | — | the filled validation matrix and rota | **Pit stop 11 = Phase 2 exit.** Blocked on the department; no synthetic rows |
| **12 — who you are** | 3.0.1 role model, enforcement, audit write, role badge/share dialog | — (existing `editors`; audit separate) | identity + role + share safety | **Pit stop 12** |
| **13 — who changed what** | 3.0.2 audit viewer + restore an earlier save | — | change history | **Pit stop 13** |
| **14 — charts from the same functions** | 3.1.1 ECharts views over the tab collectors | — | charts in Answers/Report with provenance badges | **Pit stop 14** |
| **15 — the artefact** | 3.1.2 spreadsheet export + printable template + scenario export | — | a file that leaves the building | **Pit stop 15** |
| **16 — nothing gets lost** | 3.2.x save/import robustness, recovery, health panel | — | workspace health + restore | **Pit stop 16** |
| **17 — Russian first** | 3.3.1 i18n scaffold and translated shell | — | language toggle | **Pit stop 17** |
| **18 — field use** | 3.3.2 keyboard/contrast/ARIA, 1280x800 and tablet layouts | — | accessible, small-screen shell | **Pit stop 18 = Phase 3 exit** |

Phase 4 sketch, for order only: **19** grid editing as a map mode (schema **v22**), **20** custom
POIs + tram/custom geometry (parallel), **21** transfer-routing engine, **22** transfer UI, **23**
deeper economics. Each ends in a surface and a pit stop; 21 is the only one expected to move
network-wide numbers. (Numbered after the three waves the owner's 2026-02-20 feedback inserted;
the schema figures are provisional until those waves declare theirs.)

**Why the shell comes first (written 2026-02-20, after pit stop 5).** The owner's feedback moved
two waves in front of reassignment, and the reason is not cosmetic: a table that cannot be sorted
and a route that must be re-picked in every sub-tab are in the way of *every* later pit stop, and
a route's duty model that measures the wrong clock makes the shift table argue with itself. Fixing
the reading surfaces before the model lands on them also avoids building reassignment's four
sub-tabs twice — the owner explicitly asked for the tabs to lighten the sidebar, which only works
once the modal-shaped outputs (Places, Vehicles) live in tabs. Reassignment is not deprioritised;
it is postponed until the surfaces it reports into are worth reporting into.

**Why this order.** Observation import before reassignment, because reassignment's gate is
measured against observed loads. Reassignment before scenarios, because a scenario of a model that
cannot refuse a rider is a scenario of the wrong model. Scenario store before comparison, because a
comparison needs something saved to compare. Roles before reporting, because a report that leaves
the building must say who produced it. Charts before export, because the export should print the
views that were reviewed. Durability before localisation, because a translated workspace that can
lose data is worse than an English one that cannot.

**Pit-stop format.** For each surface: *where* (URL/build), *workspace*, *route*, *did*, *expected*,
*got*. Decisions taken at a pit stop are written into AGENTS.md before the next wave launches, so a
worker never re-litigates them.

**Read the table, not the section numbers.** The sections below keep their original numbers;
where the two disagree, this table is the delivery order.

**Why this order** *(the pre-2026-02-20 rationale, kept for traceability — superseded by the table above)*. Periods must exist before capacity can mean anything (a capacity is a peak
concept). Profiles must exist before periods can differ. Service must exist before waiting time
can be real rather than a constant. Unmet demand must exist before reassignment has anything to
reassign. Each slice is the smallest thing that makes the next one honest.

**Why v7 rather than three more bumps.** One consolidated schema change carrying the whole
operating model — profiles, presets, per-cell overrides, vehicles, service — is cheaper and safer
than v7/v8/v9, and 2.4.1 is the last point at which the shape can be decided in one sitting. v6
was deliberately narrow because it had a clean self-contained acceptance gate; the rest belongs
together. The design decisions that shape v7 are locked in AGENTS.md §8d (D1–D12).

**Gates that could change this plan** (sharpened from Part 7):
- After 2.4.2: if per-period compute does not fit, the period loop moves into `gridworker.js`
  before 2.4.3 — not after.
- After 2.4.3: does the model saturate the routes the department knows are crowded? If not, the
  capacity regime is wrong and 2.4.4 must not proceed. This comparison itself waits for `2.4.4a`:
  no hand-checked spreadsheet, no synthetic rows (owner, 2026-02-20).
- Before 2.4.4: `2.4.4a` (observation entry) must ship and the department's observations must be
  entered through it. Calibration and verification are deferred until the tool is usable.
- After 2.4.4: if predicted loads cannot be reconciled with observed ones, reassignment (2.4.5)
  is premature.

**Data the department must supply — these are not code problems** (AGENTS.md §8d D12): temporal
profiles per POI category (outgoing/incoming by time of day); detailed schedules for the routes
that have them, and headway + service span for the rest; vehicle types with capacities; staggered
opening/release times for major attractors (universities, factories, stadiums); pass-up/refusal
counts at the worst stops, the only observable path to latent demand; observed annual ridership
per route. Anything unsourced ships as a labelled placeholder, never as an invented shape. The
pass-up/refusal observations are entered through `2.4.4a`'s editor, not pasted into the repo.

## 2.4.0 — Time of day
> **⚠ NUMBERING NOTICE — read the delivery plan first.** The detailed sections from here to 2.4.6
> were written before the split agreed on 2026-02-18, and their numbers no longer match it. The
> **authoritative order is the table under "2.4 delivery plan"**: 2.4.0 per-category ghost scale
> (shipped, v6) · 2.4.1 day + service data model (shipped to the dev Space, v7→v10) · **2.4.2 the
> day reaches the model** · 2.4.3 service reaches allocation · 2.4.4 observed-load validation +
> operating cost · 2.4.5 constrained reassignment · 2.4.6 day animation. What follows below keeps
> the ORIGINAL numbers for traceability: this section's remaining work is now **2.4.2 + 2.4.3**,
> the next section ("what it costs to serve") is now **2.4.3 + 2.4.4**, and "when demand exceeds
> capacity" is now **2.4.5**. Read the *content* here, take the *order* from the table.

**Status 2026-02-18 — partially shipped.** Schema **v6 has landed**: `ghostPopScale` is now eight
per-category divisors, migrated from the pre-v6 scalar, harness 53/53, goldens unchanged (no
recapture). Still open in 2.4.0: the period selector, directional derivation, per-route
`headwayMin` / `vehicleCapacity` / `targetLoadFactor`, and the allocation changes. The release
is being delivered in reviewable slices; see the `AGENTS_HISTORY.md` 2026-02-18 decision-log entry.
**Must contain schema v6** (v5 was consumed by 2.3.13's storage envelope, so 2.4.0 is the next
bump), the period selector, and directional flow derivation —
residential→employment in the morning, reversed in the evening — so AM and PM produce
mirrored, not identical, patterns.

Schema v6 fields, and why each is needed *now* rather than later:
- `state.period`
- **`headwayMin` per route and per period** — capacity is vehicles-per-hour × vehicle size;
  without headways "capacity" has no value. Static per period is enough for 2.4.0; 2.4.4
  makes it time-varying.
- **`vehicleCapacity` per route** — the other half of that product.
- `targetLoadFactor` per route — the planning threshold, not a physical limit.
- **`ghostPopScale` becomes a per-category object, one divisor for each of the 8 POI
  categories** (office, retail, factory, health, edu, park, culture, transport), replacing the
  single global 200. Required by the project owner 2026-02-11. Reasoning: a non-residential
  person sitting in a factory catchment implies a different amount of destination attraction
  than the same person in an office quarter, and one global divisor forces all eight to share
  a number that only fits one of them. This is a *schema* change (it is persisted, in
  `state`, in the workspace payload and in the grid signature), so it must land in the bump —
  see `AGENTS_HISTORY.md` §8 for the full migration checklist.

Adding headway, vehicle size and the per-category scale here rather than two releases later
avoids a second and third schema bump.

**Open design question that must be answered before coding** (recorded so it is not decided by
accident): the ghost mass is currently spread across categories by the cell's *weighted* POI
share, then divided by one global constant. With eight divisors, the order of operations
matters and there are two defensible formulations — divide the whole distributed mass by a
category divisor, or attribute the ghost mass per category first and divide each. It must also
be settled whether the per-category divisors take over part of the role of the eight POI
weights, or sit alongside them; leaving both free creates an unidentified model where two
knobs move the same quantity (see `AGENTS_HISTORY.md` §8, "double-counting" risk).

**Done when** switching period visibly and plausibly reallocates demand in the correct
direction, and route metrics, allocation and grid readouts are all period-aware.

## 2.4.1 — What it costs to serve
**Must contain** peak directional load per segment per period; per-route capacity (from
headway × vehicle size) and target load factor; vehicles needed per route per period;
under- and over-resourced diagnostics.

**Unmet demand belongs here, as a first-class output.** On a network where most routes are
saturated, the number that matters is not "how many will ride" but "how many cannot get
on". It should be displayed per route and per period from the moment capacity exists.

**Done when** each route reports vehicles-needed and unmet demand per period, and the
diagnostics identify the specific routes a planner must act on.

**This is the first genuinely decision-grade output in the project**, and on a saturated
network it is arguably the whole product: it says where the system fails.

**Use observed annual ridership to validate this release, not 2.3.13.** On a saturated
network, served trips are set by vehicle supply, so the annual total is a strong check on
capacity and headway figures and a weak check on demand. Getting `capacity × headways ×
departures` to reproduce the observed annual total is a real, available test.

## 2.4.2 — When demand exceeds capacity
*Priority raised: on a network where most routes are already saturated, uncapacitated
allocation is not an approximation, it is wrong by construction. Every route's ridership is
overstated and no unmet demand is reported.*

**Must contain** iterative reassignment: routes at capacity reject excess, which
reallocates to alternatives through the existing logit, per direction and per period.

**Two risks, both real.**
1. *Choice sets.* Reassignment needs a representation of which alternatives exist for an
   origin-destination pair. If the current allocation prices routes independently, this is a
   modelling project rather than a release. Inspect before scoping.
2. *Convergence.* Reject-and-reallocate cycles can oscillate when most of the network is
   saturated: excess pushed off one route floods the next. Needs damping, a capped iteration
   count, and an explicit convergence criterion — plus a visible "did not converge" state,
   because a silently unconverged result is worse than none.

---

# Part 3 — Beyond, in order

## 2.4.3 Travel speed customisation
Per-route or per-segment speed override on top of `modelConstants.speedKmH`.

## 2.4.4 Scheduling
Time-varying headways deriving vehicle-km. Departure times deferred.

## 2.4.5 Observed load calibration
Reconcile predicted peak loads against observed per route per period — the load analogue
of 2.3.12, and what keeps 2.4.x honest as it grows.

**The entry tool comes first (owner, 2026-02-20).** This section used to assume the
department's observation list would be supplied and checked by hand. The owner's ruling is
that the data needs an explicit surface inside the app — `2.4.4a`, an observation editor at
the department's own grain (route, direction, stop, departure time, level `1`–`5` or `5+`) —
and that **no calibration or verification is attempted until that tool exists and the rows
have been entered through it**. Gate (b) is therefore open by design, not by omission: it is
blocked on `2.4.4a` plus the department's data, and nothing synthetic may stand in for it.
The editor is a modal (2.4.7 keeps editors as modals); the confusion matrix and the level
agreement remain where the 2.4.4 row puts them — the existing route-insights panel, with the
matrix as a modal until the tab shell.

## 2.4.6 Operating cost  *(recommended pull-forward from Phase 4)*
Vehicle-km cost, cost per passenger, and subsidy per passenger — 2.4.1's vehicles-needed
multiplied by a cost per vehicle-km.

Why here and not Phase 4: for a transport department, "route 12 needs 6 vehicles" answers
half the question. "Route 12 needs 6 vehicles and recovers 43% of its cost" is the sentence
that reaches a budget decision. The increment over 2.4.1 is small because the hard
modelling is already done; left in Phase 4 it would arrive after scenario mode, asking the
department to trust numbers with no cost view attached.

## 2.5.1–2.5.3 Scenario mode  *(renumbered 2026-02-19: 2.5.0 is duty and shift planning)*
Save/name/load/delete scenarios within a workspace, with rollback. Then evaluation and
side-by-side comparison with exportable reports.

**Metric design matters more than usual here.** On a saturated network, ridership deltas
are close to useless — every scenario is capped by the same fleet, so the numbers barely
move. The informative comparison is **unmet demand, load factor, vehicles needed, and cost
per carried passenger**. A scenario table built around ridership would make real
interventions look like no-ops.

**Scenario zero is the trip rate itself.** Because it scales every flow uniformly, the
low/central/high band from 2.3.12 belongs here as the first comparison the tool offers:
"at 1.2 versus 2.0 trips per person per day, unmet demand is X versus Y." That turns an
unresolved input into a visible sensitivity rather than a hidden assumption, and it shows
the department which decisions hold across the whole range.

**Implemented 2026-02-24 (Wave 8 remainder + Wave 9, now schema 26; `47c35a4` was schema 25, the review corrections are on top).** The
store is `scenarioStore.js` (pure, no imports): one `scenarioBase` holding every model input, and
named sparse patches over it — a rate-only scenario is the single number `{demandRate: 2.5}`, never
a workspace copy. `scenarios.js` owns the bar actions; each switch writes the target payload
atomically through `replaceWorkspacePayload()` and reloads, so stops, places, grids and view state
survive. Ordinary edits autosave to the working copy and are folded into the active scenario only by
Save; the note says so. Save-as caps at 12 names and replaces a duplicate. There is exactly one
rollback step (`scenarioBar.previous`). Deleting the active or last scenario leaves the live model
as an explicit **working copy** (`activeId: null`, Save disabled) and preserves `scenarioBase`; it
never silently marks Baseline active or lets Save overwrite it. `demandRate` is now a persisted
model input (`null` = the wiring default 2.0).
`scenarioZero.js` is read-only: it re-solves the active plan at the diagnostics low/central/high
rates with capacity reassignment, reports **Demand / carried / rejected / moved** and convergence,
and restores the working rate in `finally`. The permanent **Baseline** is reserved id `'baseline'`, backed
by `scenarioBase` rather than a `scenarios[]` row; it cannot be deleted, can be the active target and the
one rollback target, and Stats prints red/green deltas against its saved snapshot
(`scenarioStatsBase`, version 1) while omitting a route whose proposed/active status differs. Pivot
deltas map the printed `HH:00` label to the snapshot's numeric hour keys and compare the footer
against Baseline for the rows actually on screen. The **Demand** heading is `totalRawAll`, not assigned
before capacity, because a place pair with no current route is in neither carried nor rejected;
unattributed refusals are warned rather than folded into the per-pair total. The Wave 8 remainder
adds `reassignmentByStop` / `rejectionByStop` and the Diagnostics **Refusals by stop** table; per-
departure waiting and pass-up remain in `capacityLoads.js` and Routes > Capacity. Gates: devtests
**223/0**, departures **30/30**, animation **12/12**, verify **99/99 · 88 linked · 11 browser-only ·
0 broken**, checks **14/14**, duties **54/54** — the counts at that slice; the standing counts at the
current tip are in Part 7. Manual 426-stop smoke: save Baseline, save High at
2.5, switch, roll back, delete both (stops/routes kept), save again to rebase; scenario zero ran
1.5/2.0/2.5, warned about 76 unattributed refusals and restored 2.0.

## 2.5.0 — Duty and shift planning  *(new, owner raised 2026-02-19)*

Owner's words: *"Would make sense to have some sort of shift-length limitations and overall
shifts planning... set not only schedule of departures, but also bus-bonded schedules."*

That is the step from "a timetable" to "a rota", and it is a genuinely different problem from
anything in 2.4. Today the tool answers **"how many buses does this timetable need?"** — a
minimum, computed as the peak overlap of runs. It cannot answer **"which bus works which run,
and can a driver legally drive it?"**, because it never assigns runs to vehicles at all.

What it needs, in order of increasing difficulty:

1. **Vehicle blocks (bus-bonded schedules).** Assign runs to individual vehicles so that each
   vehicle's day is a continuous plausible sequence: out, turn around, back, turn around. This
   is interval chaining, and it is what makes "bus 3 is at stop X at 08:14" meaningful. The
   preview already draws positions; blocks would let it draw *the same bus* through the day.
2. **Shift length and breaks.** A vehicle can work a 16-hour span; a *driver* cannot. So blocks
   alone are not enough: duties need a maximum driving time, a maximum spread, mandatory breaks,
   and relief points where one driver hands over to another.
3. **Relief points.** Handovers must happen somewhere, and the sensible places are termini or
   depots. The tool already knows where every stop is, so this is a choice over known geometry.
4. **The rota, and what it costs.** Number of vehicles, number of drivers, number of duties per
   vehicle, paid hours against driven hours. This is the figure a transport department actually
   negotiates, and it is well beyond "buses needed".

Deliberately *not* first: optimising the rota. Producing one legal, explained roster beats
producing a theoretically cheaper one nobody trusts. The same rule as everywhere else in this
project applies — show the plan and its assumptions, then let the department compare it with
what they do now.

Blocked on: 2.4.3 (runs need to be real before they can be assigned) and, honestly, on the
department telling us their shift rules — maximum driving time, break length, and whether
drivers are tied to a vehicle or rotate. Those are their numbers, not ours.

**Breaks on routes with no end stops.** Owner, 2026-02-19: *"Such routes will have lunch breaks mid
shift if needed."* A circular route has no leg boundary to attach standing time to, so its driver
breaks cannot be modelled as part of the cycle — which is correct, because a break is not a
turnaround: the vehicle is out of service for a reason that has nothing to do with the timetable.
That belongs here, in duties, where a break has a length, a place and a driver.

**Answered 2026-12-02 — which stop may hold which stand.** An end stop is where a bus can park,
reset the ticket machines and turn around: short stands, reset stands and special breaks belong
there, but it may have no meal accommodation. Meals follow the **rest stops** (default: the route's
end stops), so narrowing that list really does take meals away, and a rest stop that is not an end
stop may host a lunch or a special break at a stand the timetable already leaves there. When the
only rest stop is one the bus merely PASSES, the engine **cuts the run at it**, stands the bus for
the shortfall, and moves the rest of the block with it — two runs of the same trip, neither S-to-E,
so the timeline paints both halves yellow exactly as it already does for a shortened run. The cut is
counted and named (`report.mealCuts`, `mealCutStops`, a note in the verdict), never silent, and a
stop nobody nominated is never cut. `dev/checks/duties.mjs` pins all three cases (63/63).

---

## Phase 3 — (3.0.x – 3.3.x) team enablement

Phase 3 was a list, not a plan; these are the versions it implies. The theme: the tool
stops being one analyst's instrument and becomes a departmental one.

**3.0.x — Roles and accountability.** RBAC made explicit: owner / editor / viewer with
visible state, an audit trail of who changed what, and sharing that is safe to hand to a
colleague. The `editors` array exists and is now correctly enforced by rules, so this is
surfacing and completing it, not inventing it.

**3.1.x — Reporting, and the artefact that leaves the building.** *(Scope narrowed 2026-02-19: the
tab shell moved to 2.4.7 at the owner's direction, so tabs happen once and early rather than twice.)*
What remains here is what the department circulates: charts (ECharts) drawn from the same functions
the tabs already use, spreadsheet export, and a report template the department can put its own name
on. The screen half is built by then; this version is the export and presentation half, plus roles
(3.0.x) and durability (3.2.x) that make circulating it safe.

*Hard requirement from the deferred calibration (2.3.14):* every number on these views carries
its provenance — measured, assumed, or uncalibrated — and the tab badge says which. A dashboard
is exactly the surface where an assumption starts being quoted as a measurement.

**3.2.x — Durability.** Save/import robustness, schema migrations across versions, and
recovery from a corrupted workspace. Invisible until the day it matters, and it matters
more the more of the department's work lives here.

**3.3.x — Localisation and access.** Russian interface, accessibility, small-screen
correctness for field use.

## Phase 4 — (4.0.x – 4.4.x) thematic depth

**4.0.x — Grid editing.** Manual POI counts and residential-share overrides per cell, to
correct OSM/GHSL where the department knows better. Needs Firebase-backed overrides.
*Surface decision (owner raised 2026-02-19):* the editor is a **mode on the one map**, not a second
map instance. Routes and demand are the same city seen with different layers and a different tool;
they are not two surfaces. A second Leaflet instance would have to be parameterised through the six
modules that import the singleton `map` and the seven map-bound objects plus the memoised canvas in
`mapLayers.js`/`mapInspector.js` — a wide mechanical change for no modelling gain — and it would then
need viewport mirroring, per-instance legends and popups, and a shared raster cache. The editing
integrity the owner asked for comes from **one mutator, two entry points**, not from one surface.

**4.1.x — Custom POIs.** Add major employers and attractors OSM misses. Small, high value
for a department that knows its own city.

**4.2.x — Transfer routing.** Multi-leg journeys via Dijkstra over walking transfers — the
largest modelling addition left, and one that changes network-wide results.

**4.3.x — Tram and custom geometry.** The segment-override infrastructure is already
mode-agnostic, so this is configuration and validation rather than new modelling.

**4.4.x — Deeper economics.** Farebox recovery by route, elasticity, fare scenarios —
beyond 2.4.6's operating cost.

---

# Part 4 — Deliberately not doing yet

- **Regenerating the OSM/GHSL baselines.** The pipeline exists and is considered finished;
  data goes stale as the city changes. Accepted for now — revisit when calibration shows
  drift attributable to stale data rather than weights. **Now also carries a known defect,
  found 2026-02-11:** the baseline pipeline cos-corrects its column count to give ~200 m
  square cells, while the population pipeline uses uniform degree steps and no correction,
  giving 55 × 95.5 m cells (0.00526 km² instead of 0.01 km²). The app compensates
  correctly everywhere — counts are shape-free, the /km² display divides by each grid's own
  measured area, the 400 m ring is distance-based, voronoi counts people — so no result is
  wrong today. But the inconsistency is upstream and permanent until the data is
  regenerated, and GHSL's native ~100 m source is being over-sampled into 55 m columns. When
  this item is picked up it is a **versioned data release**, not a patch: `ufa_population.json`,
  the baseline POIs, every demand zone and both goldens change together. Add a single shared
  grid-geometry helper to the pipelines so the two can never diverge again.
- **Real-time or GTFS ingestion.** Out of scope; the model is a planning tool.
- **Mobile layouts.** iOS/Safari compatibility is tested for correctness, not for small
  screens.

---

# Push state — SOLVED with SSH keys (2026-02-11) *(historical: see Current builds above for what each Space runs today)*

**When this section was written, local `main` and the dev Space ran `3a80cdd` (Wave 3 merged, the Map-tab position fix and a
README refresh, schema 17); production ran `d6ae36d` (2.4.3.4, schema 15).** The tag is still `v2.4.2` at
`82eb4a1`; the line above it is `52cc8cb` (DEMAND_MODEL.md §11.2b) and `39771a2` (2026-02-19
harness repair, no behaviour change), then 2.4.3 (`74e9e9c` + `417f7b6`) and the eight per-stop
follow-ups `62eeaaa`..`56679ed` plus the integration review's clock fix. **Dev was pushed
2026-02-20 `417f7b6..ceff180`, then `ceff180..b546c1f` for the 2.4.3.1 patch, then
`b546c1f..3ab7a3e` for the glyph fix; production was pushed the same day `39771a2..ceff180`,
then `ceff180..3ab7a3e`** on the owner's explicit go-ahead. Production then moved
`0450064..d6ae36d`; dev followed to the same commit, and the 2.4.x wave then went to dev alone:
`d6ae36d..6abdbc8`, `6abdbc8..1c9eb85`, `1c9eb85..0f7ec18`, `0f7ec18..c412ab8` (the stale
schema-16 pin fix), `c412ab8..7029f0e` (the map-position fix), and `7029f0e..3a80cdd` (README
refresh). **So local and dev were level at `3a80cdd`; production was deliberately behind at
`d6ae36d` — different code and two schema steps.**
(Both 2026-02-20 pushes needed the owner's sentence in a new message naming the push, with the gates
green locally; the safety check refused the command forms without it.) Production ran an **untagged** build until the owner decided what the next release is and tags it.
**Consequence for the parity rule: the parity precondition is still NOT satisfied** — production is
`951e18e` (schema 24) and dev is `df5851b` (schema 26), which is exactly the state the rule exists to
make visible. A worker chat that depends on 2.4.5, 2.5.1 or schema 26 is briefed against `df5851b`
and its brief must name that commit; a worker chat that needs production behaviour waits for the
owner's promotion sentence.
Gate (b) also remains open: the department's observed `5+` rows still need `2.4.4a`'s entry surface
(see the 2.4.4 row and gate (b)).

**2026-02-19 — 2.4.3 is on the dev Space, not on production, and gate (b) is unshipped:** the
department's observed `5+` rows are not in the repo, so unmet demand against real pass-ups has never
been checked. The rest of 2.4.3's gates pass and were re-run here (134/134, goldens unmoved).

The owner's 2026-02-19 authorisation covered the 2.4.2 parity push only (`82eb4a1..39771a2`); the
2.4.3 dev push was `39771a2..417f7b6`. Pushing 2.4.3 to production is a release decision and needs
its own words. Pushed in two steps on 2026-02-19: `git push staging main` → `bd4436b..39771a2`, then, on the
owner's authorisation, `git push origin main` → `82eb4a1..39771a2`. **The tag stays `v2.4.2` at
`82eb4a1`** — two behaviour-free commits are a patch above the release, not a release. Neither deploy
was live-verified (the environment refused remote interaction); both are confirmed by the push output
only.

**Correction, 2026-02-19: the dev Space was NOT on the release.** The dev push output read
`bd4436b..39771a2`, so dev was two commits behind production — it never carried `8553d98` or
`82eb4a1`, i.e. never ran the `v2.4.2` tip at all. The earlier claim that "production and dev are both
`82eb4a1`" was written from the intent, not from a remote read. A remote-tracking ref is the only
evidence for what a Space runs; `git ls-remote` needs network and is refused in this environment, so
record what the push prints and date it. **Owner's ruling that followed: parity is a precondition for
every worker chat** — see the parity note under the SSH section.

**2026-02-19 — the browser suite was finally run on the released commit and read 125 passed,
4 failed.** The four were stale checks, not app bugs; see `AGENTS.md`'s current-state block and `AGENTS_HISTORY.md` §8f. The standing count
is now **134** (130 at `39771a2`, +4 with 2.4.3), and it is the acceptance number for every release. A
count quoted in a handover that
was never produced by a real run is not a number — run it. Live verification of the dev Space after
this push was **refused by the environment** ("external interaction, not authorized"); the numbers
above are local, on a fresh port.

**2.4.3 reached production on 2026-02-20 (`39771a2..ceff180`), then 2.4.3.1 + the glyph fix reached
dev and production (`ceff180..3ab7a3e`); the tag is still `v2.4.2` at `82eb4a1`, so production runs
an untagged 2.4.3/2.4.3.1 build until the owner tags a release.** The
integration chat made that rollout from `74e9e9c` plus its review fix `417f7b6`; the worker's In/Out
follow-up is `62eeaaa` and is local only; `4785167` then makes the printed In/Out/On-board table
add up on every row (the owner read a row and found it off by one — the floats were exact to 1.4e-14,
the three columns had been rounded independently, which is a display defect and is now fixed by
rounding the cumulative totals), and `44dcd01` adds the time the bus is at each stop to the same row
(`busKinematics.stopArrivalMinutes()`, aligned to the solver's legs — schedule, not demand, so no
figure moved), and `512ae65` stops hiding the quiet rows (the owner noticed the penultimate stop and
the end stop of each leg were missing, which was the display filter dropping all-zero rows — every
stop of the run is now shown), `6ded4b5` makes each rider alight at their own destination from the
solver's cells (the bus no longer empties a leg early and no longer invents seats — which moved the
saturation figures, 39: 26.2% -> 54.1% left behind), and `4f3b1ff` is the consistency audit the owner
asked for: the rungs reconcile exactly, **except** that a route with no service scored a zero wait
penalty and so became the fastest option in the network (route 3 carried 71,823 riders/day with no
buses, while the capacity panel said it had no service). No service now means no choice set (§8d(4)):
served/assigned 366,953 -> 296,289. Re-measuring the morning peak then exposed one more: route 74 is a
loop and its stop flows were counted twice (82,979 vs 81,733 allocated), inflating its head counts —
fixed in `8a31a69`, and allocated now equals capacity riders to the last float on every route. The
saturation table is re-measured on that build: **39 53.9%, 74 55.4%, 75 48.8%, 226 2.5%**. All eight
are local, so **dev was eight worker commits behind local until the next push** — nine including the
integration review's `ceff180`, pushed 2026-02-20 **`417f7b6..ceff180`**, then the owner's six-item
patch `b546c1f` pushed **`ceff180..b546c1f`**, so dev is level with local and production is one patch
behind.
No worker pushes and no worker can read a remote, so what a Space runs is known only from the push
output — date it. Schema is unchanged at **14**, so this rollout carries no migration and no rollback
hazard.

Superseded history: production was `ec51a1a` (`v2.4.1.3`, schema 11, 112/112) until 2026-02-19,
when 2.4.2 shipped with 31 commits and three schema steps.

**Pushing is permanently fixed — remotes use SSH, not tokens.** Both remotes now read

```
origin   git@hf.co:spaces/dhyder/ufa-transit-flow-estimation
staging  git@hf.co:spaces/dhyder/ufa-transit-flow-estimation-dev
```

A plain `git push staging main` works, for the owner and for an agent session alike. Nothing to
paste, no credential store to go stale.

Why the previous arrangement failed, recorded so it is never rebuilt: Hugging Face retired
**account passwords for git**, and this machine has no user-installed Git, so the only git is the
one bundled with the app — whose credential helper kept offering an old password. Every push then
died with *"Password authentication in git is no longer supported"*, and Windows' credential dialog
would not accept a 70-character token pasted into it. SSH keys sidestep all three: the key is
registered once at `https://huggingface.co/settings/keys`, and `ssh -T git@hf.co` answers
*"Hi dhyder, welcome to Hugging Face."*

If a future machine needs this again: `ssh-keygen -t ed25519`, press Enter three times, copy
`~/.ssh/id_ed25519.pub` into HF's SSH keys page, then
`git remote set-url staging git@hf.co:spaces/dhyder/ufa-transit-flow-estimation-dev`.
Fallback if a network blocks port 22: Hugging Face also serves SSH on port 443.

**Do not** put a token in a remote URL — it would be written into `.git/config` inside a **public**
Space repository.

**Parity before every worker chat (owner, 2026-02-19).** Production and the dev Space run the SAME
commit before a new worker chat is briefed. The integration chat performs that push; workers never
push. Why it is a rule and not a nicety: on 2026-02-19 `v2.4.2` was recorded as being on both Spaces
while the dev Space was on `bd4436b`, two commits behind, so the release tip was never rehearsed there
and the owner's click-through tested the pre-tip build. It looked identical because the missing
commits were a `.gitignore` line and a dead-file deletion; a real difference would have been equally
invisible in the record. A Space's commit is known only from a push's output — `git ls-remote` is
refused in this environment — so date what the push prints.

**Production promotion is a separate act** and needs its own explicit green whistle. Before
promoting 2.4, run the app against real data on the dev Space — the harness proves invariants, not
that the timetable and simulation behave sensibly on a real network.

---

# Part 5 — Cross-version gates
The things that must be true at *every* release, taken from the infrastructure built on
2026-02-10:

- **227 logic checks pass** in a real browser (`devtests.html`; the standing count at `df5851b`,
  227 passed / 0 failed), golden digest unchanged unless data was deliberately regenerated. The node
  commands (`dev/verify.mjs` 99/99 parsed · 88 linked · 11 browser-only · 0 broken, `dev/checks.mjs`
  14/14, `dev/checks/duties.mjs` 56/56) are a fast filter, **not** the gate: they cannot see a check
  that throws, which is how four failures reached a release.
- A schema bump updates three things in the same commit: `SCHEMA_VERSION`, the `schema v10` pin in
  `devtests.html`, and `withoutModelConstantAdditions()`.
- The 9-point smoke suite passes locally before pushing.
- Deployed staging artifact verified before production.
- `dev/rules-test.py` re-run against the dev project after any Firestore rules change, and
  **both rules files edited together** — they are one policy in two files, and the dev Space
  is only a rehearsal of production while they match.
- **After any rules publish, the admin performs one real write** (save global mirrors)
  on the affected project. Denial tests only prove the lock; they cannot prove the key
  fits, and a typo in the *published* copy is invisible to every static check. This is a
  manual gate because it cannot be automated without the admin's credentials.
- `firebase.local.js` mirrored if the cloud hydration sequence changes.

# Part 6 — Product question (answered)

Consumer: the city transport department, of which the user is part. Analysis for internal
decision-making, on a network where most routes run at or near capacity.

Consequences already reflected above: capacity and unmet demand are core rather than
optional; operating cost moves into 2.4.x; reporting (3.1.x) is the artefact the department
circulates, not a nicety; and the trip rate is carried as a band, never a point.

---

# Part 7 — Execution order

## Current builds

| Where | Commit | Schema | Carries |
|---|---|---|---|
| Production Space | `951e18e` | 24 | the 2.4.3-2.4.7 run and the accepted 2.5.0 shift planner: per-stop capacity and unmet demand, the six-tab shell, one animation clock, the one-day-surface editor, route block boundaries, the rest-aware duty model, Stops > Schedules wired to the planned runs, leg filtering in the Runs table, dense block/bus numbering |
| dev Space | `eaab547` | 29 | all of production, plus 2.4.5 constrained reassignment, the 2.5.1 scenario store, the Wave 9 review corrections, the shift planner's two-lane timeline with stand lengths saved in the workspace, the rest-stop meal rules with the mid-run cut, and Wave 10 scenario comparison/export |
| GitHub `dev` (source of the dev Space) | `eaab547` | 29 | the tree above; `origin` is GitHub and `.github/workflows/sync-hf.yml` deploys `dev` to the dev Space and `main` to production. The direct `dev` git remote (HF) is legacy and must not be pushed to |
| Local `main` / GitHub `main` | `df5851b` | 26 — one promotion behind `dev` |

Production is one promotion behind: a schema-26/27 workspace still loads there, but the app warns
that the file is newer than the build and features it needs may misbehave. The schema-5 to 27
migration chain is the one the harness pins; a workspace saved before a push reads through it on
load. Promotion is an owner act: say "push to prod" and `dev` is merged into `main` on GitHub so the
workflow deploys it.

No version tag was created for these builds. The last release tag remains `v2.4.2` at `82eb4a1`;
production has run untagged builds since `d6ae36d`. Tagging is a separate owner decision.

Entry dates in this file are the session's own labels, not commit dates: the repository's
timestamps run 2026-11-14 to 2026-12-02, so a "2026-02-xx" label is not the day of the commit it
sits on.

## Shipped

| Release | Tag | Content |
|---|---|---|
| **2.4.2** | **`v2.4.2`** | **The day reaches the model: periods, per-period route choice from each route's own departures, dwell from the riders at each stop, the period selector, the coverage/captured/riders ladder. Schema v12→v14. Ships with three OPT-IN previews: the painted partner view, the Places layer (2.4.3's decision set), and the experimental distance-decay form (off by default, red Calibrate button when on). Also carries the tour-flow attribution fix (a place's tours are shared between its cells, not copied to each), place names instead of `dz_` addresses, a vector place boundary, and the walk radius as a persisted setting. Production `82eb4a1`, 2026-02-19.** |
| 2.3.11.5 | `v2.3.11.5` | Testing infrastructure: dev seam, local backend, Tier 1 harness, dev Space and dev Firebase project, behavioural rules tests |
| 2.3.11.6 + 2.3.12 | `v2.3.12` | Map split and stores; demand accounting, conservation, demand zone layer and its three views; projection consistency end to end |
| 2.4.1.3 | `v2.4.1.3` | Import preserves the operating model (vehicles, patterns, day types, segment times) through one shared restore; desire lines clear with their popup and the chosen share redraws for the next cell. Production, verified on the live URL (112/112) |
| 2.4.1.2 | `v2.4.1.2` | Owner-reported fixes + fleet-derived service (schema v11), dev Space then production |
| 2.3.13 | `v2.3.13.1` | Scale readiness: gzip+base64 codec with sha256 gate, one-document storage below 700 KB and manifest+chunks above (no practical ceiling), honest size meter, painted-cell click resolution. Follow-ups in the same release: golden restore, concentration-weighted heatmap bins, painted-cell outline, canvas bulk inventory, density by true cell area, 400 m ring pinned to distance |
| 2.4.1 | `v2.4.1` | The day and the service become editable: per-category ghost scale (v6), pattern library of pulses, day types, vehicle library, per-route service in three modes, per-segment travel times, standing time on each end stop, and a schedule+kinematics bus preview with a simulation clock. Data model and editors only — no model behaviour change. Production, verified on the live URL (97/97), with workspace migrations from v4 |

When `v2.3.13.1` shipped, both Spaces ran `64dcdf0` (`v2.3.13.1`). 2.3.11.6 has no separate tag —
it was committed inside the 2.3.12 branch and is described in the `v2.3.12` tag message.
`v2.3.13` tags `8fa3193`, the codec/chunking bundle as reviewed; `v2.3.13.1` tags what
actually reached production, which adds the four review follow-ups.

## Next

**Current as at `df5851b`.** The shift planner is on both Spaces — production carries the 2.5.0
engine, dev adds the Wave 9 review corrections (Basic/Precise service, exact fleet, the derived
end). "Accepted" means the owner took the engine, not that every route is legal. 2.4.5 (Wave 8) and
2.5.1 (Wave 9) are built on dev only; the next unbuilt numbered slice is **2.5.2-2.5.3, scenario
comparison and export** (Wave 10). The 2026-02-19 reasoning below is history; where it disagrees
with this block, this block wins.

**2026-12-02 — the shift planner's stop rules are settled, and it is the last Phase 2 engine work.**
Meals sit at REST stops (default: the route's end stops), reset stands and special breaks at end
stops or rest stops, and a rest stop the bus only passes is handled by CUTTING the run at it (two
shortened runs, painted yellow, counted in `report.mealCuts`). The timeline's two lanes and the
saved stand lengths are on `dev`. Gates after this work: `duties` 63/63, `timeline` 11/11,
`checks.mjs` 16/16, `feasibility` 11/11, `verify` 100/100 · 0 broken, `devtests.html` 227/0. Nothing
was promoted: `dev` moved, `main` and production did not. **The next unbuilt slice is still
2.5.2–2.5.3**, after which Phase 3 (3.0.x roles and accountability) is reachable; the two Phase 2
items that are not code are the department's `5+` observations (the 2.4.4 gate) and the promotion
itself.

**The planner's one open item is a legality finding, not a bug.** On the baseline workspace, 7 of
the 8 service routes plan with zero violations; route 74 cannot be covered, because 10 of its
duties would drive 648 min against the statutory 540-min daily driving limit plus the 60-min
tolerance. The engine names them; it does not invent a relief point. Covering route 74 needs a
designated relief stop or another vehicle, which is the owner's decision.
`dev/checks/duties.mjs` pins the case at scale.

### Wave 8 — ANSWERED 2026-02-24, implemented as 25e41bf + a7afacb

**Owner's answers: 1A, 2 proportional, 3A.** A refused rider may use **any current route serving the
same origin place → destination place pair**, plus **later departures** of the full route, **inside the
same reporting period**. No walking to a different place pair, no transfers (the transfer mechanic does
not exist yet). Pass-up is **proportional**: every origin-destination flow boarding at a refused stop
loses the same fraction. Full is **physical seats + standing**, queue-and-retry; a target level is
policy, not physics.

**The decisive consequence the owner stated:** if no way exists to make the trip in time, the rider is
**rejected** (they walk, cycle or take a taxi). Rejections must be reported **per place pair** — that
number is the unmet demand of the network. A single network total is not enough.

The implementation follows those answers in `allocation.js` (`constrainAllocations`), with the queue
and final `unmetByStop`/`spillByStop` supplied by `capacityLoads.js`. Diagnostics prints a
**Rejected demand by place pair** table; the summary carries `rejected`, `rejectedByPair`,
`rejectedPairs` and `reassigned`. Tail riders after the last departure are offered only to later
same-pair departures and rejected if none exists, never moved to an earlier bus; a competing route's
spare seat only counts on a departure strictly after the minute the rider began waiting at that
stop, so a bus leaving in the same minute cannot absorb the queue. The engine extracts each refusal **once**, so a rider cannot ping-pong between two routes
for every iteration and inflate both totals. `summary.reassignmentConverged` and the pass count are
published, and Diagnostics prints a **did not converge** warning instead of presenting a capped run
as final.

**Still engineering, not owner decisions:** iteration cap (12), damping, the exact table cut, and how a
non-converged solve is labelled. Those are reported here rather than decided silently.

The original decision sheet is kept below as history.

**1. Where may a refused rider go, and over what time window?**

- **A.** Any other current route already serving the same **origin place → destination place** pair,
  plus later departures of the full route. Reassignment stays inside the period being solved: no
  walking to a different place pair, no transfers, no carrying the queue into the next period.
- **B.** A, plus walking access to a neighbouring stop or place. This reopens the access/place choice,
  not just route choice.
- **C.** A, plus one-transfer itineraries. Transfer routing is otherwise Phase 4.

**Recommendation: A.** It uses the choice set the solver already builds. It also has an honest
consequence: where only one route serves a pair, a refused rider can only wait for the next departure
of that route; if none has room before the period ends, the rider is reported **abandoned**, not
silently pushed into the next period.

**2. When a departure fills, which riders are left behind?**

- **A. Proportional pass-up.** Every origin-destination flow boarding at that stop loses the same
  fraction of its riders. The refused flow re-enters the next iteration and is offered to the
  remaining routes or the next departure.
- **B. First-come by arrival time.** Earlier arrivals board and later ones wait. The model currently
  has uniform arrivals between departures, not a queue at 08:12, so this would require a new
  within-window arrival assumption.
- **C. Priority policy.** For example, longer trips or no-transfer riders board first. This is a
  political rule and would need to be stated as one.

**Recommendation: A**, labelled as a proportional assumption. It is deterministic and extends the
proportional way a boarded head count is already placed onto its destinations. Do not call the result
an observed refusal count.

**3. What counts as full, and does the rider know before boarding?**

- **A. Physical capacity.** Seats plus standing from the assigned vehicle; only level 5 refuses. The
  rider tries the bus, is refused, and is then reassigned (queue-and-retry).
- **B. Policy capacity.** A target load factor or maximum level (for example, seats only, or no level
  above 3) creates the refusal. That turns a service standard into unmet demand.
- **C. Full-knowledge equilibrium.** Riders avoid a route they expect to be full before trying it, so
  capacity enters the choice itself rather than being discovered at the door.

**Recommendation: A + queue-and-retry** for Wave 8. The model already treats a target level as policy,
not physics. A policy cap can stay a displayed scenario target; full-knowledge avoidance can be a later
mode if the department wants it.

### After Wave 8

2.5.1–2.5.3 (scenario store, comparison, export) follow immediately. 2.4.4's level-agreement gate stays
open until the department's observations are entered through 2.4.4a; that is external data, not code.
Phase 3 begins after the scenario layer.

### 2026-02-19 reasoning (history)

**Rewritten 2026-02-19 after `v2.4.2` shipped. Read the delivery-plan table above for scope and gates;
this is the order and the reasoning in one place.**

**Pit stop 5 (2026-02-21) — the duty model obeys the owner's five rulings, and the harness proves it.**
Relief stops are **designated end stops only**; block boundaries may be **any stop** (and an empty list
means every stop, which is why the old behaviour is still reachable); a **relief stand defaults to 10
minutes and is marked a default**, never a measurement. Two limits replaced the retired ones: a **maximal
block duration (default 180 min)** and a **maximal duty time**, with the split rule *one driver may hold
two blocks iff the gap is under the max gap and neither block exceeds the block limit*. `maxDrivingMin`
and `maxSpreadMin` are gone and are **not** reinterpreted from storage. Engine and editor shipped as
`7d62b82`; the browser pins that still asserted the retired rules were rewritten in `cf44616`, taking
`devtests.html` from 169/16 (stale pins, not bugs) back to **181/0** — the count never moved, nothing was
relaxed. `dev/checks/duties.mjs` reads values from the same functions, so the browser and Node gates
disagreeing means the browser is looking at a stale module.

**Next after pit stop 5, in the owner's order:** (1) capacity table sortable with proposed routes hidden;
(2) the stops table — one scroll, sortable, passing buses per day, busiest hour; (3) merge the animation
panel; (4) merge Days and Trip-timing; (5) Stats sort/filter; (6) the Places tab; (7) Vehicles as the
4th Calibration sub-view; (8) remove the nine sidebar buttons. Each lands with its pins updated in the
same commit, and the page suite read through the collaborative preview tab (headless Chrome cannot start
here) before the dev push.

**A. 2.4.3 — Service reaches allocation.** **On the dev Space 2026-02-19 (`74e9e9c` + `417f7b6`);
production awaits the integration chat; `62eeaaa` (per-stop In/Out) is local and unpushed.** Capacity
per route per period, head counts per departure per stop with the boardings and alightings that
produce them, the department's level, and unmet demand as a lower bound — all in the existing
route-insights panel.
**The one open acceptance item is gate (b):** the department's observed `5+` rows are not in the
repository, so the comparison has not been made and must not be faked. Ask the owner for the
observation list (route, direction, stop, departure time, level/`5+`). The post-release question also
stands: compare this slice's saturation against the routes the department calls crowded **before**
2.4.4 begins.

**B. 2.4.4 — Observed-load validation + operating cost.** Validates predicted LEVELS against the
department's observed 1-5 data, per route, direction, stop and departure. Not calibration; unaffected
by calibration moving to Phase 3/4.

**C. 2.4.5 — Constrained reassignment.** The slice the 2.4 line exists for. Needs the choice-set
question answered before it can be scoped honestly.

**D. 2.4.6 — Day animation.** Per-minute vehicle positions; derived loads labelled as derived.

**E. 2.4.7 — One surface, every tab.** `Map · Answers (Stop / Route / Pivot) · Diagnostics · Report`,
run as a mode on the ONE map rather than a second instance (measured 2026-02-19: a second map would
require parameterising 6 modules, 54 `L.*` sites and 7 map-bound objects before it could exist).
Gate: one number, one function, one mutator — the editing rule the owner asked for.

**F. 2.5.0 — Duty and shift planning.** Blocks, duties, shift limits. Needs the department's shift
rules, which are their numbers, not ours.

**G. 2.5.1-2.5.3 — Scenarios**, with the trip-rate band as scenario zero, using the comparison view
2.4.7 establishes. **2.5.1 built 2026-02-24 (schema 25); 2.5.2-2.5.3 remain Wave 10.**

**H. Phase 3 (3.0.x-3.3.x)** — roles, then the artefact that leaves the building (charts, spreadsheet
export, report template), then durability, then localisation.

**I. Phase 4 (4.0.x-4.4.x)** — grid editing as a map MODE, custom POIs, transfer routing (the largest
modelling addition left), tram/custom geometry, deeper economics.

**J. Calibration — Phase 3 or 4, NOT 2.3.14.** Owner: "we can't calibrate on a half-baked model."
Until then every magnitude is honestly uncalibrated and every view must say so.

## Parallel, no code

Data requests that none of the above blocks on: align the trip-rate estimates to common
units (boardings vs linked trips vs persons); request pass-up / refusal counts at the worst
stops, the only observable path to latent demand; chase the detailed OD dates, since shape is
worth more than more annual totals; find a source for temporal profiles per category.

## Per-task workflow

Branch locally → `node dev/verify.mjs` (69 modules link, 0 broken) → `node --import ./dev/register.mjs dev/checks.mjs` (12 model invariants) → Tier 1 harness in a real browser (`devtests.html`, 130 checks, digest unchanged unless deliberate) → Tier 2 local run on a fresh port
(`python dev/serve.py <unused port>`) → push to staging → verify the deployed dev Space →
production only with authorisation → tag.

## Gates that can change the plan

- **After step 2:** rework size, and whether 2.4.2 is a release or a modelling project.
- **After step 4:** the bloat factor should drop to 1.0. If it does not, the constraint
  regime is wrong.
- **After step 8:** does the model saturate the same routes the department knows are
  crowded? That is the strongest available end-to-end validation.
