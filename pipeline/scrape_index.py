"""Crawl the WOVOdat archive listing and build an index of every issuance.

The archive at /bulletin/list-of-bulletin is a paginated table (30 rows/page):
    Volcano | Type | Date | Filipino link | English link
Modern issuances link to /bulletin/activity-<obs>?bid=N (Filipino) and the same
with &lang=en; legacy issuances (2000 to ~2021) link to /bulletin/old-bulletin?bid=N.
"""
from __future__ import annotations

import csv
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta
from urllib.parse import urljoin

from bs4 import BeautifulSoup
from tqdm import tqdm

from .config import ISSUANCES_CSV, LIST_URL, BASE_URL, ensure_dirs
from .http import PoliteSession

FIELDS = ["volcano", "type", "date", "fil_url", "en_url", "endpoint", "bid", "list_page"]


def _list_url(page: int) -> str:
    return f"{LIST_URL}?vdId=&type=&strsearch=&sdate=&edate=&page={page}"


def parse_list_page(html: str, page: int) -> tuple[list[dict], int | None]:
    soup = BeautifulSoup(html, "lxml")
    rows: list[dict] = []
    table = soup.select_one("div.table-responsive table")
    if table is not None:
        for tr in table.select("tbody tr"):
            tds = tr.find_all("td")
            if len(tds) < 5:
                continue
            fil = tds[3].find("a")
            en = tds[4].find("a")
            fil_url = urljoin(BASE_URL, fil["href"]) if fil and fil.has_attr("href") else ""
            en_url = urljoin(BASE_URL, en["href"]) if en and en.has_attr("href") else ""
            any_url = fil_url or en_url
            m = re.search(r"/bulletin/([\w-]+)\?bid=(\d+)", any_url)
            rows.append(
                {
                    "volcano": tds[0].get_text(strip=True),
                    "type": tds[1].get_text(strip=True),
                    "date": tds[2].get_text(strip=True),
                    "fil_url": fil_url,
                    "en_url": en_url,
                    "endpoint": m.group(1) if m else "",
                    "bid": m.group(2) if m else "",
                    "list_page": page,
                }
            )
    last = None
    pages = [int(x) for x in re.findall(r"[?&]page=(\d+)", html)]
    if pages:
        last = max(pages)
    return rows, last


def load_index() -> list[dict]:
    if not ISSUANCES_CSV.exists():
        return []
    with ISSUANCES_CSV.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _key(r: dict) -> tuple:
    return (r["volcano"], r["type"], r["date"], r["fil_url"], r["en_url"])


def write_index(rows: list[dict]) -> None:
    rows = sorted(rows, key=lambda r: (r["date"], r["volcano"], r["type"], r["bid"]), reverse=True)
    tmp = ISSUANCES_CSV.with_suffix(".tmp")
    with tmp.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, "") for k in FIELDS})
    tmp.replace(ISSUANCES_CSV)


def _month_windows(start: date, end: date) -> list[tuple[str, str]]:
    out = []
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        first = date(y, m, 1)
        nxt = date(y + (m == 12), m % 12 + 1, 1)
        out.append((first.isoformat(), (nxt - timedelta(days=1)).isoformat()))
        y, m = nxt.year, nxt.month
    return out


def _window_rows(http: PoliteSession, sdate: str, edate: str) -> list[dict]:
    """All rows for one date window. Unfiltered deep pagination is very slow on the
    server (~20 s/page), but date-filtered queries return in well under a second."""
    params = dict(vdId="", type="", strsearch="", sdate=sdate, edate=edate)
    resp = http.get(LIST_URL, params={**params, "page": 1})
    resp.raise_for_status()
    rows, last = parse_list_page(resp.text, 1)
    page = 1
    while len(rows) >= 30 * page and page < max(last or 1, 1) + 1:
        page += 1
        r = http.get(LIST_URL, params={**params, "page": page})
        r.raise_for_status()
        page_rows, _ = parse_list_page(r.text, page)
        if not page_rows:
            break
        rows += page_rows
    for r in rows:
        r["list_page"] = f"{sdate[:7]}:{r['list_page']}"
    return rows


def crawl(incremental: bool = False, workers: int = 3, rate: float = 3.0,
          since: str = "1999-01-01") -> list[dict]:
    """Crawl the archive month by month. In incremental mode only re-read the
    months from (latest indexed date - 35 days) to today."""
    ensure_dirs()
    http = PoliteSession(rate_per_sec=rate)
    existing = {_key(r): r for r in load_index()}
    start = date.fromisoformat(since)
    if incremental and existing:
        latest = max(r["date"] for r in existing.values())
        start = date.fromisoformat(latest) - timedelta(days=35)
    windows = _month_windows(start, date.today() + timedelta(days=1))
    found: dict = {}
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(_window_rows, http, a, b): (a, b) for a, b in windows}
        for f in tqdm(as_completed(futs), total=len(futs), desc="archive months", mininterval=5):
            for r in f.result():
                found[_key(r)] = r

    merged = dict(existing)
    added = sum(1 for k in found if k not in merged)
    merged.update(found)
    write_index(list(merged.values()))
    print(f"index: {len(merged)} issuances ({added} new) -> {ISSUANCES_CSV}")
    return list(merged.values())
