"""Build heightmaps for the 3D website from AWS Terrain Tiles (open data).

Source: https://registry.opendata.aws/terrain-tiles/ (Mapzen/Tilezen "terrarium"
encoding; sources include SRTM, GMTED2010, ETOPO1, NOAA bathymetry). Attribution
is shown on the site.

Output per scene (web/public/terrain/<name>.bin.gz + .json):
  .bin.gz  Uint16 heightmap, row-major north->south, west->east, packed for download
           (see pack): about 45% smaller than the raw grid, and nothing is lost.
           web/src/lib/terrain.ts unpacks it in the browser.
  .json    {width, height, minElevation, maxElevation, groundWidthM, groundHeightM,
            bounds: {west, south, east, north}, center: {lat, lon}}
  elevation(m) = minElevation + v / 65535 * (maxElevation - minElevation)
"""
from __future__ import annotations

import gzip
import io
import json
import math

import numpy as np
from PIL import Image

from .config import RAW_TERRAIN, WEB_TERRAIN
from .http import PoliteSession
from .volcanoes import VOLCANOES

TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
R_EARTH = 6378137.0

# Scene half-widths (km) chosen to frame each edifice; Taal includes its caldera lake.
HALF_KM = {"taal": 17.0, "pinatubo": 14.0, "kanlaon": 14.0, "mayon": 12.0, "bulusan": 11.0, "hibok-hibok": 10.0}
DEFAULT_HALF_KM = 9.0
OVERVIEW_BOUNDS = (115.5, 1.5, 128.8, 21.6)  # west, south, east, north (incl. Molucca Sea seismicity)


def _merc(lon: float, lat: float) -> tuple[float, float]:
    x = math.radians(lon) * R_EARTH
    y = math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R_EARTH
    return x, y


def _inv_merc(x: float, y: float) -> tuple[float, float]:
    return math.degrees(x / R_EARTH), math.degrees(2 * math.atan(math.exp(y / R_EARTH)) - math.pi / 2)


def _tile(http: PoliteSession, z: int, x: int, y: int) -> np.ndarray:
    path = RAW_TERRAIN / str(z) / str(x) / f"{y}.png"
    if not path.exists():
        resp = http.get(TILE_URL.format(z=z, x=x, y=y))
        resp.raise_for_status()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(resp.content)
    a = np.asarray(Image.open(io.BytesIO(path.read_bytes())).convert("RGB")).astype(np.float32)
    return a[..., 0] * 256.0 + a[..., 1] + a[..., 2] / 256.0 - 32768.0


