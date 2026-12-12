---
title: Ufa Transit Flow Estimation
emoji: 🐢
colorFrom: blue
colorTo: red
sdk: static
pinned: false
license: mit
short_description: Transit flow gravity model
---

# Ufa transit flow estimation

A browser-only planning tool for Ufa's bus network: it turns a population grid, an
OpenStreetMap land-use grid and a route network into **riders per route, per stop and per
reporting period**, and shows what the network cannot serve.

Everything runs in the browser. There is no build step, no bundler and no server-side model
code — the files in this repository are the application.

## What it does

- **Places, not stops.** Stops are grouped into the places people actually name; demand is
  solved between places, and a district with four stops is one origin, not four.
- **A demand model, not a heatmap.** Residential population produces home-based tours;
  non-residential land use attracts them. Tours are split across competing routes by a logit
  on journey time — access walk, waiting computed from that route's own departures, in-vehicle
  time and dwell — so a route's share depends on its timetable, not only on where it runs.
- **The day is split into reporting periods** (morning peak, daytime, evening peak, night) and
  the periods add back to the day exactly. Route choice varies by period; destination choice
  does not.
- **Coverage is kept separate from ridership.** A route's spatial opportunity, the share of it
  the route actually keeps once competitors are priced in, and the riders it finally gets are
  three different numbers, reported side by side and never mixed.
- **Editable supply.** Headways, full timetables or a fleet of buses (headway derived), fare
  collection style, turnaround and standing time, segment travel times, vehicle capacity across
  the day — with a bus-position preview as entry QA.
- **Load levels 1–5** are projected from modelled head counts, the same scale the department
  observes, so modelled and observed load data can be compared directly.

## Running it locally

Any static server that does not cache will do. This repository includes one:

```
node dev/serve.mjs
```

Then open `http://localhost:8352/`. Use `localhost`, not `127.0.0.1` — they are different
origins to the browser, with separate module caches.

## Checking a change

```
node dev/verify.mjs          # 94 modules parsed (83 linked), 14 model invariants — no browser needed
```

and, in the browser, `http://localhost:8352/devtests.html` — the full suite (171 checks),
which is the authority for model behaviour. It also pins the golden accessor digests, so an
unintended change in how the grids are read fails loudly.

## Documentation

`DEMAND_MODEL.md` is the design and implementation note: units, rungs of quantities, the
demand model, the period/waiting/dwell behaviour, the schema and migration chain, baselines and
acceptance gates. Read it before changing anything that produces a number a planner will quote.

## Status

The 2.4.x wave is on the dev Space at schema 18: the observation store, duty engine, the day
animation, validation/cost readout, per-route cost, the six-tab shell (Map / Routes / Stops /
Stats / Calibration / Demand distribution) and one vehicle engine whose markers show the load
level at each position.

**2026-12-13: production deployment.** Commit `124bf57` merged all dev fixes (role labels/colors,
workspace selector, `_activeRouteMine` tracking, Add/Move modes, Firestore rules) into `main` and
pushed to GitHub. GitHub Actions auto-deployed to the production Hugging Face Space.

Gate (b) — observed `5+` rows — is still open by design; no synthetic data is used.
