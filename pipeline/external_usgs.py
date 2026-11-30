"""USGS ComCat regional earthquakes (M>=4) around the Philippines.

Used as a tectonic-forcing feature (large nearby earthquakes can perturb
volcanic systems) and for regional context on the website.
API: https://earthquake.usgs.gov/fdsnws/event/1/
"""
from __future__ import annotations

import io
from datetime import date

import pandas as pd

from .config import PROCESSED, ensure_dirs
from .http import PoliteSession

API = "https://earthquake.usgs.gov/fdsnws/event/1/query"
BBOX = dict(minlatitude=4.0, maxlatitude=21.8, minlongitude=115.5, maxlongitude=128.5)


def download(start_year: int = 2000, min_mag: float = 4.0) -> pd.DataFrame:
    ensure_dirs()
    http = PoliteSession(rate_per_sec=1)
    path = PROCESSED / "usgs_quakes.csv"
    frames = []
    if path.exists():
        old = pd.read_csv(path)
        frames.append(old)
        start_year = max(start_year, int(str(old["time"].max())[:4]))  # refresh from latest year
    for y in range(start_year, date.today().year + 1):
        resp = http.get(API, params={"format": "csv", "starttime": f"{y}-01-01", "endtime": f"{y + 1}-01-01",
                                     "minmagnitude": min_mag, "orderby": "time-asc", **BBOX}, timeout=120)
        resp.raise_for_status()
        if resp.text.strip():
            frames.append(pd.read_csv(io.StringIO(resp.text)))
    df = pd.concat(frames, ignore_index=True)
    keep = ["time", "latitude", "longitude", "depth", "mag", "magType", "place", "id"]
    df = df[keep].drop_duplicates("id", keep="last").sort_values("time")
    df.to_csv(path, index=False)
    print(f"USGS: {len(df)} M>={min_mag} events {df['time'].min()[:10]} .. {df['time'].max()[:10]}")
    return df


def download_history(min_mag: float = 5.5) -> pd.DataFrame:
    """Large earthquakes 1900-1999 (ISC-GEM-backed in ComCat) for long-term rates."""
    http = PoliteSession(rate_per_sec=1)
    frames = []
    for a, b in ((1900, 1950), (1950, 1975), (1975, 2000)):
        r = http.get(API, params={"format": "csv", "starttime": f"{a}-01-01", "endtime": f"{b}-01-01",
                                  "minmagnitude": min_mag, "orderby": "time-asc", **BBOX}, timeout=120)
        r.raise_for_status()
        if r.text.strip():
            frames.append(pd.read_csv(io.StringIO(r.text)))
    df = pd.concat(frames, ignore_index=True)[["time", "latitude", "longitude", "depth", "mag", "magType", "place", "id"]]
    df = df.drop_duplicates("id").sort_values("time")
    df.to_csv(PROCESSED / "usgs_quakes_1900_1999.csv", index=False)
    print(f"USGS history: {len(df)} M>={min_mag} events 1900-1999")
    return df
