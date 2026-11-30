"""Parse raw bulletin HTML into analysis-ready tables.

Outputs (data/processed/):
  issuances.csv        one row per issuance x language: header fields + body text
  parameters_long.csv  every PARAMETERS-table row, verbatim (lossless)
  daily.csv            one row per volcano-day of 24-hr bulletins, normalised numeric
                       features (English preferred, Filipino fallback)
"""
from __future__ import annotations

import gzip
import json
import re
from concurrent.futures import ProcessPoolExecutor

import pandas as pd
from bs4 import BeautifulSoup
from tqdm import tqdm

from .config import PROCESSED, RAW_BULLETINS, ensure_dirs
from .normalize import normalize_parameters
from .scrape_bulletins import load_log, raw_path
from .scrape_index import load_index

WS = re.compile(r"\s+")


def _txt(el) -> str:
    return WS.sub(" ", el.get_text(" ", strip=True)).strip() if el is not None else ""


def parse_html(html: str) -> dict:
    soup = BeautifulSoup(html, "lxml")
    out: dict = {
        "title": _txt(soup.select_one("p.p-title")),
        "subtitle": _txt(soup.select_one("p.p-sub-title")),
        "period": _txt(soup.select_one("p.p-sub-date")),
        "date_text": "",
        "status_text": "",
        "alert_level": None,
        "n_volcanic_eq_total": None,
        "n_located": None,
        "map_image": "",
        "body_text": "",
        "parameters": [],
    }
    web = soup.select_one("div.row-one-web") or soup
    d = web.select_one("p.txt-date")
    if d is not None:
        out["date_text"] = re.sub(r"^(Date|Petsa)\s*:\s*", "", _txt(d))
    s = web.select_one("p.txt-status")
    if s is not None:
        out["status_text"] = _txt(s).strip("()").strip()
    c = web.select_one("div.circle") or web.select_one("span.antas-no")
    if c is not None:
        m = re.search(r"\d", _txt(c))
        out["alert_level"] = int(m.group()) if m else None

    # PARAMETERS table: label cell (bold name + optional sub-label) | value cell.
    table = soup.select_one("div.row-two div.col-one table")
    if table is not None:
        for tr in table.find_all("tr", recursive=False) or table.select("tr"):
            tds = tr.find_all("td", recursive=False)
            if len(tds) < 2:
                continue
            label_el = tds[0].find("b")
            label = _txt(label_el) if label_el else _txt(tds[0])
            sub = _txt(tds[0].select_one("p.subacity"))
            # Strip Filipino explanatory notes in parentheses, keep the measurement.
            value = _txt(tds[1])
            out["parameters"].append({"label": label, "sublabel": sub, "value": value})

    text = _txt(soup.select_one("div.content")) if soup.select_one("div.content") else ""
    m = re.search(r"(?:Total no\. of volcanic earthquake|Bilang ng volcanic earthquake)\s*:\s*(\d+)", text)
    if m:
        out["n_volcanic_eq_total"] = int(m.group(1))
    m = re.search(r"(?:enough record for location|sapat na record para ma-locate)\s*:\s*(\d+)", text)
    if m:
        out["n_located"] = int(m.group(1))
    img = soup.select_one("div.static-map img")
    if img is not None and img.has_attr("src"):
        out["map_image"] = img["src"].replace("../", "/")

    adv = soup.select_one("div.content.advisory")
    if adv is not None:
        paras = [_txt(p) for p in adv.find_all(["p", "li", "h1", "h2", "h3", "h4", "td"])]
        paras = [p for p in paras if p and p != "\xa0"]
        out["body_text"] = "\n".join(dict.fromkeys(paras)) or _txt(adv)
    elif not out["parameters"]:
        # Unknown layout: keep the main content text so nothing is lost.
        out["body_text"] = text
    return out


