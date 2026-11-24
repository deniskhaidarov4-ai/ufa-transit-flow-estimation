# Demand model — design and implementation note

Status: the demand model is the allocation — it is not an option any more, and the diagnostics
panel no longer offers a checkbox that turns it off (unchecking it used to replace the whole
allocation with coverage potential and keep the column headings). The legacy coverage path survives
as a developer comparison behind `?legacy=1`. Return legs use the existing two-leg route structure.
Access choice and calibration remain pending — calibration is deliberately last, because it needs
the full network loaded first (~100 routes, ~1400 stops).

**2.4.2 (built 2026-02-19, not yet released)** adds the reporting periods, waiting computed from
each route's own departures, dwell derived from the riders at each stop, and per-route fare
collection. It moves no daily total: see §10, which is the authoritative description of what the
model does now. **Capacity and unmet demand are still absent** — this is 2.4.3.

Released as **v2.3.12** (which also carries the 2.3.11.6 structural work) and deployed to
production on 2026-02-11. Two conventions are now consistent end to end: the grid arrays
are linear in latitude, every accessor reads them that way, the zone layer is built in that
convention, and overlays are resampled to the projection when painted, so a band is drawn at
the latitude it describes. Workspace offsets remain available but should only be used for
genuine source-grid misregistration.

Scope: `ufa/` only. No Python pipeline changes. `SCHEMA_VERSION` is **12** as of 2.4.2 (see §6).

This note records the replacement for the current “population × POI coverage potential”
quantity. It is deliberately explicit about units, because the current model presents an
accessibility index as if it were ridership.

---

## 1. The ladder of quantities

Every output must belong to exactly one rung. Coverage is never called demand.

| Rung | Quantity | Definition | Unit | May be called demand? |
|---|---|---|---|---|
| 0a | Catchment coverage | residents / jobs / POIs within 400 m of a stop | people, POIs | no |
| 0b | Accessibility index | current `computeRawOD` value, numerically unchanged | index (POP × POI × time⁻ᵇ²) | no — **coverage potential** |
| 0c | Captured coverage | rung 0b × the route's own logit share of each pair — the only rung a timetable can move (§10.5) | index | no — still coverage, now priced against competitors |
| 1 | Latent demand | control population × trip rate | one-way person-trips/day | yes |
| 2 | Accessible demand | latent demand whose ends pass the access/mode filter | one-way person-trips/day | yes |
| 3 | Assigned demand | accessible demand partitioned across competing routes | one-way person-trips/day | yes |
| 4 | Served demand | assigned demand on routes that actually operate | one-way person-trips/day | yes |
| 5 | Unmet demand | accessible − served, reported by zone/route/period | one-way person-trips/day | yes |
| 6 | Observed ridership | annual boardings ÷ 365 | boardings/day | observed, not modelled |
| 7 | Load profile | served demand by segment, direction, period | persons/period | yes |

Rungs 1–5 are modelled. Rung 6 is calibration/validation. Rung 0b is the existing model
and remains available as a clearly labelled accessibility output.

### Scope of the counted trips

The model targets **periodic, predictable person-trips**, not every movement a person
makes. Two consequences matter for interpretation:

- A multi-purpose chain is collapsed to a home-based tour: `work → shop → home` is
  treated as `work → home`.
- Outpatient-origin trips are out of scope and must not become productions.

The first implementation has no trip-purpose segment, so this is a scope rule for the
rate and calibration, not an implemented per-trip filter.

---

## 2. Trip-rate anchor (Option B)

The canonical rate is:

```text
effective transit rate = all-purpose person-trips per resident per day
                       × transit mode share
```

Store the result as **one-way transit linked trips per resident per day**. Record the two
inputs, their sources, and dates separately. Never store only the product.

Default placeholder band until sourced numbers exist:

```text
low 1.5 / central 2.0 / high 2.5 one-way transit trips per resident per day
```

The band is a scenario input, not a calibration result. Report outputs across the band;
never publish a single absolute figure without it.

### Tours vs one-way trips

The model is a home-based tour model. One tour contributes two one-way legs. If `R` is the
one-way rate, tour productions are:

```text
H_i = population_i × (R / 2)
```

`H_ij` is the number of tours from zone `i` to zone `j`. The one-way flow between the pair
is `T_ij = H_ij + H_ji`, and therefore:

```text
Σ_i Σ_j T_ij = population × R
```

If a source reports tours rather than one-way trips, convert explicitly (`× 2`) and record
that conversion. Do not let the unit conversion hide inside the level factor.

---

## 3. Demand geography: the block layer

Demand zones are derived from the existing 200 m baseline grid. Stops are access points,
not demand zones. Adding a route must not change the demand geography.

### Base data

- Effective residential population: aggregate `effectivePopGrid` (population-grid
  resolution) into 200 m baseline cells, using the same **linear latitude** row mapping
  and workspace offsets as `baseline.js`. Click resolution in the map inspector goes through
  the **painted pixel** (`geo.getPaintedCellIndexAt`) and then to that pixel's source row, so
  what you click, what is drawn and what the model reads are the same cell — projected space
  is a display convention only and no demand data is read from it.
- **Grid geometry is not square, and nothing may assume it is.** The population grid uses
  uniform degree steps without a latitude correction, so its cells are **55.0 × 95.5 m**
  (0.00526 km²) — not 100 m squares. The baseline grid *was* corrected when it was built and
  its cells are ~200 m squares (0.04 km²), which is what makes `BASE_CELL_KM2` honest.
  Consequences that are already handled and must stay handled: population values are **people
  per cell**, so every count-based calculation (stop 400 m rings, zones, voronoi, the demand
  model) is shape-free; any people-per-km² figure must divide by `geo.cellAreaKm2(meta)` for
  the grid it came from, never by a constant; and area weights must only be used with the
  baseline grid's own area. A single harness check pins both areas, so a regression to square
  assumptions fails loudly.
