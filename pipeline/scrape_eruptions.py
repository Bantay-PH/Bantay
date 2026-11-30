"""Scrape the PHIVOLCS eruption-history catalog (/volcan/erupt-history).

This is the ground truth used to label eruptions when backtesting the risk index.
Free-text dates such as "2001 Jun 1-22, Jun 23-Jul 4, Jul 26-Aug 4" or
"2009 Nov 11-2010 Jan 2" are expanded into one row per eruptive episode.
"""
from __future__ import annotations

import re
from datetime import date

import pandas as pd
from bs4 import BeautifulSoup

from .config import BASE_URL, PROCESSED, RAW_ERUPTIONS, ensure_dirs
from .http import PoliteSession

URL = f"{BASE_URL}/volcan/erupt-history"
MON = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], start=1)}

# PHIVOLCS catalog names -> canonical slugs used across the project.
NAME_TO_SLUG = {
    "Babuyan_claro": "babuyan-claro", "Banahaw": "banahaw", "Biliran_(suiro)": "biliran",
    "Bud_Dajo": "bud-dajo", "Bulusan": "bulusan", "Cabalian": "cabalian", "Cagua": "cagua",
    "Camiguin_de_babuyanes": "camiguin-de-babuyanes", "Didicas": "didicas", "Hibok-hibok": "hibok-hibok",
    "Iraya": "iraya", "Iriga": "iriga", "Isarog": "isarog", "Kanlaon": "kanlaon",
    "Leonard_Range": "leonard-range", "Makaturing": "makaturing", "Matutum": "matutum", "Mayon": "mayon",
    "Musuan": "musuan", "Parker": "parker", "Pinatubo": "pinatubo", "Ragang": "ragang", "Smith": "smith",
    "Taal": "taal",
}


def slugify(name: str) -> str:
    n = name.strip().replace(" ", "_")
    if n in NAME_TO_SLUG:
        return NAME_TO_SLUG[n]
    for k, v in NAME_TO_SLUG.items():
        if k.lower() == n.lower():
            return v
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def _part(tok: str, ctx: dict) -> dict:
    """Parse '2009 Nov 11' / 'Nov 11' / '11' / '2010' / 'Nov' using ctx defaults."""
    y = m = d = None
    for t in re.findall(r"[A-Za-z]+|\d+", tok):
        tl = t.lower()[:3]
        if t.isdigit() and len(t) == 4:
            y = int(t)
        elif t.isdigit():
            d = int(t)
        elif tl in MON:
            m = MON[tl]
    if y is None:
        y = ctx.get("y")
    if m is None and (d is not None):
        m = ctx.get("m")
    return {"y": y, "m": m, "d": d}


def _to_date(p: dict, end: bool = False) -> tuple[date | None, str]:
    if p["y"] is None:
        return None, ""
    if p["m"] is None:
        return (date(p["y"], 12, 31) if end else date(p["y"], 1, 1)), "year"
    if p["d"] is None:
        if end:
            nxt = date(p["y"] + (p["m"] == 12), p["m"] % 12 + 1, 1)
            return date.fromordinal(nxt.toordinal() - 1), "month"
        return date(p["y"], p["m"], 1), "month"
    try:
        return date(p["y"], p["m"], p["d"]), "day"
    except ValueError:
        return date(p["y"], p["m"], 1), "month"


def parse_eruption_dates(text: str) -> list[dict]:
    """Return episodes [{start, end, precision, ongoing}] from catalog date text."""
    t = text.replace("–", "-").replace("—", "-")
    t = re.sub(r"\b\d{1,2}:\d{2}\s*(?:[AP]\.?M\.?)?", "", t, flags=re.I)  # times of day
    if re.search(r"\bBP\b|before present", t, re.I):
        return []
    ongoing = bool(re.search(r"ongoing|present", t, re.I))
    t = re.sub(r"\((?:ongoing|present)[^)]*\)|ongoing|present", "", t, flags=re.I)
    t = re.sub(r"\b(?:to|until)\b", "-", t, flags=re.I)
    t = re.sub(r"\([^)]*\)", "", t)
    t = re.sub(r"(?i)\b(?:and|&)\b", ",", t)
    ctx: dict = {}
    eps = []
    for seg in re.split(r"[,;/]", t):
        seg = seg.strip(" .")
        if not re.search(r"\d", seg):
            continue
        bits = [b.strip() for b in re.split(r"\s*-\s*", seg) if b.strip()]
        start = _part(bits[0], ctx)
        if start["y"] is None:
            continue
        ctx = {"y": start["y"], "m": start["m"]}
        end = _part(bits[-1], ctx) if len(bits) > 1 else dict(start)
        if end["m"] is None and end["d"] is None and end["y"] == start["y"] and len(bits) > 1:
            end["m"] = start["m"]
        if end["m"] is not None:
            ctx = {"y": end["y"], "m": end["m"]}
        s_date, s_prec = _to_date(start)
        e_date, _ = _to_date(end, end=True)
        if s_date is None:
            continue
        if e_date is None or e_date < s_date:
            e_date = s_date
        eps.append({"start": s_date.isoformat(), "end": e_date.isoformat(), "precision": s_prec})
    if eps and ongoing:
        eps[-1]["ongoing"] = True
        eps[-1]["end"] = None
    return eps


