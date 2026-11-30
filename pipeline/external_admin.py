"""Cities and municipalities (ADM3) with city-wide hazard shares.

A town lookup should judge the whole municipality, not a circle around one
coordinate: GeoNames puts "Antipolo" on the city's western lowland edge beside
the Marikina River, while most of Antipolo sits on high ground. So for every
city/municipality we compute the share of its land in each UP NOAH hazard
class, and the browser uses those shares when the lookup is a municipality.

Boundaries: geoBoundaries gbOpen PHL ADM2/ADM3 (NAMRIA / PSA / OCHA, 2020),
CC BY 3.0 IGO. The simplified files are kept in data/raw/admin (the full-
resolution ADM3 file is 530 MB; the simplified one is ample for a 550 m grid).
"""
from __future__ import annotations

import gzip
import json
import re
import unicodedata

import numpy as np

from .config import PROCESSED, RAW, WEB_DATA
from .http import PoliteSession

API = "https://www.geoboundaries.org/api/current/gbOpen/PHL/{lvl}/"
DIR = RAW / "admin"
LAYERS = ("flood100", "flood5", "surge4", "landslide", "debris")
SUB = 5  # fine cells per grid cell for boundary rasterization (~110 m)


def download() -> None:
    http = PoliteSession(rate_per_sec=1, timeout=300)
    DIR.mkdir(parents=True, exist_ok=True)
    meta = {}
    for lvl in ("ADM2", "ADM3"):
        info = http.get(API.format(lvl=lvl)).json()
        url = info["simplifiedGeometryGeoJSON"]
        r = http.get(url)
        r.raise_for_status()
        (DIR / f"PHL-{lvl}_simplified.geojson").write_bytes(r.content)
        meta[lvl] = {k: info.get(k) for k in ("boundaryYearRepresented", "boundarySource", "boundaryLicense", "admUnitCount", "simplifiedGeometryGeoJSON")}
        print(f"admin {lvl}: {info.get('admUnitCount')} units")
    (DIR / "SOURCE.json").write_text(json.dumps(meta, indent=1))