- The 400 m catchment is a **distance** rule: `forEachCellWithin400m` sizes its window from
  the grid's real spacing and admits each cell by true geodesic distance. On the real
  population grid that yields ±4 rows (382 m) and ±7 columns (385 m) — deliberately
  anisotropic, because the cells are. Do not "simplify" it into a square window.
- Attraction **activity for geometry**: raw POI count from `rawPoiGrid`, so changing POI
  weights or `ghostPopScale` cannot move the zone geography. Weighted attraction mass
  from `attractionPoiGrid` is stored on each zone for the demand model, not used to choose
  tiers.
- No new source dataset and no editable grid. The block layer is always derived.

### Row conventions

The two source files do **not** share a row convention:

- `ufa_population.json` rows run **north → south** (row 0 = north).
- `ufa_osm_baseline.json` rows run **south → north** (row 0 = south).
- `rawPoiGrid` / `attractionPoiGrid` are re-indexed to **north-row** by `baseline.js`.

The zone aggregation writes a **north-row** population array, like `rawPoiGrid` and the
zone builder. Only reads from `baselineGrid.data` use the `height - 1 - row` reversal.
Reversing the derived array a second time flips the city north/south and silently moves
population into the wrong cells.

### Tiers

Four nested tiers, all aligned to the 200 m base:

| Tier | Block size | Baseline cells |
|---|---|---|
| 0 | 3.2 km | 16 × 16 |
| 1 | 1.6 km | 8 × 8 |
| 2 | 800 m | 4 × 4 |
| 3 | 400 m | 2 × 2 |

First implementation: choose **one tier per 3.2 km parent** from population-density and
attraction-density quantiles, then tile that parent uniformly at its tier. This is a
non-overlapping, nested partition. Within-parent variable subdivision is a later
refinement, not required for the first conservation gate.

Algorithm:

1. Aggregate base cells into 3.2 km parents.
2. Compute parent population density and POI density.
3. Assign separate quantile-based tiers for population and POI density; use the finer of
   the two (`max(tierPop, tierPoi)`).
4. Smooth parent tiers so adjacent parents differ by at most one tier. Propagate
   refinement outward (`tier = max(tier, maxNeighbourTier − 1)`) until stable.
5. If the active-zone count exceeds the budget, coarsen the least dense parents first,
   then re-smooth. Target 2,000–4,000 active zones.
6. Create zone records only for sub-blocks with population or attraction above zero.
7. Population-weighted centroid; if population is zero, attraction-weighted. A zone with
   neither is not active.

Zone record:

```js
{
  id, tier, parentRow, parentCol, subRow, subCol,
  population, poiCount, attractionMass, areaKm2,
  centroid: { lat, lon },
  cells: { row0, col0, row1, col1 } // inclusive base-cell bounds
}
```

`Σ zone.population` is the default control population. An explicit override is a single
number, stored separately from the derived zones.

Block-layer metrics available without recomputing the demand model:

- Per zone: `population`, `poiCount`, `attractionMass`, `areaKm2`, population density,
  POI density, attraction density, tier/size, centroid, base-cell bounds.
- Per layer: active-zone count, control population, total active area, total POI,
  total attraction mass, layer densities, tier mix, and budget status.
- Demand diagnostics add access metrics: zones with no access, multi-access zones,
  candidate links, and short-trip exclusions.

Three raster views use the zone layer directly, on the 200 m baseline canvas:
**trip origins**, **trip destinations**, and **total trip density**. For each zone:

```text
production_one_way  = population × rate
attraction_one_way  = 2 × zoneAttractionToursAll
total_one_way       = production_one_way + attraction_one_way

origin_density      = production_one_way / area
destination_density = attraction_one_way / area
total_density       = total_one_way / area
```

“Origin” here means the **home/production end** of a tour, and “destination” means the
**non-home/attraction end**. They are not directional inbound/outbound counts. A tour
touches each end twice: the home end has the outbound departure and return arrival, and
the attraction end has the outbound arrival and return departure. That is why one
attracted tour contributes `2 ×` one-way trip ends at the destination zone. This is why
an industrial zone with POIs but no residents is colored on the destination and total
views: it has zero production but non-zero attracted trips.

The heatmap is **latent demand**, before the access/mode filter: origins use all
production, and destinations use `zoneAttractionToursAll`, which accumulates every
destination that received a tour share. `zoneAttractionTours` is the eligible subset used
by the place-pair matrix and by diagnostics. A destination with no accessible place is
therefore visible on the demand layer but contributes no assigned matrix flow; the matrix
and assignment account for that separately. These are model demand, not raw POI mass.

The three layers are separate grid-layer options. Each uses its own five **quantile
bins** (20th/40th/60th/80th percentiles) with a pale-yellow to dark-red ramp and a layer-
specific legend. The grid inspector always reports all three: origin trip ends, destination
trip ends, total one-way trip ends, and their densities. It never falls through to the raw
baseline-cell inspector. The origin view does not need the streamed demand matrix; the
destination and total views do, for zone attraction.

### Overrides and caching

- A single zone provider returns `override ?? derived`. Persist overrides only, keyed by
  zone ID, never the whole derived layer.
- Cache key: `gridsVersion`, both grid offsets, zone algorithm version, and the
  population/attraction weights used. Add `zoneDataVersion` to any persisted cache
  signature when overrides are introduced.
- Zones are frozen for a run. Route edits do not invalidate them.

---

## 4. Demand model

