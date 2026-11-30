"""PHIVOLCS earthquake catalog from earthquake.phivolcs.dost.gov.ph.

The front page lists the current month; monthly archive pages exist from 2018:
  /EQLatest-Monthly/<YYYY>/<YYYY>_<Month>.html
Each is a table: Date-Time (PHT) | Lat | Lon | Depth (km) | Mag | Location.
Raw pages are cached gzipped in data/raw/phivolcs_eq/; closed months are
downloaded once, the current and previous month are refreshed on every run.
"""
from __future__ import annotations

import calendar
import gzip
import re
from datetime import date, datetime, timedelta

import pandas as pd
from bs4 import BeautifulSoup

from .config import PROCESSED, RAW
from .http import PoliteSession

BASE = "https://earthquake.phivolcs.dost.gov.ph"
RAW_EQ = RAW / "phivolcs_eq"
FIRST = date(2018, 1, 1)
PHT = timedelta(hours=8)


def _month_url(y: int, m: int) -> str:
    return f"{BASE}/EQLatest-Monthly/{y}/{y}_{calendar.month_name[m]}.html"


def _links_from_front(html: str) -> dict[tuple[int, int], str]:
    out = {}
    for href in re.findall(r'href="([^"]*EQLatest-Monthly/(\d{4})/\d{4}_([A-Za-z]+)\.html)"', html):
        url, y, mon = href
        mon_i = next((i for i in range(1, 13) if calendar.month_name[i].lower().startswith(mon.lower()[:3])), None)
        if mon_i:
            out[(int(y), mon_i)] = url if url.startswith("http") else f"{BASE}/{url.lstrip('/')}"
    return out


def parse_page(html: str) -> pd.DataFrame:
    soup = BeautifulSoup(html, "lxml")
    rows = []
    for table in soup.find_all("table"):
        trs = table.find_all("tr")
        if not trs:
            continue
        head = " ".join(td.get_text(" ", strip=True) for td in trs[0].find_all(["td", "th"])).lower()
        if "latitude" not in head or "mag" not in head:
            continue
        for tr in trs[1:]:
            tds = [td.get_text(" ", strip=True) for td in tr.find_all(["td", "th"])]
            if len(tds) < 6:
                continue
            try:
                t = datetime.strptime(re.sub(r"\s+", " ", tds[0]).strip(), "%d %B %Y - %I:%M %p")
                rows.append({
                    "time_pht": t.strftime("%Y-%m-%d %H:%M"),
                    "time_utc": (t - PHT).strftime("%Y-%m-%dT%H:%M:00Z"),
                    "lat": float(tds[1]), "lon": float(tds[2]),
                    "depth_km": float(tds[3]), "mag": float(tds[4]),
                    "location": re.sub(r"\s+", " ", tds[5]).strip(),
                })
            except (ValueError, IndexError):
                continue
    return pd.DataFrame(rows)


def scrape(rate: float = 1.0, full: bool = False) -> pd.DataFrame:
    RAW_EQ.mkdir(parents=True, exist_ok=True)
    http = PoliteSession(rate_per_sec=rate, timeout=120)
    front = http.get(f"{BASE}/")
    front.raise_for_status()
    today = date.today()
    (RAW_EQ / f"current_{today:%Y_%m}.html.gz").write_bytes(gzip.compress(front.content))
    links = _links_from_front(front.text)

    months = []
    y, m = FIRST.year, FIRST.month
    while (y, m) < (today.year, today.month):
        months.append((y, m))
        y, m = (y + (m == 12), m % 12 + 1)
    prev = months[-1] if months else None
    missing = []
    for (y, m) in months:
        path = RAW_EQ / f"{y}_{m:02d}.html.gz"
        if path.exists() and not full and (y, m) != prev:
            continue
        url = links.get((y, m), _month_url(y, m))
        r = http.get(url)
        if r.status_code != 200 or "latitude" not in r.text.lower():
            missing.append(f"{y}-{m:02d}")
            continue
        path.write_bytes(gzip.compress(r.content))

    frames = []
    for path in sorted(RAW_EQ.glob("*.html.gz")):
        df = parse_page(gzip.decompress(path.read_bytes()).decode("utf-8", errors="replace"))
        df["source_page"] = path.name
        frames.append(df)
    cat = pd.concat(frames, ignore_index=True)
    cat = cat.drop_duplicates(["time_pht", "lat", "lon", "mag"]).sort_values("time_utc").reset_index(drop=True)
    cat.to_csv(PROCESSED / "phivolcs_quakes.csv", index=False)
    print(f"PHIVOLCS catalog: {len(cat):,} events {cat['time_pht'].min()} .. {cat['time_pht'].max()}"
          + (f"; missing months: {', '.join(missing)}" if missing else ""))
    return cat
