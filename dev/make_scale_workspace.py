#!/usr/bin/env python3
"""dev/make_scale_workspace.py — build a synthetic full-size workspace.

Purpose: 2.3.13 (scale readiness) needs a workspace the size of the real
network (~1,400 stops, ~100 routes) to measure storage and load behaviour.
No such workspace exists yet, and 1,400 stops cannot be typed.

Construction is deliberately literal, following the brief: the checked-in
126-stop baseline export is cloned 11 times, each clone translated by a small
lat/lon offset. Stops keep every persisted field; routes keep their real stop
order; segmentCache keeps its real OSM polyline geometry (translated), so the
byte behaviour is the app's byte behaviour, not a model of it. A final partial
clone adds 14 stops and one short route to reach exactly 1,400 stops and 100
routes.

    python dev/make_scale_workspace.py

Output (minified, matching what saveState puts in Firestore):
    dev/workspace_synthetic_1400_100.json

That name matches the repository's `workspace_*.json` ignore rule, so the
generated data can never be committed.
"""

import copy
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SOURCE = os.path.join(ROOT, "workspace_Baseline_model_2026-11-14.json")
OUT = os.path.join(HERE, "workspace_synthetic_1400_100.json")

FULL_CLONES = 11          # 11 x 126 stops = 1,386
EXTRA_STOPS = 14          # partial final clone -> 1,400
ROUTES_PER_CLONE = 9      # 11 x 9 = 99, plus one route on the partial clone
TARGET_ROUTES = 100
TARGET_STOPS = 1400


