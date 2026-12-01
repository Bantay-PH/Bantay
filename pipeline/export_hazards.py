"""Export typhoon, flood, landslide, place-search, news and long-history
earthquake data for the website."""
from __future__ import annotations

import gzip
import json
import math
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from .textclean import clean_strings
from .config import PROCESSED, WEB_DATA

EPOCH = pd.Timestamp("1980-01-01")


def _write(path, obj) -> None:
    def clean(o):
        if isinstance(o, dict):
            return {k: clean(v) for k, v in o.items()}
        if isinstance(o, (list, tuple)):
            return [clean(v) for v in o]
        if isinstance(o, (float, np.floating)):
            return None if not math.isfinite(o) else float(o)
        if isinstance(o, np.integer):
            return int(o)
        if isinstance(o, np.bool_):
            return bool(o)
        return o
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(clean_strings(clean(obj)), ensure_ascii=False, separators=(",", ":"), allow_nan=False, default=str))


def _season(storms: list[dict]) -> dict | None:
    """Latest season at a glance, so the home page needn't load every track."""
    if not storms:
        return None
    yr = max(s["season"] for s in storms)
    cur = [s for s in storms if s["season"] == yr]
    named = sorted((s for s in cur if (s["maxWind"] or 0) >= 34), key=lambda s: s["start"], reverse=True)
    return {"year": yr, "storms": len(cur), "typhoons": sum(1 for s in cur if (s["maxWind"] or 0) >= 64),
            "latest": [{"id": s["id"], "name": s["name"], "local": s["local"], "start": s["start"], "end": s["end"],
                        "maxWind": s["maxWind"]} for s in named[:3]]}


def typhoons() -> None:
    tracks = pd.read_csv(PROCESSED / "typhoon_tracks.csv", parse_dates=["time"])
    storms = pd.read_csv(PROCESSED / "typhoon_storms.csv")
    rep = json.loads((PROCESSED / "typhoon_report.json").read_text())
    cities = pd.read_csv(PROCESSED / "typhoon_cities.csv")
    active = json.loads((PROCESSED / "typhoons_active.json").read_text()) if (PROCESSED / "typhoons_active.json").exists() else []
    by = {sid: g for sid, g in tracks.groupby("sid")}
    out = []
    for _, s in storms.iterrows():
        g = by.get(s["sid"])
        if g is None:
            continue
        g = g.sort_values("time")
        hours = ((g["time"] - EPOCH).dt.total_seconds() / 3600).round().astype(int)
        out.append({
            "id": s["sid"], "name": s["name"], "local": s["local_name"] if isinstance(s["local_name"], str) else None,
            "season": int(s["season"]), "maxWind": s["max_wind_kt"], "minPres": s["min_pres_hpa"], "cat": s["category"],
            "notable": bool(s["notable"]), "start": s["start"], "end": s["end"],
            "t": hours.tolist(), "lat": g["lat"].round(2).tolist(), "lon": g["lon"].round(2).tolist(),
            "w": [None if not math.isfinite(x) else int(round(x)) for x in g["wind_kt"]],
        })
    _write(WEB_DATA / "typhoons" / "tracks.json", {"epoch": EPOCH.isoformat(), "storms": out})
    _write(WEB_DATA / "typhoons" / "summary.json", {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "years": rep["years"], "radiusKm": rep["radiusKm"], "backtest": rep["backtest"],
        "annual": rep["annual"], "monthly": rep["monthly"], "active": active,
        "season": _season(out),
        "cities": [{"name": r["name"], "lat": round(r["lat"], 4), "lon": round(r["lon"], 4), "population": int(r["population"]),
                    "tyCount": int(r["ty_count"]), "tsCount": int(r["ts_count"]), "tyPerDecade": r["ty_per_decade"],
                    "pYear": r["p_ty_year"], "strongest": r["strongest"] if isinstance(r["strongest"], str) else None,
                    "peakMonth": None if pd.isna(r["peak_month"]) else int(r["peak_month"])} for _, r in cities.iterrows()],
    })
    print(f"typhoon web data: {len(out)} storms")


def floods() -> None:
    src = WEB_DATA / "hazard" / "flood.bin"
    if src.exists():
        (WEB_DATA / "hazard" / "flood.bin.gz").write_bytes(gzip.compress(src.read_bytes(), 9))
        src.unlink()


def landslides() -> None:
    d = pd.read_csv(PROCESSED / "landslides_ph.csv")
    _write(WEB_DATA / "hazard" / "landslides.json", [
        {"date": r["date"], "lat": round(r["lat"], 4), "lon": round(r["lon"], 4), "title": r["title"],
         "trigger": r["trigger"] if isinstance(r["trigger"], str) else None,
         "size": r["size"] if isinstance(r["size"], str) else None,
         "fatalities": None if pd.isna(r["fatalities"]) else int(r["fatalities"]),
         "storm": r["storm"] if isinstance(r["storm"], str) else None} for _, r in d.iterrows()])


