# Demand model — design and implementation note

Status: demand model is the primary allocation; the old coverage path is a developer
comparison behind `?legacy=1`. Return legs use the existing two-leg route structure.
Access choice and calibration remain pending — calibration is deliberately last, because it
needs the full network loaded first (~100 routes, ~1400 stops).

Released as **v2.3.12** (which also carries the 2.3.11.6 structural work) and deployed to
production on 2026-02-11. Two conventions are now consistent end to end: the grid arrays
are linear in latitude, every accessor reads them that way, the zone layer is built in that
convention, and overlays are resampled to the projection when painted, so a band is drawn at
the latitude it describes. Workspace offsets remain available but should only be used for
genuine source-grid misregistration.

Scope: `ufa/` only. No Python pipeline changes. No `SCHEMA_VERSION` change until a
persisted field is actually needed.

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

> **2.4 direction — approved, NOT yet implemented. Do not implement it from this section.**
> Today only residential population *produces* trips; every other land use is a passive magnet,
> and the single trip-rate anchor below is the whole day, undifferentiated.
> The owner approved an upgrade in which **every place type both produces and attracts trips
> through the day**, each with a pulse-shaped time profile (max 8 outgoing / 8 incoming), with
> the ability to stagger individual cells (one university releases at 8:00, another at 8:50) and
> to save whole day types as presets. That makes AM/PM *mirrored but not identical* by
> construction, instead of being imposed by hand.
> Locked decisions and the compute reasons: **AGENTS.md §8d D1–D4, D7, D10**; delivery order:
> **ROADMAP Part 2, "2.4 delivery plan"** (2.4.1 = the data model, 2.4.2 = the behaviour).
> **The gate on that work is conservation: switching time profiles on must not change the day's
> total.** Read the text below as the model *as implemented today*.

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
| `demandEnabled` | `true` | primary allocation; `?legacy=1` or `?coverage=1` forces legacy coverage |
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
| `waitTimeMin` | `1.5` | existing constant until headways exist |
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
  than producing a NaN divisor. `SCHEMA_VERSION = 6`.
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
5. **Later** — access-aware route choice, capacity and unmet demand, scenarios,
   periodization, polygon layers and grid data editor.

Slice 1 must land and be measured before slice 2 changes allocation.