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
node dev/verify.mjs          # 129 modules parsed (118 linked), 0 broken; runs model, mode, track, schemes and metro checks
node --import ./dev/register.mjs dev/checks.mjs          # 21 model invariants
node --import ./dev/register.mjs dev/checks/duties.mjs   # the shift planner: rules, blocks, duties, and the real workspace at scale — no browser needed
node --import ./dev/register.mjs dev/checks/feasibility.mjs   # the planner's one verdict: binding constraint and ranked escapes
node --import ./dev/register.mjs dev/checks/timeline.mjs      # the planner's bar: run widths, leg colours, boundary-shortened runs, stand kinds, the draft lane and inserting a stand
node --import ./dev/register.mjs dev/checks/schemes.mjs       # 95 scheme library, v41, anchor, missing-stop and capsule checks
node --import ./dev/register.mjs dev/checks/i18n.mjs          # 10 translation checks
```

and, in the browser, `http://localhost:8352/devtests.html` — the full suite,
which is the authority for model behaviour. It also pins the golden accessor digests, so an
unintended change in how the grids are read fails loudly. On a clone where the grid baseline JSON
files are still Git LFS pointer stubs, that suite stops at the first grid baseline read; run it where
the baseline data is present. The other browser harnesses are `devtests-departures.html`,
`devtests-animation-panel.html`, `devtests-routes.html` and `dev/schemes-ui-check.html`.

## Documentation

`DEMAND_MODEL.md` is the design and implementation note: units, rungs of quantities, the
demand model, the period/waiting/dwell behaviour, the schema and migration chain, baselines and
acceptance gates. Read it before changing anything that produces a number a planner will quote.

## Access and roles

- Unlogged viewers use **anonymous sign-in**, not public workspace reads. This keeps a
  user id for audit and matches the existing signed-in read policy. On load, a session
  with no persisted account is signed in anonymously (role `viewer`).
- The login dialog stays open over an anonymous session. It closes only when the
  visitor picks "Continue as viewer (guest)" or an email login succeeds, so the
  automatic guest sign-in never takes the email form away while it is being typed in.
- **Log Out is always reachable.** It sits in its own session bar above the banner, outside
  the editor status bar, which is hidden in read-only mode. A guest or viewer can therefore
  leave the guest session and reach the login form at any time.
- **A guest can switch to an email account.** The session bar shows a **Log In** button while
  the session is anonymous. It reopens the login dialog over the guest session, so the guest
  does not have to log out and reload first.
- Roles are resolved **per workspace** from the workspace document (`ownerId`,
  `editors`, and an optional `access` map), not from a blanket account role:
  `owner`, `planner`, `editor`, or `viewer`. Editing and saving follow
  `isViewingShared` / `canEditWorkspace()`.
- **Access has two tiers.** The **workspace** tier (`ownerId`, the `access` map and the
  legacy `editors` list) is the owner's own answer and always wins. The **global** tier
  (`config/roles.access`) is the app-wide default for an account the workspace does not
  name. A global `owner` is treated as a `planner`, so no global grant can take ownership.
  `globalRoles.js` resolves both and returns the source; the panel says "You are planner —
  from this workspace" or "from your global role".
- **Roles & Users opens for an owner or a planner**, and for a global roles admin. A planner
  sees the tab on any workspace, edits this workspace's rows only where it owns the workspace
  (the table is read-only elsewhere), and edits global rows only if it is a global admin. An
  editor or a viewer never gets the tab. The panel has three sections: global roles (admin
  only), this workspace, and known users.
- **The panel lists the roles stored on this workspace, not the project's Firebase accounts.**
  A browser cannot list Firebase Authentication accounts (that needs the Admin SDK), so each
  signed-in user records itself in the `users` collection (`uid`, `email`, `lastSeen`), and the
  panel's *known users* table reads that registry. This needs the `/users` rules published.
  **Only a global roles admin may read that registry**, because it shows every account's email and
  uid; the panel hides it, and the rules deny it. The global-role column is shown to the workspace
  owner and a global admin, never to a planner reading another owner's workspace. An account named
  in neither tier can open a shared link but stays a read-only viewer. A grant that exists only in
  the older `editors` list is shown as an `editor` row, so a save cannot drop it.
- **Global admins are a list, not one address.** `config/roles.admins` holds the emails; a global
  admin may edit `config/roles`, which is how a second admin is added. The bootstrap address
  `deniskhaidarov4@gmail.com` always keeps the right, so the list can never be emptied by mistake.
- **A role change saves at once.** Add, Remove and a role change write `access`/`editors` to the
  workspace document immediately and the panel says `Saved.` or `Not saved: <reason>`; there is
  nothing to remember to press. Email matching ignores case. A shared link shows the workspace's
  own name, and a guest sees that it is a guest and is offered Log In.
- CSV export is gated by that per-workspace role: viewers (including anonymous/guest
  sessions) cannot export; owner, planner and editor accounts can.
- Roles are exposed as `state.currentUserRole` (`owner`, `planner`, `editor`, `viewer`).
- Dev hosts (localhost, the dev Space) run a **test-mode** backend by default: the data stays in
  that browser and the session is `dev@localhost`. Add `?cloud=1` to use the dev Firebase project
  with real accounts. Workspace navigations and the Share button keep the flag, so a page opened
  with `?cloud=1` stays on the real backend and its link opens the same way. In test mode the Share
  button refuses, because a link would only show test data.

## Status

Two builds are live, and the dev Space runs ahead of production.

| Build | Commit | Schema | Carries |
|---|---|---|---|
| Production | `124bf57` | 29 | role/selector/orphan fixes (dev → main merge): App owner sees every workspace, overwatch can delete, `_activeRouteMine` survives reload, Add/Move modes, Firestore rules fixed |
| dev Space | `df5851b` | 26 | all of the above, plus constrained reassignment (2.4.5), the scenario store (2.5.1) and the Wave 9 review corrections |

Local `main` is the dev commit. A workspace saved at schema 26 still loads on production, but the
app warns that the file is newer than the build and features it needs may misbehave, so export and
import on the build you mean to use. No version tag was created for either build; the last release
tag is `v2.4.2` at `82eb4a1`.

Gate (b) — observed `5+` rows — is still open by design; no synthetic data is used.

**2026-12-13: production deployment.** Commit `124bf57` merged all dev fixes (role labels/colors,
workspace selector, `_activeRouteMine` tracking, Add/Move modes, Firestore rules) into `main` and
pushed to GitHub. GitHub Actions auto-deployed to the production Hugging Face Space.