> **2.4 built, waiting only on the department's profiles.** The mechanism is in place: every place
> type carries pulse-shaped **incoming and outgoing** profiles (max 8 blocks each), individual cells
> can be staggered, and day types are saved as named presets — the data model since 2.4.1, the
> behaviour since 2.4.2 (§10.1). What is still **flat** is the input: with no per-category profiles
> entered, every place is a flat day, so the split reproduces the clock and AM/PM are mirrored.
> Entering real profiles is what makes them differ, and it is external input, not code.
> Locked decisions and the compute reasons: **AGENTS.md §8d D1–D4, D7, D10**; delivery order:
> **ROADMAP Part 2, "2.4 delivery plan"**. **The gate held: switching the profiles on moved no daily
> total** (proven cell by cell, §10.7). Read the text below as the model *as implemented today*.

Production-constrained gravity with home-based tours, single “all purposes” segment for
the first implementation.

```text
H_i      = population_i × (R / 2)
A_j      = attraction mass of zone j
c_ij     = access walk + wait + in-vehicle time
f(c_ij)  = c_ij^(−b2)                  b2 = 1.3 default (renamed timeElasticity)
H_ij     = H_i × A_j f(c_ij) / Σ_k A_k f(c_ik)
T_ij     = H_ij + H_ji
```

Only eligible destinations enter the denominator. If an origin has no eligible
destination, its tours are reported as excluded; they are not silently redistributed.

Mass elasticity `b1` is optional and defaults to 1.0. Do not add a separate `b0` level
factor: the trip rate is the level anchor. One global calibration factor may be introduced
later, clearly separated from the rate.

### Attraction mass: residential and non-residential people

`A_j` is not a raw POI count. Each cell's people are split by GHSL residential share: the
residential part becomes effective population (the origin side), and the **non-residential
part — "ghost population" — becomes destination attraction**, because a person present at a
workplace or a market is a plausible trip end, not a trip origin. Ghost mass is spread over a
cell's POI categories in proportion to that cell's **building units** (the weighted POI mix),
then each category's share is divided by that category's own divisor:

```text
attraction_k = w_k · poi_k + (ghost · (w_k · poi_k / Σ_m w_m · poi_m)) / scale_k
```

The two parameter groups are different quantities and both stay free (owner, 2026-02-18):

- `w_k` — the eight **category weights**: how many units of **building** one OSM POI of that
  category represents. It exists because OSM does not distinguish a kiosk from a hypermarket or
  a college from a university, so the raw count under-describes building volume.
- `scale_k` — the eight **ghost scales**: how many non-residential people one unit of building
  of that category accounts for (equivalently, the trips it generates). Dividing people by it
  yields equivalent building units, which is the same unit as the first term.

Because the two act on different inputs (POI counts vs people) they are not two knobs for one
effect, and neither has to be frozen. Both are user-facing; calibration is phase 4+, not part
of 2.4 (the department wants a tool it can tune itself).

Ghost mass is apportioned **before** the per-category division, by building units, so a cell
that is pure offices converts all of its ghost mass at the office rate and a mixed cell
interpolates. Before v6 there was one global divisor (default 200, one workspace stored 110);
with eight *equal* divisors the v6 formula is bit-identical to the old one, which is what makes
the v5 → v6 migration arithmetic-neutral.

Two cautions for anyone touching this:
- The computation exists **twice** — `attractionMath.js` (used by `baseline.js`, main thread) and
  `gridworker.js` (the worker, which cannot import because it is deliberately a classic worker).
  They must stay numerically identical, down to the `Math.fround()` rounding of the
  residential-share column; the Tier 1 golden is what pins them together (invariant 13). The
  grid signature and the zone signature both include all eight divisors via one shared
  `ghostScaleSignature()`, so a divisor change cannot reuse a stale grid or stale zones.
- Do not re-introduce a second, independent way to apportion ghost mass. The weighted mix is
  the apportionment; the divisor is the conversion. Splitting one of them differently (e.g. by
  unweighted POI counts) silently changes every attraction figure and breaks the v6 migration
  equivalence above.

### Eligibility and conservation

The all-purpose total splits into transit and non-transit:

```text
all trips = transit trips + walk/other trips
```

Two different operations, never mixed:

- **Pruning for compute** (e.g. unreachable pairs): renormalise per origin so the origin’s
  total is unchanged.
- **Eligibility / mode filter** (e.g. no transit access, short trip): move trips to
  walk/other. Do not renormalise.

Short-trip ramp (`0.4–1.0 km`) is applied at the **access-stop** level, never to zone
centroids and never tied to zone size. Walk access is an adjustable parameter.

Implementation detail: a zone can access up to four places within the walk threshold at
**both** ends. At the home/production end the tour is spread over those candidates by an
exponential distance-decay weight (`exp(-km / 0.5)`). At the attraction end, each
destination zone's tours are first spread over its candidate places with the same decay,
then the resulting destination-place buckets are allocated to the origin candidates,
excluding the destination place itself. This is algebraically the same as a full
origin×destination pair product, but avoids a pair loop per destination zone. If an origin
can only reach a destination through the same place, those tours are same-place walk/other
and are counted as excluded. The short-trip ramp uses the chosen access-place pair's
distance, never the route's detour, and suppressed tours are reported as walk/other.

### Assignment

- Current routes only, direct trips only, for the first implementation.
- Choice cost from the start: walk to stop + wait + in-vehicle. Transfers, fare, and
  crowding are later.
- Per OD pair, route shares from the logit sum to 1. A person is counted once.
- Outbound and return legs are assigned separately, so they may use different routes.
  Leg choices are independent for now; tour consistency is a later refinement.
- A route whose stop list contains both an outbound and a return leg already serves both
  directions through the existing leg logic. Do **not** mirror the whole stop sequence:
  for loop routes that would duplicate service and double-count boardings.
- Unserved demand is split into two causes: **no route in either direction** and
  **one direction only** (a stop exists on one leg but not the return leg). Report the
  split; a one-way pair is a route/stop-data gap, not a reason to suppress return trips.
