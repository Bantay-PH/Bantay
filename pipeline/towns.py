"""Stable web addresses for every city and municipality: /town/<slug>.

Written once to web/public/data/admin/slugs.json and committed, so an address never changes
after search engines have indexed it, even if the town list is rebuilt. New towns get new
slugs; existing slugs are kept as they are.

A slug is the town's name without a leading "City of" ("City of Marikina" -> "marikina",
"Quezon City" -> "quezon-city"). Names shared by several towns get their province
("san-fernando-pampanga"); Metro Manila's districts and cities use "metro-manila".
"""
from __future__ import annotations

import json
import re
import unicodedata

from .config import WEB_DATA

OUT = WEB_DATA / "admin" / "slugs.json"


def _slug(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def _province(p: str | None) -> str:
    if not p:
        return ""
    if p.startswith("NCR"):
        return "metro-manila"
    return _slug(p)


def build() -> dict:
    rows = json.loads((WEB_DATA / "admin" / "munis.json").read_text())["rows"]
    old = json.loads(OUT.read_text())["slugs"] if OUT.exists() else {}
    by_id = {v: k for k, v in old.items()}
    base = {r[0]: _slug(re.sub(r"^city of ", "", r[1], flags=re.I)) for r in rows}
    count: dict[str, int] = {}
    for b in base.values():
        count[b] = count.get(b, 0) + 1
    slugs = dict(old)
    taken = set(old)
    for r in rows:
        tid = r[0]
        if tid in by_id:
            continue
        s = base[tid] if count[base[tid]] == 1 and base[tid] not in taken else f"{base[tid]}-{_province(r[2])}".strip("-")
        if s in taken:
            s = f"{s}-{tid}"
        slugs[s] = tid
        taken.add(s)
    OUT.write_text(json.dumps({"note": "town id by web address (/town/<slug>); committed so addresses never change",
                               "slugs": dict(sorted(slugs.items()))}, separators=(",", ":"), ensure_ascii=False))
    print(f"towns: {len(slugs)} slugs ({len(slugs) - len(old)} new) -> {OUT}")
    return slugs


def outline() -> None:
    """A light outline of the islands for the share images (web/scripts/og-outline.json): the provinces
    merged, simplified to about 2 km and with islets dropped, in Mercator units scaled to 0..1."""
    import math

    import shapely
    from shapely.geometry import shape

    from .config import RAW, ROOT

    feats = json.loads((RAW / "admin" / "PHL-ADM2_simplified.geojson").read_text())["features"]
    land = shapely.unary_union([shape(f["geometry"]).buffer(0) for f in feats]).simplify(0.02)
    polys = [g for g in getattr(land, "geoms", [land]) if g.area > 0.004]
    W, S, E, N = 116.8, 4.4, 126.8, 21.2  # the archipelago, without the far Kalayaan islands
    my = lambda lat: math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    x0, x1, y0, y1 = math.radians(W), math.radians(E), my(S), my(N)
    rings = []
    for g in polys:
        pts = [((math.radians(x) - x0) / (x1 - x0), (y1 - my(y)) / (y1 - y0)) for x, y in g.exterior.coords]
        rings.append([[round(a, 4), round(b, 4)] for a, b in pts])
    out = ROOT / "web" / "scripts" / "og-outline.json"
    out.write_text(json.dumps({"bounds": [W, S, E, N], "aspect": (y1 - y0) / (x1 - x0), "rings": rings}, separators=(",", ":")))
    print(f"towns: island outline, {len(rings)} rings, {sum(len(r) for r in rings)} points -> {out} ({out.stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    build()
    outline()
