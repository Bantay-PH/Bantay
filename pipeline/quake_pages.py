"""Earthquakes that get their own page on the site: /earthquake/<slug>.

Written to web/public/data/quakes/events.json and committed, so an address never changes after
search engines have indexed it. The file is its own register: each run reads the last one and keeps
the address of every earthquake it can still find in the catalogue, even when PHIVOLCS has revised
the time by a minute or two, moved the epicentre or changed the magnitude since.

Which earthquakes:
  - PHIVOLCS-located, magnitude 5.0 or more, since 2018 (the catalogue's start). One that already
    has a page keeps it while the catalogue still lists it at 4.5 or more, so a small downward
    revision does not take a published page away.
  - Before 2018: USGS ComCat, magnitude 6.5 or more, within 200 km of a Philippine town.

An address is the Philippine date and time and the province of the nearest town
("2026-12-13-0033-sulu"); older ones from USGS carry only the date ("1990-07-16-nueva-ecija").
The magnitude is left out on purpose: it is the figure most often revised.
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd

from .config import PROCESSED, WEB_DATA
from .towns import _province, _slug

OUT = WEB_DATA / "quakes" / "events.json"
MIN_NEW = 5.0        # a PHIVOLCS earthquake gets a page from this magnitude
MIN_KEEP = 4.5       # and keeps it down to this one
MIN_HISTORIC = 6.5   # USGS earthquakes before the PHIVOLCS catalogue starts
HISTORIC_KM = 200.0
CATALOGUE_START = pd.Timestamp("2018-01-01", tz="UTC")
SAME_MINUTES = 3     # a revised entry: this close in time
SAME_DEG = 1.0       # and this close in place


def _km(lat0, lon0, lat, lon):
    la0, la, dlo = np.radians(lat0), np.radians(lat), np.radians(lon - lon0)
    a = np.sin((la - la0) / 2) ** 2 + np.cos(la0) * np.cos(la) * np.sin(dlo / 2) ** 2
    return 2 * 6371 * np.arcsin(np.sqrt(a))


def _towns():
    rows = [r for r in json.loads((WEB_DATA / "admin" / "munis.json").read_text())["rows"] if r[3] is not None]
    return np.array([r[3] for r in rows]), np.array([r[4] for r in rows]), [r[2] for r in rows]


def _candidates() -> list[dict]:
    lat, lon, prov = _towns()

    def near(la, lo):
        d = _km(la, lo, lat, lon)
        i = int(np.argmin(d))
        return _province(prov[i]) or "philippines", float(d[i])

    out = []
    q = pd.read_csv(PROCESSED / "phivolcs_quakes.csv")
    q = q[q["mag"] >= MIN_KEEP]
    for r in q.itertuples():
        area, _ = near(r.lat, r.lon)
        out.append({"time": r.time_utc, "pht": r.time_pht, "lat": round(float(r.lat), 3), "lon": round(float(r.lon), 3),
                    "depth": None if pd.isna(r.depth_km) else round(float(r.depth_km)), "mag": round(float(r.mag), 1),
                    "place": r.location if isinstance(r.location, str) else "", "source": "PHIVOLCS", "area": area})

    frames = [pd.read_csv(PROCESSED / "usgs_quakes.csv")]
    if (PROCESSED / "usgs_quakes_1900_1999.csv").exists():
        frames.append(pd.read_csv(PROCESSED / "usgs_quakes_1900_1999.csv"))
    u = pd.concat(frames).drop_duplicates("id")
    u["t"] = pd.to_datetime(u["time"], utc=True, format="ISO8601")
    u = u[(u["mag"] >= MIN_HISTORIC) & (u["t"] < CATALOGUE_START)]
    for r in u.itertuples():
        area, km = near(r.latitude, r.longitude)
        if km > HISTORIC_KM:
            continue
        pht = (r.t + pd.Timedelta(hours=8)).strftime("%Y-%m-%d %H:%M")
        out.append({"time": r.t.strftime("%Y-%m-%dT%H:%M:%SZ"), "pht": pht, "lat": round(float(r.latitude), 3),
                    "lon": round(float(r.longitude), 3), "depth": None if pd.isna(r.depth) else round(float(r.depth)),
                    "mag": round(float(r.mag), 1), "place": r.place if isinstance(r.place, str) else "", "source": "USGS",
                    "area": area})
    return out


def _new_slug(e: dict, taken: set[str]) -> str:
    day, clock = e["pht"].split(" ")
    base = f"{day}-{clock.replace(':', '')}-{e['area']}" if e["source"] == "PHIVOLCS" else f"{day}-{e['area']}"
    base = _slug(base)
    s, n = base, 1
    while s in taken:
        n += 1
        s = f"{base}-{n}"
    return s


def build() -> list[dict]:
    old = json.loads(OUT.read_text())["events"] if OUT.exists() else []
    cands = _candidates()
    by_key = {(o["source"], o["time"]): o for o in old}
    used: set[str] = set()
    # 1. the same entry as before
    for c in cands:
        o = by_key.get((c["source"], c["time"]))
        if o and o["slug"] not in used:
            c["slug"] = o["slug"]
            used.add(o["slug"])
    # 2. an entry that was revised: the nearest unclaimed old one close in time and place
    left = [o for o in old if o["slug"] not in used]
    if left:
        lt = np.array([pd.Timestamp(o["time"]).timestamp() for o in left])
        for c in cands:
            if "slug" in c:
                continue
            dt = np.abs(lt - pd.Timestamp(c["time"]).timestamp()) / 60
            ok = [i for i in np.nonzero(dt <= SAME_MINUTES)[0]
                  if left[i]["source"] == c["source"] and left[i]["slug"] not in used
                  and abs(left[i]["lat"] - c["lat"]) <= SAME_DEG and abs(left[i]["lon"] - c["lon"]) <= SAME_DEG]
            if ok:
                i = min(ok, key=lambda j: dt[j])
                c["slug"] = left[i]["slug"]
                used.add(c["slug"])
    # 3. new pages, oldest first so the earlier of two shocks in one minute keeps the plain address
    taken = set(used) | {o["slug"] for o in old}  # an address that was ever used is never given to another earthquake
    fresh = 0
    for c in sorted(cands, key=lambda c: c["time"]):
        if "slug" in c:
            continue
        if c["source"] == "PHIVOLCS" and c["mag"] < MIN_NEW:
            continue
        c["slug"] = _new_slug(c, taken)
        taken.add(c["slug"])
        fresh += 1
    events = sorted((c for c in cands if "slug" in c), key=lambda c: c["time"])
    fields = ["slug", "time", "pht", "lat", "lon", "depth", "mag", "place", "source"]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "note": "earthquakes with their own page (/earthquake/<slug>); committed so addresses never change. See pipeline/quake_pages.py",
        "minMag": MIN_NEW, "historicMinMag": MIN_HISTORIC,
        "events": [{k: e[k] for k in fields} for e in events],
    }, ensure_ascii=False, separators=(",", ":")))
    gone = len({o["slug"] for o in old} - {e["slug"] for e in events})
    print(f"earthquake pages: {len(events)} ({fresh} new, {gone} no longer in the catalogue) -> {OUT}")
    return events
