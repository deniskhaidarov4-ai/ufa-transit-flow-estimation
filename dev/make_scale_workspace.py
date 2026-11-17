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
    dev/workspace_synthetic_1400_100.json            --names synth   (default)
    dev/workspace_synthetic_1400_100_named.json      --names named
    dev/workspace_synthetic_1400_100_named_unique.json  --names unique

Those names match the repository's `workspace_*.json` ignore rule, so the
generated data can never be committed.

Stop names
----------
`synth` (the shape measured for 2.3.13) writes short ASCII names like
"Stop 1 (synth 3)". Real stop names are not like that: OSM carries Cyrillic
names, often long, with punctuation, and 2 bytes per character in UTF-8. The
name variants exist so the storage budget can be measured against names the
product does not produce yet:

    named        126 distinct real-style names, shared by the clones of a
                 base stop -- what a network with opposing-direction stops
                 sharing a platform name looks like (~10% of names unique).
    unique       every one of the 1,400 stops gets its own distinct name --
                 a deliberate upper bound, no name sharing at all.

    python dev/make_scale_workspace.py --names named
"""

import argparse
import copy
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SOURCE = os.path.join(ROOT, "workspace_Baseline_model_2026-11-14.json")
OUT = os.path.join(HERE, "workspace_synthetic_1400_100.json")

# Defaults. `--stops` scales both dimensions so the fixture can be measured
# across sizes; 1,400 / 100 is the real-network target from the brief.
DEFAULT_STOPS = 1400
STOPS_PER_ROUTE = 14      # 1,400 stops / 100 routes, the ratio in the brief


def clone_offset(c):
    """Small translation in degrees, spread in a 4x3 grid around the city.

    The real network spans roughly 0.16 deg lat and 0.31 deg lon, so these
    offsets overlap the clones slightly while staying inside the shared bbox
    (55.4012 / 54.1960 / 54.4106 / 57.8418) where the grid accessors work.
    """
    return (((c % 4) - 1.5) * 0.055, ((c // 4) - 1.0) * 0.085)


# Real-style Ufa stop names (OSM spelling), mixed lengths and punctuation.
# Not fetched: the point is byte behaviour, not factual fidelity. Some carry
# characters that the current UI interpolates into innerHTML unescaped
# ("&", "<"), which is exactly why they are in here.
OSM_NAMES = [
    "Железнодорожный вокзал",
    "Гостиница «Башкортостан»",
    "Дворец спорта",
    "ТЦ «Июнь»",
    "Школа № 40",
    "Гимназия № 3",
    "ул. Менделеева",
    "Проспект Октября, 40",
    "Памятник Салавату Юлаеву",
    "Театр кукол",
    "Башкирский государственный театр оперы и балета",
    "Национальный музей Республики Башкортостан",
    "ДК «УМПО»",
    "Поликлиника № 5",
    "Парк «Кашкадан»",
    "Парк им. И. Якутова",
    "Микрорайон Сипайлово-3",
    "Торговый центр «Мир»",
    "Стадион «Нефтяник»",
    "Аэропорт «Уфа»",
    "Вокзал Уфа-Южная",
    "Больница № 22",
    "Рынок «Красинский»",
    "Улица Первомайская",
    "Улица Комсомольская",
    "Площадь имени Ленина",
    "Соборная мечеть",
    "Центральный рынок",
    "Универмаг «Уфа»",
    "Проспект Салавата Юлаева",
    "Школа № 101",
    "Лицей № 12",
    "Государственный академический русский драматический театр",
    "Дом культуры «Моторостроитель»",
    "Парк Победы",
    "Монумент Дружбы",
    "Улица Гоголя",
    "Бульвар Славы",
    "Ботанический сад",
    "Зоологический парк",
    "Университетский городок",
    "Колхозный рынок",
    "Улица Айская",
    "Детская поликлиника № 8",
    "Спортивный комплекс «Юность»",
    "Бассейн «Волна»",
    "Уфа-Арена",
    "МФЦ «Гагаринский»",
    "Жилой комплекс «Уфимский кремль»",
    "Уфимский государственный нефтяной технический университет",
    "Склад им. Смирнова & Ко",
    "Автостоянка <центр>",
    "Остановка «Дружба народов»",
    "Улица 50-летия Октября",
    "Проходная завода «Гидравлика»",
    "Санаторий «Зелёная роща»",
    "СНТ «Берёзка»",
    "Дом-интернат для престарелых и инвалидов",
    "Республиканский кардиологический центр",
    "Теплица «Уфимская»",
    "Магазин «Продукты 24»",
    "Аптека № 118 (круглосуточно)",
]


def stop_name(mode, base_name, base_index, global_ordinal, clone):
    """Name for one synthetic stop. `named`/`unique` mimic real OSM names."""
    if mode == "synth":
        return f"{base_name} (synth {clone})"
    name = OSM_NAMES[base_index % len(OSM_NAMES)]
    if mode == "unique":
        return f"{name} ({clone + 1}/{global_ordinal})"
    return name


def main(names_mode="synth", target_stops=DEFAULT_STOPS, target_routes=None,
         source=SOURCE):
    # The baseline export is user data (gitignored), so a fresh clone has no
    # copy. Fail with the fix rather than a traceback.
    if not os.path.exists(source):
        raise SystemExit(
            "No baseline workspace export found at\n  %s\n"
            "This generator clones a real network, so it needs one: export a small "
            "workspace from the app (Export -> JSON) and pass it with --base, or save it "
            "at the path above. It is gitignored on purpose; it is not source."
            % source)
    with open(source, encoding="utf-8") as f:
        src = json.load(f)

    if target_routes is None:
        target_routes = max(1, round(target_stops / STOPS_PER_ROUTE))

    base_stops = src["stopDatabase"]
    base_stop_ids = list(base_stops.keys())
    base_pos = {sid: i for i, sid in enumerate(base_stop_ids)}

    full_clones, extra_stops = divmod(target_stops, len(base_stop_ids))
    if full_clones < 1:
        raise SystemExit(f"--stops must be at least {len(base_stop_ids)}")
    # One route per clone, and the partial clone takes the remainder so the
    # route count lands on target_routes.
    routes_per_clone = max(1, (target_routes - (1 if extra_stops else 0)) // full_clones)

    suffix = {"synth": "", "named": "_named", "unique": "_named_unique"}[names_mode]
    stem = f"workspace_synthetic_{target_stops}_{target_routes}"
    out_path = os.path.join(HERE, stem + suffix + ".json")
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
            t["name"] = stop_name(names_mode, s.get("name", sid),
                                  base_pos[sid], len(out_stops) + 1, c)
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

    for c in range(full_clones):
        add_clone(c)
        for k in range(routes_per_clone):
            name, route = base_routes[(c * routes_per_clone + k) % len(base_routes)]
            add_route(c, name, route)

    # Partial final clone: its stops plus one short route, so 1,400 stops land
    # on 100 routes exactly.
    partial = []
    if extra_stops:
        add_clone(full_clones, only_first=extra_stops)
        partial = [id_map[(full_clones, sid)] for sid in base_stop_ids[:extra_stops]]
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

    # Any routes still missing go onto clone 0, cycling the real route list.
    guard = 0
    while len(out_routes) < target_routes and guard < len(base_routes) * 4:
        name, route = base_routes[guard % len(base_routes)]
        add_route(0, name, route)
        guard += 1

    counts_ok = len(out_stops) == target_stops and len(out_routes) == target_routes
    if not counts_ok:
        print(f"note: generated {len(out_stops)} stops / {len(out_routes)} routes "
              f"(asked for {target_stops} / {target_routes})")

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

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")

    raw = os.path.getsize(out_path)
    vertices = sum(len(v) for v in out_cache.values())
    print(f"wrote {out_path}")
    print(f"  stops              {len(out_stops)}")
    print(f"  routes             {len(out_routes)}")
    print(f"  unique segments    {len(out_cache)}")
    print(f"  polyline vertices  {vertices}")
    print(f"  bytes (minified)   {raw:,}  ({raw / 1048576:.2f} MiB)")
    print(f"  bytes / stop       {raw / len(out_stops):.0f}")
    print(f"  bytes / segment    {raw / max(1, len(out_cache)):.0f}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--names", choices=("synth", "named", "unique"), default="synth",
                    help="stop naming style (see module docstring)")
    ap.add_argument("--stops", type=int, default=DEFAULT_STOPS,
                    help="target stop count (default 1400)")
    ap.add_argument("--routes", type=int, default=None,
                    help="target route count (default: stops / 14)")
    ap.add_argument("--base", default=SOURCE,
                    help="baseline workspace export to clone (default: %(default)s)")
    args = ap.parse_args()
    main(args.names, args.stops, args.routes, args.base)
