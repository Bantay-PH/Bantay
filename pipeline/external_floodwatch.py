"""Live flood watch: rain just fallen and rain forecast for every Philippine city and
municipality, plus any GDACS flood alert.

Rain is the Open-Meteo forecast (its best-match blend of global weather models), read at
each town's own point. Open-Meteo data is CC BY 4.0; its free API tier is for non-commercial
use, and a run asks for about 1,650 locations, so runs are paced and at most one every
5.5 hours (the models themselves refresh every 6).

For every town: rain on each of the past 3 days and on today and the next 2 days. The
headline number is the wettest day from YESTERDAY through the day after tomorrow, because
floods follow rain: a town can be under water today from rain that fell yesterday. It is
read against PAGASA's 24-hour rainfall classes, 50 mm (heavy), 100 mm (intense) and 200 mm
(torrential), with a lower "moderate" tier at 30 mm because weather models smooth out local
downpours (see floodwatch_backtest.py: 70% of recorded floods had a 30 mm day in the model).

"Fallen" rain here is still the model's estimate, not a gauge reading. And this is a rain
watch, not a flood forecast: whether rain becomes a flood depends on the ground, rivers and
drains, which this does not model; the website pairs it with the UP NOAH flood maps.

Each run also appends the towns at or above 25 mm to data/raw/floodwatch/<year-month>.jsonl,
so the forecasts can be checked against what happened.
"""
from __future__ import annotations

import json
import math
from datetime import date, datetime, timedelta, timezone

import numpy as np

from .config import PROCESSED, RAW, WEB_DATA
from .http import PoliteSession

FORECAST = "https://api.open-meteo.com/v1/forecast"
GDACS = "https://www.gdacs.org/gdacsapi/api"
PAST_DAYS, AHEAD_DAYS = 3, 3          # 3 days fallen + today and the next 2
CLASSES = [50, 100, 200]              # PAGASA 24-hour rainfall classes, mm
WATCH_MM = 30                         # lower "moderate" tier
KEEP_MM = 15                          # towns below this on their wettest day are left out of the file
LOG_MM = 25
REFRESH_HOURS = 5.5                   # skip a run when the last one is fresher than this
GRID_STEP = 0.125                     # display grid, interpolated from the towns
BOX = dict(lat0=4.0, lat1=21.5, lon0=116.0, lon1=127.5)
OUT = PROCESSED / "floodwatch.json"
LOG_DIR = RAW / "floodwatch"


def _munis() -> list[tuple[int, float, float]]:
    rows = json.loads((WEB_DATA / "admin" / "munis.json").read_text())["rows"]
    return [(r[0], r[3], r[4]) for r in rows if r[3] is not None and r[4] is not None]


def _forecast(http: PoliteSession, pts: list[tuple[float, float]]) -> tuple[list[str], list[list[float]]]:
    """Daily rain (mm) at each point for the past and coming days. Raises if any batch fails,
    so a partial answer never replaces the last complete one."""
    out: list[list[float]] = []
    days: list[str] = []
    for i in range(0, len(pts), 100):
        batch = pts[i:i + 100]
        r = http.get(FORECAST, params={
            "latitude": ",".join(f"{lat:.3f}" for lat, _ in batch),
            "longitude": ",".join(f"{lon:.3f}" for _, lon in batch),
            "daily": "precipitation_sum", "past_days": PAST_DAYS, "forecast_days": AHEAD_DAYS,
            "timezone": "Asia/Manila"})
        r.raise_for_status()
        body = r.json()
        body = body if isinstance(body, list) else [body]
        if len(body) != len(batch):
            raise RuntimeError(f"Open-Meteo returned {len(body)} locations for {len(batch)} requested")
        for loc in body:
            d = loc["daily"]
            days = days or d["time"]
            out.append([float(v) if v is not None else 0.0 for v in d["precipitation_sum"]])
    return days, out


def _grid(lat: np.ndarray, lon: np.ndarray, mm: np.ndarray) -> dict:
    """The towns' values spread onto a regular grid for the map: each cell is the distance-weighted
    mean of the towns within 0.35 degrees, or -1 where there is no town that close (open sea)."""
    i0, i1 = math.floor(lat.min() / GRID_STEP) - 1, math.floor(lat.max() / GRID_STEP) + 1
    j0, j1 = math.floor(lon.min() / GRID_STEP) - 1, math.floor(lon.max() / GRID_STEP) + 1
    h, w = i1 - i0 + 1, j1 - j0 + 1
    glat = (np.arange(i1, i0 - 1, -1) + 0.5) * GRID_STEP          # north to south
    glon = (np.arange(j0, j1 + 1) + 0.5) * GRID_STEP
    out = np.full((h, w), -1, dtype=int)
    k = np.cos(np.radians(12.5))
    for r in range(h):
        d2 = ((glat[r] - lat)[None, :] ** 2 + ((glon[:, None] - lon[None, :]) * k) ** 2)     # (w, towns)
        near = d2 < 0.35 ** 2
        wgt = np.where(near, 1.0 / (d2 + 0.02 ** 2), 0.0)
        tot = wgt.sum(axis=1)
        ok = tot > 0
        out[r, ok] = np.round((wgt[ok] * mm[None, :]).sum(axis=1) / tot[ok]).astype(int)
    return {"west": j0 * GRID_STEP, "east": (j1 + 1) * GRID_STEP, "south": i0 * GRID_STEP, "north": (i1 + 1) * GRID_STEP,
            "step": GRID_STEP, "width": w, "height": h, "wettest": out.ravel().tolist()}