def clone_offset(c):
    """Small translation in degrees, spread in a 4x3 grid around the city.

    The real network spans roughly 0.16 deg lat and 0.31 deg lon, so these
    offsets overlap the clones slightly while staying inside the shared bbox
    (55.4012 / 54.1960 / 54.4106 / 57.8418) where the grid accessors work.
    """
    return (((c % 4) - 1.5) * 0.055, ((c // 4) - 1.0) * 0.085)


def main():
    with open(SOURCE, encoding="utf-8") as f:
        src = json.load(f)

    base_stops = src["stopDatabase"]
    base_stop_ids = list(base_stops.keys())
    base_routes = []
    for op in src["operators"].values():
        for name, route in op["routes"].items():
            base_routes.append((name, route))

    out_stops = {}
    id_map = {}

    def add_clone(c, only_first=None):
        dla, dlo = clone_offset(c)
        ids = base_stop_ids if only_first is None else base_stop_ids[:only_first]
        for sid in ids:
            s = base_stops[sid]
            nid = f"{sid}__c{c}"
            id_map[(c, sid)] = nid
            t = dict(s)  # preserve every persisted field
            t["id"] = nid
            t["lat"] = round(s["lat"] + dla, 14)
            t["lon"] = round(s["lon"] + dlo, 14)
            t["name"] = f"{s.get('name', sid)} (synth {c})"
            out_stops[nid] = t

    def translate_polyline(pts, dla, dlo):
        return [[round(a + dla, 6), round(b + dlo, 6)] for a, b in pts]

    def interp(a, b, n=12):
        pa, pb = out_stops[a], out_stops[b]
        return [[round(pa["lat"] + (pb["lat"] - pa["lat"]) * k / (n - 1), 6),
                 round(pa["lon"] + (pb["lon"] - pa["lon"]) * k / (n - 1), 6)]
                for k in range(n)]

    out_routes = {}
    out_cache = {}
    route_no = 0

    def add_route(c, base_name, base_route):
        nonlocal route_no
        route_no += 1
        dla, dlo = clone_offset(c)
        refs = []
        for ref in base_route["stopRefs"]:
            sid = ref["id"]
            key = (c, sid)
            if key not in id_map:
                continue  # partial clone may not own every referenced stop
            refs.append({"id": id_map[key], "isEndStop": bool(ref.get("isEndStop"))})
        if len(refs) < 2:
            return
        out_routes[f"Synth Route {route_no}"] = {
            "stopRefs": refs,
            "visible": True,
            "creator": base_route.get("creator", ""),
            "category": base_route.get("category", "current"),
            "color": base_route.get("color", "#0d6efd"),
            "annualRidership": 0,
        }
        seq = [r["id"] for r in refs]
        for a, b in zip(seq, seq[1:]):
            out_cache.setdefault(f"{a}||{b}", interp(a, b))
        # Bring the clone's real cached polylines across, including entries
        # that are no longer on a live route. The real export carries those,
        # and their bytes are part of what storage must survive.
        for key, pts in src.get("segmentCache", {}).items():
            if "||" not in key:
                continue
            oa, ob = key.split("||", 1)
            na, nb = id_map.get((c, oa)), id_map.get((c, ob))
            if na and nb:
                out_cache[f"{na}||{nb}"] = translate_polyline(pts, dla, dlo)

    for c in range(FULL_CLONES):
        add_clone(c)
        for k in range(ROUTES_PER_CLONE):
            name, route = base_routes[(c * ROUTES_PER_CLONE + k) % len(base_routes)]
            add_route(c, name, route)

    # Partial final clone: 14 stops, one short route. Reaches exactly 1,400
    # stops and 100 routes.
    add_clone(FULL_CLONES, only_first=EXTRA_STOPS)
    partial = [id_map[(FULL_CLONES, sid)] for sid in base_stop_ids[:EXTRA_STOPS]]
    route_no += 1
    out_routes[f"Synth Route {route_no}"] = {
        "stopRefs": [{"id": sid, "isEndStop": False} for sid in partial],
        "visible": True,
        "creator": "",
        "category": "proposed",
        "color": "#fd0d3d",
        "annualRidership": 0,
    }
    for a, b in zip(partial, partial[1:]):
        out_cache.setdefault(f"{a}||{b}", interp(a, b))

    assert len(out_stops) == TARGET_STOPS, len(out_stops)
    assert len(out_routes) == TARGET_ROUTES, len(out_routes)

    # Keep a representative slice of the real overrides, remapped to clone 0.
    overrides = {}
    for key, val in list(src.get("segmentOverrides", {}).items())[:15]:
        if "||" not in key:
            continue
        oa, ob = key.split("||", 1)
        na, nb = id_map.get((0, oa)), id_map.get((0, ob))
        if na and nb and f"{na}||{nb}" in out_cache:
            overrides[f"{na}||{nb}"] = copy.deepcopy(val)

    payload = {
        "schemaVersion": 4,
        "workspaceName": "Synthetic scale 1400 / 100",
        "stopDatabase": out_stops,
        "nextStopId": len(out_stops) + 1,
        "operators": {"Default Operator": {"visible": True, "routes": out_routes}},
        "activeRouteName": "Synth Route 1",
        "activeOperatorName": "Default Operator",
        "isWorkspaceLocked": False,
        "globalColorMode": "flow",
        "showCatchment": False,
        "activeGridLayer": "none",
        "populationGridOffset": {"x": 0, "y": 0},
        "baselineGridOffset": {"x": 0, "y": 0},
        "inventoryMode": False,
        "segmentCache": out_cache,
        "segmentOverrides": overrides,
        "ownerId": src.get("ownerId"),
        "weights": src["weights"],
        "ghostPopScale": src.get("ghostPopScale", 200),
        "sliders": src["sliders"],
        "tripPenalty": src["tripPenalty"],
        "modelConstants": src["modelConstants"],
        "placeNameOverrides": {},
        "allocationSensitivity": src.get("allocationSensitivity", 5),
        "_migratedBeta0_2_3_1": True,
    }

    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")

    raw = os.path.getsize(OUT)
    vertices = sum(len(v) for v in out_cache.values())
    print(f"wrote {OUT}")
    print(f"  stops              {len(out_stops)}")
    print(f"  routes             {len(out_routes)}")
    print(f"  unique segments    {len(out_cache)}")
    print(f"  polyline vertices  {vertices}")
    print(f"  bytes (minified)   {raw:,}  ({raw / 1048576:.2f} MiB)")
    print(f"  bytes / stop       {raw / len(out_stops):.0f}")
    print(f"  bytes / segment    {raw / max(1, len(out_cache)):.0f}")


if __name__ == "__main__":
    main()
