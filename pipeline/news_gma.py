"""Hazard headlines from GMA News Online RSS feeds.

GMA's feed terms allow "excerpts and links ... provided that full and clear
credit is given to GMA Network and GMA News Online with appropriate and specific
direction to the original". We keep only headline, date, link and the short RSS
description, credit GMA, and link back. Story pages and archives are not
crawled (disallowed by robots.txt). Headlines accumulate in
data/processed/news_hazard.csv because each feed only holds recent items.
"""
from __future__ import annotations

import re
from email.utils import parsedate_to_datetime
from xml.etree import ElementTree as ET

import pandas as pd

from .config import PROCESSED
from .http import PoliteSession

FEEDS = {
    "news": "https://data.gmanetwork.com/gno/rss/news/feed.xml",
    "nation": "https://data.gmanetwork.com/gno/rss/news/nation/feed.xml",
    "regions": "https://data.gmanetwork.com/gno/rss/news/regions/feed.xml",
    "metro": "https://data.gmanetwork.com/gno/rss/news/metro/feed.xml",
    "scitech-weather": "https://data.gmanetwork.com/gno/rss/scitech/weather/feed.xml",
}
HAZARDS = {
    "flood": r"\bflood|baha\b|inundat|overflow",
    "landslide": r"landslide|mudslide|mudflow|rockslide|soil erosion|guho",
    "typhoon": r"typhoon|tropical (?:storm|depression|cyclone)|bagyo|signal no\.|wind signal|pagasa",
    "earthquake": r"earthquake|quake|tremor|magnitude|lindol|tsunami",
    "volcano": r"volcano|eruption|phreatic|lahar|ashfall|bulkan|alert level",
}


def fetch() -> pd.DataFrame:
    http = PoliteSession(rate_per_sec=0.5, timeout=60)
    rows = []
    for feed, url in FEEDS.items():
        try:
            r = http.get(url)
            if r.status_code != 200:
                continue
            root = ET.fromstring(r.content)
        except Exception as e:
            print(f"GMA feed {feed} failed: {e}")
            continue
        for it in root.iter("item"):
            title = (it.findtext("title") or "").strip()
            desc = re.sub(r"<[^>]+>", " ", it.findtext("description") or "").strip()
            link = (it.findtext("link") or "").strip()
            try:
                when = parsedate_to_datetime(it.findtext("pubDate") or "").isoformat()
            except (TypeError, ValueError):
                when = None
            text = f"{title} {desc}".lower()
            tags = [h for h, pat in HAZARDS.items() if re.search(pat, text)]
            if not tags or not link:
                continue
            rows.append({"time": when, "title": title, "summary": re.sub(r"\s+", " ", desc)[:280], "link": link,
                         "hazards": ",".join(tags), "feed": feed})
    new = pd.DataFrame(rows)
    path = PROCESSED / "news_hazard.csv"
    old = pd.read_csv(path) if path.exists() else pd.DataFrame(columns=new.columns)
    allx = pd.concat([old, new], ignore_index=True).drop_duplicates("link", keep="last").sort_values("time")
    allx.to_csv(path, index=False)
    print(f"GMA News: {len(new)} hazard headlines in current feeds; archive now {len(allx)}")
    return allx
