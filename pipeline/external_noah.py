"""UP NOAH / DOST hazard maps (flood, storm surge, landslide, debris flow),
condensed for instant point lookups in the browser.

Source: Project NOAH hazard maps, mirrored by BetterGov.ph on Hugging Face
(bettergovph/project-noah-hazard-maps). License: Open Data Commons Open
Database License (ODbL); our derived grids are shared under the same licence.

Each province shapefile holds dissolved polygons for hazard classes 1/2/3
(low/medium/high). We rasterize at ~55 m (0.0005°) and aggregate to ~550 m
(0.005°) cells holding the percentage of the cell at >= low, >= medium and
>= high hazard (3 uint8 bands), then gzip for the web.
"""
from __future__ import annotations

import gzip
import json
import shutil
import sys
import zipfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from .config import PROCESSED, RAW, WEB_DATA
from .http import PoliteSession

HF = "https://huggingface.co/datasets/bettergovph/project-noah-hazard-maps"
GRID = dict(west=115.5, east=128.8, south=1.5, north=21.6, step=0.005)
FINE = 10  # fine cells per coarse cell (0.0005°)

LAYERS = {
    # attr: hazard-class field names to try, in order (they differ between layers)
    "flood100": {"path": "Flood/100yr", "attr": ("Var", "HAZ"), "title": "Flood hazard, 100-year rain"},
    "flood5": {"path": "Flood/5yr", "attr": ("Var", "HAZ"), "title": "Flood hazard, 5-year rain"},
    "surge4": {"path": "Storm Surge/StormSurgeAdvisory4", "attr": ("HAZ", "Var"), "title": "Storm surge, SSA4 (> 4 m surge)"},
    "debris": {"path": "Landslide/DebrisFlowAlluvialFan", "attr": None, "title": "Debris flow & alluvial fan zones"},
    "landslide": {"path": "Landslide/LandslideHazards", "attr": ("LH", "HAZ", "Var"), "title": "Landslide hazard"},
}


def _files(path: str) -> list[str]:
    http = PoliteSession(rate_per_sec=2, timeout=60)
    r = http.get(f"https://huggingface.co/api/datasets/bettergovph/project-noah-hazard-maps/tree/main/{path}")
    r.raise_for_status()
    return [x["path"] for x in r.json() if x["type"] == "file" and x["path"].endswith(".zip")]


def _grid_shape():
    g = GRID
    return round((g["north"] - g["south"]) / g["step"]), round((g["east"] - g["west"]) / g["step"])


def _process_zip(zpath, attr: tuple[str, ...] | None, acc: np.ndarray) -> int:
    import pyogrio
    import rasterio.features
    import shapely
    from rasterio.transform import from_origin

    g = GRID
    ny, nx = _grid_shape()
    tmp = zpath.with_suffix("")
    with zipfile.ZipFile(zpath) as z:
        z.extractall(tmp)
    n = 0
    for shp in sorted(tmp.rglob("*.shp")):
        info = pyogrio.read_info(shp)
        if info["features"] == 0:
            continue
        w, s, e, nn = info["total_bounds"]
        # snap window to coarse cells
        cx0 = max(0, int(np.floor((w - g["west"]) / g["step"])))
        cx1 = min(nx, int(np.ceil((e - g["west"]) / g["step"])))
        cy0 = max(0, int(np.floor((g["north"] - nn) / g["step"])))
        cy1 = min(ny, int(np.ceil((g["north"] - s) / g["step"])))
        if cx1 <= cx0 or cy1 <= cy0:
            continue
        H, W = (cy1 - cy0) * FINE, (cx1 - cx0) * FINE
        fstep = g["step"] / FINE
        tr = from_origin(g["west"] + cx0 * g["step"], g["north"] - cy0 * g["step"], fstep, fstep)
        meta, tbl = pyogrio.read_arrow(shp)
        geoms = shapely.from_wkb(tbl.column(meta["geometry_name"] or "wkb_geometry").to_numpy(zero_copy_only=False))
        field = next((a for a in (attr or ()) if a in tbl.column_names), None)
        if field:
            vals = np.asarray(tbl.column(field).to_numpy(zero_copy_only=False), dtype=float)
        else:
            if attr:  # a classed layer without a known class field: say so instead of silently calling it all "high"
                print(f"  ! {shp.name}: no hazard field among {attr} (has {tbl.column_names}); treating as high", flush=True)
            vals = np.full(len(geoms), 3.0)  # presence-only layers count as "high"
        order = np.argsort(vals)  # draw low first so higher classes overwrite
        shapes = [(geoms[i], int(vals[i])) for i in order if geoms[i] is not None and np.isfinite(vals[i]) and vals[i] > 0]
        if not shapes:
            continue
        fine = rasterio.features.rasterize(shapes, out_shape=(H, W), transform=tr, fill=0, dtype="uint8")
        blk = fine.reshape(cy1 - cy0, FINE, cx1 - cx0, FINE)
        for b, level in enumerate((1, 2, 3)):
            share = (blk >= level).sum(axis=(1, 3)).astype(np.uint8)  # 0..100
            np.maximum(acc[b, cy0:cy1, cx0:cx1], share, out=acc[b, cy0:cy1, cx0:cx1])
        n += len(shapes)
    shutil.rmtree(tmp, ignore_errors=True)
    return n


