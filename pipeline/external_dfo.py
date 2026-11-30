"""Historical large floods: Dartmouth Flood Observatory (DFO) Global Active
Archive of Large Flood Events, 1985-2021.

Each record is a flood with a rough outline of the affected region (drawn
from news and satellite reports), dates, deaths, displaced and main cause.
Free for research/education with credit: G.R. Brakenridge, "Global Active
Archive of Large Flood Events", Dartmouth Flood Observatory, University of
Colorado.

We keep the full raw response in data/raw and export simplified outlines for
the browser, where the area lookup tests which past floods covered a point.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone

from .config import RAW, WEB_DATA
from .http import PoliteSession

SERVICE = ("https://services1.arcgis.com/AXaYBvnJsB5Q7sDF/ArcGIS/rest/services/"
           "Global_Archive_of_large_flood_events/FeatureServer/0/query")
RAW_FILE = RAW / "dfo_floods_ph.geojson"
WHERE = "COUNTRY LIKE '%Philipp%' OR OTHERCOUNT LIKE '%Philipp%'"


def download() -> int:
    http = PoliteSession(rate_per_sec=1, timeout=120)
    feats, offset = [], 0
    while True:
        r = http.get(SERVICE, params={
            "where": WHERE, "outFields": "*", "returnGeometry": "true", "outSR": 4326,
            "f": "geojson", "resultOffset": offset, "resultRecordCount": 100, "orderByFields": "ID",
        })
        r.raise_for_status()
        page = r.json().get("features", [])
        feats += page
        if len(page) < 100:
            break
        offset += len(page)
    if not feats:
        raise RuntimeError("DFO archive returned no Philippine floods")
    RAW.mkdir(parents=True, exist_ok=True)
    RAW_FILE.write_text(json.dumps({"type": "FeatureCollection", "features": feats,
                                    "fetched": datetime.now(timezone.utc).isoformat(timespec="seconds")}))
    print(f"DFO: {len(feats)} Philippine flood events saved to {RAW_FILE.relative_to(RAW.parent.parent)}")
    return len(feats)


def _date(ms) -> str | None:
    if ms in (None, ""):
        return None
    return datetime.fromtimestamp(int(ms) / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


def export() -> int:
    import shapely
    from shapely.geometry import shape, mapping

    if not RAW_FILE.exists():
        download()
    fc = json.loads(RAW_FILE.read_text())
    ph_box = shapely.box(115.5, 1.5, 128.8, 21.6)
    out = []
    for f in fc["features"]:
        p, g = f["properties"], f.get("geometry")
        if not g:
            continue
        geom = shape(g).buffer(0).intersection(ph_box)
        if geom.is_empty:
            continue
        geom = geom.simplify(0.01, preserve_topology=True)
        polys = [geom] if geom.geom_type == "Polygon" else list(getattr(geom, "geoms", []))
        rings = []
        for poly in polys:
            if poly.geom_type != "Polygon" or poly.area < 1e-4:
                continue
            rings.append([[round(x, 3), round(y, 3)] for x, y in poly.exterior.coords])
        if not rings:
            continue
        dead, disp = p.get("DEAD"), p.get("DISPLACED")
        out.append({
            "id": int(p["ID"]),
            "began": _date(p.get("BEGAN")),
            "ended": _date(p.get("ENDED")),
            "cause": (p.get("MAINCAUSE") or "").strip() or None,
            "severity": p.get("SEVERITY"),
            "dead": int(dead) if dead not in (None, "") else None,
            "displaced": int(disp) if disp not in (None, "") else None,
            "glide": None if str(p.get("GLIDENUMBE", "0")).strip() in ("0", "") else str(p["GLIDENUMBE"]).strip(),
            "areaKm2": round(float(p.get("AREA") or 0)),
            "rings": rings,
        })
    out.sort(key=lambda e: e["began"] or "")
    dest = WEB_DATA / "hazard" / "flood_events.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps({
        "source": "Dartmouth Flood Observatory, Global Active Archive of Large Flood Events (G.R. Brakenridge)",
        "coverage": [out[0]["began"][:4], out[-1]["began"][:4]] if out else None,
        "note": "Outlines are approximate affected regions drawn from news and satellite reports, not inundation maps.",
        "events": out,
    }, separators=(",", ":")))
    print(f"DFO: exported {len(out)} flood outlines ({dest.stat().st_size / 1e3:.0f} kB)")
    return len(out)


if __name__ == "__main__":
    download()
    export()
