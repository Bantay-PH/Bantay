"""River flood hazard for the Philippines from the Copernicus/JRC Global River
Flood Hazard Maps (v2.1, 3 arc-second, return periods 10 and 100 years).

The 90 m depth rasters are condensed into a ~1 km (0.01°) grid with, per cell,
the share of the cell inundated and the maximum depth, small enough to ship to
the browser for instant point lookups. Riverine flooding only (no coastal surge
or urban pluvial flooding).
"""
from __future__ import annotations

import json

import numpy as np

from .config import PROCESSED, RAW, WEB_DATA
from .http import PoliteSession

BASE = "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard"
TILES = ["ID218_N30_E110", "ID219_N20_E110", "ID220_N10_E110", "ID230_N30_E120", "ID231_N20_E120", "ID232_N10_E120"]
GRID = dict(west=115.5, east=128.8, south=1.5, north=21.6, step=0.01)


def _download(rp: int) -> list:
    http = PoliteSession(rate_per_sec=1, timeout=300)
    out = []
    d = RAW / "jrc_flood" / f"RP{rp}"
    d.mkdir(parents=True, exist_ok=True)
    for t in TILES:
        f = d / f"{t}_RP{rp}_depth.tif"
        if not f.exists():
            r = http.get(f"{BASE}/RP{rp}/{t}_RP{rp}_depth.tif")
            if r.status_code != 200:
                print(f"  missing tile {t} RP{rp}: HTTP {r.status_code}")
                continue
            f.write_bytes(r.content)
        out.append(f)
    return out


def _condense(files: list) -> tuple[np.ndarray, np.ndarray]:
    import rasterio
    from rasterio.windows import from_bounds

    g = GRID
    nx = round((g["east"] - g["west"]) / g["step"])
    ny = round((g["north"] - g["south"]) / g["step"])
    frac = np.zeros((ny, nx), np.float32)
    depth = np.zeros((ny, nx), np.float32)
    for f in files:
        with rasterio.open(f) as src:
            b = src.bounds
            w, e = max(b.left, g["west"]), min(b.right, g["east"])
            s, n = max(b.bottom, g["south"]), min(b.top, g["north"])
            if w >= e or s >= n:
                continue
            # read in 1-degree latitude strips to bound memory
            lat = n
            while lat > s + 1e-9:
                lat2 = max(s, lat - 1.0)
                win = from_bounds(w, lat2, e, lat, src.transform).round_offsets().round_lengths()
                arr = src.read(1, window=win, masked=True).filled(0).astype(np.float32)
                arr[~np.isfinite(arr)] = 0
                arr[arr < 0] = 0
                tr = src.window_transform(win)
                # map each source pixel to an output cell
                rows = np.arange(arr.shape[0])
                cols = np.arange(arr.shape[1])
                plat = tr.f + (rows + 0.5) * tr.e
                plon = tr.c + (cols + 0.5) * tr.a
                gy = np.floor((g["north"] - plat) / g["step"]).astype(int)
                gx = np.floor((plon - g["west"]) / g["step"]).astype(int)
                okr = (gy >= 0) & (gy < ny)
                okc = (gx >= 0) & (gx < nx)
                arr = arr[np.ix_(okr, okc)]
                gy, gx = gy[okr], gx[okc]
                wet = (arr > 0).astype(np.float32)
                # sum wet pixels / count pixels per output cell
                cnt = np.zeros((ny, nx), np.float32)
                wsum = np.zeros((ny, nx), np.float32)
                Y, X = np.meshgrid(gy, gx, indexing="ij")
                np.add.at(cnt, (Y, X), 1.0)
                np.add.at(wsum, (Y, X), wet)
                np.maximum.at(depth, (Y, X), arr)
                m = cnt > 0
                frac[m] = np.maximum(frac[m], wsum[m] / cnt[m])
                lat = lat2
    return frac, depth


def build() -> None:
    out_dir = WEB_DATA / "hazard"
    out_dir.mkdir(parents=True, exist_ok=True)
    bands = {}
    for rp in (10, 100):
        files = _download(rp)
        frac, depth = _condense(files)
        bands[rp] = (frac, depth)
        print(f"JRC RP{rp}: {len(files)} tiles; cells with any flooding: {(frac > 0).mean():.1%}; "
              f"max depth {depth.max():.1f} m")
    f10, _ = bands[10]
    f100, d100 = bands[100]
    # uint8 bands: share flooded (0-200 = 0-100%), RP100 depth in decimetres (cap 25.5 m)
    packed = np.stack([np.round(f10 * 200), np.round(f100 * 200), np.clip(np.round(d100 * 10), 0, 255)]).astype(np.uint8)
    (out_dir / "flood.bin").write_bytes(packed.tobytes())
    meta = {**GRID, "width": int(packed.shape[2]), "height": int(packed.shape[1]),
            "bands": ["share_flooded_rp10 (x200)", "share_flooded_rp100 (x200)", "max_depth_rp100_dm"],
            "source": "Copernicus Emergency Management Service / JRC, Global River Flood Hazard Maps v2.1 (CC BY 4.0)"}
    (out_dir / "flood.json").write_text(json.dumps(meta, indent=1))
    np.savez_compressed(PROCESSED / "flood_grid.npz", f10=f10, f100=f100, d100=d100)
    print(f"flood grid -> {out_dir / 'flood.bin'} ({packed.nbytes / 1e6:.1f} MB raw)")
