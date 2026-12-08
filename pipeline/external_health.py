"""Health facilities and the hazards at each one.

Sources
- Positions: OpenStreetMap health facilities, as exported monthly for the
  Philippines by the Humanitarian OpenStreetMap Team on the Humanitarian Data
  Exchange (HDX). Licence: ODbL; our derived list is shared under the same
  licence and credited "(c) OpenStreetMap contributors".
- Hospital level, beds and ownership: PhilHealth's list of accredited hospitals
  and infirmaries (published as a PDF, refreshed about quarterly). It carries no
  coordinates, so each entry is matched to an OpenStreetMap facility by name in
  the same town; an entry with no match is placed at its town's centre and
  marked approximate.

The DOH National Health Facility Registry would be the official master list,
but its site refuses automated downloads; see docs/health-and-transport-plan.md.

Hazards at each facility use the same NOAH grids and thresholds as the area
lookup does for a clicked point (shares within 1 km), so a hospital and a spot
on the map are judged on one scale. Terrain steepness, which the area lookup
adds from elevation tiles in the browser, is not included here.

Output: web/public/data/health/facilities.json
"""
from __future__ import annotations

import csv
import difflib
import gzip
import io
import json
import math
import re
import time
import unicodedata
import zipfile
from datetime import datetime, timezone

import numpy as np

from .config import RAW, WEB_DATA
from .external_admin import norm as town_key
from .http import PoliteSession

DIR = RAW / "health"
OSM_ZIP = DIR / "osm_health_facilities.geojson.zip"
OSM_URL = "https://production-raw-data-api.s3.amazonaws.com/ISO3/PHL/health_facilities/hotosm_phl_health_facilities_osm_geojson.zip"
HDX_API = "https://data.humdata.org/api/3/action/package_show?id=hotosm_phl_health_facilities"
PH_INDEX = "https://www.philhealth.gov.ph/partners/providers/facilities/accredited/"
PH_DIR = DIR / "philhealth"
PH_CSV = DIR / "philhealth_hospitals.csv"
SOURCE = DIR / "SOURCE.json"
OUT = WEB_DATA / "health"
REFRESH_DAYS = 30

# Facility kinds, in the order the site lists them.
KINDS = ("hospital", "infirmary", "health_centre", "bhs", "birthing", "clinic")


# ------------------------------------------------------------------ download