- Proposed routes use the same eligibility/coverage machinery but are not part of the
  current allocation until a scenario mode exists.

### Outputs

No stored OD matrix. Stream per origin; heatmaps are read-only raster views of the zone layer.
retain aggregated outputs:

- route boardings by direction and period
- segment loads by direction and period
- served / unmet / excluded by zone and route
- resolved control total and excluded share

Keep the aggregate under ~1 MB. Report an unresolved excluded share rather than failing
the whole run.

---

## 5. Parameters and provenance

| Name | Default | Notes |
|---|---|---|
| `demandEnabled` | `true` | primary allocation, **not a user-facing switch**; `?legacy=1` / `?coverage=1` force the legacy coverage comparison (developer path) |
| `tripRateBasis` | `allPurposeXShare` | Option B |
| `tripRate` | 1.5 / 2.0 / 2.5 | one-way transit linked trips/resident/day |
| `allPurposeTrips` | `null` | sourced input |
| `transitShare` | `null` | sourced input |
| `rateSource`, `rateDate` | `null` | provenance |
| `timeElasticity` | `1.3` | replaces `b2` naming later |
| `massElasticity` | `1.0` | optional |
| `maxAccessWalkKm` | `1.0` | adjustable |
| `maxAccessCandidates` | `4` | places per zone at each end; placeholder |
| `accessDecayKm` | `0.5` | exponential access weight; placeholder |
| `waitTimeMin` | `1.5` | **access** wait only. Route waiting is no longer a constant: it is computed per route per window from the departure list (§10.2) |
| `allocationSensitivity` | `5` | `beta = sensitivity × 0.03`; one value of time for route choice and stop-variant choice |
| `fareCollection` | `exit` | per route: `exit` (2 s board / 5 s alight), `entry` (5/2), `moving` (2/2) — §10.3 |
| `weights` | office 3.5, retail 2.0, factory 2.0, health 3.0, edu 4.0, park 1.0, culture 2.0, transport 5.0 | eight POI weights = building units per OSM POI; hand-set, uncalibrated |
| `ghostPopScale` | 8 × `200` | **v6: eight divisors, one per POI category.** Non-residential people per building unit of that category. Persisted; migrated from the pre-v6 scalar. Placeholder values, unsourced |
| `shortTripMinKm` / `fullKm` | `0.4` / `1.0` | existing ramp |
| `zoneBudget` | 2,000–4,000 | active zones |

Every parameter carries a source or a “placeholder” marker. No speculative schema fields:
add a field only when a reader and writer exist.

---

## 6. Schema and migration

- First slices keep the new configuration in a module constant / in-memory toggle.
- **v6 (2026-02-18) landed the per-category ghost scale.** `ghostPopScale` is a persisted
  eight-key object; the v5 → v6 migration is in `workspaceMigrations.js` (pure, imported by both
  `hydration.js` and `workspace.js`) and turns a stored scalar into eight copies of itself, so
  an old workspace loads and produces identical numbers. `migrateWorkspacePayload()` normalises
  the field unconditionally, so a current-version payload with a missing key is repaired rather
  than producing a NaN divisor. (`SCHEMA_VERSION` became 6 at that point; it is 13 now.)
- **v7 → v13 (2.4.1 → now)**, one bump per added field group: pattern library and day types (v7),
  timing overrides (v8), vehicle library (v9), segment times (v10), fleet-derived service
  (`fleetSize`, v11), per-route fare collection (v12), and **the observed trip length** (v13,
  `modelConstants.observedTripKm`). Each is additive and tolerant: a payload without the field takes
  the default, unknown fields are preserved, and the chain in `workspaceMigrations.js` is now
  `[4,5,6,7,8,9,10,11,12]` — the v11 step is a pass-through because the real work happens in
  `normalizeRouteOperatingFields` / `hydration.js`; v12 is the same shape of pass-through for fare
  collection; **v13 is a real step** because the field is persisted and every workspace should now
  carry it, with `null` meaning "never measured".
- **v13 is newer than the deployed production build.** A workspace exported from this branch cannot
  be opened by `v2.4.1.3`; do not trade exports across the two before the release.
- When further persistence is required, add fields to the same payload and bump again with a
  tolerant migration: missing fields take defaults, unknown fields are preserved.

---

## 7. Baselines

Two different records, never merged:

1. **Regression baseline (test sample).** A frozen fingerprint of the current model on the
   current test workspace: stop/route counts, schema, parameters, coverage potential,
   covered/unserved, assigned, observed/day, per-route `A ÷ O`, and the anchor band.
   Its absolute values are not Ufa calibration results. Purpose: prove the refactor leaves
   the old path unchanged.
2. **Calibration baseline (real Ufa data).** The same ladder on the real dataset with
   observed ridership. Required before tuning the level factor. Saturated routes are lower
   bounds, not equality targets.

Record both in this note or in the release notes. Do not create a second report file for
them.

### Measured so far

- Real Ufa grids, derived zone layer with the baseline workspace's grid offsets
  (`population.y = −0.005`, `baseline.y = −0.004`): **3,826 active zones**, **1,633.68
  km²**, control population **809,849**, POI count **15,328**, attraction mass **45,326**,
  residents/km² **496**, attraction/km² **27.7**. Tier mix 3.2 km **14** / 1.6 km **213** /
  800 m **774** / 400 m **2,825**. Budget met.