def _parse_one(args: tuple) -> dict | None:
    row, url, lang = args
    path = raw_path(url, lang)
    if not path.exists():
        return None
    with gzip.open(path, "rt", encoding="utf-8") as g:
        html = g.read()
    if "English version available starting" in html:
        return None
    parsed = parse_html(html)
    parsed.update(
        {
            "volcano": row["volcano"],
            "type": row["type"],
            "date": row["date"],
            "lang": lang,
            "endpoint": row["endpoint"],
            "bid": int(row["bid"]) if row["bid"] else None,
            "url": url,
        }
    )
    return parsed


def parse_all(workers: int = 6, full: bool = False) -> None:
    """Parse downloaded documents. Incremental by default: documents already in
    issuances.csv are kept as-is and only new raw files are parsed, so this works
    on a machine (e.g. CI) that holds only the latest downloads."""
    ensure_dirs()
    log = load_log()
    path = PROCESSED / "issuances.csv"
    old = pd.read_csv(path) if (path.exists() and not full) else pd.DataFrame()
    done = set(old["url"]) if len(old) else set()
    jobs = []
    for r in load_index():
        for col, lang in (("en_url", "en"), ("fil_url", "fil")):
            url = r[col]
            rec = log.get(url)
            if url and rec and rec["status"] == "ok" and url not in done and raw_path(url, lang).exists():
                jobs.append((r, url, lang))
    print(f"parsing {len(jobs)} new documents ({len(done)} already parsed)")
    results = []
    if jobs:
        with ProcessPoolExecutor(max_workers=workers) as ex:
            results = [x for x in tqdm(ex.map(_parse_one, jobs, chunksize=64), total=len(jobs), mininterval=5) if x]

    iss_rows = []
    for p in results:
        params = p.pop("parameters")
        p["n_parameters"] = len(params)
        p["parameters_json"] = json.dumps(params, ensure_ascii=False)
        iss_rows.append(p)

    iss = pd.concat([old, pd.DataFrame(iss_rows)], ignore_index=True) if iss_rows else old
    iss = iss.drop_duplicates("url", keep="last")
    iss = iss.sort_values(["date", "volcano", "type", "lang"], ascending=[False, True, True, True])
    iss.to_csv(path, index=False)
    param_rows = []
    for _, p in iss.iterrows():
        for q in json.loads(p["parameters_json"]) if isinstance(p["parameters_json"], str) else []:
            param_rows.append({"volcano": p["volcano"], "date": p["date"], "type": p["type"], "lang": p["lang"],
                               "bid": p["bid"], "endpoint": p["endpoint"], **q})
    params_df = pd.DataFrame(param_rows)
    params_df.to_csv(PROCESSED / "parameters_long.csv", index=False)
    print(f"issuances.csv: {len(iss)} rows; parameters_long.csv: {len(params_df)} rows")

    daily = build_daily(iss)
    daily.to_csv(PROCESSED / "daily.csv", index=False)
    print(f"daily.csv: {len(daily)} volcano-days, {daily['volcano'].nunique()} volcanoes, "
          f"{daily['date'].min()} .. {daily['date'].max()}")


def build_daily(iss: pd.DataFrame) -> pd.DataFrame:
    """One row per volcano-day from 24-hour bulletins (type == 'bulletin')."""
    b = iss[(iss["type"].str.lower() == "bulletin") & (iss["n_parameters"] > 0)].copy()
    # Prefer English; fall back to Filipino where no English version exists.
    b["lang_rank"] = (b["lang"] != "en").astype(int)
    b = b.sort_values(["volcano", "date", "lang_rank", "bid"], ascending=[True, True, True, False])
    b = b.drop_duplicates(["volcano", "date"], keep="first")
    rows = []
    for _, r in b.iterrows():
        params = json.loads(r["parameters_json"])
        feats = normalize_parameters(params, r["date"])
        rows.append(
            {
                "volcano": r["volcano"],
                "date": r["date"],
                "lang": r["lang"],
                "bid": r["bid"],
                "alert_level": r["alert_level"],
                "status_text": r["status_text"],
                "n_located": r["n_located"],
                **feats,
            }
        )
    return pd.DataFrame(rows)