def _alerts(http: PoliteSession) -> list[dict]:
    """Current GDACS flood alerts in or near the Philippines (often none)."""
    http.session.headers.update({"Accept": "application/json"})
    today = date.today()
    try:
        r = http.get(f"{GDACS}/events/geteventlist/SEARCH", params={
            "eventlist": "FL", "fromDate": (today - timedelta(days=14)).isoformat(), "toDate": today.isoformat()})
        r.raise_for_status()
        feats = [] if r.status_code == 204 or not r.text.strip() else r.json().get("features", [])
    except Exception as e:  # the watch is still useful without it
        print("GDACS floods unavailable:", e)
        return []
    out = []
    for f in feats:
        p = f.get("properties", {})
        lon, lat = ((f.get("geometry") or {}).get("coordinates") or [None, None])[:2]
        inside = lat is not None and BOX["lat0"] <= lat <= BOX["lat1"] and BOX["lon0"] <= lon <= BOX["lon1"]
        if not (inside or "philippines" in str(p.get("country", "")).lower()):
            continue
        if str(p.get("iscurrent", "true")).lower() == "false":
            continue
        out.append({"id": p.get("eventid"), "name": p.get("name") or p.get("eventname") or "Flood", "alert": p.get("alertlevel"),
                    "from": p.get("fromdate"), "to": p.get("todate"), "lat": lat, "lon": lon,
                    "severity": (p.get("severitydata") or {}).get("severitytext"), "url": (p.get("url") or {}).get("report")})
    return out


def fetch(force: bool = False) -> dict | None:
    if not force and OUT.exists():
        last = datetime.fromisoformat(json.loads(OUT.read_text())["generatedAt"])
        age = (datetime.now(timezone.utc) - last).total_seconds() / 3600
        if age < REFRESH_HOURS:
            print(f"flood watch: last run {age:.1f} h ago, still fresh (refreshes every {REFRESH_HOURS} h)")
            return None
    munis = _munis()
    # ~1,650 locations: one batch of 100 every 11 s keeps under the service's per-minute allowance
    http = PoliteSession(rate_per_sec=1 / 11, timeout=60)
    http.session.headers.update({"Accept": "application/json"})
    days, rain = _forecast(http, [(lat, lon) for _, lat, lon in munis])
    t = PAST_DAYS                                   # index of today
    win = slice(t - 1, t + AHEAD_DAYS)              # yesterday through the day after tomorrow

    towns, wettest = [], []
    for (mid, _, _), v in zip(munis, rain):
        w = v[win]
        k = max(range(len(w)), key=lambda i: w[i])
        wettest.append(w[k])
        if round(w[k]) >= KEEP_MM:
            # id, wettest day mm, which day (0 = yesterday), forecast total (today on), fallen in the past 3 days
            towns.append([mid, round(w[k]), k, round(sum(v[t:t + AHEAD_DAYS])), round(sum(v[:t]))])
    towns.sort(key=lambda r: -r[1])

    out = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "Open-Meteo forecast (best-match global weather models), CC BY 4.0",
        "days": days[win], "today": 1, "pastDays": days[:t],
        "classes": CLASSES, "watchMm": WATCH_MM,
        "towns_fields": ["id", "wettestDayMm", "dayIndex", "forecastMm", "pastThreeDayMm"],
        "towns": towns, "townsSampled": len(munis),
        "counts": [sum(1 for r in towns if r[1] >= c) for c in [WATCH_MM, *CLASSES]],
        "grid": _grid(np.array([m[1] for m in munis]), np.array([m[2] for m in munis]), np.array(wettest)),
        "alerts": _alerts(PoliteSession(rate_per_sec=1, timeout=60)),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":")))

    LOG_DIR.mkdir(parents=True, exist_ok=True)
    line = {"t": out["generatedAt"], "days": out["days"],
            "towns": [[mid, *(round(x, 1) for x in v[win])] for (mid, _, _), v in zip(munis, rain) if max(v[win]) >= LOG_MM]}
    with (LOG_DIR / f"{out['generatedAt'][:7]}.jsonl").open("a") as f:
        f.write(json.dumps(line, separators=(",", ":")) + "\n")

    print(f"flood watch: {len(munis)} towns; at or above {[WATCH_MM, *CLASSES]} mm on their wettest day "
          f"({out['days'][0]} to {out['days'][-1]}): {out['counts']}; {len(out['alerts'])} GDACS alert(s)")
    return out


def export() -> None:
    """Copy the latest watch to the website (kept as is when a run fails: the page shows its age)."""
    if not OUT.exists():
        raise FileNotFoundError(OUT)
    dest = WEB_DATA / "floods" / "watch.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(OUT.read_text())