def _mosaic(http: PoliteSession, z: int, mx0: float, my0: float, mx1: float, my1: float, out_w: int, out_h: int) -> np.ndarray:
    """Sample elevation on an out_w x out_h grid covering mercator box (mx0,my0)-(mx1,my1)."""
    world = 2 * math.pi * R_EARTH
    n = 2 ** z
    # Mercator metres -> global pixel coordinates at zoom z (256 px tiles).
    def px(mx, my):
        return (mx + world / 2) / world * n * 256, (world / 2 - my) / world * n * 256

    gx0, gy0 = px(mx0, my1)  # top-left (north-west)
    gx1, gy1 = px(mx1, my0)
    tx0, ty0, tx1, ty1 = int(gx0 // 256), int(gy0 // 256), int(gx1 // 256), int(gy1 // 256)
    mosaic = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256), np.float32)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            mosaic[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = _tile(http, z, tx, ty)
    # Bilinear resample onto the output grid (pixel centres).
    xs = gx0 + (np.arange(out_w) + 0.5) / out_w * (gx1 - gx0) - tx0 * 256 - 0.5
    ys = gy0 + (np.arange(out_h) + 0.5) / out_h * (gy1 - gy0) - ty0 * 256 - 0.5
    x0 = np.clip(np.floor(xs).astype(int), 0, mosaic.shape[1] - 2)
    y0 = np.clip(np.floor(ys).astype(int), 0, mosaic.shape[0] - 2)
    fx = np.clip(xs - x0, 0, 1)[None, :]
    fy = np.clip(ys - y0, 0, 1)[:, None]
    a = mosaic[y0[:, None], x0[None, :]]
    b = mosaic[y0[:, None], x0[None, :] + 1]
    c = mosaic[y0[:, None] + 1, x0[None, :]]
    d = mosaic[y0[:, None] + 1, x0[None, :] + 1]
    return (a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy).astype(np.float32)


def pack(q: np.ndarray) -> bytes:
    """Pack a Uint16 grid (rows north->south) for download, losslessly.

    Neighbouring heights are close, so each value is stored as its difference from the
    values to its west and north (v - west - north + northwest, modulo 65536; neighbours
    outside the grid count as 0). The differences are mostly small, so their high bytes
    are nearly all 0 or 255: all high bytes are written first, then all low bytes, and
    the result is gzipped. Plain gzip of the raw grid saves 7 to 25%; this saves about 45%.
    """
    q = q.astype(np.uint16)
    west = q.copy()
    west[:, 1:] = q[:, 1:] - q[:, :-1]        # uint16 arithmetic wraps, which is the modulo
    both = west.copy()
    both[1:, :] = west[1:, :] - west[:-1, :]
    b = np.frombuffer(both.astype("<u2").tobytes(), np.uint8)
    # mtime=0 keeps the file byte-for-byte the same when the heights are the same
    return gzip.compress(b[1::2].tobytes() + b[0::2].tobytes(), 9, mtime=0)


def _write(name: str, elev: np.ndarray, meta: dict) -> None:
    WEB_TERRAIN.mkdir(parents=True, exist_ok=True)
    lo, hi = float(np.floor(elev.min())), float(np.ceil(elev.max()))
    q = np.round((elev - lo) / max(hi - lo, 1e-6) * 65535).astype("<u2")
    (WEB_TERRAIN / f"{name}.bin.gz").write_bytes(pack(q))
    meta = {"width": int(elev.shape[1]), "height": int(elev.shape[0]), "minElevation": lo, "maxElevation": hi, **meta}
    (WEB_TERRAIN / f"{name}.json").write_text(json.dumps(meta, indent=1))
    print(f"terrain {name}: {elev.shape[1]}x{elev.shape[0]}  {lo:.0f}..{hi:.0f} m")


def build(only: str | None = None) -> None:
    http = PoliteSession(rate_per_sec=8)
    for v in VOLCANOES:
        if only and v.slug != only:
            continue
        monitored = v.observatory is not None or v.slug == "hibok-hibok"
        half_m = HALF_KM.get(v.slug, DEFAULT_HALF_KM) * 1000
        z, size = (13, 1024) if monitored else (12, 512)
        cx, cy = _merc(v.lon, v.lat)
        k = 1 / math.cos(math.radians(v.lat))  # mercator scale factor
        mx0, mx1, my0, my1 = cx - half_m * k, cx + half_m * k, cy - half_m * k, cy + half_m * k
        elev = _mosaic(http, z, mx0, my0, mx1, my1, size, size)
        w, s = _inv_merc(mx0, my0)
        e, n = _inv_merc(mx1, my1)
        _write(v.slug, elev, {"groundWidthM": 2 * half_m, "groundHeightM": 2 * half_m,
                              "bounds": {"west": w, "south": s, "east": e, "north": n},
                              "center": {"lat": v.lat, "lon": v.lon}, "zoom": z})
    if only in (None, "overview"):
        w, s, e, n = OVERVIEW_BOUNDS
        mx0, my0 = _merc(w, s)
        mx1, my1 = _merc(e, n)
        aspect = (my1 - my0) / (mx1 - mx0)
        width = 1024
        height = int(round(width * aspect))
        elev = _mosaic(http, 7, mx0, my0, mx1, my1, width, height)
        mid_k = 1 / math.cos(math.radians((s + n) / 2))
        _write("overview", elev, {"groundWidthM": (mx1 - mx0) / mid_k, "groundHeightM": (my1 - my0) / mid_k,
                                  "bounds": {"west": w, "south": s, "east": e, "north": n},
                                  "mercator": {"x0": mx0, "y0": my0, "x1": mx1, "y1": my1}, "zoom": 7})