def norm(name: str) -> str:
    """'City of Antipolo' / 'Antipolo City' / 'Antipolo' -> 'antipolo'."""
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    s = re.sub(r"\b(city of|municipality of|city|capital|science city of|island garden city of)\b", " ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return " ".join(s.split())


def _load_grid(layer: str):
    m = json.loads((WEB_DATA / "hazard" / f"noah_{layer}.json").read_text())
    d = np.frombuffer(gzip.decompress((WEB_DATA / "hazard" / f"noah_{layer}.bin.gz").read_bytes()), np.uint8)
    return m, d.reshape(3, m["height"], m["width"]).astype(np.float32)


def build() -> None:
    import rasterio.features
    import shapely
    from rasterio.transform import from_origin
    from shapely.geometry import shape

    if not (DIR / "PHL-ADM3_simplified.geojson").exists():
        download()
    adm3 = json.loads((DIR / "PHL-ADM3_simplified.geojson").read_text())["features"]
    adm2 = json.loads((DIR / "PHL-ADM2_simplified.geojson").read_text())["features"]
    provs = [(f["properties"]["shapeName"], shape(f["geometry"]).buffer(0)) for f in adm2]
    ptree = shapely.STRtree([g for _, g in provs])

    g0, _ = _load_grid("flood100")
    W, S, step = g0["west"], g0["south"], g0["step"]
    N, H, Wd = g0["north"], g0["height"], g0["width"]
    fine = step / SUB
    land = np.zeros((H, Wd), np.float32)          # fraction of each cell inside any municipality
    best = np.zeros((H, Wd), np.float32)
    ids = np.zeros((H, Wd), np.uint16)            # municipality with the largest share of the cell (+1)
    parts = []                                    # per municipality: (rows, cols, fractions)
    munis = []
    for i, f in enumerate(adm3):
        geom = shape(f["geometry"]).buffer(0) if f.get("geometry") else shapely.Polygon()
        bx0, by0, bx1, by1 = geom.bounds if not geom.is_empty else (0, 0, 0, 0)
        if geom.is_empty or bx1 <= W or bx0 >= W + Wd * step or by1 <= S or by0 >= N:
            # empty, or outside the hazard grid (e.g. Kalayaan in the Spratlys)
            print(f"  ! {f['properties'].get('shapeName')}: outside the grid, no hazard shares")
            parts.append((np.array([], int), np.array([], int), np.array([], np.float32)))
            munis.append({"id": i + 1, "name": f["properties"]["shapeName"], "key": norm(f["properties"]["shapeName"]),
                          "province": None, "lat": None, "lon": None, "areaKm2": 0, "bbox": None})
            continue
        x0, y0, x1, y1 = geom.bounds
        c0 = max(0, int(np.floor((x0 - W) / step))); c1 = min(Wd, int(np.ceil((x1 - W) / step)) + 1)
        r0 = max(0, int(np.floor((N - y1) / step))); r1 = min(H, int(np.ceil((N - y0) / step)) + 1)
        tr = from_origin(W + c0 * step, N - r0 * step, fine, fine)
        m = rasterio.features.rasterize([(geom, 1)], out_shape=((r1 - r0) * SUB, (c1 - c0) * SUB),
                                                    transform=tr, fill=0, dtype="uint8", all_touched=False)
        frac = m.reshape(r1 - r0, SUB, c1 - c0, SUB).mean(axis=(1, 3)).astype(np.float32)
        rr, cc = np.nonzero(frac)
        if not len(rr):  # tiny island smaller than the fine grid: take its cell
            rp = geom.representative_point()
            rr = np.array([int((N - rp.y) / step) - r0]); cc = np.array([int((rp.x - W) / step) - c0])
            frac[rr, cc] = 0.01
        fr = frac[rr, cc]
        R, C = rr + r0, cc + c0
        land[R, C] += fr
        win = fr > best[R, C]
        best[R[win], C[win]] = fr[win]
        ids[R[win], C[win]] = i + 1
        parts.append((R, C, fr))
        rp = geom.representative_point()
        try:  # pole of inaccessibility of the largest part: a visually central point inside the city
            from shapely.ops import polylabel
            big = max(getattr(geom, "geoms", [geom]), key=lambda g: g.area)
            rp = polylabel(big, tolerance=0.002)
        except Exception:
            pass
        hit = ptree.query(rp, predicate="within")
        prov = provs[int(hit[0])][0] if len(hit) else None
        lat_c = np.radians(N - (R + 0.5) * step)
        area = float((fr * (step * 110.57) * (step * 111.32 * np.cos(lat_c))).sum())
        name = f["properties"]["shapeName"]
        munis.append({"id": i + 1, "name": name, "key": norm(name), "province": prov,
                      "lat": round(rp.y, 4), "lon": round(rp.x, 4), "areaKm2": round(area, 1),
                      "bbox": [round(v, 3) for v in geom.bounds]})

    landn = np.maximum(land, 1e-6)
    for layer in LAYERS:
        meta, g = _load_grid(layer)
        cov = meta.get("coverage") or []
        # NOAH shares are % of the whole cell; coastal cells are part sea, so
        # normalise by the land fraction to get % of land (capped at 100).
        g = np.minimum(g / landn[None], 100.0)
        for mu, (R, C, fr) in zip(munis, parts):
            if not len(R):
                mu[layer] = None
                continue
            lat = N - (R + 0.5) * step; lon = W + (C + 0.5) * step
            inside = np.zeros(len(R), bool)
            for w, s, e, n in cov:
                inside |= (lon >= w) & (lon <= e) & (lat >= s) & (lat <= n)
            covered = float((fr * inside).sum() / fr.sum()) if cov else 1.0
            if covered < 0.5:
                mu[layer] = None
                continue
            wts = fr * inside
            mu[layer] = [round(float((g[b, R, C] * wts).sum() / wts.sum()) / 100, 3) for b in range(3)]

    out = WEB_DATA / "admin"
    out.mkdir(parents=True, exist_ok=True)
    (out / "ids.bin.gz").write_bytes(gzip.compress(ids.tobytes(), 9))
    (out / "ids.json").write_text(json.dumps({"west": W, "north": N, "south": S, "step": step, "width": Wd, "height": H,
                                              "dtype": "uint16", "note": "municipality id (+1) covering most of each cell; 0 = sea"}))
    (out / "munis.json").write_text(json.dumps({
        "source": "geoBoundaries gbOpen PHL ADM3 (NAMRIA, PSA, OCHA; 2020), CC BY 3.0 IGO",
        "hazardSource": "UP NOAH hazard maps (ODbL): share of the municipality's land at >= low / medium / high hazard",
        "fields": ["id", "name", "province", "lat", "lon", "areaKm2", "bbox", *LAYERS],
        "rows": [[m["id"], m["name"], m["province"], m["lat"], m["lon"], m["areaKm2"], m["bbox"], *[m[l] for l in LAYERS]] for m in munis],
    }, separators=(",", ":")))
    # one small outline per municipality, drawn on the map when it is the target
    shapes = out / "shapes"
    shapes.mkdir(exist_ok=True)
    for i, f in enumerate(adm3):
        if not f.get("geometry"):
            continue
        geom = shape(f["geometry"]).buffer(0).simplify(0.0008, preserve_topology=True)
        polys = [geom] if geom.geom_type == "Polygon" else list(getattr(geom, "geoms", []))
        rings = [[[round(x, 4), round(y, 4)] for x, y in p.exterior.coords] for p in polys if p.geom_type == "Polygon" and p.area > 2e-6]
        (shapes / f"{i + 1}.json").write_text(json.dumps(rings, separators=(",", ":")))
    pd_rows = [(m["id"], m["name"], m["key"], m["province"], m["lat"], m["lon"], m["areaKm2"]) for m in munis]
    import pandas as pd
    pd.DataFrame(pd_rows, columns=["id", "name", "key", "province", "lat", "lon", "areaKm2"]).to_csv(PROCESSED / "munis.csv", index=False)
    print(f"admin: {len(munis)} municipalities -> {out}")


if __name__ == "__main__":
    build()
