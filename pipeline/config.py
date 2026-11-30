"""Shared paths and constants for the data pipeline."""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

# Raw, as-downloaded material (gitignored; can always be re-fetched).
RAW = DATA / "raw"
RAW_BULLETINS = RAW / "bulletins"
RAW_QUAKES = RAW / "quakes"
RAW_ERUPTIONS = RAW / "eruptions"
RAW_TERRAIN = RAW / "terrain_tiles"

# Index of every issuance listed in the archive, plus fetch bookkeeping.
INDEX = DATA / "index"
ISSUANCES_CSV = INDEX / "issuances.csv"
FETCH_LOG = INDEX / "fetch_log.jsonl"

# Clean, analysis-ready tables.
PROCESSED = DATA / "processed"

# Static JSON consumed by the website.
WEB_DATA = ROOT / "web" / "public" / "data"
WEB_TERRAIN = ROOT / "web" / "public" / "terrain"

BASE_URL = "https://wovodat.phivolcs.dost.gov.ph"
LIST_URL = f"{BASE_URL}/bulletin/list-of-bulletin"

# Generic client identifier (no personal details).
USER_AGENT = (
    "Mozilla/5.0 (compatible; VolcanoTrackerArchiver/0.1; "
    "+research archive of public PHIVOLCS bulletins)"
)

# WOVOdat volcano ids used by the archive search form.
WOVODAT_VOLCANO_IDS = {
    571: "Bulusan",
    562: "Hibok-hibok",
    565: "Kanlaon",
    574: "Mayon",
    583: "Pinatubo",
    580: "Taal",
}


def ensure_dirs() -> None:
    for p in (RAW_BULLETINS, RAW_QUAKES, RAW_ERUPTIONS, RAW_TERRAIN, INDEX, PROCESSED):
        p.mkdir(parents=True, exist_ok=True)