- Effective-grid computation: ~2.2 s; zone derivation after grids: ~117 ms (one local run).
- Test-sample regression baseline (linear accessors): **captured** from
  `workspace_Baseline_model_2026-11-14.json` (schema 4; since replaced by
  `workspace_Baseline_model_2026-11-19.json`): 126 stops, 7 routes
  (2 current, 5 proposed), model population **2,934,794**, coverage potential
  **48,256,224**, covered **21,290,931**, unserved **26,965,293**, 1,738 served place pairs,
  assigned **21,290,931**, observed **0**. Current routes: `39` coverage 13,958,907 /
  assigned 11,528,766; `75` coverage 12,048,484 / assigned 9,762,165. Anchor at
  1.5/2.0/2.5 = 1,214,774 / 1,619,698 / 2,024,623. Coverage ÷ anchor **29.8×**;
  assigned ÷ anchor **13.1×**; route-coverage overlap **1.86×**. Annual ridership is absent
  from this workspace, so this is a regression baseline, **not** a calibration result.
- Demand model (default, two-ended multi-access + short-trip ramp) on the same workspace,
  using the linear latitude accessors: zone control population **809,849**, anchor
  **1,619,698**, allocated **547,824** one-way trips, excluded **1,071,874**, place-pair
  matrix sum **547,824**, covered/assigned **257,290**, unserved **290,534**. The unserved
  split is **257,309** with no route in either direction and **33,226** with only one
  direction served. Of the excluded trips, **84,789** are short-trip walk/other and
  **4,516** are same-place access pairs; the rest are zones with no access or no eligible
  destination. **232** zones use more than one access place (**862** candidate links).
  `?legacy=1` restores the coverage comparison baseline exactly:
  coverage **48,256,224**, assigned **21,290,931**, unserved **26,965,293**.
  `matrixSum + excludedOneWayTrips = controlOneWayTrips` exactly, and the demand-core
  allocated + excluded tours equal production.

---

## 8. Acceptance gates

- Legacy comparison (`?legacy=1`): `computeRawOD` / allocation remain deterministic and
  available. After the linear-accessor fix their baseline was deliberately re-recorded;
  the pre-fix Mercator values are historical, not a parity target.
- Conservation: `Σ T_ij = control population × R` within rounding tolerance.
- Per OD pair, assigned route shares sum to 1 within tolerance. Implemented through
  `allocationMath.js` (`logitShares`, `proportionalShares`) and asserted in Tier 1.
- Routes cannot change zone geometry: editing a route leaves the zone layer unchanged.
- Adding a route cannot increase latent demand.
- Coverage is labelled coverage everywhere; no UI string calls it demand or ridership.
- Active zone count is in budget and the run completes without storing an OD matrix.
- **The demand model cannot be switched off from the interface.** It is the allocation; the legacy
  path is reachable only as `?legacy=1` or through `setDemandModelEnabled` in the console.
- **A period adds back to the day** cell by cell, and the windows partition the clock with no gap.
  A route with no reachable departure in a window leaves that window's choice set and is reported as
  `unservedNoService` rather than silently vanishing.
- **Waiting reallocates, it does not remove**: served + unserved is identical in every period, and the
  per-route deltas sum to zero.
- `devtests.html` remains green; add assertions for conservation and partition.

---

## 9. Implementation slices

1. **Zone layer** — derived block zones, cache key, control total, console/read-only
   diagnostics. No assignment changes. **Implemented** in `demandzones.js`.
2. **Demand core (pure)** — tour productions, per-origin production-constrained gravity,
   eligibility/pruning separation. Implemented in `demandmodel.js`; no assignment wiring.
3. **Assignment wiring** — feed the streamed origin tours into the existing assignment
   behind the toggle; short-trip ramp at the access-stop level. **Implemented** with
   two-ended multi-stop access and short-trip ramp; return-stop data still pending.
4. **Calibration** — global level factor and time elasticity on unsaturated routes;
   report ladder errors and the band.
5. **Periodization, waiting and dwell (2.4.2)** — implemented, see §10. Reporting periods, route
   choice per period from each route's own departures, dwell from per-stop boardings, per-route fare
   collection, the partner view. No daily total moves.
6. **Later** — capacity and unmet demand per departure per stop (2.4.3, the next slice),
   constrained reassignment (needs the choice-set question answered first), scenarios, polygon layers
   and grid data editor.

Slice 1 must land and be measured before slice 2 changes allocation.

---

## 10. What 2.4.2 added: periods, waiting, dwell

Everything in this section runs on the same day. The day is built once and split; nothing is
recomputed from a period, which is why **the daily total cannot move** and why the gate could be
proven cell by cell rather than argued (worst error 0 in the node check, ≤1e-12 relative in the
harness).

### 10.1 Periods are a partition of the clock, not a scaling of the day

`periods.js` defines the reporting windows and validates that they **partition** the 96
fifteen-minute slots: every slot belongs to exactly one window, no gaps (a gap would silently drop
trips from the day). The defaults — morning peak 07:00–10:00, daytime, evening peak 16:00–19:00,
night 19:00–07:00 — are **placeholders for the department's own reporting windows** and move only
when a person moves them. Deriving them from the timing profiles would make last month's morning
peak and this month's a different quantity.

`demandwiring.js` writes every leg into its period's matrix **at the leg emission site**: the leg
*towards* a place is timed by that place's incoming profile, shifted earlier by the pair's own
journey time; the leg *back* by its outgoing profile, unshifted. Homes carry no profile. Until real
profiles exist every place is flat, so the split is the clock's 18.75 / 37.5 / 18.75 / 25 % — the
mechanism is live and waiting for the external input.

### 10.2 Waiting is exact, per route, per window

A patient passenger who arrives uniformly across a window and takes the first bus has expected
cost `E[exp(−β·wait)]`, not `exp(−β·mean wait)`. `waitWeight()` integrates between the departures
that actually run in the window, and integrates **across the window boundary**: an arrival after
the last bus of a period waits for the next departure, possibly tomorrow. `waitPenaltyMinutes()` is
`−ln(weight)/β`, and is `Infinity` when no departure is reachable.

Consequences, both deliberate:

- **Route choice varies by period, destination choice does not.** A corridor can prefer one route in
  the morning and another in the evening purely from their timetables.
