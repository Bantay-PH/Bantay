"""Searchable Philippine places (GeoNames cities1000: populated places >= 1,000
people), with province/region names. CC BY 4.0, GeoNames."""
from __future__ import annotations

import io
import zipfile

import pandas as pd

from .config import PROCESSED, RAW
from .http import PoliteSession

BASE = "https://download.geonames.org/export/dump"


def download() -> pd.DataFrame:
    http = PoliteSession(rate_per_sec=1, timeout=300)
    d = RAW / "geonames"
    d.mkdir(parents=True, exist_ok=True)
    for f in ("cities1000.zip", "admin1CodesASCII.txt", "admin2Codes.txt"):
        if not (d / f).exists():
            r = http.get(f"{BASE}/{f}")
            r.raise_for_status()
            (d / f).write_bytes(r.content)
    z = zipfile.ZipFile(d / "cities1000.zip")
    cols = ["geonameid", "name", "asciiname", "alternatenames", "lat", "lon", "fclass", "fcode", "country", "cc2",
            "admin1", "admin2", "admin3", "admin4", "population", "elevation", "dem", "tz", "modified"]
    df = pd.read_csv(io.BytesIO(z.read(z.namelist()[0])), sep="\t", header=None, names=cols, low_memory=False,
                     keep_default_na=False, dtype={"admin1": str, "admin2": str})
    df = df[df["country"] == "PH"].copy()
    a1 = pd.read_csv(d / "admin1CodesASCII.txt", sep="\t", header=None, names=["code", "name", "ascii", "id"])
    a2 = pd.read_csv(d / "admin2Codes.txt", sep="\t", header=None, names=["code", "name", "ascii", "id"])
    a1 = a1[a1["code"].str.startswith("PH.")].set_index("code")["name"]
    a2 = a2[a2["code"].str.startswith("PH.")].set_index("code")["name"]
    df["region"] = ("PH." + df["admin1"]).map(a1)
    df["province"] = ("PH." + df["admin1"] + "." + df["admin2"]).map(a2)
    out = df[["name", "lat", "lon", "population", "province", "region", "fcode"]].sort_values("population", ascending=False)
    out.to_csv(PROCESSED / "ph_places.csv", index=False)
    print(f"GeoNames: {len(out)} Philippine places (pop >= 1,000)")
    return out
