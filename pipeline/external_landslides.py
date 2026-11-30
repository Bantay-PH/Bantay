"""Recorded landslides in the Philippines from the NASA Global Landslide Catalog
(Kirschbaum et al. 2010, 2015; 2007-2018 coverage)."""
from __future__ import annotations

import pandas as pd

from .config import PROCESSED, RAW
from .http import PoliteSession

URL = "https://data.nasa.gov/docs/legacy/Global_Landslide_Catalog_Export/Global_Landslide_Catalog_Export_rows.csv"


def download() -> pd.DataFrame:
    raw = RAW / "landslides" / "glc.csv"
    if not raw.exists():
        raw.parent.mkdir(parents=True, exist_ok=True)
        r = PoliteSession(rate_per_sec=1, timeout=300).get(URL)
        r.raise_for_status()
        raw.write_bytes(r.content)
    d = pd.read_csv(raw)
    d = d[(d["country_code"] == "PH") | d["country_name"].astype(str).str.contains("Philippines")].copy()
    d["date"] = pd.to_datetime(d["event_date"], format="%m/%d/%Y %I:%M:%S %p", errors="coerce").dt.strftime("%Y-%m-%d")
    out = d.rename(columns={"latitude": "lat", "longitude": "lon", "fatality_count": "fatalities",
                            "landslide_trigger": "trigger", "landslide_category": "category", "landslide_size": "size",
                            "event_title": "title", "storm_name": "storm", "location_accuracy": "accuracy"})
    out = out[["date", "lat", "lon", "title", "category", "trigger", "size", "fatalities", "storm", "accuracy", "source_link"]]
    out = out.dropna(subset=["lat", "lon"]).sort_values("date")
    out.to_csv(PROCESSED / "landslides_ph.csv", index=False)
    print(f"NASA GLC: {len(out)} Philippine landslides {out['date'].min()} .. {out['date'].max()}, "
          f"{int(out['fatalities'].fillna(0).sum())} fatalities")
    return out