- **A route with no reachable departure leaves that period's choice set**, and its trips are counted
  as `unservedNoService` — visible, not silently vanished.

Measured on the real export: route 226 (3-minute headway) is priced at 2.03 / 2.05 min in the peaks
against its own 2.59 daily mean; every route is priced at 11–13 min at night because service ends at
21:15–23:00. Waiting **reallocates between routes and removes nothing** — served and unserved are
identical in every period and the route deltas sum to zero.

### 10.3 Dwell comes from the riders at each stop

`dwellModel.js` is pure. Dwell is **per run, per stop**: boarding seconds plus alighting seconds for
the people who actually use that stop, converted to minutes per run by dividing by the departures
that run in the window — so a higher frequency shortens dwell automatically. Fare collection is per
route (`exit` 2 s board / 5 s alight by default, `entry` 5/2, `moving` 2/2).

`computeAllAllocations()` runs **two passes**: solve with the flat per-hop constant, collect per-stop
boardings and alightings from that solution, convert them to minutes per run, then re-solve. One
refinement pass, not an iteration: more riders → longer dwell → fewer riders is self-limiting, and
looping would hide a non-convergence nobody measured. Dwell is charged at the stop the bus is
*leaving*; alighting dwell at the destination is not charged, because those people are already off.
Terminus dwell is **additive to the standing time** the operator entered, which is layover only.
Feeding dwell back into the cycle and therefore the fleet headway is a later, measured step.

### 10.4 Two matrices, and why the partner view needs the second one

- `matrix` — the **leg** matrix. Each tour contributes both legs (`i→j` and `j→i`), so it is
  symmetric by construction: `matrix[A][B] === matrix[B][A]` always. This is what allocation uses.
- `tourMatrix` — one entry per tour, in the direction its residents travel. Not symmetric.

A view built on the leg matrix paints every partner "balanced", because a partner literally sends
exactly what it receives. The partner view therefore reads `tourMatrix`: green where the inspected
cell sends people, red where they come from, yellow when the pair is within ±15 points of even. In a
single reporting period it reads that period's **leg** matrix instead, which is correct and not a
shortcut — inside a window a leg's direction *is* the traveller's direction, since a tour's outbound
leg and its return can land in different windows. With flat profiles both legs land in the same
window, so every pair really is even; the legend says so rather than presenting it as a finding.

### 10.5 Three rungs, and the one a timetable can move

| Rung | Quantity | Moves with headways / period / competitors? |
|---|---|---|
| Coverage potential (vacuum) | raw OD summed over the pairs a route serves, unshared | **no** — spatial only |
| Captured coverage | that potential × the route's own logit share of each pair | **yes** — this is competition |
| Riders | the demand model's output from the trip-rate band | yes |

`computeCoverageCapture()` reports the middle rung by running the real solver on the coverage matrix
whatever the app is assigning with. `potential − captured` is what competition took — to another
route, or to nobody. The diagnostics ladder shows all three side by side. The former `A ÷ C` column
divided riders by raw potential, i.e. two different units in one ratio, and is now riders ÷ captured.

### 10.6 The period selector

`state.period` (`'daily'` by default) selects the window the readouts describe.
`computeAllAllocations()` applies it once, at the top, so route choice and dwell both use that
window without any downstream code knowing a period exists. The daily path never sees the selection
— `getPeriodAllocations()` asks for the day explicitly — so 2.4.2's gate holds by construction.
`state.period` is deliberately **not persisted**: a reload returns to the whole day, which keeps the
unchanged daily total the state you actually see. The selector prints the measured cost of the
selected solve beside the daily one; the earlier 6.6× figure is superseded, because it was measured
while every period was still a scaled copy of the same day.

### 10.7 Verification of this section

- `devtests.html` — **119 checks, 0 failed** (owner-run in a browser), including the golden accessor
  checks: `popDigest 120dccab` / `baseDigest ce8eb676` unchanged.
- `node dev/verify.mjs` — 67 modules link, 5 model invariants pass, including "the periods add back
  up to the day" (worst cell error 0) and "the windows tile the clock".
- Measured behaviour, stated with its scale: the per-period route shifts were measured on the
  **coverage** matrix (shares and ordering transfer to ridership; absolute figures do not). A
  rider-scale before/after for period route choice is still outstanding, and the captured-coverage
  rung is the honest home for those numbers.

## 11. What came after 2.4.2: the destination set, and the shape of distance decay

Two review findings, both from the owner looking at the painted partner view on the real city:

1. *"Cell partnerships look too clustered: a city-centre cell known to attract people from everywhere
   seems to draw trips only from the nearest residential neighbourhood."*
2. *"Visualise our places on the map as another layer, if we choose that approach."*

Neither is a display bug. The first is the shape of the model; the second is the size of the set it
chooses from.

### 11.1 Why the centre's catchment came out local

Measured on the real workspace (3,613 zones, 261 stops), centre zone = highest attraction, rank 1 of
3,613, itself 140 POIs:

| what was varied | share of its inbound tours from < 2 km | < 4 km |
|---|---|---|
| as shipped (b2 1.3, power) | **48.6%** | 73.2% |
| b2 to 0.8 | 36.3% | 61.6% |
| b2 to 1.8 | 60.7% | 82.9% |
| the centre's attraction x10 | 43.3% | 69.5% |
| the centre's attraction x100 | 28.9% | 55.9% |
| attraction made super-linear (A^2) | 40.2% | 64.4% |

Every knob available moves the near-field share by ten or twenty points and leaves the shape intact.
The cause is the size of the destination set: within 2 km of the centre there are about **78 competing
zones**, each a legitimate destination, so a monotone decay prefers one of them to a zone 12 km away.
The model has no notion of a destination worth crossing the city for beyond linear POI count -
attraction is effectively weighted POI counts with a placeholder ghost-population divisor (200 people
per building unit), so a downtown block is ~168x a median zone: large in ratio, small against 78
nearby alternatives. The consequence is not cosmetic: only 1.4% of all tours in the city end in the
centre zone.