CLASS_LIST = re.compile(r"([A-Za-z][A-Za-z/ \-]*?)\s*\(([^()]*)\)")


def scrape(rate: float = 1.0) -> pd.DataFrame:
    ensure_dirs()
    http = PoliteSession(rate_per_sec=rate)
    rows = []
    page = 1
    header = None
    while True:
        resp = http.get(URL, params={"page": page, "per-page": 20})
        resp.raise_for_status()
        (RAW_ERUPTIONS / f"page_{page:02d}.html").write_text(resp.text, encoding="utf-8")
        soup = BeautifulSoup(resp.text, "lxml")
        table = soup.select_one("#arrangement-gridview table")
        if table is None:
            break
        if header is None:
            header = [th.get_text(" ", strip=True) for th in table.select("thead th")]
        body = table.select("tbody tr")
        got = 0
        for tr in body:
            tds = [re.sub(r"\s+", " ", td.get_text(" ", strip=True)) for td in tr.find_all("td")]
            if len(tds) < 4:
                continue
            rows.append(dict(zip(header, tds)))
            got += 1
        total = soup.select_one(".summary b:last-of-type")
        total_n = int(total.get_text()) if total and total.get_text().isdigit() else None
        if got == 0 or (total_n and len(rows) >= total_n):
            break
        page += 1
    df = pd.DataFrame(rows)
    df.columns = [re.sub(r"[^a-z0-9]+", "_", c.lower()).strip("_") for c in df.columns]
    df.to_csv(PROCESSED / "eruptions_phivolcs_raw.csv", index=False)

    eps = []
    for _, r in df.iterrows():
        name = r.get("name", "")
        date_text = r.get("date_of_eruption", "")
        etype = str(r.get("eruption_type", "") or "")
        # Multi-year sequences list each event by class inside eruption_type, e.g.
        # "Phreatic (2024 Apr 12,13; ...); Phreatomagmatic (2024 Oct 2; ...)".
        classed = [(c.strip(" ;,*"), dl) for c, dl in CLASS_LIST.findall(etype) if re.search(r"\d{4}", dl)]
        if classed:
            episodes = [dict(ep, event_class=c) for c, dl in classed for ep in parse_eruption_dates(dl)]
            # Keep the overall sequence's ongoing flag on its latest episode.
            if re.search(r"ongoing", date_text, re.I) and episodes:
                max(episodes, key=lambda e: e["start"])["ongoing"] = True
        else:
            episodes = [dict(ep, event_class=etype.lstrip("*").strip()) for ep in parse_eruption_dates(date_text)]
        if not episodes:
            episodes = [{"start": None, "end": None, "precision": "", "event_class": etype.lstrip("*").strip()}]
        bp = re.search(r"(\d[\d,]*)\s*(?:\+-|±|\+/-)?\s*\d*\s*years?\s*(?:BP|Before Present)", date_text, re.I)
        for i, ep in enumerate(sorted(episodes, key=lambda e: e["start"] or "")):
            approx_year = int(ep["start"][:4]) if ep["start"] else (1950 - int(bp.group(1).replace(",", "")) if bp else None)
            eps.append({
                "volcano": name.replace("_", " "),
                "slug": slugify(name),
                "eruption_no": r.get("eruption_no", ""),
                "episode": i + 1,
                "start": ep["start"],
                "end": ep.get("end"),
                "ongoing": bool(ep.get("ongoing", False)),
                "precision": ep["precision"],
                "date_text": date_text,
                "site": r.get("eruption_site", ""),
                "approx_year": approx_year,
                "event_class": ep["event_class"],
                "eruption_type": etype.lstrip("*").strip()[:200],
                "activity_type": r.get("type_of_activity", ""),
                "description": r.get("significant_description_of_activity", ""),
                "remarks": r.get("remarks", ""),
                "reference": r.get("reference", ""),
                "under_review": etype.startswith("*"),
            })
    out = pd.DataFrame(eps)
    out.to_csv(PROCESSED / "eruptions_phivolcs.csv", index=False)
    print(f"eruption catalog: {len(df)} eruptions -> {len(out)} episodes, {out['slug'].nunique()} volcanoes")
    return out
