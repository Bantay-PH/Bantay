"""Data preservation: a manifest of every upstream source with checksums, and an
optional mirror of the oversized NOAH originals to a GitHub Release.

Everything the site needs is committed to this repository (raw downloads,
processed tables, web data). The only originals not in git are the ~19 GB of
UP NOAH province shapefiles; `--release` uploads them as release assets
(requires the GitHub CLI and a pushed repo) so they survive upstream removal.
"""
from __future__ import annotations

import hashlib
import json
import subprocess
from datetime import datetime, timezone

from .config import DATA, RAW, ROOT

SOURCES = [
    ("data/raw/bulletins", "PHIVOLCS WOVOdat bulletins", "https://wovodat.phivolcs.dost.gov.ph/bulletin/list-of-bulletin", "Public government data (PHIVOLCS)"),
    ("data/raw/eruptions", "PHIVOLCS eruption history pages", "https://wovodat.phivolcs.dost.gov.ph/volcan/erupt-history", "Public government data (PHIVOLCS)"),
    ("data/raw/quakes", "PHIVOLCS located volcanic earthquakes (daily snapshots)", "https://wovodat.phivolcs.dost.gov.ph/eqplotted/located", "Public government data (PHIVOLCS)"),
    ("data/raw/phivolcs_eq", "PHIVOLCS earthquake catalog pages", "https://earthquake.phivolcs.dost.gov.ph", "Public government data (PHIVOLCS)"),
    ("data/raw/gvp_volcanoes.json", "Smithsonian GVP volcanoes", "https://volcano.si.edu", "GVP terms of use (cite)"),
    ("data/raw/gvp_eruptions.json", "Smithsonian GVP eruptions", "https://volcano.si.edu", "GVP terms of use (cite)"),
    ("data/raw/gem_active_faults.geojson", "GEM Global Active Faults", "https://github.com/GEMScienceTools/gem-global-active-faults", "CC BY-SA 4.0"),
    ("data/raw/geonames", "GeoNames gazetteer", "https://download.geonames.org/export/dump/", "CC BY 4.0"),
    ("data/raw/landslides", "NASA Global Landslide Catalog", "https://data.nasa.gov", "NASA open data"),
    ("data/raw/jrc_flood", "Copernicus/JRC Global River Flood Hazard Maps v2.1", "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/", "CC BY 4.0"),
    ("data/raw/ibtracs.WP.list.v04r01.csv.xz", "IBTrACS v04r01 West Pacific", "https://www.ncei.noaa.gov/products/international-best-track-archive", "Public domain (NOAA)"),
    ("data/raw/terrain_tiles", "AWS Terrain Tiles (cached)", "https://registry.opendata.aws/terrain-tiles/", "See tile attribution (various open sources)"),
    ("data/raw/admin", "geoBoundaries PHL ADM2/ADM3 (NAMRIA, PSA, OCHA; 2020), simplified", "https://www.geoboundaries.org", "CC BY 3.0 IGO"),
    ("data/raw/dfo_floods_ph.geojson", "Dartmouth Flood Observatory large flood archive (Philippines, 1985-2021)", "https://floodobservatory.colorado.edu/Archives/", "Free for research/education with credit (G.R. Brakenridge, DFO)"),
    ("data/processed/usgs_quakes.csv", "USGS ComCat earthquakes, M4+ since 2000", "https://earthquake.usgs.gov/fdsnws/event/1/", "Public domain (USGS)"),
    ("data/processed/usgs_quakes_1900_1999.csv", "USGS ComCat earthquakes, M5.5+ 1900-1999", "https://earthquake.usgs.gov/fdsnws/event/1/", "Public domain (USGS)"),
    ("data/processed/airwatch.json", "Air watch: CAMS global PM2.5 via Open-Meteo, NASA FIRMS VIIRS heat detections, wind above volcanoes (latest run)", "https://open-meteo.com/en/docs/air-quality-api", "CAMS: free with credit; Open-Meteo API free tier non-commercial; FIRMS: NASA open data"),
    ("data/processed/news_hazard.csv", "GMA News hazard headlines (RSS; titles + links only)", "https://www.gmanetwork.com/news/", "Headlines (c) GMA Network; linked with credit"),
    ("web/public/data/hazard", "Derived hazard grids (NOAH flood/surge/landslide, JRC flood, DFO outlines)", "https://huggingface.co/datasets/bettergovph/project-noah-hazard-maps", "NOAH-derived grids: ODbL (share-alike); JRC: CC BY 4.0"),
    ("data/raw/noah", "UP NOAH hazard map shapefiles (NOT in git; see release)", "https://huggingface.co/datasets/bettergovph/project-noah-hazard-maps", "ODbL"),
]


def _sha256(p) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def manifest() -> dict:
    out = {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "sources": []}
    for rel, name, url, lic in SOURCES:
        p = ROOT / rel
        files = [p] if p.is_file() else sorted(x for x in p.rglob("*") if x.is_file()) if p.exists() else []
        entry = {"path": rel, "name": name, "url": url, "license": lic, "files": len(files),
                 "bytes": sum(f.stat().st_size for f in files), "inGit": not rel.startswith("data/raw/noah")}
        if rel.startswith("data/raw/noah"):  # checksum every original so a mirror can be verified
            entry["checksums"] = {str(f.relative_to(p)): _sha256(f) for f in files if f.suffix == ".zip"}
        out["sources"].append(entry)
    dest = DATA / "archive" / "MANIFEST.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(out, indent=1))
    total = sum(s["bytes"] for s in out["sources"] if s["inGit"])
    print(f"manifest: {len(out['sources'])} sources, {total / 1e6:.0f} MB in git -> {dest}")
    return out


def release(tag: str = "noah-archive") -> None:
    """Upload NOAH zips as GitHub Release assets (one release, many assets)."""
    zips = sorted((RAW / "noah").rglob("*.zip"))
    if not zips:
        print("no NOAH zips found")
        return
    subprocess.run(["gh", "release", "view", tag], check=False, capture_output=True) .returncode == 0 or subprocess.run(
        ["gh", "release", "create", tag, "--title", "UP NOAH hazard map archive",
         "--notes", "Original UP NOAH province shapefiles (ODbL), mirrored for preservation. See data/archive/MANIFEST.json for checksums."],
        check=True)
    for z in zips:
        layer = z.parent.name
        asset = z.with_name(f"{layer}__{z.name.replace(' ', '_')}")
        z.rename(asset)
        try:
            subprocess.run(["gh", "release", "upload", tag, str(asset), "--clobber"], check=True)
        finally:
            asset.rename(z)
    print(f"uploaded {len(zips)} files to release {tag}")