def download(force: bool = False) -> None:
    """Fetch the OSM export and the newest PhilHealth list, at most monthly."""
    DIR.mkdir(parents=True, exist_ok=True)
    PH_DIR.mkdir(parents=True, exist_ok=True)
    src = json.loads(SOURCE.read_text()) if SOURCE.exists() else {}
    last = src.get("checkedAt")
    if not force and last:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(last)).days
        if age < REFRESH_DAYS:
            print(f"health: sources checked {age} days ago, next check after {REFRESH_DAYS}")
            return
    http = PoliteSession(rate_per_sec=1, timeout=180)

    meta = http.get(HDX_API).json()["result"]
    r = http.get(OSM_URL)
    r.raise_for_status()
    OSM_ZIP.write_bytes(r.content)
    src["osm"] = {"dataset": "hotosm_phl_health_facilities", "lastModified": meta.get("last_modified"),
                  "licence": meta.get("license_title"), "url": OSM_URL}
    print(f"health: OSM export {len(r.content) / 1e6:.1f} MB (modified {meta.get('last_modified')})")

    idx = http.get(PH_INDEX)
    idx.raise_for_status()
    names = sorted(set(re.findall(r'href="(HOSP_(\d{2})(\d{2})(\d{2})\.pdf)"', idx.text)),
                   key=lambda m: (m[3], m[1], m[2]))
    if not names:
        raise RuntimeError("PhilHealth index lists no HOSP_*.pdf")
    name = names[-1][0]
    updated = re.search(r"Updated as of ([A-Za-z]+ \d{1,2}, \d{4})", idx.text)
    pdf = PH_DIR / name
    if not pdf.exists():
        p = http.get(PH_INDEX + name)
        p.raise_for_status()
        if not p.content.startswith(b"%PDF"):
            raise RuntimeError(f"PhilHealth {name} is not a PDF")
        pdf.write_bytes(p.content)
        print(f"health: PhilHealth {name} {len(p.content) / 1e6:.1f} MB")
    if not PH_CSV.exists() or src.get("philhealth", {}).get("file") != name:
        rows = parse_philhealth(pdf)
        with PH_CSV.open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0]))
            w.writeheader()
            w.writerows(rows)
        print(f"health: PhilHealth list parsed, {len(rows)} hospitals and infirmaries")
    src["philhealth"] = {"file": name, "url": PH_INDEX + name,
                         "updatedAsOf": updated.group(1) if updated else None}
    src["checkedAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    SOURCE.write_text(json.dumps(src, indent=1))


# ------------------------------------------------------------------ PhilHealth PDF

# Column bands (x in points) on the list's landscape pages; checked against the
# header row of every page, so a layout change fails loudly instead of quietly.
_HEAD = {"BEDS": 268.8, "CAT": 297.1, "MUNICIPALITY": 838.2, "SEC": 980.8}
_BANDS = [("idx", 0, 35), ("name", 35, 265), ("beds", 265, 288), ("cat", 288, 323), ("tel", 323, 440),
          ("email", 440, 605), ("street", 605, 795), ("muni", 795, 930), ("expiry", 930, 978), ("sec", 978, 2000)]
_REGION = re.compile(r"\bREGION\b|BANGSAMORO|\bNCR\b|NATIONAL CAPITAL")


def parse_philhealth(pdf_path) -> list[dict]:
    import pdfplumber

    out: list[dict] = []
    region = province = None
    with pdfplumber.open(pdf_path) as pdf:
        for pno, page in enumerate(pdf.pages, 1):
            words = page.extract_words(x_tolerance=1.5)
            head = {w["text"]: w["x0"] for w in words if w["text"] in _HEAD and w["top"] < 80}
            for k, x in _HEAD.items():
                if k not in head or abs(head[k] - x) > 12:
                    raise RuntimeError(f"PhilHealth list page {pno}: column {k} moved ({head.get(k)} vs {x})")
            lines: dict[int, list] = {}
            for w in words:
                if w["top"] < 75 or w["text"].startswith("Page"):
                    continue
                lines.setdefault(round(w["top"]), []).append(w)
            entries, extra = [], []
            for top in sorted(lines):
                ws = sorted(lines[top], key=lambda w: w["x0"])
                cells: dict[str, list[str]] = {}
                for w in ws:
                    band = next(b for b, x0, x1 in _BANDS if x0 <= w["x0"] < x1)
                    cells.setdefault(band, []).append(w["text"])
                if "idx" in cells and cells["idx"][0].isdigit():
                    entries.append({"top": top, "cells": cells, "region": region, "province": province})
                elif ws[0]["x0"] < 30 and not set(cells) & {"tel", "email", "street", "muni", "expiry", "sec"}:
                    # a region or province heading: starts at the left margin and reaches no data column
                    # (a long heading such as the BARMM region runs into the name, beds and category bands)
                    text = " ".join(w["text"] for w in ws)
                    if text.startswith("Page"):
                        continue
                    if _REGION.search(text):
                        region, province = text, None
                    else:
                        province = text
                    # entries above this heading on the page keep their own headings
                else:
                    extra.append((top, cells))
            # wrapped cell text belongs to the nearest numbered entry on the page
            for top, cells in extra:
                if not entries:
                    continue
                e = min(entries, key=lambda e: abs(e["top"] - top))
                for band, words_ in cells.items():
                    e.setdefault("wrap", []).append((top, band, words_))
            for e in entries:
                cells = {k: list(v) for k, v in e["cells"].items()}
                for top, band, words_ in sorted(e.get("wrap", [])):
                    if top < e["top"]:
                        cells[band] = words_ + cells.get(band, [])
                    else:
                        cells.setdefault(band, []).extend(words_)
                j = lambda k: " ".join(cells.get(k, [])).strip()
                cat = j("cat").replace(" ", "")
                beds = re.sub(r"\D", "", j("beds"))
                out.append({
                    "region": e["region"] or "", "province": e["province"] or "",
                    "name": re.sub(r"\s+", " ", j("name")), "beds": int(beds) if beds else "",
                    "category": {"LEVEL1": "L1", "LEVEL2": "L2", "LEVEL3": "L3", "INF/DISP": "INF"}.get(cat, cat),
                    "municipality": j("muni"), "street": j("street"),
                    "sector": j("sec")[:1], "expires": j("expiry"),
                })
    bad = [r for r in out if r["category"] not in ("L1", "L2", "L3", "INF") or r["sector"] not in ("G", "P")]
    if len(bad) > len(out) * 0.02:
        raise RuntimeError(f"PhilHealth list: {len(bad)} of {len(out)} rows did not parse cleanly, e.g. {bad[:2]}")
    return out


# ------------------------------------------------------------------ names

_ABBR = [(r"\bsto\b", "santo"), (r"\bsta\b", "santa"), (r"\bst\b", "saint"), (r"\bsr\b", "senior"),
         (r"\bjr\b", "junior"), (r"\bgen\b", "general"), (r"\bmed\b", "medical"), (r"\bhosp\b", "hospital"),
         (r"\bctr\b|\bcentre\b|\bcenter\b", "center"), (r"\bmem\b", "memorial"), (r"\bprov\b", "provincial"),
         (r"\bdist\b", "district"), (r"\bmun\b", "municipal"), (r"\bdr\b", "doctor"), (r"\bdrs\b", "doctors"),
         (r"\bmc\b", "medical center"), (r"&", " and ")]
_DROP = re.compile(r"\b(inc|incorporated|corp|corporation|co|the|of|and|ltd|foundation)\b")


def name_key(name: str) -> str:
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    s = re.sub(r"[.,'`\"/-]", " ", s)
    for pat, rep in _ABBR:
        s = re.sub(pat, rep, s)
    s = _DROP.sub(" ", s)
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", s).split())


# Words that say nothing about which hospital it is ...
_FILLER = {"hospital", "medical", "center", "clinic", "infirmary", "health", "services", "care", "system", "unit",
           "satellite", "annex", "new", "city", "hospitals", "centers"}
# ... and words that describe its type: they tell two hospitals of one town apart ('General' vs 'Doctors')
_KIND = {"general", "district", "provincial", "municipal", "community", "memorial", "regional", "doctors", "doctor",
         "specialty", "multispecialty", "specialists", "specialist", "polyclinic", "emergency", "mother", "child",
         "children", "family", "maternity", "university", "medicare", "infirmaries", "lying", "birthing"}
_GENERIC = _FILLER | _KIND


def _tokens(k: str, place: frozenset, drop: set) -> set[str]:
    return {t for t in k.split() if t not in place and t not in drop and not t.isdigit() and len(t) > 1}


def similarity(a: str, b: str, place: frozenset = frozenset()) -> float:
    """How alike two hospital name keys are, 0 to 1.

    The town's own name is ignored, and so are filler words such as 'hospital' and 'medical center'. What
    is left must agree: 'Bataan General Hospital' and 'Bataan Doctors Hospital' share only their province and
    filler, so they score low; 'Sta. Cruz Hospital' and 'Sta. Cruz Multispecialty Hospital, Inc.' score high."""
    if not a or not b:
        return 0.0
    A, B = _tokens(a, place, _FILLER), _tokens(b, place, _FILLER)
    ratio = difflib.SequenceMatcher(None, a, b).ratio()
    if not A and not B:  # nothing but the town and filler on either side: only a near-identical name counts
        return 1.0 if a == b else ratio if ratio >= 0.9 else min(ratio, 0.6)
    if not A or not B:
        return min(ratio, 0.6)
    if A == B:
        return 1.0
    shared = A & B
    jac = len(shared) / len(A | B)
    if not shared:
        return min(ratio, 0.5)
    pa, pb = A - _KIND, B - _KIND  # proper names left after the type words
    if pa and pb and not (pa & pb):
        return min(ratio, 0.5)
    small, big = (A, B) if len(A) <= len(B) else (B, A)
    extra = big - small
    # one name is the other plus a word ('... Multispecialty ...', '... Regional ...'). A one-word name
    # ('Healthway') inside a longer one only counts when the extra words describe the type, not a branch
    # or place ('Healthway Hospital Fairview' is not the Healthway clinic in Manila).
    if (A <= B or B <= A) and (pa & pb) and max(len(t) for t in pa & pb) >= 4 and (len(small) >= 2 or extra <= _KIND):
        return max(0.85, jac)
    if (A <= B or B <= A) and not (pa or pb):
        return max(0.8, jac)  # type words only, one inside the other ('General' ~ 'General Memorial')
    return max(jac, ratio if jac >= 0.4 else min(ratio, 0.7))


def same_by_elimination(a: str, b: str, place: frozenset) -> bool:
    """Loose test for the last hospital left in a town: no conflicting proper names (type words may differ,
    'Davao Oriental Provincial Hospital-Manay' was renamed 'Manay District Hospital')."""
    pa, pb = _tokens(a, place, _GENERIC), _tokens(b, place, _GENERIC)
    return not (pa and pb) or bool(pa & pb)


def region_code(name: str) -> str:
    """'REGION V' / 'Region V (Bicol Region)' -> 'V'; the PhilHealth heading 'NATIONAL CAPITAL REGION & RIZAL'
    covers two regions -> 'NCR|IV-A'."""
    n = (name or "").upper()
    if "NATIONAL CAPITAL" in n or re.search(r"\bNCR\b", n):
        return "NCR|IV-A" if "RIZAL" in n else "NCR"
    if "CORDILLERA" in n or re.search(r"\bCAR\b", n):
        return "CAR"
    if "BANGSAMORO" in n or "BARMM" in n or "ARMM" in n:
        return "BARMM"
    if "MIMAROPA" in n:
        return "IV-B"
    if "CARAGA" in n:
        return "XIII"
    hit = re.search(r"REGION\s+([IVX]+(?:-[AB])?)\b", n)
    return hit.group(1) if hit else n


def place_words(town: dict) -> frozenset:
    return (frozenset(name_key(town["name"]).split()) | frozenset(name_key(town.get("province") or "").split())) \
        - _GENERIC - {"ncr", "first", "second", "third", "fourth", "saint", "santa", "santo", "san"}


def name_keys(name: str) -> list[str]:
    """The name, plus a bracketed acronym or initials as alternatives ('Allied Care Experts (ACE) ...')."""
    keys = [name_key(name)]
    for acro in re.findall(r"\(([A-Za-z.]{2,8})\)", name or ""):
        rest = re.sub(r"\(.*?\)", " ", name)
        rest = re.sub(r"^.*?\b(?=(hospital|medical|infirmary|clinic|center|centre)\b)", "", rest, flags=re.I)
        keys.append(name_key(f"{acro.replace('.', '')} {rest}"))
    words = name_key(name).split()
    lead = [w for w in words if w not in _GENERIC]
    if len(lead) >= 3:  # 'Visayas State University Hospital' -> 'vsu hospital'
        tail = " ".join(w for w in words if w in _GENERIC)
        keys.append(f"{''.join(w[0] for w in lead)} {tail}".strip())
    return keys


# ------------------------------------------------------------------ geometry helpers

def km_between(lat1, lon1, lat2, lon2):
    r = math.pi / 180
    a = math.sin((lat2 - lat1) * r / 2) ** 2 + math.cos(lat1 * r) * math.cos(lat2 * r) * math.sin((lon2 - lon1) * r / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(a))


def seg_km(lat, lon, a, b):
    """Distance from a point to a segment, as segDist in web/src/lib/hazards.ts."""
    k = math.cos(lat * math.pi / 180) * 111.32
    ax, ay = (a[1] - lon) * k, (a[0] - lat) * 110.57
    bx, by = (b[1] - lon) * k, (b[0] - lat) * 110.57
    dx, dy = bx - ax, by - ay
    L = dx * dx + dy * dy
    f = max(0.0, min(1.0, -(ax * dx + ay * dy) / L)) if L > 0 else 0.0
    return math.hypot(ax + f * dx, ay + f * dy)


class Grid:
    """A NOAH hazard grid, read the way gridShares reads it in the browser."""

    def __init__(self, layer: str):
        self.meta = json.loads((WEB_DATA / "hazard" / f"noah_{layer}.json").read_text())
        m = self.meta
        raw = np.frombuffer(gzip.decompress((WEB_DATA / "hazard" / f"noah_{layer}.bin.gz").read_bytes()), np.uint8)
        self.data = raw.reshape(3, m["height"], m["width"])

    def shares(self, lat: float, lon: float, radius_km: float = 1.0):
        m = self.meta
        if m.get("coverage") and not any(w <= lon <= e and s <= lat <= n for w, s, e, n in m["coverage"]):
            return None
        cx, cy = (lon - m["west"]) / m["step"], (m["north"] - lat) / m["step"]
        ry = radius_km / (m["step"] * 110.57)
        rx = radius_km / (m["step"] * 111.32 * math.cos(lat * math.pi / 180))
        tot = [0, 0, 0]
        n = 0
        for y in range(math.floor(cy - ry), math.ceil(cy + ry) + 1):
            for x in range(math.floor(cx - rx), math.ceil(cx + rx) + 1):
                if x < 0 or y < 0 or x >= m["width"] or y >= m["height"]:
                    continue
                if ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 > 1:
                    continue
                for b in range(3):
                    tot[b] += int(self.data[b, y, x])
                n += 1
        if not n:
            return None
        return {"low": tot[0] / n / 100, "med": tot[1] / n / 100, "high": tot[2] / n / 100}


def flood_level(f100, f5, surge) -> int:
    """floodLevelFrom in web/src/lib/hazards.ts."""
    l = 0
    if f100:
        l = 4 if f100["med"] >= 0.45 else 3 if f100["med"] >= 0.25 else 2 if f100["med"] >= 0.15 else \
            1 if f100["med"] >= 0.03 or f100["low"] >= 0.08 else 0
    if f5:
        l = max(l, 4 if f5["med"] >= 0.35 else 3 if f5["med"] >= 0.2 else 2 if f5["med"] >= 0.08 else 0)
    if surge:
        l = max(l, 4 if surge["med"] >= 0.4 else 3 if surge["med"] >= 0.15 else 2 if surge["low"] >= 0.05 else
                1 if surge["low"] > 0.01 else 0)
    return l


def slide_level(s) -> int | None:
    """slideLevelFrom in web/src/lib/hazards.ts."""
    if not s:
        return None
    return 4 if s["high"] >= 0.35 or s["med"] >= 0.75 else 3 if s["med"] >= 0.4 or s["high"] >= 0.15 else \
        2 if s["med"] >= 0.15 else 1 if s["low"] >= 0.03 else 0


class Towns:
    """Cities and municipalities: the id grid and the list (web/public/data/admin)."""

    def __init__(self):
        a = WEB_DATA / "admin"
        self.meta = json.loads((a / "ids.json").read_text())
        m = self.meta
        self.ids = np.frombuffer(gzip.decompress((a / "ids.bin.gz").read_bytes()), np.uint16).reshape(m["height"], m["width"])
        d = json.loads((a / "munis.json").read_text())
        self.rows = {r[0]: {"id": r[0], "name": r[1], "province": r[2] or "", "lat": r[3], "lon": r[4], "bbox": r[6]}
                     for r in d["rows"]}
        self.by_key: dict[str, list[dict]] = {}
        for t in self.rows.values():
            self.by_key.setdefault(town_key(t["name"]), []).append(t)

    def at(self, lat: float, lon: float) -> int:
        m = self.meta
        x, y = int((lon - m["west"]) / m["step"]), int((m["north"] - lat) / m["step"])
        if 0 <= x < m["width"] and 0 <= y < m["height"]:
            v = int(self.ids[y, x])
            if v:
                return v
            # coastal facility in a sea cell: take the nearest town cell within 2 cells
            best = None
            for dy in (-2, -1, 0, 1, 2):
                for dx in (-2, -1, 0, 1, 2):
                    yy, xx = y + dy, x + dx
                    if 0 <= xx < m["width"] and 0 <= yy < m["height"] and self.ids[yy, xx]:
                        d = dx * dx + dy * dy
                        if best is None or d < best[0]:
                            best = (d, int(self.ids[yy, xx]))
            return best[1] if best else 0
        return 0

    def candidates(self, municipality: str, province: str) -> list[dict]:
        """Towns a PhilHealth row may mean, the province heading narrowing ties where it can."""
        m = municipality.upper().strip()
        # The boundaries split the City of Manila into its districts (Ermita, Tondo, ...): 'ERMITA, MANILA'
        # is the district, and a bare 'MANILA' could be any of them.
        manila = [t for t in self.rows.values() if "city of manila" in t["province"].lower()]
        if re.fullmatch(r"(CITY OF )?MANILA( CITY)?", m):
            return manila
        hit = re.fullmatch(r"(.+?),\s*(CITY OF )?MANILA", m)
        if hit:
            m = hit.group(1)
            d = re.sub(r"\bSTA\b\.?", "SANTA", m)
            inside = [t for t in manila if town_key(t["name"]) in (town_key(m), town_key(d))]
            if inside:
                return inside
            # districts the boundaries merge into a neighbour (Sta. Mesa): any Manila district, matched by name
            return manila
        for pat, rep in ((r"\bSTA\b\.?", "SANTA"), (r"\bSTO\b\.?", "SANTO"), (r"\bGEN\b\.?", "GENERAL"),
                         (r"\bPRES\b\.?", "PRESIDENT"), (r"\bSN\b\.?", "SAN"), (r"\bMA\b\.", "MARIA")):
            m = re.sub(pat, rep, m)
        alt = re.findall(r"\(([^)]+)\)", m)  # 'MAGSAYSAY (DELFIN ALBANO)': the other name, in brackets
        m = m.replace("-", " ")
        key = town_key(m)
        cands = self.by_key.get(key, []) or self.by_key.get(key.replace(" ", ""), [])
        for a in alt:
            if not cands:
                cands = self.by_key.get(town_key(a.replace("-", " ")), [])
        if not cands:
            # 'CALANASAN (BAYAG)' style names, or a city written without 'City'
            cands = [t for k, ts in self.by_key.items() if k and (k == key.split(" ")[0] or key.startswith(k + " ")) for t in ts]
        if not cands:  # spelling differences: 'MATAAS-NA-KAHOY', 'VALDERAMA', 'SIBUNGA'
            close = difflib.get_close_matches(key, list(self.by_key), n=1, cutoff=0.88)
            cands = self.by_key[close[0]] if close else []
        is_city = lambda t: bool(re.search(r"\bcity\b", t["name"], re.I))
        # 'QUEZON CITY' written out is never one of the towns called Quezon
        if len(cands) > 1 and re.search(r"\bCITY\b", m):
            cands = [t for t in cands if is_city(t)] or cands
        if len(cands) > 1:  # the province heading decides ('SAN FERNANDO' under PAMPANGA is the city there)
            pk = town_key(re.sub(r"\b(PROVINCE|PROVINCE OF)\b", " ", province, flags=re.I))
            hit = [t for t in cands if pk and (pk in town_key(t["province"]) or town_key(t["province"]) in pk)]
            cands = hit or cands
        if len(cands) > 1 and re.search(r"\bCITY\b", province.upper()) and town_key(province) == town_key(m):
            cands = [t for t in cands if is_city(t)] or cands  # a city heading: 'SAN JUAN' under SAN JUAN CITY
        return cands

    def find(self, municipality: str, province: str) -> dict | None:
        c = self.candidates(municipality, province)
        return c[0] if len(c) == 1 else None


# ------------------------------------------------------------------ build

_BHS = re.compile(r"\bbarangay health\b|\bbrgy\.? health\b|\bbhs\b|\bhealth station\b", re.I)
_RHU = re.compile(r"\brural health\b|\brhu\b|\bhealth cent(er|re)\b|\bhealth office\b|\bhealth unit\b|\bsuper health\b", re.I)
_BIRTH = re.compile(r"\bbirthing\b|\blying[- ]in\b|\bmaternity\b|\bpaanakan\b", re.I)


def osm_kind(p: dict) -> str | None:
    am, hc, name = p.get("amenity"), p.get("healthcare"), p.get("name") or ""
    if am == "hospital" or hc == "hospital":
        return "hospital"
    if am in ("pharmacy", "dentist", "doctors", "veterinary") or hc in (
            "pharmacy", "dentist", "doctor", "laboratory", "psychotherapist", "optometrist", "physiotherapist",
            "alternative", "speech_therapist", "occupational_therapist", "blood_donation", "rehabilitation"):
        return None
    if hc and ";" in hc and not any(k in hc for k in ("clinic", "midwife", "centre")):
        return None
    if _BHS.search(name):
        return "bhs"
    if _RHU.search(name):
        return "health_centre"
    if hc == "birthing_centre" or hc == "midwife" or _BIRTH.search(name):
        return "birthing"
    if am == "health_post" or hc in ("health_post", "health_aide", "community_health_worker"):
        return "bhs"
    if am == "clinic" or (hc and ("clinic" in hc or hc == "centre")):
        return "clinic"
    return None


def load_osm() -> list[dict]:
    import shapely.geometry

    with zipfile.ZipFile(OSM_ZIP) as z:
        name = next(n for n in z.namelist() if n.endswith(".geojson"))
        feats = json.loads(z.read(name))["features"]
    out = []
    for f in feats:
        p, g = f["properties"], f["geometry"]
        kind = osm_kind(p)
        name = (p.get("name") or p.get("name_en") or "").strip()
        if not kind or not name or not g:
            continue
        geom = shapely.geometry.shape(g)
        pt = geom if geom.geom_type == "Point" else geom.representative_point()
        out.append({"osm": p["id"], "name": name, "kind": kind, "lat": round(pt.y, 5), "lon": round(pt.x, 5),
                    "area": geom.geom_type != "Point", "op": p.get("operator_type"),
                    "town": p.get("adm3_name"), "prov": p.get("adm2_name"), "region": p.get("adm1_name")})
    # the same place mapped twice (a point and a building outline): keep the outline
    out.sort(key=lambda f: (not f["area"]))
    kept, seen = [], {}
    for f in out:
        k = (f["kind"], name_key(f["name"]))
        dup = any(km_between(f["lat"], f["lon"], o["lat"], o["lon"]) < 0.3 for o in seen.get(k, []))
        if not dup:
            kept.append(f)
            seen.setdefault(k, []).append(f)
    return kept


def build() -> dict:
    towns = Towns()
    osm = load_osm()
    for f in osm:
        f["muni"] = towns.at(f["lat"], f["lon"])
    ph = list(csv.DictReader(PH_CSV.open())) if PH_CSV.exists() else []
    src = json.loads(SOURCE.read_text()) if SOURCE.exists() else {}

    # --- match PhilHealth hospitals to OSM facilities in the same town
    by_muni: dict[int, list[dict]] = {}
    for f in osm:  # hospitals and infirmaries are mapped as hospitals or clinics, not as birthing homes or health centres
        if f["kind"] in ("hospital", "clinic"):
            by_muni.setdefault(f["muni"], []).append(f)
    # Which region each town is in (from the OSM export's admin names), to tell apart towns of one name
    # in different regions ('NAGA CITY' in Bicol and in Cebu): PhilHealth groups its list by region.
    town_region: dict[int, str] = {}
    for f in osm:
        if f["muni"] and f.get("region"):
            town_region.setdefault(f["muni"], region_code(f["region"]))

    # Score every plausible pair first, then take the best pairs first, so a hospital is claimed by the
    # list entry that fits it best rather than by whichever entry came first.
    unplaced = 0
    pairs = []
    rows = []
    for i, r in enumerate(ph):
        keys = name_keys(r["name"])
        cands_towns = towns.candidates(r["municipality"], r["province"])
        if len(cands_towns) > 1:
            rc = region_code(r["region"])
            same = [t for t in cands_towns if town_region.get(t["id"]) in rc.split("|")]
            cands_towns = same or cands_towns
        town = cands_towns[0] if len(cands_towns) == 1 else None
        level = {"L1": 1, "L2": 2, "L3": 3}.get(r["category"], 0)
        info = {"name": r["name"].title(), "kind": "infirmary" if r["category"] == "INF" else "hospital", "level": level,
                "beds": int(r["beds"]) if r["beds"] else None, "own": r["sector"] or None, "ph": True}
        rows.append({"r": r, "info": info, "town": town, "only": town})
        for t in cands_towns:
            place = place_words(t)
            cands = by_muni.get(t["id"], [])
            if t.get("bbox"):  # facilities just across a boundary
                w, s_, e, n = t["bbox"]
                cands = cands + [f for f in osm if f["muni"] != t["id"] and f["kind"] in ("hospital", "clinic")
                                 and w - 0.02 <= f["lon"] <= e + 0.02 and s_ - 0.02 <= f["lat"] <= n + 0.02]
            for f in cands:
                sc = max(similarity(k, name_key(f["name"]), place) for k in keys) + (0.02 if f["kind"] == "hospital" else 0)
                if f["muni"] != t["id"]:  # just across the town's boundary: only a close name will do
                    sc -= 0.1
                if sc >= 0.78:
                    pairs.append((sc, i, f["osm"], t["id"]))
    by_osm = {f["osm"]: f for f in osm}
    used: set[str] = set()
    done: set[int] = set()
    matched = 0
    for sc, i, oid, tid in sorted(pairs, key=lambda x: -x[0]):
        if i in done or oid in used:
            continue
        f = by_osm[oid]
        f.update(rows[i]["info"], name=f["name"], phName=rows[i]["info"]["name"])
        used.add(oid)
        done.add(i)
        rows[i]["town"] = towns.rows[tid]
        matched += 1
    pending = []
    for i, x in enumerate(rows):
        if i in done:
            continue
        if x["town"] is None:
            x["town"] = x.get("only")
        if x["town"]:
            pending.append(x)
        else:
            unplaced += 1
    # by elimination: a town left with one unmatched PhilHealth hospital and one unmatched OSM hospital whose
    # proper names do not conflict ('Davao Oriental Provincial Hospital-Manay' ~ 'Manay District Hospital')
    left: dict[int, int] = {}
    for x in pending:
        left[x["town"]["id"]] = left.get(x["town"]["id"], 0) + 1
    placed: list[dict] = []
    approx = 0
    for x in pending:
        town = x["town"]
        osm_left = [f for f in by_muni.get(town["id"], []) if f["kind"] == "hospital" and f["osm"] not in used]
        if left[town["id"]] == 1 and len(osm_left) == 1 and \
                same_by_elimination(name_key(x["r"]["name"]), name_key(osm_left[0]["name"]), place_words(town)):
            f = osm_left[0]
            used.add(f["osm"])
            f.update(x["info"], name=f["name"], phName=x["info"]["name"])
            matched += 1
        else:
            placed.append({**x["info"], "osm": None, "lat": town["lat"], "lon": town["lon"], "muni": town["id"], "approx": True})
            approx += 1
    facilities = osm + placed
    for f in facilities:
        f.setdefault("level", None)
        f.setdefault("beds", None)
        f.setdefault("own", {"public": "G", "government": "G", "private": "P"}.get((f.get("op") or "").lower()))
        f.setdefault("approx", False)
        f.setdefault("ph", False)

    # --- hazards at each facility
    grids = {l: Grid(l) for l in ("flood100", "flood5", "surge4", "landslide", "debris")}
    volcanoes = [v for v in json.loads((WEB_DATA / "volcanoes.json").read_text()) if v.get("pdzKm")]
    faults = [[(c[1], c[0]) for c in ft["geometry"]["coordinates"]]
              for ft in json.loads((WEB_DATA / "faults.geojson").read_text())["features"]]
    t0 = time.time()
    for f in facilities:
        lat, lon = f["lat"], f["lon"]
        if f["approx"]:  # placed at its town's centre: the hazards there say nothing about the hospital
            f.update(flood=None, flood5=None, surge=None, slide=None, pdz=None, faultKm=None)
            continue
        f100, f5, sg = (grids[l].shares(lat, lon) for l in ("flood100", "flood5", "surge4"))
        f["flood"] = flood_level(f100, f5, sg) if f100 or f5 else None
        # floods even in a 5-year rain (the frequent-flooding part of floodLevelFrom)
        f["flood5"] = flood_level(None, f5, None) if f5 else None
        f["surge"] = flood_level(None, None, sg) if sg else None
        sl, db = grids["landslide"].shares(lat, lon), grids["debris"].shares(lat, lon)
        lv = slide_level(sl)
        if db and db["high"] >= 0.05:
            lv = max(lv or 0, 2)
        f["slide"] = lv
        f["pdz"] = next((v["slug"] for v in volcanoes if km_between(lat, lon, v["lat"], v["lon"]) <= v["pdzKm"]), None)
        fk = min((seg_km(lat, lon, a, b) for pts in faults for a, b in zip(pts, pts[1:])
                  if abs(a[0] - lat) < 0.5 and abs(a[1] - lon) < 0.5), default=None)
        f["faultKm"] = round(fk, 1) if fk is not None and fk < 25 else None
    print(f"health: hazards for {len(facilities)} facilities in {time.time() - t0:.0f} s")

    stats = {"osm": len(osm), "philhealth": len(ph), "matched": matched, "approx": approx, "unplaced": unplaced}
    fields = ["name", "kind", "level", "beds", "own", "lat", "lon", "muni", "approx", "flood", "flood5", "surge", "slide",
              "pdz", "faultKm", "osm", "ph"]
    rows = []
    for f in sorted(facilities, key=lambda f: (KINDS.index(f["kind"]), -(f["level"] or 0), -(f["beds"] or 0), f["name"])):
        rows.append([f["name"], KINDS.index(f["kind"]), f["level"], f["beds"], f["own"], f["lat"], f["lon"], f["muni"],
                     1 if f["approx"] else 0, f["flood"], f["flood5"], f["surge"], f["slide"], f["pdz"], f["faultKm"], f["osm"],
                     1 if f["ph"] else 0])
    OUT.mkdir(parents=True, exist_ok=True)
    doc = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "kinds": list(KINDS), "fields": fields, "rows": rows, "stats": stats,
        "sources": {
            "osm": {"name": "OpenStreetMap health facilities (HOT export on HDX)", "licence": "ODbL",
                    "lastModified": src.get("osm", {}).get("lastModified")},
            "philhealth": {"name": "PhilHealth accredited hospitals and infirmaries",
                           "updatedAsOf": src.get("philhealth", {}).get("updatedAsOf")},
        },
        "hazardNote": "NOAH shares within 1 km of each facility, on the area lookup's scale (0 low to 4 very high).",
    }
    (OUT / "facilities.json").write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False))
    kinds = {k: sum(1 for f in facilities if f["kind"] == k) for k in KINDS}
    print(f"health: {len(facilities)} facilities {kinds}; PhilHealth {stats}")
    return stats


