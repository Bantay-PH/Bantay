"""Smithsonian Global Volcanism Program (GVP) records via its public WFS service.

Gives every Philippine Holocene volcano (coordinates, type, summary, photo) and its
full eruption chronology with VEI, used for long-term base rates in the risk index.
Cite: Global Volcanism Program, Volcanoes of the World (v. 5.x), Smithsonian Institution.
"""
from __future__ import annotations

import json

import pandas as pd

from .config import PROCESSED, RAW, ensure_dirs
from .http import PoliteSession
from .volcanoes import VOLCANOES

WFS = "https://webservices.volcano.si.edu/geoserver/GVP-VOTW/ows"


def _wfs(http: PoliteSession, layer: str, cql: str) -> list[dict]:
    resp = http.get(WFS, params={
        "service": "WFS", "version": "2.0.0", "request": "GetFeature",
        "typeName": f"GVP-VOTW:{layer}", "outputFormat": "application/json", "CQL_FILTER": cql,
    }, timeout=120)
    resp.raise_for_status()
    return [f["properties"] | {"_geom": f.get("geometry")} for f in resp.json()["features"]]


def download() -> None:
    ensure_dirs()
    http = PoliteSession(rate_per_sec=1)
    volc = _wfs(http, "Smithsonian_VOTW_Holocene_Volcanoes", "Country='Philippines'")
    (RAW / "gvp_volcanoes.json").write_text(json.dumps(volc, indent=1, ensure_ascii=False))
    nums = sorted({v.gvp for v in VOLCANOES if v.gvp} | {int(v["Volcano_Number"]) for v in volc})
    erup = _wfs(http, "Smithsonian_VOTW_Holocene_Eruptions", f"Volcano_Number IN ({','.join(map(str, nums))})")
    (RAW / "gvp_eruptions.json").write_text(json.dumps(erup, indent=1, ensure_ascii=False))

    vdf = pd.DataFrame([{k: v for k, v in r.items() if k != "_geom"} for r in volc])
    vdf.to_csv(PROCESSED / "gvp_volcanoes.csv", index=False)
    edf = pd.DataFrame([{k: v for k, v in r.items() if k != "_geom"} for r in erup])
    edf.to_csv(PROCESSED / "gvp_eruptions.csv", index=False)
    print(f"GVP: {len(vdf)} volcanoes, {len(edf)} eruptions")
