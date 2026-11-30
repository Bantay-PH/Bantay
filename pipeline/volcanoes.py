"""Master registry of the 24 volcanoes PHIVOLCS classifies as active.

Coordinates/elevation are refreshed from Smithsonian GVP where a GVP record exists
(`python -m pipeline gvp`); the fallbacks below are used otherwise.
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Volcano:
    slug: str
    name: str
    lat: float
    lon: float
    elevation_m: int
    gvp: int | None = None            # Smithsonian Volcano Number
    wovodat_id: int | None = None     # PHIVOLCS WOVOdat volcano id
    bulletin_name: str | None = None  # name used in the bulletin archive
    observatory: str | None = None    # bulletin endpoint code (activity-<obs>)
    province: str = ""
    region: str = ""
    pdz_km: float | None = None       # Permanent Danger Zone radius, if circular
    aliases: tuple = field(default_factory=tuple)


VOLCANOES: list[Volcano] = [
    Volcano("mayon", "Mayon", 13.257, 123.685, 2462, 273030, 574, "Mayon", "mvo", "Albay", "Bicol", 6.0),
    Volcano("taal", "Taal", 14.0106, 120.9975, 311, 273070, 580, "Taal", "tvo", "Batangas", "CALABARZON", None),
    Volcano("kanlaon", "Kanlaon", 10.4096, 123.13, 2422, 272020, 565, "Kanlaon", "kvo",
            "Negros Occidental / Negros Oriental", "Negros Island Region", 4.0),
    Volcano("bulusan", "Bulusan", 12.769, 124.056, 1535, 273010, 571, "Bulusan", "bvo", "Sorsogon", "Bicol", 4.0),
    Volcano("pinatubo", "Pinatubo", 15.13, 120.35, 1486, 273083, 583, "Pinatubo", "pvo",
            "Zambales / Tarlac / Pampanga", "Central Luzon", None),
    Volcano("hibok-hibok", "Hibok-Hibok", 9.203, 124.673, 1552, 271080, 562, "Hibok-hibok", None,
            "Camiguin", "Northern Mindanao", None, aliases=("Camiguin",)),
    Volcano("babuyan-claro", "Babuyan Claro", 19.524, 121.95, 1064, 274030, None, None, None, "Cagayan", "Cagayan Valley"),
    Volcano("smith", "Smith", 19.54, 121.91, 688, None, None, None, None, "Cagayan", "Cagayan Valley",
            aliases=("Mt. Babuyan",)),
    Volcano("camiguin-de-babuyanes", "Camiguin de Babuyanes", 18.83, 121.86, 712, 274010, None, None, None,
            "Cagayan", "Cagayan Valley"),
    Volcano("didicas", "Didicas", 19.077, 122.202, 228, 274020, None, None, None, "Cagayan", "Cagayan Valley"),
    Volcano("iraya", "Iraya", 20.469, 122.01, 1009, 274060, None, None, None, "Batanes", "Cagayan Valley"),
    Volcano("cagua", "Cagua", 18.222, 122.123, 1133, 273090, None, None, None, "Cagayan", "Cagayan Valley"),
    Volcano("banahaw", "Banahaw", 14.07, 121.48, 2158, 273050, None, None, None, "Quezon / Laguna", "CALABARZON"),
    Volcano("iriga", "Iriga", 13.458, 123.451, 1138, 273041, None, None, None, "Camarines Sur", "Bicol"),
    Volcano("isarog", "Isarog", 13.658, 123.38, 1966, 273042, None, None, None, "Camarines Sur", "Bicol"),
    Volcano("biliran", "Biliran", 11.523, 124.535, 1301, 272080, None, None, None, "Biliran", "Eastern Visayas"),
    Volcano("cabalian", "Cabalian", 10.285, 125.218, 912, 272050, None, None, None, "Southern Leyte", "Eastern Visayas"),
    Volcano("musuan", "Musuan", 7.8765, 125.0697, 610, 271070, None, None, None, "Bukidnon", "Northern Mindanao"),
    Volcano("ragang", "Ragang", 7.691, 124.507, 2790, 271060, None, None, None, "Lanao del Sur / Cotabato", "BARMM"),
    Volcano("makaturing", "Makaturing", 7.644, 124.317, 1818, 271040, None, None, None, "Lanao del Sur", "BARMM"),
    Volcano("leonard-range", "Leonard Range", 7.382, 126.047, 1080, 271031, None, None, None, "Davao de Oro", "Davao"),
    Volcano("matutum", "Matutum", 6.3604, 125.0765, 2262, 271020, None, None, None, "South Cotabato", "SOCCSKSARGEN"),
    Volcano("parker", "Parker", 6.113, 124.892, 1824, 271011, None, None, None, "South Cotabato", "SOCCSKSARGEN",
            aliases=("Melebingoy",)),
    Volcano("bud-dajo", "Bud Dajo", 5.995, 121.06, 620, None, None, None, None, "Sulu", "BARMM"),
]

BY_SLUG = {v.slug: v for v in VOLCANOES}
BY_BULLETIN_NAME = {v.bulletin_name: v for v in VOLCANOES if v.bulletin_name}
MONITORED = [v for v in VOLCANOES if v.observatory]
