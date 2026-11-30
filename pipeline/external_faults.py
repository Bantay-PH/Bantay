"""Active fault traces for the Philippines from the GEM Global Active Faults
Database (Styron & Pagani 2020), CC BY-SA 4.0. The filtered file we publish is
shared under the same licence."""
from __future__ import annotations

import json

from .config import PROCESSED, RAW
from .http import PoliteSession

URL = ("https://raw.githubusercontent.com/GEMScienceTools/gem-global-active-faults/master/"
       "geojson/gem_active_faults_harmonized.geojson")
BBOX = (115.5, 4.0, 128.5, 21.8)


def _simplify(coords: list, tol: float = 0.01) -> list:
    """Drop vertices closer than `tol` degrees to the last kept one (keeps ends)."""
    out = [coords[0]]
    for c in coords[1:-1]:
        if abs(c[0] - out[-1][0]) + abs(c[1] - out[-1][1]) >= tol:
            out.append(c)
    out.append(coords[-1])
    return [[round(x, 4), round(y, 4)] for x, y, *_ in out]


def download() -> dict:
    raw = RAW / "gem_active_faults.geojson"
    if not raw.exists():
        r = PoliteSession(rate_per_sec=1, timeout=180).get(URL)
        r.raise_for_status()
        raw.write_bytes(r.content)
    d = json.loads(raw.read_text())
    w, s, e, n = BBOX
    feats = []
    for f in d["features"]:
        g = f.get("geometry")
        if not g:
            continue
        lines = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
        for line in lines:
            if any(w <= x <= e and s <= y <= n for x, y, *_ in line):
                p = f["properties"]
                feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": _simplify(line)},
                              "properties": {k: p.get(k) for k in ("name", "slip_type", "net_slip_rate", "average_dip", "catalog_name")}})
    out = {"type": "FeatureCollection", "features": feats,
           "license": "CC BY-SA 4.0, GEM Global Active Faults Database (Styron & Pagani, 2020)"}
    (PROCESSED / "faults_ph.geojson").write_text(json.dumps(out))
    print(f"faults: {len(feats)} traces in the Philippine region")
    return out
