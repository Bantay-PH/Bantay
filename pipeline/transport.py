"""Rail lines, stations and the EDSA Carousel busway, and the flood hazard at each station.

Source: OpenStreetMap, read from Geofabrik's Philippines extract (about 600 MB, kept in
data/.cache/osm/ and not committed). `extract()` keeps only the passenger rail network and the
busway and commits that as data/raw/osm/transport.json, so the site rebuilds without the big
file. Licence: ODbL; credited "(c) OpenStreetMap contributors".

Lines in service are drawn solid; lines OpenStreetMap marks as under construction (MRT-7, the
North-South Commuter Railway, the Metro Manila Subway) are drawn dashed and labelled as such.

Hazards at each station use the same NOAH grids and thresholds as the health facilities and the
area lookup (shares within 1 km). Live congestion is not part of this step: see
docs/health-and-transport-plan.md (T2).

Output: web/public/data/transport/network.json
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone

from .config import DATA, RAW, WEB_DATA
from .external_health import Grid, Towns, flood_level
from .http import PoliteSession

PBF_URL = "https://download.geofabrik.de/asia/philippines-latest.osm.pbf"
PBF = DATA / ".cache" / "osm" / "philippines-latest.osm.pbf"
SRC = RAW / "osm" / "transport.json"
OUT = WEB_DATA / "transport"

RAIL = {"light_rail", "subway", "rail", "monorail", "tram"}
ROUTES = {"light_rail", "subway", "train", "monorail", "tram"}


def download() -> None:
    PBF.parent.mkdir(parents=True, exist_ok=True)
    http = PoliteSession(rate_per_sec=1, timeout=1800)
    r = http.get(PBF_URL, stream=True)
    r.raise_for_status()
    tmp = PBF.with_suffix(".part")
    with tmp.open("wb") as f:
        for chunk in r.iter_content(1 << 20):
            f.write(chunk)
    tmp.rename(PBF)
    print(f"transport: OSM extract {PBF.stat().st_size / 1e6:.0f} MB")


def extract() -> dict:
    """Read the extract and keep the rail and busway network: route relations, their ways and stops, plus
    rail ways and stations that belong to no route. Filtering happens inside libosmium, so Python only sees
    the few objects that matter (a pass over the whole country takes a couple of minutes)."""
    import osmium
    from osmium.filter import IdFilter, KeyFilter, TagFilter

    routes: dict[int, dict] = {}
    masters: dict[int, dict] = {}
    for r in osmium.FileProcessor(str(PBF), osmium.osm.RELATION).with_filter(TagFilter(("type", "route"), ("type", "route_master"))):
        tg = dict(r.tags)
        if tg.get("type") == "route" and (tg.get("route") in ROUTES or
                                           (tg.get("route") == "bus" and re.search(r"carousel", tg.get("name", ""), re.I))):
            routes[r.id] = {"id": r.id, "tags": tg,
                            "ways": [m.ref for m in r.members if m.type == "w" and m.role in ("", "forward", "backward", "main")],
                            "stops": [m.ref for m in r.members if m.type == "n" and m.role.startswith(("stop", "platform"))]}
        elif tg.get("type") == "route_master" and tg.get("route_master") in ROUTES | {"bus"}:
            masters[r.id] = {"id": r.id, "tags": tg, "routes": [m.ref for m in r.members if m.type == "r"]}
    want_ways = {w for r in routes.values() for w in r["ways"]}
    want_nodes = {n for r in routes.values() for n in r["stops"]}
    print(f"transport: {len(routes)} route relations, {len(masters)} route masters", flush=True)

    ways: dict[int, dict] = {}
    nodes: dict[int, dict] = {}
    WAY_KEYS = ("railway", "construction", "proposed", "name", "usage", "service", "operator", "layer", "bridge", "tunnel",
                "highway", "busway", "bus", "lanes")
    NODE_KEYS = ("name", "railway", "public_transport", "station", "subway", "light_rail", "train", "bus", "network",
                 "operator", "construction", "disused", "abandoned", "proposed", "railway:ref")

    def take_way(w, tg):
        try:
            pts = [(round(n.lat, 6), round(n.lon, 6)) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        ways[w.id] = {"id": w.id, "tags": {k: v for k, v in tg.items() if k in WAY_KEYS}, "pts": pts}

    def take_node(n, tg):
        if n.location.valid():
            nodes[n.id] = {"id": n.id, "lat": round(n.location.lat, 6), "lon": round(n.location.lon, 6),
                           "tags": {k: v for k, v in tg.items() if k in NODE_KEYS}}

    # rail ways and stations, mapped or under construction
    for o in osmium.FileProcessor(str(PBF), osmium.osm.NODE | osmium.osm.WAY).with_locations().with_filter(KeyFilter("railway")):
        tg = dict(o.tags)
        rw = tg.get("railway")
        if o.is_way():
            if rw in RAIL or (rw in ("construction", "proposed") and tg.get(rw) in RAIL) or tg.get("construction") in RAIL:
                take_way(o, tg)
        elif rw in ("station", "halt"):
            take_node(o, tg)
    # the members of the routes that are not rail: the busway's roads and its stops
    rest = (want_ways - set(ways)) | (want_nodes - set(nodes))
    if rest:
        for o in osmium.FileProcessor(str(PBF), osmium.osm.NODE | osmium.osm.WAY).with_locations().with_filter(IdFilter(rest)):
            tg = dict(o.tags)
            if o.is_way() and o.id in want_ways:
                take_way(o, tg)
            elif o.is_node() and o.id in want_nodes:
                take_node(o, tg)

    doc = {"extractedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "source": "OpenStreetMap contributors (ODbL), Geofabrik Philippines extract",
           "routes": list(routes.values()), "masters": list(masters.values()),
           "ways": list(ways.values()), "nodes": list(nodes.values())}
    SRC.parent.mkdir(parents=True, exist_ok=True)
    SRC.write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False))
    print(f"transport: kept {len(ways)} ways and {len(nodes)} stations and stops -> {SRC} ({SRC.stat().st_size / 1e6:.1f} MB)")
    return doc


# ------------------------------------------------------------------ build

def _simplify(pts: list, tol_m: float = 12.0) -> list:
    """Ramer-Douglas-Peucker on lat/lon, in metres (lines only need to look right at city scale)."""
    if len(pts) < 3:
        return pts
    k = math.cos(math.radians(pts[0][0])) * 111320.0

    def dist(p, a, b):
        ax, ay, bx, by, px, py = a[1] * k, a[0] * 110570, b[1] * k, b[0] * 110570, p[1] * k, p[0] * 110570
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        f = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L)) if L else 0.0
        return math.hypot(px - ax - f * dx, py - ay - f * dy)

    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        best, bi = 0.0, -1
        for m in range(i + 1, j):
            d = dist(pts[m], pts[i], pts[j])
            if d > best:
                best, bi = d, m
        if best > tol_m:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, kp in zip(pts, keep) if kp]


def _chains(segments: list[list]) -> list[list]:
    """Join way segments that share end points into longer paths, so a line draws as few strokes."""
    segs = [list(s) for s in segments if len(s) >= 2]
    out = []
    while segs:
        path = segs.pop()
        grown = True
        while grown:
            grown = False
            for i, s in enumerate(segs):
                if s[0] == path[-1]:
                    path += s[1:]
                elif s[-1] == path[-1]:
                    path += s[::-1][1:]
                elif s[-1] == path[0]:
                    path = s[:-1] + path
                elif s[0] == path[0]:
                    path = s[::-1][:-1] + path
                else:
                    continue
                segs.pop(i)
                grown = True
                break
        out.append(path)
    return out


def _km(a, b):
    r = math.pi / 180
    h = math.sin((b[0] - a[0]) * r / 2) ** 2 + math.cos(a[0] * r) * math.cos(b[0] * r) * math.sin((b[1] - a[1]) * r / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def _base(name: str) -> str:
    """'LRT Line 1: Fernando Poe Jr. => Dr. Santos' -> 'LRT Line 1'; 'Bicol Commuter #500: ...' -> 'Bicol Commuter'."""
    b = re.split(r"\s*[:(]|\s+(?:=>|->|→|-|–)\s+", name or "")[0].strip()
    return re.sub(r"\s*#\S+$", "", b)


def build() -> dict:
    doc = json.loads(SRC.read_text())
    ways = {w["id"]: w for w in doc["ways"]}
    nodes = {n["id"]: n for n in doc["nodes"]}
    routes = {r["id"]: r for r in doc["routes"]}
    stations_osm = [n for n in nodes.values() if n["tags"].get("railway") in ("station", "halt") or n["tags"].get("public_transport") == "station"]

    # --- lines: a route master and its routes, or routes sharing a name, are one line
    groups: dict[str, dict] = {}
    in_master = set()
    for m in doc["masters"]:
        rs = [routes[i] for i in m["routes"] if i in routes]
        if not rs:
            continue
        in_master.update(r["id"] for r in rs)
        groups[f"m{m['id']}"] = {"tags": m["tags"], "routes": rs}
    for r in routes.values():
        if r["id"] in in_master:
            continue
        key = "n:" + (_base(r["tags"].get("name", "")) or r["tags"].get("ref", "") or str(r["id"])).lower()
        g = groups.setdefault(key, {"tags": r["tags"], "routes": []})
        g["routes"].append(r)

    lines, used_ways = [], set()
    for gid, g in groups.items():
        tg = g["tags"]
        rt = next((r["tags"] for r in g["routes"]), {})
        kind = "busway" if rt.get("route") == "bus" else rt.get("route", "train")
        wids = [w for r in g["routes"] for w in r["ways"] if w in ways]
        if not wids:
            continue
        # Is it running? Most of its track must be active rail (or road, for the busway). OpenStreetMap keeps
        # routes on suspended lines (PNR's Metro Manila service, stopped in 2024 for the North-South Commuter
        # Railway works) with their track retagged as abandoned, and routes on lines still being built.
        rws = [ways[w]["tags"].get("railway") for w in wids]
        if kind == "busway":
            active = sum(1 for w in wids if ways[w]["tags"].get("highway")) / len(wids)
        else:
            active = sum(1 for x in rws if x in RAIL) / len(wids)
            if not any(x for x in rws):  # a 'tram' route over ordinary roads: not rail
                continue
        building = sum(1 for x in rws if x in ("construction", "proposed")) / len(wids)
        if active < 0.6 and building < 0.3:
            continue
        status = "open" if active >= 0.6 else "construction"
        used_ways.update(wids)
        segs = list({w: ways[w]["pts"] for w in wids}.values())
        paths = [_simplify(p) for p in _chains(segs)]
        # stops in order along the longest route (one direction)
        main = max(g["routes"], key=lambda r: len(r["stops"]))
        stops = []
        for nid in main["stops"]:
            n = nodes.get(nid)
            if not n:
                continue
            name = n["tags"].get("name")
            st = None
            if name:  # the station node of that name nearby, else the stop itself
                near = [s for s in stations_osm if s["tags"].get("name") == name and _km((s["lat"], s["lon"]), (n["lat"], n["lon"])) < 0.6]
                st = near[0] if near else n
            if st and (not stops or stops[-1]["name"] != name) and all(x["name"] != name for x in stops):
                stops.append({"name": name, "lat": st["lat"], "lon": st["lon"]})
        name = tg.get("name") or _base(rt.get("name", "")) or rt.get("ref", "")
        if status == "construction":
            stops = []
        if kind == "busway":  # 'Route 1: EDSA Carousel' -> 'EDSA Carousel'
            name = re.sub(r"^route\s*\S+\s*:\s*", "", name, flags=re.I)
        lines.append({"id": gid, "name": _base(name) if kind != "busway" else name, "ref": tg.get("ref") or rt.get("ref"),
                      "colour": tg.get("colour") or rt.get("colour"), "kind": kind if status == "open" else "construction", "status": status,
                      "network": tg.get("network") or rt.get("network"), "operator": tg.get("operator") or rt.get("operator"),
                      "paths": paths, "stops": stops})

    # --- lines under construction: rail ways tagged as such, grouped by name
    cons: dict[str, list] = {}
    for w in ways.values():
        tg = w["tags"]
        if w["id"] in used_ways:
            continue
        if tg.get("railway") == "construction" and tg.get("construction") in RAIL or tg.get("construction") in RAIL:
            if _base(tg.get("name", "")):  # unnamed sidings and depot tracks are left out
                cons.setdefault(_base(tg.get("name", "")), []).append(w["pts"])
    for name, segs in cons.items():
        if sum(_km(a, b) for s in segs for a, b in zip(s, s[1:])) < 2:  # a stub or a depot track
            continue
        lines.append({"id": "c:" + name.lower(), "name": name, "ref": None, "colour": None, "kind": "construction",
                      "status": "construction", "network": None, "operator": None,
                      "paths": [_simplify(p) for p in _chains(segs)], "stops": []})

    # --- one line per name and status: route masters, directions and numbered services ('Bicol Commuter #500')
    merged: dict[tuple, dict] = {}
    for ln in lines:
        key = (ln["name"].lower(), ln["status"])
        if key not in merged:
            merged[key] = ln
            continue
        m = merged[key]
        m["paths"] += ln["paths"]
        m["colour"] = m["colour"] or ln["colour"]
        m["ref"] = m["ref"] or ln["ref"]
        for st in ln["stops"]:
            if all(x["name"] != st["name"] for x in m["stops"]):
                m["stops"].append(st)
    lines = list(merged.values())

    # --- stations: every stop of an open line, merged by name across directions and nearby lines
    towns = Towns()
    grids = {l: Grid(l) for l in ("flood100", "flood5", "surge4")}
    stations: list[dict] = []
    for li, ln in enumerate(lines):
        ln["stationIds"] = []
        for st in ln["stops"]:
            hit = next((s for s in stations if s["name"] == st["name"] and _km((s["lat"], s["lon"]), (st["lat"], st["lon"])) < 0.6), None)
            if not hit:
                lat, lon = st["lat"], st["lon"]
                f100, f5, sg = (grids[l].shares(lat, lon) for l in ("flood100", "flood5", "surge4"))
                hit = {"id": len(stations), "name": st["name"], "lat": lat, "lon": lon, "lines": [],
                       "muni": towns.at(lat, lon), "kind": "busway" if ln["kind"] == "busway" else "rail",
                       "flood": flood_level(f100, f5, sg) if f100 or f5 else None,
                       "flood5": flood_level(None, f5, None) if f5 else None,
                       "surge": flood_level(None, None, sg) if sg else None}
                stations.append(hit)
            if li not in hit["lines"]:
                hit["lines"].append(li)
            ln["stationIds"].append(hit["id"])
        del ln["stops"]

    OUT.mkdir(parents=True, exist_ok=True)
    out = {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "extractedAt": doc["extractedAt"],
           "source": "OpenStreetMap contributors (ODbL)",
           "hazardNote": "NOAH shares within 1 km of each station, on the area lookup's scale (0 low to 4 very high).",
           "lines": [{**ln, "paths": [[[round(a, 5), round(b, 5)] for a, b in p] for p in ln["paths"]]} for ln in lines],
           "stations": [{**s, "lat": round(s["lat"], 5), "lon": round(s["lon"], 5)} for s in stations]}
    (OUT / "network.json").write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    for ln in lines:
        print(f"  {ln['kind']:<12} {ln['status']:<12} {ln['name'][:48]:<48} ref={ln['ref']} colour={ln['colour']} "
              f"stations={len(ln['stationIds'])} paths={len(ln['paths'])}")
    print(f"transport: {len(lines)} lines, {len(stations)} stations -> {OUT / 'network.json'} "
          f"({(OUT / 'network.json').stat().st_size / 1e3:.0f} kB)")
    return out


if __name__ == "__main__":
    extract()
    build()