def build(layer: str, keep_zips: bool = True, workers: int = 3) -> None:
    spec = LAYERS[layer]
    ny, nx = _grid_shape()
    state = PROCESSED / f"noah_{layer}.npy"
    done_f = PROCESSED / f"noah_{layer}.done.json"
    acc = np.load(state) if state.exists() else np.zeros((3, ny, nx), np.uint8)
    done = set(json.loads(done_f.read_text())) if done_f.exists() else set()
    files = [f for f in _files(spec["path"]) if f not in done]
    print(f"NOAH {layer}: {len(files)} province files to process ({len(done)} done)", flush=True)
    raw = RAW / "noah" / layer
    raw.mkdir(parents=True, exist_ok=True)
    http = PoliteSession(rate_per_sec=2, timeout=900)

    def fetch(path: str):
        dest = raw / path.split("/")[-1]
        if not dest.exists():
            with http.session.get(f"{HF}/resolve/main/{path}", stream=True, timeout=900) as r:
                r.raise_for_status()
                with open(dest.with_suffix(".part"), "wb") as fh:
                    for chunk in r.iter_content(1 << 20):
                        fh.write(chunk)
            dest.with_suffix(".part").replace(dest)
        return path, dest

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for i, (path, dest) in enumerate(ex.map(fetch, files), 1):
            try:
                n = _process_zip(dest, spec["attr"], acc)
            except Exception as e:  # keep going; record nothing for this file
                print(f"  ! {path}: {e!r}", flush=True)
                continue
            done.add(path)
            np.save(state, acc)
            done_f.write_text(json.dumps(sorted(done)))
            if not keep_zips:
                dest.unlink(missing_ok=True)
            print(f"  [{i}/{len(files)}] {path.split('/')[-1]}: {n} polygons", flush=True)
    export(layer)


def coverage(layer: str) -> list[list[float]]:
    """Bounding boxes of every province file with features, so the browser can
    tell 'mapped, no hazard' from 'not mapped' (and fall back to JRC there)."""
    import pyogrio

    boxes = []
    for z in sorted((RAW / "noah" / layer).glob("*.zip")):
        with zipfile.ZipFile(z) as zf:
            shps = [n for n in zf.namelist() if n.lower().endswith(".shp")]
        for shp in shps:
            try:
                info = pyogrio.read_info(f"/vsizip/{z}/{shp}")
            except Exception:
                continue
            if info["features"] and info["total_bounds"] is not None:
                w, s_, e, n = (round(float(v), 3) for v in info["total_bounds"])
                if e > w and n > s_:
                    boxes.append([w, s_, e, n])
    return boxes


def export(layer: str) -> None:
    state = PROCESSED / f"noah_{layer}.npy"
    if not state.exists():
        return
    acc = np.load(state)
    cov_f = PROCESSED / f"noah_{layer}.coverage.json"
    if (RAW / "noah" / layer).exists():
        cov_f.write_text(json.dumps(coverage(layer)))
    cov = json.loads(cov_f.read_text()) if cov_f.exists() else None
    out = WEB_DATA / "hazard"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"noah_{layer}.bin.gz").write_bytes(gzip.compress(acc.tobytes(), 9))
    ny, nx = acc.shape[1:]
    (out / f"noah_{layer}.json").write_text(json.dumps({
        **GRID, "width": nx, "height": ny, "bands": [">= low (% of cell)", ">= medium", ">= high"],
        "title": LAYERS[layer]["title"], "coverage": cov,
        "source": "UP NOAH / DOST Project NOAH hazard maps via BetterGov.ph (ODbL)",
    }, indent=1))
    print(f"NOAH {layer}: exported ({(acc[0] > 0).sum():,} cells with hazard)", flush=True)


if __name__ == "__main__":
    for name in sys.argv[1:] or list(LAYERS):
        build(name)