def fetch() -> None:
    """The `pipeline update` step: refresh sources monthly, rebuild when they changed."""
    before = SOURCE.read_text() if SOURCE.exists() else ""
    download()
    if not (OUT / "facilities.json").exists() or (SOURCE.read_text() if SOURCE.exists() else "") != before:
        build()


def test() -> None:
    """`pipeline health-test`: counts, and well-known hospitals checked by eye."""
    d = json.loads((OUT / "facilities.json").read_text())
    F = d["fields"]
    rows = [dict(zip(F, r)) for r in d["rows"]]
    print("stats:", d["stats"])
    for k, name in enumerate(d["kinds"]):
        sub = [r for r in rows if r["kind"] == k]
        print(f"{name:<14} {len(sub):>6}  approx {sum(r['approx'] for r in sub):>4}  flood>=3 {sum(1 for r in sub if (r['flood'] or 0) >= 3):>5}"
              f"  5-year>=3 {sum(1 for r in sub if (r['flood5'] or 0) >= 3):>5}")
    for lv in (1, 2, 3):
        sub = [r for r in rows if r["kind"] == 0 and r["level"] == lv]
        print(f"level {lv}: {len(sub)}")
    for q in ("Philippine General Hospital", "Philippine Heart Center", "Vicente Sotto", "Southern Philippines Medical",
              "Amang Rodriguez", "Marikina Valley", "Antipolo", "Bicol Regional", "Taal"):
        for r in rows:
            if q.lower() in r["name"].lower() and r["kind"] in (0, 1):
                print(f"  {r['name'][:48]:<48} L{r['level']} beds {r['beds']} {r['own']}  {r['lat']:.4f},{r['lon']:.4f}"
                      f"  flood {r['flood']}/{r['flood5']} surge {r['surge']} slide {r['slide']} pdz {r['pdz']} fault {r['faultKm']}"
                      f"{'  APPROX' if r['approx'] else ''}")
