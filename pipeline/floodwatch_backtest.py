"""Does heavy modelled rain line up with recorded floods?

The flood watch reads forecast rain against fixed thresholds. Before trusting those, check
them on history: for each of the Dartmouth Flood Observatory floods (1985-2021), take the
rain that reanalysis (ERA5, via Open-Meteo's archive) puts at the flood's location during
the flood, and compare it with the same place and the same calendar days in four other
years. If the thresholds mean anything, flood periods should cross them far more often.

Reanalysis is the fair stand-in for a forecast here: like the forecast models it averages
rain over a grid cell of tens of kilometres, so both understate local downpours in the
same way.

Writes data/processed/floodwatch_backtest.json. Results are cached per event in
data/raw/floodwatch/backtest_cache.json, so an interrupted run resumes.
"""
from __future__ import annotations

import json
from datetime import date, timedelta

from .config import PROCESSED, RAW, WEB_DATA
from .http import PoliteSession

ARCHIVE = "https://archive-api.open-meteo.com/v1/archive"
THRESHOLDS = [20, 30, 50, 100]          # mm in the wettest day
CONTROL_YEARS = (-2, -1, 1, 2)
MAX_DAYS = 14                           # longer floods are judged on their first two weeks
CACHE = RAW / "floodwatch" / "backtest_cache.json"
OUT = PROCESSED / "floodwatch_backtest.json"


def _centroid(ring: list[list[float]]) -> tuple[float, float]:
    return sum(p[1] for p in ring) / len(ring), sum(p[0] for p in ring) / len(ring)


def _area(ring: list[list[float]]) -> float:
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))) / 2


def _points(ev: dict) -> list[tuple[float, float]]:
    """Up to three sample points: the centres of the event's largest affected regions."""
    rings = sorted(ev["rings"], key=_area, reverse=True)[:3]
    return [(round(lat, 2), round(lon, 2)) for lat, lon in map(_centroid, rings)]


def _wettest(http: PoliteSession, pts: list[tuple[float, float]], start: date, end: date) -> tuple[float, float] | None:
    """(wettest single day, wettest 3 consecutive days) in mm, over the points and the window."""
    r = http.get(ARCHIVE, params={
        "latitude": ",".join(str(p[0]) for p in pts), "longitude": ",".join(str(p[1]) for p in pts),
        "start_date": start.isoformat(), "end_date": end.isoformat(), "daily": "precipitation_sum", "timezone": "Asia/Manila"})
    r.raise_for_status()
    body = r.json()
    body = body if isinstance(body, list) else [body]
    day = three = 0.0
    seen = False
    for loc in body:
        v = [x for x in loc["daily"]["precipitation_sum"] if x is not None]
        if not v:
            continue
        seen = True
        day = max(day, max(v))
        three = max(three, max(sum(v[i:i + 3]) for i in range(len(v))))
    return (day, three) if seen else None


def run() -> dict:
    events = json.loads((WEB_DATA / "hazard" / "flood_events.json").read_text())["events"]
    cache: dict[str, dict] = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    http = PoliteSession(rate_per_sec=1.5, timeout=60)
    http.session.headers.update({"Accept": "application/json"})
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    for n, ev in enumerate(events):
        key = str(ev["id"])
        if key in cache:
            continue
        began = date.fromisoformat(ev["began"])
        ended = date.fromisoformat(ev["ended"]) if ev.get("ended") else began
        start, end = began - timedelta(days=2), min(ended, began + timedelta(days=MAX_DAYS - 3)) + timedelta(days=1)
        pts = _points(ev)
        try:
            row = {"flood": _wettest(http, pts, start, end), "controls": []}
            for dy in CONTROL_YEARS:
                try:
                    s, e = start.replace(year=start.year + dy), end.replace(year=end.year + dy)
                except ValueError:      # 29 February
                    s, e = start.replace(year=start.year + dy, day=28), end.replace(year=end.year + dy, day=28)
                if s.year < 1980 or e > date.today() - timedelta(days=10):
                    continue
                row["controls"].append(_wettest(http, pts, s, e))
        except Exception as e:  # rate limit or outage: keep what we have and stop cleanly
            print(f"stopped at event {key} ({n}/{len(events)}): {e!r}")
            break
        cache[key] = row
        if n % 10 == 0:
            CACHE.write_text(json.dumps(cache))
            print(f"  {n + 1}/{len(events)} events")
    CACHE.write_text(json.dumps(cache))

    floods = [r["flood"] for r in cache.values() if r["flood"]]
    controls = [c for r in cache.values() for c in r["controls"] if c]

    def share(rows: list, i: int, t: float) -> float:
        return sum(1 for r in rows if r[i] >= t) / len(rows) if rows else float("nan")

    def median(rows: list, i: int) -> float:
        v = sorted(r[i] for r in rows)
        return v[len(v) // 2] if v else float("nan")

    out = {
        "events": len(floods), "eventsInArchive": len(events), "controls": len(controls),
        "source": "ERA5 reanalysis via Open-Meteo archive; floods from the Dartmouth Flood Observatory, 1985-2021",
        "window": f"each flood's dates (two days before to one day after, at most {MAX_DAYS} days), at up to three points in its affected region",
        "control": "the same points and calendar days in the years two before, one before, one after and two after",
        "medianWettestDay": {"flood": round(median(floods, 0), 1), "control": round(median(controls, 0), 1)},
        "medianWettest3Days": {"flood": round(median(floods, 1), 1), "control": round(median(controls, 1), 1)},
        "thresholds": [{"mm": t, "floods": round(share(floods, 0, t), 3), "controls": round(share(controls, 0, t), 3)} for t in THRESHOLDS],
        "complete": len(cache) == len(events),
    }
    OUT.write_text(json.dumps(out, indent=1))
    print(json.dumps(out, indent=1))
    return out


def export() -> None:
    if not OUT.exists():
        raise FileNotFoundError(OUT)
    dest = WEB_DATA / "floods" / "backtest.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(OUT.read_text())