### 11.2 The deterrence form (built, not switched on)

`demandmodel.js` writes the destination weight as `f(c) = c^alpha * exp(-decay*c)`:

| form | parameters | shape |
|---|---|---|
| `power` (previous default) | alpha = -elasticity, decay = 0 | `c^-b`, monotonically falling - the nearest destination is always the most attractive |
| `peaked` | alpha = peakMin * decay | rises to a peak at `peakMin` minutes, then falls |

The **peaked** form is what the app opens with since 2.4.3.1, at a 15-minute placeholder peak (owner
ruling, 2026-02-20). `power` is one click away, still bit-identical to the model that shipped, and a
check pins `c^-1.3` at six travel times. Switching:

```
window.setDeterrence({ form: 'peaked', peakMin: 15, decay: 0.05 })
?deterrence=peaked&peak=15&decay=0.05          // the default form
?deterrence=power                              // the previous default, bit-identical
window.getDeterrence()
```

Not a session-only switch since **schema v15** (owner, 2026-02-20): an exported workspace must
reproduce the same numbers for another user in another session, so the choice is persisted as
`deterrence: { form, peakMin, decay }`. `peakMin: null` means "follow the measured trip length, else
the 15-minute placeholder" - the anchor stays live instead of freezing today's derived minute, and it
is deterministic because `modelConstants.observedTripKm` is itself in the workspace. A workspace that
predates the field has **no opinion**: it loads with the active setting (URL, remembered preference,
or the default) and pins that setting on its next save. The URL still overrides for a shared link and
for a legacy file. The cache signature carries the form, so a switch cannot serve a matrix built under
the other one.

**Anchoring rule.** The two numbers must come from an external figure - the city's typical bus trip
length, from the department's own boarding data - *before* a comparison run, and the run must not be
repeated with shifted numbers until the map looks right. If the model's implied trip length disagrees
with the observed one, the model is wrong; the answer is not to move the parameters.

**Where that figure lives (schema v13).** The department does not have this measurement yet, and may
never have it, so the figure has a home rather than a promise: **Model Settings -> "Observed Trip
Length"**, persisted as `modelConstants.observedTripKm`, empty by default. Leaving it empty is a
first-class state and the app says so out loud ("Not measured"). With a value entered, the peak of
the peaked form is **derived** from it - `peakMin = km / speed × 60 + wait` - so nobody types a peak
by hand, and `getDeterrence()` reports where the peak came from:

| source | meaning |
|---|---|
| `default` | the `power` form is in use (selected explicitly); the anchor is irrelevant to it |
| `observed` | the peak came from a measured trip length |
| `explicit` | a measurement run overrode the anchor on purpose |
| `assumed` | no measurement exists; the peak is a documented placeholder (15 min) and is labelled as one |

One measurement anchors one number: it fixes the peak and **not** the decay beyond it, which needs a
second observation (for instance the share of trips longer than X km). `window.calibrationCheck()` in
the console reports the observed figure, the model's implied board-to-board trip length and a verdict
against a stated ±15% tolerance - a rule set in advance rather than a judgement made after seeing the
numbers.

**Measured, both forms, same population and rate:**

| | power | peaked (20 min, 0.05 — the form measured before the default moved to 15) |
|---|---|---|
| production (control total) | 1,647,839 one-way | 1,647,839 one-way |
| allocated (after access/mode filter) | 818,916 | 804,040 |
| implied trip length, board to board | mean 3.53 km / median 2.57 | mean 5.94 km / median 5.35 |
| centre's inbound from < 2 km | 48.6% | 14.4% |
| centre's share of all tours | 1.4% | 1.0% |

The control total is identical to the sixth decimal, as it must be - the weights are normalised per
origin, so the form moves *where* tours go and never how many there are. The 20-minute peak in the
table is the measured run; the app's out-of-the-box peak is 15 since 2.4.3.1, so these figures
compare the two FORMS, not the current default setting.

### 11.2a There is no trip length to anchor, and there may not be one for a while

The owner's statement (2026-02-19): **the department does not have the average bus trip length and
does not expect to measure it soon.** So:

- `observedTripKm` stays `null`. The peak is a **placeholder** (15 min since 2.4.3.1) unless someone
  types one into the **Distance Decay** control, in which case it is `explicit` — a scenario, not a
  calibration.
  The status line under the selector always names which of the three it is.
- **The peaked form therefore cannot be validated from trip length at all.** One observation anchors
  one number, and the number is not available. What the department *does* hold is observed boardings
  and load levels per route, direction, stop and departure — so the peaked form has to be judged
  there, per observation, which is exactly what 2.4.4 is for.
- The schema field stays. It is the place the number would live if it ever arrives, it costs one
  nullable field, and nothing waits on it.
- Until then the peaked form at 15 min is what the app opens with (owner, 2026-02-20); `power`
  remains selectable and is the released comparison. The `Calibrate Model` button turns red while a
  non-default form is in use.

### 11.2b Attributing a place's tours to cells (fixed 2026-02-19)

The partner view reads place-to-place tours and paints ZONES, so every flow has to be attributed to a
zone inside its place. Two rules, both learned the hard way:

- **Shares are partitions.** Within one place the zones' shares sum to 1. The access weight alone is
  not a share: several cells around one stop all reach it "strongly", so summing access weights gave
  every cell in a cluster the place's ENTIRE tour count - 3x on a three-cell fixture, ~7.6x on the real
  workspace, which is why the legend printed 31,878 tours/day for a zone whose own figures imply
  5,534.