def _muni_index():
    """Municipality polygons (simplified ADM3) for point-in-polygon + name matching."""
    import json as _json

    import shapely
    from shapely.geometry import shape

    from .external_admin import DIR, norm
    f = DIR / "PHL-ADM3_simplified.geojson"
    if not f.exists():
        return None
    feats = _json.loads(f.read_text())["features"]
    geoms = [shape(x["geometry"]).buffer(0) if x.get("geometry") else shapely.Polygon() for x in feats]
    keys = [norm(x["properties"]["shapeName"]) for x in feats]
    return shapely.STRtree(geoms), geoms, keys, norm


def places() -> None:
    from difflib import SequenceMatcher

    import shapely

    d = pd.read_csv(PROCESSED / "ph_places.csv")
    idx = _muni_index()
    rows = []
    for _, r in d.iterrows():
        muni, is_muni = 0, 0
        if idx:
            tree, geoms, keys, norm = idx
            pt = shapely.Point(r["lon"], r["lat"])
            hit = tree.query(pt, predicate="within")
            if len(hit):
                muni = int(hit[0]) + 1
            k = norm(r["name"])
            if muni and (keys[muni - 1] == k or (len(k) >= 5 and SequenceMatcher(None, keys[muni - 1], k).ratio() >= 0.85)):
                is_muni = 1  # same name, allowing spelling variants inside its own city (Legaspi / Legazpi)
            else:
                # the place IS a municipality whose listed point falls just outside it
                near = tree.query(pt.buffer(0.12))  # ~13 km
                same = [int(i) for i in near if keys[int(i)] == k]
                if same:
                    best = min(same, key=lambda i: geoms[i].distance(pt))
                    muni, is_muni = best + 1, 1
        rows.append([r["name"], round(r["lat"], 4), round(r["lon"], 4), int(r["population"]),
                     r["province"] if isinstance(r["province"], str) else "", r["region"] if isinstance(r["region"], str) else "",
                     muni, is_muni])
    # every city/municipality is searchable by its official name, even when
    # GeoNames lists it under another spelling or not at all
    if idx:
        import json as _json
        tree, geoms, keys, norm = idx
        have = {r[6] for r in rows if r[7] and norm(r[0]) == keys[r[6] - 1]}  # same spelling already searchable
        m = _json.loads((WEB_DATA / "admin" / "munis.json").read_text())
        for mid, name, prov, lat, lon, *_ in m["rows"]:
            if mid not in have and lat is not None:
                rows.append([name, lat, lon, 0, prov or "", "", mid, 1])
    _write(WEB_DATA / "places.json", {"fields": ["name", "lat", "lon", "population", "province", "region", "muni", "isMuni"],
                                      "rows": rows})
    print(f"places: {len(rows)} ({sum(r[7] for r in rows)} are municipalities, {sum(1 for r in rows if r[6])} matched to one)")


def news() -> None:
    p = PROCESSED / "news_hazard.csv"
    d = pd.read_csv(p).sort_values("time", ascending=False).head(300) if p.exists() else pd.DataFrame()
    _write(WEB_DATA / "news.json", {"source": "GMA News Online", "credit": "Headlines © GMA Network, gmanetwork.com/news",
                                    "items": d.to_dict("records") if len(d) else []})


def quake_history() -> None:
    frames = [pd.read_csv(PROCESSED / "usgs_quakes.csv")]
    if (PROCESSED / "usgs_quakes_1900_1999.csv").exists():
        frames.append(pd.read_csv(PROCESSED / "usgs_quakes_1900_1999.csv"))
    d = pd.concat(frames).drop_duplicates("id")
    d = d[d["mag"] >= 5.5].sort_values("time")
    _write(WEB_DATA / "quakes" / "history.json", {
        "source": "USGS ComCat", "minMag": 5.5, "time": d["time"].str[:10].tolist(),
        "lat": d["latitude"].round(3).tolist(), "lon": d["longitude"].round(3).tolist(),
        "depth": d["depth"].round(0).tolist(), "mag": d["mag"].round(1).tolist(),
        "place": d["place"].fillna("").tolist()})
    print(f"quake history: {len(d)} M5.5+ events since {d['time'].min()[:4]}")


def flood_events() -> None:
    from .external_dfo import RAW_FILE, export as export_dfo
    if RAW_FILE.exists():  # static archive (1985-2021); fetched with `pipeline flood-events`
        export_dfo()


def flood_watch() -> None:
    from .external_floodwatch import export as export_watch
    from .floodwatch_backtest import OUT as test_out, export as export_test
    export_watch()
    if test_out.exists():  # one-off check of the rain thresholds; rerun with `pipeline flood-test`
        export_test()


def air_watch() -> None:
    from .airwatch_backtest import OUT as test_out, export as export_test
    from .external_airwatch import export as export_watch
    export_watch()
    if test_out.exists():  # one-off checks behind the volcanic gas watch; rerun with `pipeline air-test`
        export_test()


def export() -> None:
    for f in (typhoons, floods, flood_events, flood_watch, air_watch, landslides, places, news, quake_history):
        try:
            f()
        except FileNotFoundError as e:
            print(f"skip {f.__name__}: {e}")