- **The split is directional.** A place's departures belong to its zones by `w x production`; its
  arrivals by `w x attraction`. An outbound tour's far end must therefore be split by the destination
  place's ARRIVALS, and an inbound tour's far end by the origin place's DEPARTURES - splitting both on
  the same side sends tours to bedroom cells with no attraction.

**Potential is not moved.** A cell's popup prints both: *potential* (residents x rate, plus attracted
tours counted twice for the return) and *moved* (what the model actually allocates). Moved is smaller
wherever attraction has no stop within the walk radius. Comparing one against the other - which the
UI invited for two releases - is comparing two quantities that were never meant to be equal.

### 11.3 The finding that came out of it

Allocated trips *fall* under the peaked form (818,916 -> 804,040) while walk-threshold exclusions
collapse eightfold (106,984 -> 13,226). The rise is elsewhere and it is not a bug: eligible demand's
mean destination distance moves from 3.17 km to 5.91 km, and long trips increasingly land on
attraction zones with **no stop within 1 km**, so they are correctly declared unreachable instead of
carried. Measured share of tours landing on zone pairs with no distinct boarding point: 18.6% -
> 28.4%, rising with distance (53.8% of >10 km trips under power, 55.3% under peaked).

In plain terms: **fixing the distance decay exposes how much of the modelled attraction the four
current routes cannot reach at all.** That is a network finding, not a modelling artefact, and it
means the deterrence fix and the place-based destination set are complementary: the peaked form pushes
demand toward real activity, and choosing among served places is what stops the far end of that push
from being unserved attraction in an industrial zone with no stop.

### 11.3a What this section does NOT license (owner's caveat, 2026-02-19)

Read every figure above as a property of *this* build against *this* dataset, not as a statement about
Ufa. The owner's ruling, recorded because it is easy to lose in a table of percentages:

- **The route network is incomplete.** Four current routes are modelled. "The network cannot reach a
  share of modelled attraction" means these four routes, today, not the city's network.
- **The data are limited and incomplete in many ways** - population, POI mix, attraction weights. A
  change in those inputs moves every number in 11.1-11.3, and the ordering of the two forms is not
  guaranteed to survive it.
- **No far-going conclusions.** The comparison establishes that the shape of distance decay is a real
  lever that no coefficient can substitute for; it does not establish which form Ufa needs. That
  question needs the observed trip length (§11.2) and, ideally, a complete route network.
- **Calibration is deferred** until the app is finished. The switch stays experimental, the peaked
  form at 15 min is the default since 2.4.3.1 (`power` remains one click away), and nothing in this
  section should be quoted in a report about the city without the three caveats above attached.

Route-level ridership and the observed 1-5 load levels are the comparison still outstanding: toggle
the switch, reopen the diagnostics, and read both columns against the field data. Nothing becomes the
default before that.

### 11.4 The Places layer

`places` in the Grid Layer dropdown (`placesLayer.js`, painted in `mapLayers.js`). Every demand cell
takes the colour of the place nearest to it, so the tiles *are* the alternative decision set and the
boundary between two tiles is where the model would stop considering one place and start considering
another. Markers carry each place's stops, residents, attraction and modelled trade.

Colour is the partner view's vocabulary - blue sends residents out, red draws them in, purple both -
judged on the model's own **trade** (tours out vs tours in, +/-15 points), never on raw magnitude.
That distinction was measured: classifying by "has residents / has attraction" painted all 119 places
the same colour, because almost every stop has some of both. Trade separates them into **19 attract,
14 produce, 86 both**, and the extremes are the names you would predict - a polyclinic and the Gostiny
Dvor at one end, outlying residential stops at the other. With the model unavailable the layer falls
back to magnitudes and its legend says so rather than presenting one flat colour as a finding.

Measured on the real workspace: **261 stops -> 119 places**; median 5 cells per place, p90 43, largest
660; the largest 5% of places hold 31% of the city. The place set is real, and it is unevenly sized.

The role split was measured twice and differs by two places: 19-14-86 in node against the raw fixture,
21-14-84 in the browser against the same workspace after migration to schema 12. Two places of 119 sit
on the +/-15 line, which is what a threshold does; the place count, the tile distribution and the
named extremes agree. Recorded rather than rounded away, because a figure that moves between two runs
of the same data is worth knowing about before anyone quotes it.

### 11.5 Verification of this section

- `node dev/verify.mjs` - 81/81 modules parse, 70 link, 0 broken, **7/7 model invariants**, including
  the deterrence check and the anchor check (measured -> `observed`, nothing measured -> `assumed`
  with a real minute reported, explicit override -> `explicit`, cleared -> back to `power`).
- `devtests.html` - **124 checks, 0 failed, run in a real browser**. The nine new ones: a place's role
  under both bases, every cell assigned to its nearest place with the totals closing, tile shade
  variation, trade read from the day vs the window, the deterrence forms with a conserved control
  total, the anchor converting a measured distance to a travel time and refusing to invent one, the
  calibration report separating agreement from a wrong shape from no measurement, **the v13 migration**
  (field present, `null` by default, every other constant byte-identical, idempotent, junk repaired to
  `null`), and the v7 compatibility check extended so the new field is the only permitted difference.
- The Places layer was exercised on the real workspace in the browser, not just asserted: it reports
  **119 places covering 3,613 cells** (14 produce / 21 attract / 84 both by the model's trade), the
  markers appear and are clickable, and switching the layer away removes all 119 of them and nothing
  else.
- All measurement lives in `dev/_measure_places.mjs`, `dev/_measure_deterrence.mjs` and
  `dev/_measure_excluded.mjs` (scratch, gitignored) so any of these numbers can be reproduced.
- **Not covered:** route-level ridership under each form, and any comparison with observed boarding
  or load data. Both are the owner's next step, and neither can be inferred from the figures above.
